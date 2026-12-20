import postgres from "postgres";
import { ALL_PERMISSION_CODES } from "@redroid/shared";

import { hashPassword } from "../auth/crypto.js";
import { ROLE_CODES, ROLE_PERMISSION_MATRIX } from "./role-matrix.js";

const required = (name: string): string => {
  const value = process.env[name];
  if (!value)
    throw new Error(
      `${name} is required; production seed has no demo credential defaults`,
    );
  return value;
};

const url = required("DATABASE_URL");
const username = required("REDROID_CLOUD_ADMIN_USERNAME");
const email = required("REDROID_CLOUD_ADMIN_EMAIL");
const password = required("REDROID_CLOUD_ADMIN_PASSWORD");
if (password.length < 8)
  throw new Error("REDROID_CLOUD_ADMIN_PASSWORD must be at least 8 characters");

const sql = postgres(url, { max: 1 });
try {
  await sql.begin(async (tx) => {
    for (const code of ALL_PERMISSION_CODES) {
      await tx`INSERT INTO permissions (code, name) VALUES (${code}, ${code}) ON CONFLICT (code) DO UPDATE SET updated_at = now()`;
    }
    for (const roleCode of ROLE_CODES) {
      await tx`
        INSERT INTO roles (code, name, protected)
        VALUES (${roleCode}, ${roleCode}, ${roleCode === "super_admin"})
        ON CONFLICT (code) DO UPDATE SET updated_at = now()
      `;
      await tx`DELETE FROM role_permissions WHERE role_id = (SELECT id FROM roles WHERE code = ${roleCode})`;
      for (const permissionCode of ROLE_PERMISSION_MATRIX[roleCode]) {
        await tx`
          INSERT INTO role_permissions (role_id, permission_id)
          SELECT r.id, p.id FROM roles r, permissions p
          WHERE r.code = ${roleCode} AND p.code = ${permissionCode}
          ON CONFLICT DO NOTHING
        `;
      }
    }

    const passwordHash = await hashPassword(password);
    await tx`
      INSERT INTO users (username, email, password_hash, status, password_change_required)
      VALUES (${username}, ${email}, ${passwordHash}, 'active', false)
      ON CONFLICT (username) DO UPDATE
      SET email = EXCLUDED.email, password_hash = EXCLUDED.password_hash,
          password_change_required = false, password_changed_at = now(),
          authz_version = users.authz_version + 1, updated_at = now()
    `;
    await tx`
      INSERT INTO user_roles (user_id, role_id)
      SELECT u.id, r.id FROM users u, roles r
      WHERE u.username = ${username} AND r.code = 'super_admin'
      ON CONFLICT DO NOTHING
    `;

    // The menu tree mirrors the console's sidebar (see navigation-projection.ts
    // and migration 0020). Pages reached from another screen rather than the
    // sidebar keep a row but start hidden.
    await tx`
      INSERT INTO menus (type, name_key, path, icon, permission_code, sort)
      SELECT 'page', 'nav.dashboard', '/', 'layout-dashboard', 'dashboard:view', 10
      WHERE NOT EXISTS (SELECT 1 FROM menus WHERE name_key = 'nav.dashboard')
    `;
    const menuGroups = [
      ["nav.deviceUse", "smartphone", 20],
      ["nav.automation", "bot", 25],
      ["nav.resourceManagement", "layers", 30],
      ["nav.system", "settings", 90],
    ] as const;
    for (const [nameKey, icon, sort] of menuGroups) {
      await tx`
        INSERT INTO menus (type, name_key, path, icon, sort)
        SELECT 'group', ${nameKey}, NULL, ${icon}, ${sort}
        WHERE NOT EXISTS (SELECT 1 FROM menus WHERE name_key = ${nameKey})
      `;
    }
    const menuPages: readonly (readonly [
      group: string,
      nameKey: string,
      path: string,
      permissionCode: string,
      icon: string,
      sort: number,
      visible: boolean,
      featureFlag: string | null,
    ])[] = [
      [
        "nav.deviceUse",
        "nav.pool",
        "/cloud/pool",
        "cloud:instance:list",
        "smartphone",
        10,
        true,
        "stf.devices",
      ],
      [
        "nav.deviceUse",
        "nav.adbConnections",
        "/cloud/adb",
        "control:remote-adb:create",
        "usb",
        20,
        true,
        "stf.control",
      ],
      [
        "nav.deviceUse",
        "nav.groups",
        "/cloud/groups",
        "cloud:group:list",
        "layers",
        30,
        true,
        "stf.groups",
      ],
      [
        "nav.deviceUse",
        "nav.bookings",
        "/cloud/bookings",
        "cloud:booking:list",
        "calendar-clock",
        40,
        true,
        "stf.bookings",
      ],
      [
        "nav.deviceUse",
        "nav.controlSessions",
        "/control/sessions",
        "control:session:list",
        "radio",
        50,
        false,
        "stf.control",
      ],
      [
        "nav.automation",
        "nav.automationScripts",
        "/automation/scripts",
        "automation:script:list",
        "file-code",
        10,
        true,
        null,
      ],
      [
        "nav.automation",
        "nav.automationJobs",
        "/automation/jobs",
        "automation:job:view",
        "list-todo",
        20,
        true,
        null,
      ],
      [
        "nav.automation",
        "nav.automationSchedules",
        "/automation/schedules",
        "automation:schedule:manage",
        "calendar-clock",
        30,
        true,
        null,
      ],
      [
        "nav.automation",
        "nav.agentRuns",
        "/automation/agent-runs",
        "agent:run:view",
        "bot",
        40,
        true,
        null,
      ],
      [
        "nav.resourceManagement",
        "nav.instances",
        "/cloud/instances",
        "cloud:instance:list",
        "smartphone",
        10,
        true,
        null,
      ],
      [
        "nav.resourceManagement",
        "nav.images",
        "/resources/images",
        "catalog:image:list",
        "layers",
        20,
        true,
        null,
      ],
      [
        "nav.resourceManagement",
        "nav.specs",
        "/resources/specs",
        "catalog:spec:list",
        "cpu",
        30,
        true,
        null,
      ],
      [
        "nav.resourceManagement",
        "nav.networks",
        "/resources/networks",
        "catalog:network:list",
        "network",
        40,
        true,
        null,
      ],
      [
        "nav.resourceManagement",
        "nav.devices",
        "/resources/devices",
        "catalog:device:list",
        "fingerprint",
        50,
        true,
        null,
      ],
      [
        "nav.resourceManagement",
        "nav.operations",
        "/ops/tasks",
        "ops:operation:list",
        "list-checks",
        60,
        false,
        null,
      ],
      [
        "nav.resourceManagement",
        "nav.cleanup",
        "/ops/cleanup",
        "ops:cleanup:list",
        "archive",
        70,
        false,
        null,
      ],
      [
        "nav.resourceManagement",
        "nav.controllerAudit",
        "/ops/controller-audit",
        "system:audit:list",
        "file-clock",
        80,
        false,
        null,
      ],
      [
        "nav.system",
        "nav.users",
        "/system/users",
        "system:user:list",
        "users",
        10,
        true,
        null,
      ],
      [
        "nav.system",
        "nav.roles",
        "/system/roles",
        "system:role:list",
        "shield-check",
        20,
        true,
        null,
      ],
      [
        "nav.system",
        "nav.menus",
        "/system/menus",
        "system:menu:list",
        "menu",
        30,
        true,
        null,
      ],
      [
        "nav.system",
        "nav.audit",
        "/system/audit",
        "system:audit:list",
        "file-clock",
        40,
        true,
        null,
      ],
      [
        "nav.system",
        "nav.loginLogs",
        "/system/login-events",
        "system:login-log:list",
        "log-in",
        50,
        true,
        null,
      ],
    ];
    for (const [
      group,
      nameKey,
      path,
      permissionCode,
      icon,
      sort,
      visible,
      featureFlag,
    ] of menuPages) {
      await tx`
        INSERT INTO menus (parent_id, type, name_key, path, icon, permission_code, sort, visible, feature_flag)
        SELECT id, 'page', ${nameKey}, ${path}, ${icon}, ${permissionCode}, ${sort}, ${visible}, ${featureFlag}
        FROM menus WHERE name_key = ${group} AND type = 'group'
        AND NOT EXISTS (SELECT 1 FROM menus child WHERE child.path = ${path})
      `;
    }
  });
} finally {
  await sql.end();
}
