import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";

import { ALL_PERMISSION_CODES } from "@redroid/shared";
import { describe, expect, it } from "vitest";

import { ROLE_CODES, ROLE_PERMISSION_MATRIX } from "./role-matrix.js";

const migration = readFileSync(
  new URL("../../migrations/0001_phase1_identity_rbac.sql", import.meta.url),
  "utf8",
);
const rollback = readFileSync(
  new URL(
    "../../migrations/rollback/0001_phase1_identity_rbac.sql",
    import.meta.url,
  ),
  "utf8",
);
const hardeningMigration = readFileSync(
  new URL("../../migrations/0002_phase1_auth_hardening.sql", import.meta.url),
  "utf8",
);
const hardeningRollback = readFileSync(
  new URL(
    "../../migrations/rollback/0002_phase1_auth_hardening.sql",
    import.meta.url,
  ),
  "utf8",
);
const controllerMutationMigration = readFileSync(
  new URL(
    "../../migrations/0003_phase2_controller_mutations.sql",
    import.meta.url,
  ),
  "utf8",
);
const controllerMutationRollback = readFileSync(
  new URL(
    "../../migrations/rollback/0003_phase2_controller_mutations.sql",
    import.meta.url,
  ),
  "utf8",
);
const phase3Migration = readFileSync(
  new URL("../../migrations/0004_phase3_stf_management.sql", import.meta.url),
  "utf8",
);
const phase3Rollback = readFileSync(
  new URL(
    "../../migrations/rollback/0004_phase3_stf_management.sql",
    import.meta.url,
  ),
  "utf8",
);
const phase5Migration = readFileSync(
  new URL("../../migrations/0006_phase5_stf_extended.sql", import.meta.url),
  "utf8",
);
const phase5Rollback = readFileSync(
  new URL(
    "../../migrations/rollback/0006_phase5_stf_extended.sql",
    import.meta.url,
  ),
  "utf8",
);
const phase5RoleMigration = readFileSync(
  new URL("../../migrations/0007_phase5_role_permissions.sql", import.meta.url),
  "utf8",
);
const phase5RoleRollback = readFileSync(
  new URL(
    "../../migrations/rollback/0007_phase5_role_permissions.sql",
    import.meta.url,
  ),
  "utf8",
);
const phase5AdvancedInputRoleMigration = readFileSync(
  new URL(
    "../../migrations/0008_phase5_advanced_input_role.sql",
    import.meta.url,
  ),
  "utf8",
);
const rollbackSeedSource = readFileSync(
  new URL("./rollback-seed.ts", import.meta.url),
  "utf8",
);
const seedSource = readFileSync(new URL("./seed.ts", import.meta.url), "utf8");
const phase3RepositorySource = readFileSync(
  new URL("../phase3/repository.ts", import.meta.url),
  "utf8",
);

describe("Phase 1 PostgreSQL schema and seed contracts", () => {
  it("adds Phase 5 hash-only tokens, capability observations and independent default-off flags", () => {
    for (const table of [
      "api_tokens",
      "user_preferences",
      "device_capability_observations",
    ])
      expect(phase5Migration).toContain(`CREATE TABLE ${table}`);
    expect(phase5Migration).toContain("token_hash varchar(64)");
    expect(phase5Migration).not.toMatch(
      /token_value|plaintext|store_password|account_password/i,
    );
    for (const flag of [
      "workspace.logcat",
      "workspace.screenshot",
      "workspace.files",
      "workspace.advanced-input",
      "stf.remote-adb",
      "workspace.port-forward",
      "workspace.reboot",
      "workspace.store-account",
      "workspace.device-settings",
      "workspace.info",
      "platform.api-tokens",
      "stf.adb-keys",
      "platform.announcement",
      "ui.preferences",
      "stf.stale-device-cleanup",
      "ui.about",
    ])
      expect(phase5Migration).toContain(`('${flag}', false`);
    expect(phase5Migration).toContain("feature_flag = 'stf.adb-keys'");
    expect(phase5Rollback).toContain("feature_flag = 'stf.identities'");
    expect(phase5Rollback).toContain(
      "DELETE FROM drizzle.__drizzle_migrations",
    );
  });
  it("migrates Phase 5 permission grants for the frozen built-in role matrix", () => {
    for (const permission of [
      "control:logcat:view",
      "control:screenshot:capture",
      "control:file:download",
      "control:remote-adb:create",
      "control:port-forward:update",
      "control:device:reboot",
      "control:automation:store-account",
      "control:automation:device-settings",
      "control:info:view",
      "system:api-token:create",
    ])
      expect(phase5RoleMigration).toContain(`'${permission}'`);
    for (const role of [
      "super_admin",
      "platform_admin",
      "operator",
      "developer",
    ])
      expect(phase5RoleMigration).toContain(`('${role}',`);
    expect(phase5RoleMigration).toContain("ON CONFLICT DO NOTHING");
    expect(phase5RoleRollback).toContain(
      "r.code IN ('platform_admin', 'operator', 'developer')",
    );
    expect(phase5RoleRollback).not.toContain("r.code IN ('super_admin'");
    expect(phase5AdvancedInputRoleMigration).toContain(
      "p.code = 'control:input:send'",
    );
    for (const role of ["platform_admin", "operator", "developer"])
      expect(phase5AdvancedInputRoleMigration).toContain(`('${role}')`);
    expect(phase5AdvancedInputRoleMigration).not.toContain("('super_admin')");
  });
  it("contains the identity/session/RBAC/audit tables and no quota or external fact-source tables", () => {
    for (const table of [
      "users",
      "roles",
      "permissions",
      "menus",
      "web_sessions",
      "login_events",
      "platform_audit_events",
      "audit_outbox",
    ]) {
      expect(migration).toContain(`CREATE TABLE ${table}`);
    }
    expect(migration).not.toMatch(
      /account_quota|user_quota|tenant_quota|controller_instances|stf_groups/i,
    );
    expect(migration).toContain("token_hash varchar(64)");
    expect(migration).toContain("ON DELETE RESTRICT");
  });

  it("freezes six role seeds using only shared permission codes", () => {
    expect(ROLE_CODES).toEqual([
      "super_admin",
      "platform_admin",
      "operator",
      "developer",
      "auditor",
      "viewer",
    ]);
    expect(ROLE_PERMISSION_MATRIX.super_admin).toEqual(ALL_PERMISSION_CODES);
    const builtInPermissions = new Set<string>(ALL_PERMISSION_CODES);
    for (const permissions of Object.values(ROLE_PERMISSION_MATRIX)) {
      expect(
        permissions.every((permission) => builtInPermissions.has(permission)),
      ).toBe(true);
    }
  });

  it("keeps destructive schema rollback explicit and does not remove pgcrypto", () => {
    expect(rollback).toContain("MANUAL DISASTER-RECOVERY ROLLBACK ONLY");
    expect(rollback).toContain("Later Drizzle migrations exist");
    expect(rollback).toContain("DELETE FROM drizzle.__drizzle_migrations");
    expect(rollback).not.toContain("DROP EXTENSION");
  });

  it("adds only hashed shared login rate buckets in 0002 with a ledger-aware rollback", () => {
    expect(hardeningMigration).toContain("CREATE TABLE login_rate_limits");
    expect(hardeningMigration).toContain("key_hash varchar(64)");
    expect(hardeningMigration).not.toMatch(
      /account varchar|ip_address|raw_ip/i,
    );
    expect(hardeningRollback).toContain("Later Drizzle migrations exist");
    expect(hardeningRollback).toContain(
      "DROP TABLE IF EXISTS login_rate_limits",
    );
    expect(hardeningRollback).toContain(
      "DELETE FROM drizzle.__drizzle_migrations",
    );
  });

  it("adds actor-scoped durable Controller idempotency without copying Controller facts", () => {
    expect(controllerMutationMigration).toContain(
      "CREATE TABLE controller_mutation_requests",
    );
    expect(controllerMutationMigration).toContain(
      "UNIQUE (actor_id, mutation_type, idempotency_key)",
    );
    expect(controllerMutationMigration).not.toMatch(
      /controller_instances|docker_containers|stf_sessions/i,
    );
    expect(controllerMutationRollback).toContain(
      "preserve it and use app rollback compatibility",
    );
  });

  it("adds Phase 3 mappings, flags and unique active control without quota or Controller cascades", () => {
    for (const table of [
      "stf_identities",
      "adb_public_keys",
      "device_bindings",
      "control_session_records",
      "control_tickets",
      "platform_operations",
      "feature_flags",
    ])
      expect(phase3Migration).toContain(`CREATE TABLE ${table}`);
    expect(phase3Migration).toContain("control_session_active_device_uidx");
    expect(phase3Migration).toContain(
      "WHERE status IN ('requested','acquiring','active','reconnecting','releasing')",
    );
    expect(phase3Migration).toContain("public_key !~ 'PRIVATE KEY'");
    expect(phase3Migration).not.toMatch(
      /account_quota|user_quota|tenant_quota/i,
    );
    expect(phase3Migration).not.toMatch(/REFERENCES controller_/i);
    expect(phase3Rollback).toContain(
      "Phase 3 mapping/session/audit evidence exists",
    );
    expect(phase3Rollback).toContain(
      "DELETE FROM drizzle.__drizzle_migrations",
    );
    expect(phase3RepositorySource).toContain(
      "input.controllerSeenAt.toISOString()",
    );
    expect(phase3RepositorySource).toContain(
      "input.adbSeenAt?.toISOString() ?? null",
    );
  });

  it("protects audit evidence during seed rollback", () => {
    expect(rollbackSeedSource).toContain(
      "seed rollback refused to preserve evidence",
    );
    expect(rollbackSeedSource).toContain("FROM web_sessions");
    expect(rollbackSeedSource).toContain("FROM login_events");
    expect(rollbackSeedSource).toContain("FROM platform_audit_events");
  });

  it("keeps the development administrator usable without forced rotation", () => {
    expect(seedSource).toContain(
      "VALUES (${username}, ${email}, ${passwordHash}, 'active', false)",
    );
    expect(seedSource).toContain("password_change_required = false");
  });
});

const automationMigration = readFileSync(
  new URL("../../migrations/0023_automation.sql", import.meta.url),
  "utf8",
);
const automationRollback = readFileSync(
  new URL("../../migrations/rollback/0023_automation.sql", import.meta.url),
  "utf8",
);

describe("V3 automation schema", () => {
  it("creates the script, job, artifact, schedule, webhook and agent tables", () => {
    for (const table of [
      "automation_scripts",
      "automation_script_versions",
      "automation_jobs",
      "automation_task_runs",
      "automation_step_runs",
      "automation_artifacts",
      "automation_schedules",
      "automation_webhooks",
      "agent_model_configs",
      "agent_runs",
      "agent_steps",
    ])
      expect(automationMigration).toContain(`CREATE TABLE ${table}`);
  });

  it("stores job status as an explicit enum, not a boolean success bit", () => {
    expect(automationMigration).toMatch(
      /queued['"]?\s*,\s*['"]running['"]?\s*,\s*['"]partial['"]?\s*,\s*['"]succeeded['"]?\s*,\s*['"]failed['"]?\s*,\s*['"]cancelled/,
    );
    expect(automationMigration).not.toMatch(
      /automation_jobs[\s\S]{0,800}success boolean/i,
    );
  });

  it("keeps device-run failure codes in the 10-document set", () => {
    for (const code of [
      "DEVICE_BUSY",
      "LEASE_TIMEOUT",
      "FORBIDDEN",
      "UNSUPPORTED",
      "TIMEOUT",
      "STEP_FAILED",
    ])
      expect(automationMigration).toContain(code);
  });

  it("stores model keys as ciphertext and webhook secrets as hashes", () => {
    expect(automationMigration).toContain("api_key_ciphertext");
    expect(automationMigration).not.toMatch(/api_key\s+(varchar|text)/i);
    expect(automationMigration).toContain("secret_hash");
  });

  it("inserts §2.5 permission codes, grants and automation menus", () => {
    for (const permission of [
      "automation:script:list",
      "automation:script:view",
      "automation:script:create",
      "automation:script:update",
      "automation:script:delete",
      "automation:script:publish",
      "automation:job:run",
      "automation:job:view",
      "automation:job:cancel",
      "automation:job:preempt",
      "automation:action:shell",
      "automation:schedule:manage",
      "automation:artifact:download",
      "automation:webhook:manage",
      "agent:run",
      "agent:run:view",
      "agent:model:manage",
    ])
      expect(automationMigration).toContain(`'${permission}'`);
    expect(automationMigration).toContain("nav.automation");
    expect(automationMigration).toContain("/automation/scripts");
    expect(automationMigration).toContain("/automation/jobs");
    expect(automationMigration).toContain("/automation/schedules");
    expect(automationMigration).toContain("/automation/agent-runs");
    expect(automationMigration).toContain("ON CONFLICT DO NOTHING");
    expect(automationMigration).toContain(
      "OR code IN ('dashboard:view', 'agent:run')",
    );
  });

  it("rolls back the new tables, grants, menus and journal row", () => {
    expect(automationRollback).toContain("DROP TABLE IF EXISTS agent_steps");
    expect(automationRollback).toContain(
      "DROP TABLE IF EXISTS automation_scripts",
    );
    expect(automationRollback).toContain("nav.automation");
    expect(automationRollback).toContain("agent:run");
    expect(automationRollback).toContain(
      "DELETE FROM drizzle.__drizzle_migrations",
    );
    expect(automationRollback).toContain("OR code = 'dashboard:view'");
    expect(automationRollback).not.toContain(
      "OR code IN ('dashboard:view', 'agent:run')",
    );
  });
});

const scheduleTriggerMigration = readFileSync(
  new URL(
    "../../migrations/0024_automation_schedule_triggers.sql",
    import.meta.url,
  ),
  "utf8",
);
const scheduleTriggerRollback = readFileSync(
  new URL(
    "../../migrations/rollback/0024_automation_schedule_triggers.sql",
    import.meta.url,
  ),
  "utf8",
);

describe("T15 schedule trigger schema", () => {
  it("adds cron vs instance.ready trigger metadata without rewriting 0023", () => {
    expect(scheduleTriggerMigration).toContain("trigger_type");
    expect(scheduleTriggerMigration).toContain("instance.ready");
    expect(scheduleTriggerMigration).toContain("instance_ids_json");
    expect(scheduleTriggerMigration).toContain(
      "CREATE TABLE automation_instance_ready_runs",
    );
    expect(scheduleTriggerRollback).toContain(
      "DROP TABLE IF EXISTS automation_instance_ready_runs",
    );
  });
});

const agentModelProviderMigration = readFileSync(
  new URL("../../migrations/0025_agent_model_providers.sql", import.meta.url),
  "utf8",
);
const agentModelProviderRollback = readFileSync(
  new URL(
    "../../migrations/rollback/0025_agent_model_providers.sql",
    import.meta.url,
  ),
  "utf8",
);

describe("T17 agent model provider schema", () => {
  it("adds a provider check without rewriting 0023", () => {
    expect(agentModelProviderMigration).toContain(
      "agent_model_configs_provider_check",
    );
    expect(agentModelProviderMigration).toContain("anthropic");
    expect(agentModelProviderMigration).toContain("openai-compatible");
    expect(agentModelProviderRollback).toContain(
      "DROP CONSTRAINT IF EXISTS agent_model_configs_provider_check",
    );
  });
});

const agentRunGuardrailMigration = readFileSync(
  new URL("../../migrations/0026_agent_run_guardrails.sql", import.meta.url),
  "utf8",
);
const agentRunGuardrailRollback = readFileSync(
  new URL(
    "../../migrations/rollback/0026_agent_run_guardrails.sql",
    import.meta.url,
  ),
  "utf8",
);

describe("T19 agent run guardrail schema", () => {
  it("adds instance, budgets and pause/exhaust statuses without rewriting 0023", () => {
    expect(agentRunGuardrailMigration).toContain("instance_id");
    expect(agentRunGuardrailMigration).toContain("max_duration_ms");
    expect(agentRunGuardrailMigration).toContain("token_budget");
    expect(agentRunGuardrailMigration).toContain("budget_exhausted");
    expect(agentRunGuardrailMigration).toContain("paused");
    expect(agentRunGuardrailRollback).toContain(
      "DROP COLUMN IF EXISTS instance_id",
    );
  });
});

const agentRunObservabilityMigration = readFileSync(
  new URL("../../migrations/0027_agent_run_observability.sql", import.meta.url),
  "utf8",
);
const agentRunObservabilityRollback = readFileSync(
  new URL(
    "../../migrations/rollback/0027_agent_run_observability.sql",
    import.meta.url,
  ),
  "utf8",
);

describe("T20 agent run observability schema", () => {
  it("adds step summaries, screenshot refs and cancel without rewriting 0023", () => {
    expect(agentRunObservabilityMigration).toContain("thinking_summary");
    expect(agentRunObservabilityMigration).toContain("result_summary");
    expect(agentRunObservabilityMigration).toContain("screenshot_ref");
    expect(agentRunObservabilityMigration).toContain("cancel_requested");
    expect(agentRunObservabilityRollback).toContain(
      "DROP COLUMN IF EXISTS thinking_summary",
    );
  });
});

const webhookDeliveryMigration = readFileSync(
  new URL(
    "../../migrations/0028_automation_webhook_deliveries.sql",
    import.meta.url,
  ),
  "utf8",
);
const webhookDeliveryRollback = readFileSync(
  new URL(
    "../../migrations/rollback/0028_automation_webhook_deliveries.sql",
    import.meta.url,
  ),
  "utf8",
);

const agentRunControlSessionMigration = readFileSync(
  new URL(
    "../../migrations/0029_agent_run_control_session.sql",
    import.meta.url,
  ),
  "utf8",
);
const agentRunControlSessionRollback = readFileSync(
  new URL(
    "../../migrations/rollback/0029_agent_run_control_session.sql",
    import.meta.url,
  ),
  "utf8",
);

describe("T27 agent run control session schema", () => {
  it("adds control_session_id without rewriting 0023", () => {
    expect(agentRunControlSessionMigration).toContain("control_session_id");
    expect(agentRunControlSessionMigration).toContain(
      "REFERENCES control_session_records",
    );
    expect(agentRunControlSessionMigration).toContain("agent_runs_queued_idx");
    expect(agentRunControlSessionRollback).toContain(
      "DROP COLUMN IF EXISTS control_session_id",
    );
  });
});

const agentRunParentTaskMigration = readFileSync(
  new URL("../../migrations/0030_agent_run_parent_task.sql", import.meta.url),
  "utf8",
);
const agentRunParentTaskRollback = readFileSync(
  new URL(
    "../../migrations/rollback/0030_agent_run_parent_task.sql",
    import.meta.url,
  ),
  "utf8",
);

describe("T31 nested agent parent task schema", () => {
  it("adds parent_task_run_id without rewriting 0023", () => {
    expect(agentRunParentTaskMigration).toContain("parent_task_run_id");
    expect(agentRunParentTaskMigration).toContain(
      "REFERENCES automation_task_runs",
    );
    expect(agentRunParentTaskMigration).toContain("parent_task_run_id IS NULL");
    expect(agentRunParentTaskRollback).toContain(
      "DROP COLUMN IF EXISTS parent_task_run_id",
    );
  });
});

describe("T24 webhook delivery schema", () => {
  it("adds ciphertext and delivery rows without rewriting 0023", () => {
    expect(webhookDeliveryMigration).toContain("secret_ciphertext");
    expect(webhookDeliveryMigration).toContain(
      "CREATE TABLE automation_webhook_deliveries",
    );
    expect(webhookDeliveryMigration).toContain("idempotency_key");
    expect(webhookDeliveryRollback).toContain(
      "DROP TABLE IF EXISTS automation_webhook_deliveries",
    );
    expect(webhookDeliveryRollback).toContain(
      "DROP COLUMN IF EXISTS secret_ciphertext",
    );
  });
});

describe("SR-T39 STF retirement cleanup (03 §8.3)", () => {
  const forward = readFileSync(
    new URL(
      "../../migrations/0038_stf_retirement_cleanup.sql",
      import.meta.url,
    ),
    "utf8",
  );
  const back = readFileSync(
    new URL(
      "../../migrations/rollback/0038_stf_retirement_cleanup.sql",
      import.meta.url,
    ),
    "utf8",
  );
  const schemaSource = readFileSync(
    new URL("./schema.ts", import.meta.url),
    "utf8",
  );

  it("drops STF's table and columns and keeps adb_serial", () => {
    for (const statement of [
      "DROP TABLE stf_identities;",
      "ALTER TABLE adb_public_keys DROP COLUMN stf_key_ref;",
      "DROP COLUMN stf_group_id,",
      "DROP COLUMN stf_booking_id;",
      "ALTER TABLE device_bindings DROP COLUMN stf_serial;",
      "ALTER TABLE device_bindings RENAME COLUMN stf_seen_at TO adb_seen_at;",
      "WHERE key IN ('stf.identities', 'stf.stale-device-cleanup');",
    ])
      expect(forward).toContain(statement);
    // stf_serial is only dropped when adb_serial carries the same value.
    expect(forward).toContain("WHERE adb_serial IS DISTINCT FROM stf_serial");
    expect(forward.indexOf("RAISE EXCEPTION")).toBeLessThan(
      forward.indexOf("DROP COLUMN stf_serial"),
    );
    expect(forward).not.toMatch(/CASCADE|DROP COLUMN adb_serial/i);
    // 03 §8.3: the probe source CHECK is not changed; native writes policy.
    expect(forward).not.toContain("device_capability_observations");
  });

  it("rolls back the structure, refilling stf_serial from adb_serial", () => {
    for (const statement of [
      "RENAME COLUMN adb_seen_at TO stf_seen_at;",
      "ADD COLUMN stf_serial varchar(255);",
      "UPDATE device_bindings SET stf_serial = adb_serial;",
      "ALTER COLUMN stf_serial SET NOT NULL;",
      "ADD CONSTRAINT device_bindings_stf_serial_key UNIQUE (stf_serial);",
      "ADD COLUMN stf_group_id varchar(255),",
      "ADD COLUMN stf_booking_id varchar(255);",
      "ALTER TABLE adb_public_keys ADD COLUMN stf_key_ref varchar(255);",
      "CREATE TABLE stf_identities (",
      "CREATE UNIQUE INDEX stf_identities_system_owner_uidx",
      "('stf.stale-device-cleanup', false)",
    ])
      expect(back).toContain(statement);
    expect(back.indexOf("UPDATE device_bindings SET stf_serial")).toBeLessThan(
      back.indexOf("SET NOT NULL"),
    );
  });

  it("leaves no STF column in the Drizzle schema", () => {
    expect(schemaSource).not.toMatch(/"stf_[a-z_]+"/);
    expect(schemaSource).toContain('adbSeenAt: timestamp("adb_seen_at"');
  });
});

const migrationsDir = new URL("../../migrations/", import.meta.url);
const journal = JSON.parse(
  readFileSync(new URL("./meta/_journal.json", migrationsDir), "utf8"),
) as {
  entries: Array<{ idx: number; when: number; tag: string }>;
};

describe("T33 drizzle journal and remigrate ledger", () => {
  it("lists every numbered SQL file so migrate applies 0029 and 0030", () => {
    const files = readdirSync(migrationsDir).filter((name) =>
      /^\d{4}_.+\.sql$/.test(name),
    );
    const tags = new Set(journal.entries.map((entry) => entry.tag));
    expect(files).toContain("0029_agent_run_control_session.sql");
    expect(files).toContain("0030_agent_run_parent_task.sql");
    for (const file of files) {
      expect(tags.has(file.replace(/\.sql$/, ""))).toBe(true);
    }
  });

  it("lets 0023+ rollbacks delete their drizzle ledger rows so remigrate reapplies them", () => {
    const automationAndLater = journal.entries.filter(
      (entry) => Number(entry.tag.slice(0, 4)) >= 22,
    );
    expect(automationAndLater.map((entry) => entry.tag)).toEqual([
      "0022_selector_destructive_permissions",
      "0023_automation",
      "0024_automation_schedule_triggers",
      "0025_agent_model_providers",
      "0026_agent_run_guardrails",
      "0027_agent_run_observability",
      "0028_automation_webhook_deliveries",
      "0029_agent_run_control_session",
      "0030_agent_run_parent_task",
      "0031_automation_contents",
      "0032_agent_models_menu",
      "0033_agent_run_takeover",
      "0034_automation_instances_seen",
      "0035_platform_licenses",
      "0036_mobile_pairings",
      "0037_remote_adb_port",
      "0038_stf_retirement_cleanup",
    ]);
    for (const entry of automationAndLater.filter(
      (row) => Number(row.tag.slice(0, 4)) >= 23,
    )) {
      const sql = readFileSync(new URL(`${entry.tag}.sql`, migrationsDir));
      const hash = createHash("sha256").update(sql).digest("hex");
      const rollback = readFileSync(
        new URL(`./rollback/${entry.tag}.sql`, migrationsDir),
        "utf8",
      );
      expect(rollback).toContain("DELETE FROM drizzle.__drizzle_migrations");
      expect(rollback).toContain(hash);
      expect(rollback).toContain(String(entry.when));
    }
  });
});
