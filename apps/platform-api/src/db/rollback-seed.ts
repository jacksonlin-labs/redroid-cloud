import postgres from "postgres";

const url = process.env.DATABASE_URL;
const username = process.env.REDROID_CLOUD_ADMIN_USERNAME;
if (!url || !username)
  throw new Error("DATABASE_URL and REDROID_CLOUD_ADMIN_USERNAME are required");
if (process.env.REDROID_CLOUD_CONFIRM_SEED_ROLLBACK !== "DELETE_PHASE1_SEED") {
  throw new Error(
    "Set REDROID_CLOUD_CONFIRM_SEED_ROLLBACK=DELETE_PHASE1_SEED after backup review",
  );
}

const roleCodes = [
  "super_admin",
  "platform_admin",
  "operator",
  "developer",
  "auditor",
  "viewer",
];
const sql = postgres(url, { max: 1 });
try {
  await sql.begin(async (tx) => {
    const bootstrapUsers = await tx<{ id: string }[]>`
      SELECT id FROM users WHERE username = ${username}
    `;
    const bootstrapUserId = bootstrapUsers[0]?.id;
    if (bootstrapUserId) {
      const history = await tx<{ count: number }[]>`
        SELECT (
          (SELECT count(*) FROM web_sessions WHERE user_id = ${bootstrapUserId}) +
          (SELECT count(*) FROM login_events WHERE user_id = ${bootstrapUserId}) +
          (SELECT count(*) FROM platform_audit_events WHERE actor_id = ${bootstrapUserId})
        )::int AS count
      `;
      if ((history[0]?.count ?? 0) > 0)
        throw new Error(
          "Bootstrap user has session or audit history; seed rollback refused to preserve evidence",
        );
    }
    const assigned = await tx<{ count: number }[]>`
      SELECT count(*)::int AS count FROM user_roles ur
      JOIN users u ON u.id = ur.user_id
      JOIN roles r ON r.id = ur.role_id
      WHERE r.code = ANY(${roleCodes}) AND u.username <> ${username}
    `;
    if ((assigned[0]?.count ?? 0) > 0)
      throw new Error(
        "Seed roles are assigned to non-bootstrap users; rollback refused",
      );
    await tx`DELETE FROM users WHERE username = ${username}`;
    await tx`DELETE FROM menus WHERE name_key LIKE 'nav.%'`;
    await tx`DELETE FROM roles WHERE code = ANY(${roleCodes})`;
    await tx`DELETE FROM permissions`;
  });
} finally {
  await sql.end();
}
