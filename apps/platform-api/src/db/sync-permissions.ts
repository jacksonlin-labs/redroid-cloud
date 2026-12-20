/**
 * Declarative permission/role sync.
 *
 * `/health/ready` asserts that every code in `ALL_PERMISSION_CODES` exists in
 * the `permissions` table, so a release that adds a permission code leaves the
 * API in `503 PLATFORM_NOT_READY` until the table catches up. `seed.ts` would
 * do it, but it also resets the super_admin password and therefore cannot run
 * on every deploy. This script is the half of `seed.ts` that is safe to run
 * unattended: permissions, roles, and the role→permission matrix, and nothing
 * that touches a user, a session, or a credential.
 *
 * `role_permissions` has no runtime writer — the API only reads it — so
 * rewriting each role's rows from `ROLE_PERMISSION_MATRIX` is a sync, not a
 * clobber.
 */

import postgres from "postgres";
import { ALL_PERMISSION_CODES } from "@redroid/shared";

import { ROLE_CODES, ROLE_PERMISSION_MATRIX } from "./role-matrix.js";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is required");

const sql = postgres(url, { max: 1 });
try {
  const before = await sql<
    { count: string }[]
  >`SELECT count(*)::text AS count FROM permissions`;

  await sql.begin(async (tx) => {
    for (const code of ALL_PERMISSION_CODES) {
      await tx`
        INSERT INTO permissions (code, name) VALUES (${code}, ${code})
        ON CONFLICT (code) DO UPDATE SET updated_at = now()
      `;
    }
    for (const roleCode of ROLE_CODES) {
      await tx`
        INSERT INTO roles (code, name, protected)
        VALUES (${roleCode}, ${roleCode}, ${roleCode === "super_admin"})
        ON CONFLICT (code) DO UPDATE SET updated_at = now()
      `;
      await tx`
        DELETE FROM role_permissions
        WHERE role_id = (SELECT id FROM roles WHERE code = ${roleCode})
      `;
      for (const permissionCode of ROLE_PERMISSION_MATRIX[roleCode]) {
        await tx`
          INSERT INTO role_permissions (role_id, permission_id)
          SELECT r.id, p.id FROM roles r, permissions p
          WHERE r.code = ${roleCode} AND p.code = ${permissionCode}
          ON CONFLICT DO NOTHING
        `;
      }
    }
  });

  const after = await sql<
    { count: string }[]
  >`SELECT count(*)::text AS count FROM permissions`;
  process.stdout.write(
    `${JSON.stringify({
      outcome: "pass",
      expected: ALL_PERMISSION_CODES.length,
      permissionsBefore: Number(before[0]!.count),
      permissionsAfter: Number(after[0]!.count),
      roles: ROLE_CODES.length,
    })}\n`,
  );
} finally {
  await sql.end();
}
