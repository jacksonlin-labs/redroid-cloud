import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  bigserial,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
};

export const users = pgTable("users", {
  id: uuid("id").defaultRandom().primaryKey(),
  username: varchar("username", { length: 64 }).notNull().unique(),
  email: varchar("email", { length: 255 }).notNull().unique(),
  passwordHash: varchar("password_hash", { length: 255 }).notNull(),
  nickname: varchar("nickname", { length: 64 }),
  avatar: varchar("avatar", { length: 512 }),
  status: varchar("status", { length: 16 }).notNull().default("active"),
  authzVersion: bigint("authz_version", { mode: "number" })
    .notNull()
    .default(1),
  passwordChangeRequired: boolean("password_change_required")
    .notNull()
    .default(false),
  passwordChangedAt: timestamp("password_changed_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
  ...timestamps,
});

export const roles = pgTable("roles", {
  id: uuid("id").defaultRandom().primaryKey(),
  code: varchar("code", { length: 64 }).notNull().unique(),
  name: varchar("name", { length: 128 }).notNull(),
  description: text("description"),
  status: varchar("status", { length: 16 }).notNull().default("active"),
  protected: boolean("protected").notNull().default(false),
  ...timestamps,
});

export const permissions = pgTable("permissions", {
  id: uuid("id").defaultRandom().primaryKey(),
  code: varchar("code", { length: 128 }).notNull().unique(),
  name: varchar("name", { length: 128 }).notNull(),
  description: text("description"),
  ...timestamps,
});

export const userRoles = pgTable(
  "user_roles",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    roleId: uuid("role_id")
      .notNull()
      .references(() => roles.id, { onDelete: "restrict" }),
    assignedAt: timestamp("assigned_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.roleId] })],
);

export const rolePermissions = pgTable(
  "role_permissions",
  {
    roleId: uuid("role_id")
      .notNull()
      .references(() => roles.id, { onDelete: "cascade" }),
    permissionId: uuid("permission_id")
      .notNull()
      .references(() => permissions.id, { onDelete: "restrict" }),
  },
  (table) => [primaryKey({ columns: [table.roleId, table.permissionId] })],
);

export const menus = pgTable(
  "menus",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    parentId: uuid("parent_id").references((): AnyPgColumn => menus.id, {
      onDelete: "set null",
    }),
    type: varchar("type", { length: 16 }).notNull(),
    nameKey: varchar("name_key", { length: 128 }).notNull(),
    path: varchar("path", { length: 255 }),
    icon: varchar("icon", { length: 64 }),
    permissionCode: varchar("permission_code", { length: 128 }).references(
      () => permissions.code,
      { onDelete: "restrict" },
    ),
    sort: integer("sort").notNull().default(0),
    visible: boolean("visible").notNull().default(true),
    featureFlag: varchar("feature_flag", { length: 128 }),
    activeMatch: varchar("active_match", { length: 255 }),
    ...timestamps,
  },
  (table) => [index("menus_parent_sort_idx").on(table.parentId, table.sort)],
);

export const webSessions = pgTable(
  "web_sessions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tokenHash: varchar("token_hash", { length: 64 }).notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    authzVersion: bigint("authz_version", { mode: "number" }).notNull(),
    csrfSecretHash: varchar("csrf_secret_hash", { length: 64 }).notNull(),
    /** Set only for sessions minted from an API token; see migration 0014. */
    scopes: jsonb("scopes").$type<string[] | null>(),
    recentAuthenticationAt: timestamp("recent_authentication_at", {
      withTimezone: true,
    }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    idleExpiresAt: timestamp("idle_expires_at", {
      withTimezone: true,
    }).notNull(),
    absoluteExpiresAt: timestamp("absolute_expires_at", {
      withTimezone: true,
    }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokeReason: varchar("revoke_reason", { length: 64 }),
    ipHash: varchar("ip_hash", { length: 64 }),
    userAgentSummary: varchar("user_agent_summary", { length: 255 }),
  },
  (table) => [
    uniqueIndex("web_sessions_token_hash_uidx").on(table.tokenHash),
    index("web_sessions_user_revoked_idx").on(table.userId, table.revokedAt),
    index("web_sessions_expiry_idx").on(
      table.idleExpiresAt,
      table.absoluteExpiresAt,
    ),
  ],
);

export const loginEvents = pgTable("login_events", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  occurredAt: timestamp("occurred_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
  accountHash: varchar("account_hash", { length: 64 }).notNull(),
  result: varchar("result", { length: 32 }).notNull(),
  errorCode: varchar("error_code", { length: 64 }),
  requestId: varchar("request_id", { length: 128 }).notNull(),
  correlationId: varchar("correlation_id", { length: 128 }).notNull(),
  ipHash: varchar("ip_hash", { length: 64 }),
  userAgentSummary: varchar("user_agent_summary", { length: 255 }),
});

export const loginRateLimits = pgTable(
  "login_rate_limits",
  {
    keyHash: varchar("key_hash", { length: 64 }).primaryKey(),
    windowStartedAt: timestamp("window_started_at", {
      withTimezone: true,
    }).notNull(),
    attempts: integer("attempts").notNull(),
    blockedUntil: timestamp("blocked_until", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("login_rate_limits_cleanup_idx").on(table.updatedAt)],
);

export const platformAuditEvents = pgTable(
  "platform_audit_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    occurredAt: timestamp("occurred_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    actorType: varchar("actor_type", { length: 16 }).notNull(),
    actorId: uuid("actor_id").references(() => users.id, {
      onDelete: "set null",
    }),
    actorLabel: varchar("actor_label", { length: 128 }).notNull(),
    source: varchar("source", { length: 16 }).notNull(),
    action: varchar("action", { length: 128 }).notNull(),
    targetType: varchar("target_type", { length: 64 }).notNull(),
    targetId: varchar("target_id", { length: 128 }).notNull(),
    result: varchar("result", { length: 16 }).notNull(),
    requestId: varchar("request_id", { length: 128 }).notNull(),
    correlationId: varchar("correlation_id", { length: 128 }).notNull(),
    metadataJson: jsonb("metadata_json")
      .notNull()
      .default(sql`'{}'::jsonb`),
    ipHash: varchar("ip_hash", { length: 64 }),
    userAgentSummary: varchar("user_agent_summary", { length: 255 }),
    retentionClass: varchar("retention_class", { length: 32 })
      .notNull()
      .default("security"),
  },
  (table) => [
    index("platform_audit_correlation_idx").on(
      table.correlationId,
      table.occurredAt,
    ),
  ],
);

export const auditOutbox = pgTable(
  "audit_outbox",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    eventType: varchar("event_type", { length: 64 }).notNull(),
    aggregateType: varchar("aggregate_type", { length: 64 }).notNull(),
    aggregateId: varchar("aggregate_id", { length: 128 }).notNull(),
    payloadJson: jsonb("payload_json").notNull(),
    status: varchar("status", { length: 16 }).notNull().default("pending"),
    attempt: integer("attempt").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    publishedAt: timestamp("published_at", { withTimezone: true }),
  },
  (table) => [
    index("audit_outbox_pending_idx").on(table.status, table.nextAttemptAt),
  ],
);

export const controllerMutationRequests = pgTable(
  "controller_mutation_requests",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    actorId: uuid("actor_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    mutationType: varchar("mutation_type", { length: 64 }).notNull(),
    idempotencyKey: varchar("idempotency_key", { length: 128 }).notNull(),
    requestHash: varchar("request_hash", { length: 64 }).notNull(),
    targetType: varchar("target_type", { length: 64 }).notNull(),
    targetId: varchar("target_id", { length: 128 }).notNull(),
    status: varchar("status", { length: 16 }).notNull().default("pending"),
    responseJson: jsonb("response_json"),
    errorCode: varchar("error_code", { length: 128 }),
    correlationId: varchar("correlation_id", { length: 128 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("controller_mutation_actor_type_key_uidx").on(
      table.actorId,
      table.mutationType,
      table.idempotencyKey,
    ),
    index("controller_mutation_status_idx").on(table.status, table.updatedAt),
  ],
);

export const adbPublicKeys = pgTable(
  "adb_public_keys",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    title: varchar("title", { length: 128 }).notNull(),
    fingerprint: varchar("fingerprint", { length: 128 }).notNull(),
    publicKey: text("public_key").notNull(),
    syncStatus: varchar("sync_status", { length: 16 })
      .notNull()
      .default("pending"),
    lastErrorCode: varchar("last_error_code", { length: 128 }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    uniqueIndex("adb_public_keys_user_fingerprint_uidx").on(
      table.userId,
      table.fingerprint,
    ),
  ],
);

export const deviceBindings = pgTable(
  "device_bindings",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    controllerInstanceId: varchar("controller_instance_id", {
      length: 128,
    }).notNull(),
    logicalSerial: varchar("logical_serial", { length: 128 }).notNull(),
    adbSerial: varchar("adb_serial", { length: 255 }).notNull(),
    bindingStatus: varchar("binding_status", { length: 16 })
      .notNull()
      .default("pending"),
    controllerSeenAt: timestamp("controller_seen_at", { withTimezone: true }),
    adbSeenAt: timestamp("adb_seen_at", { withTimezone: true }),
    /** SR-T27: the remote-ADB relay port; kept across sessions. */
    remoteAdbPort: integer("remote_adb_port"),
    lastReconciledAt: timestamp("last_reconciled_at", { withTimezone: true }),
    lastErrorCode: varchar("last_error_code", { length: 128 }),
    ...timestamps,
  },
  (table) => [
    uniqueIndex("device_bindings_controller_uidx").on(
      table.controllerInstanceId,
    ),
    uniqueIndex("device_bindings_adb_uidx").on(table.adbSerial),
    uniqueIndex("device_bindings_remote_adb_port_uidx")
      .on(table.remoteAdbPort)
      .where(sql`${table.remoteAdbPort} IS NOT NULL`),
  ],
);

/**
 * Product groups and bookings.
 *
 * These used to live in STF: the platform created a group over its REST API and
 * kept only a link row here. STF's group model never took part in access
 * control — acquiring a device sets device ownership directly and consults no
 * group — so the only thing the round trip bought was a second source of truth
 * that RethinkDB had to stay alive to serve.
 *
 * A booking is a group whose class is a scheduling class, so both are one table.
 */
export const platformGroups = pgTable(
  "platform_groups",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    name: varchar("name", { length: 50 }).notNull(),
    groupClass: varchar("group_class", { length: 32 }).notNull(),
    state: varchar("state", { length: 16 }).notNull().default("pending"),
    startAt: timestamp("start_at", { withTimezone: true }),
    stopAt: timestamp("stop_at", { withTimezone: true }),
    repetitions: integer("repetitions").notNull().default(0),
    displayTimeZone: varchar("display_time_zone", { length: 64 })
      .notNull()
      .default("UTC"),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    index("platform_groups_created_by_idx").on(table.createdByUserId),
    index("platform_groups_class_idx").on(table.groupClass),
  ],
);

export const platformGroupInstances = pgTable(
  "platform_group_instances",
  {
    groupId: uuid("group_id")
      .notNull()
      .references(() => platformGroups.id, { onDelete: "cascade" }),
    // The Controller instance id, not an STF serial: serials are reassigned
    // from a port pool when an instance is recreated, instance ids are not.
    controllerInstanceId: varchar("controller_instance_id", {
      length: 255,
    }).notNull(),
    ...timestamps,
  },
  (table) => [
    primaryKey({ columns: [table.groupId, table.controllerInstanceId] }),
    index("platform_group_instances_instance_idx").on(
      table.controllerInstanceId,
    ),
  ],
);

export const platformGroupMembers = pgTable(
  "platform_group_members",
  {
    groupId: uuid("group_id")
      .notNull()
      .references(() => platformGroups.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    ...timestamps,
  },
  (table) => [
    primaryKey({ columns: [table.groupId, table.userId] }),
    index("platform_group_members_user_idx").on(table.userId),
  ],
);

export const controlSessionRecords = pgTable(
  "control_session_records",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    webSessionId: uuid("web_session_id")
      .notNull()
      .references(() => webSessions.id, { onDelete: "restrict" }),
    deviceBindingId: uuid("device_binding_id")
      .notNull()
      .references(() => deviceBindings.id, { onDelete: "restrict" }),
    bridgeSessionRef: varchar("bridge_session_ref", { length: 255 }),
    mode: varchar("mode", { length: 16 }).notNull(),
    status: varchar("status", { length: 16 }).notNull(),
    reason: varchar("reason", { length: 255 }),
    startedAt: timestamp("started_at", { withTimezone: true }),
    lastHeartbeatAt: timestamp("last_heartbeat_at", { withTimezone: true }),
    releasedAt: timestamp("released_at", { withTimezone: true }),
    releaseActorId: uuid("release_actor_id").references(() => users.id, {
      onDelete: "set null",
    }),
    lastErrorCode: varchar("last_error_code", { length: 128 }),
    /** When this session's remote ADB endpoint was opened, and when it lapses. */
    adbOpenedAt: timestamp("adb_opened_at", { withTimezone: true }),
    adbExpiresAt: timestamp("adb_expires_at", { withTimezone: true }),
    /** Pinned open by the operator: no deadline, and no heartbeat release. */
    adbPermanent: boolean("adb_permanent").notNull().default(false),
    ...timestamps,
  },
  (table) => [
    uniqueIndex("control_session_active_device_uidx")
      .on(table.deviceBindingId)
      .where(
        sql`${table.status} IN ('requested','acquiring','active','reconnecting','releasing')`,
      ),
    index("control_session_user_status_idx").on(table.userId, table.status),
  ],
);

export const controlTickets = pgTable(
  "control_tickets",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    sessionRecordId: uuid("session_record_id")
      .notNull()
      .references(() => controlSessionRecords.id, { onDelete: "restrict" }),
    ticketHash: varchar("ticket_hash", { length: 64 }).notNull(),
    webSessionId: uuid("web_session_id")
      .notNull()
      .references(() => webSessions.id, { onDelete: "restrict" }),
    capabilities: jsonb("capabilities").notNull(),
    authzVersion: integer("authz_version").notNull(),
    correlationId: varchar("correlation_id", { length: 128 }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("control_tickets_hash_uidx").on(table.ticketHash),
    index("control_tickets_consume_idx")
      .on(table.ticketHash, table.expiresAt)
      .where(sql`${table.consumedAt} IS NULL AND ${table.revokedAt} IS NULL`),
  ],
);

export const platformOperations = pgTable(
  "platform_operations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    type: varchar("type", { length: 64 }).notNull(),
    actorId: uuid("actor_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    targetType: varchar("target_type", { length: 64 }).notNull(),
    targetId: varchar("target_id", { length: 255 }).notNull(),
    status: varchar("status", { length: 16 }).notNull().default("requested"),
    idempotencyKey: varchar("idempotency_key", { length: 128 }).notNull(),
    requestHash: varchar("request_hash", { length: 64 }).notNull(),
    currentStep: varchar("current_step", { length: 64 }).notNull(),
    attempt: integer("attempt").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    externalRefs: jsonb("external_refs")
      .notNull()
      .default(sql`'{}'::jsonb`),
    lastErrorCode: varchar("last_error_code", { length: 128 }),
    lastErrorDetailRedacted: text("last_error_detail_redacted"),
    correlationId: varchar("correlation_id", { length: 128 }).notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    uniqueIndex("platform_operations_actor_type_key_uidx").on(
      table.actorId,
      table.type,
      table.idempotencyKey,
    ),
    index("platform_operations_reconcile_idx").on(
      table.status,
      table.nextAttemptAt,
    ),
  ],
);

export const featureFlags = pgTable(
  "feature_flags",
  {
    key: varchar("key", { length: 128 }).primaryKey(),
    enabled: boolean("enabled").notNull().default(false),
    scope: varchar("scope", { length: 16 }).notNull().default("global"),
    scopeId: uuid("scope_id"),
    configJson: jsonb("config_json")
      .notNull()
      .default(sql`'{}'::jsonb`),
    updatedBy: uuid("updated_by").references(() => users.id, {
      onDelete: "set null",
    }),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("feature_flags_scope_idx").on(table.scope, table.scopeId)],
);

export const systemSettings = pgTable("system_settings", {
  key: varchar("key", { length: 128 }).primaryKey(),
  valueJson: jsonb("value_json").notNull(),
  updatedBy: uuid("updated_by").references(() => users.id, {
    onDelete: "set null",
  }),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const apiTokens = pgTable(
  "api_tokens",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    name: varchar("name", { length: 128 }).notNull(),
    tokenPrefix: varchar("token_prefix", { length: 16 }).notNull(),
    tokenHash: varchar("token_hash", { length: 64 }).notNull().unique(),
    scopes: jsonb("scopes")
      .notNull()
      .default(sql`'[]'::jsonb`),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("api_tokens_user_active_idx").on(table.userId, table.createdAt),
  ],
);

export const userPreferences = pgTable("user_preferences", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  valueJson: jsonb("value_json").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const deviceCapabilityObservations = pgTable(
  "device_capability_observations",
  {
    deviceBindingId: uuid("device_binding_id")
      .notNull()
      .references(() => deviceBindings.id, { onDelete: "restrict" }),
    capability: varchar("capability", { length: 64 }).notNull(),
    state: varchar("state", { length: 16 }).notNull(),
    source: varchar("source", { length: 32 }).notNull(),
    observedAt: timestamp("observed_at", { withTimezone: true }),
    staleAt: timestamp("stale_at", { withTimezone: true }),
    stableErrorCode: varchar("stable_error_code", { length: 128 }),
  },
  (table) => [
    primaryKey({ columns: [table.deviceBindingId, table.capability] }),
  ],
);

export const automationScripts = pgTable(
  "automation_scripts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    name: varchar("name", { length: 128 }).notNull(),
    description: text("description"),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    index("automation_scripts_owner_idx")
      .on(table.ownerUserId)
      .where(sql`${table.deletedAt} IS NULL`),
  ],
);

export const automationScriptVersions = pgTable(
  "automation_script_versions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    scriptId: uuid("script_id")
      .notNull()
      .references(() => automationScripts.id, { onDelete: "restrict" }),
    version: integer("version").notNull(),
    definitionJson: jsonb("definition_json").notNull(),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    ...timestamps,
  },
  (table) => [
    uniqueIndex("automation_script_versions_script_version_uidx").on(
      table.scriptId,
      table.version,
    ),
  ],
);

export const automationJobs = pgTable(
  "automation_jobs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    scriptVersionId: uuid("script_version_id").references(
      () => automationScriptVersions.id,
      { onDelete: "restrict" },
    ),
    actionJson: jsonb("action_json"),
    status: varchar("status", { length: 16 }).notNull().default("queued"),
    idempotencyKey: varchar("idempotency_key", { length: 128 }),
    actorUserId: uuid("actor_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    errorCode: varchar("error_code", { length: 64 }),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    uniqueIndex("automation_jobs_actor_idempotency_uidx")
      .on(table.actorUserId, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} IS NOT NULL`),
    index("automation_jobs_status_idx").on(table.status, table.createdAt),
  ],
);

export const automationTaskRuns = pgTable(
  "automation_task_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    jobId: uuid("job_id")
      .notNull()
      .references(() => automationJobs.id, { onDelete: "cascade" }),
    instanceId: varchar("instance_id", { length: 255 }).notNull(),
    attempt: integer("attempt").notNull().default(1),
    status: varchar("status", { length: 16 }).notNull().default("queued"),
    errorCode: varchar("error_code", { length: 64 }),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    uniqueIndex("automation_task_runs_job_instance_attempt_uidx").on(
      table.jobId,
      table.instanceId,
      table.attempt,
    ),
    index("automation_task_runs_job_idx").on(table.jobId, table.status),
  ],
);

export const automationStepRuns = pgTable(
  "automation_step_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    taskRunId: uuid("task_run_id")
      .notNull()
      .references(() => automationTaskRuns.id, { onDelete: "cascade" }),
    stepId: varchar("step_id", { length: 128 }).notNull(),
    sequence: integer("sequence").notNull(),
    status: varchar("status", { length: 16 }).notNull().default("queued"),
    errorMessage: text("error_message"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    uniqueIndex("automation_step_runs_task_sequence_uidx").on(
      table.taskRunId,
      table.sequence,
    ),
  ],
);

export const automationArtifacts = pgTable(
  "automation_artifacts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    jobId: uuid("job_id")
      .notNull()
      .references(() => automationJobs.id, { onDelete: "cascade" }),
    taskRunId: uuid("task_run_id").references(() => automationTaskRuns.id, {
      onDelete: "set null",
    }),
    kind: varchar("kind", { length: 32 }).notNull(),
    fileName: varchar("file_name", { length: 255 }).notNull(),
    contentType: varchar("content_type", { length: 128 }).notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    storageKey: varchar("storage_key", { length: 512 }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("automation_artifacts_job_idx").on(table.jobId)],
);

export const automationSchedules = pgTable(
  "automation_schedules",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    scriptId: uuid("script_id")
      .notNull()
      .references(() => automationScripts.id, { onDelete: "restrict" }),
    scriptVersionId: uuid("script_version_id").references(
      () => automationScriptVersions.id,
      { onDelete: "restrict" },
    ),
    cron: varchar("cron", { length: 128 }).notNull(),
    timeZone: varchar("time_zone", { length: 64 }).notNull().default("UTC"),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    status: varchar("status", { length: 16 }).notNull().default("active"),
    nextRunAt: timestamp("next_run_at", { withTimezone: true }),
    triggerType: varchar("trigger_type", { length: 32 })
      .notNull()
      .default("cron"),
    instanceIdsJson: jsonb("instance_ids_json")
      .notNull()
      .default(sql`'[]'::jsonb`),
    paramsJson: jsonb("params_json")
      .notNull()
      .default(sql`'{}'::jsonb`),
    ...timestamps,
  },
  (table) => [
    index("automation_schedules_next_run_idx").on(
      table.status,
      table.nextRunAt,
    ),
  ],
);

export const automationInstanceReadyRuns = pgTable(
  "automation_instance_ready_runs",
  {
    instanceId: varchar("instance_id", { length: 128 }).notNull(),
    scheduleId: uuid("schedule_id")
      .notNull()
      .references(() => automationSchedules.id, { onDelete: "cascade" }),
    jobId: uuid("job_id")
      .notNull()
      .references(() => automationJobs.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.instanceId, table.scheduleId] }),
    index("automation_instance_ready_runs_job_idx").on(table.jobId),
  ],
);

export const automationInstancesSeen = pgTable("automation_instances_seen", {
  instanceId: varchar("instance_id", { length: 128 }).primaryKey(),
  firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull(),
});

export const automationWebhooks = pgTable("automation_webhooks", {
  id: uuid("id").defaultRandom().primaryKey(),
  ownerUserId: uuid("owner_user_id")
    .notNull()
    .references(() => users.id, { onDelete: "restrict" }),
  url: varchar("url", { length: 2048 }).notNull(),
  secretHash: varchar("secret_hash", { length: 64 }).notNull(),
  secretCiphertext: text("secret_ciphertext").notNull().default(""),
  eventsJson: jsonb("events_json")
    .notNull()
    .default(sql`'[]'::jsonb`),
  ...timestamps,
});

export const automationWebhookDeliveries = pgTable(
  "automation_webhook_deliveries",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    webhookId: uuid("webhook_id")
      .notNull()
      .references(() => automationWebhooks.id, { onDelete: "cascade" }),
    jobId: uuid("job_id")
      .notNull()
      .references(() => automationJobs.id, { onDelete: "restrict" }),
    event: varchar("event", { length: 32 }).notNull(),
    idempotencyKey: varchar("idempotency_key", { length: 256 }).notNull(),
    payloadJson: jsonb("payload_json")
      .notNull()
      .default(sql`'{}'::jsonb`),
    status: varchar("status", { length: 32 }).notNull().default("pending"),
    attempt: integer("attempt").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastError: text("last_error"),
    ...timestamps,
  },
  (table) => [
    uniqueIndex("automation_webhook_deliveries_idempotency_uidx").on(
      table.idempotencyKey,
    ),
    index("automation_webhook_deliveries_due_idx").on(
      table.status,
      table.nextAttemptAt,
    ),
  ],
);

export const agentModelConfigs = pgTable("agent_model_configs", {
  id: uuid("id").defaultRandom().primaryKey(),
  ownerUserId: uuid("owner_user_id")
    .notNull()
    .references(() => users.id, { onDelete: "restrict" }),
  name: varchar("name", { length: 128 }).notNull(),
  provider: varchar("provider", { length: 32 }).notNull(),
  modelId: varchar("model_id", { length: 128 }).notNull(),
  endpoint: varchar("endpoint", { length: 2048 }),
  apiKeyCiphertext: text("api_key_ciphertext").notNull(),
  ...timestamps,
});

export const agentRuns = pgTable(
  "agent_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    jobId: uuid("job_id").references(() => automationJobs.id, {
      onDelete: "set null",
    }),
    modelConfigId: uuid("model_config_id").references(
      () => agentModelConfigs.id,
      { onDelete: "restrict" },
    ),
    actorUserId: uuid("actor_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    goal: text("goal").notNull(),
    status: varchar("status", { length: 32 }).notNull().default("queued"),
    allowDestructive: boolean("allow_destructive").notNull().default(false),
    maxSteps: integer("max_steps"),
    instanceId: varchar("instance_id", { length: 128 }).notNull().default(""),
    maxDurationMs: integer("max_duration_ms"),
    tokenBudget: integer("token_budget"),
    tokenUsed: integer("token_used").notNull().default(0),
    vision: boolean("vision").notNull().default(false),
    cancelRequested: boolean("cancel_requested").notNull().default(false),
    takeoverRequested: boolean("takeover_requested").notNull().default(false),
    watchersJson: jsonb("watchers_json")
      .$type<unknown[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    materializedScriptId: uuid("materialized_script_id").references(
      () => automationScripts.id,
      { onDelete: "set null" },
    ),
    controlSessionId: uuid("control_session_id").references(
      () => controlSessionRecords.id,
      { onDelete: "set null" },
    ),
    parentTaskRunId: uuid("parent_task_run_id").references(
      () => automationTaskRuns.id,
      { onDelete: "set null" },
    ),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    index("agent_runs_actor_idx").on(table.actorUserId, table.createdAt),
  ],
);

export const agentSteps = pgTable(
  "agent_steps",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    runId: uuid("run_id")
      .notNull()
      .references(() => agentRuns.id, { onDelete: "cascade" }),
    sequence: integer("sequence").notNull(),
    toolName: varchar("tool_name", { length: 128 }),
    inputJson: jsonb("input_json"),
    outputJson: jsonb("output_json"),
    status: varchar("status", { length: 16 }).notNull().default("queued"),
    errorMessage: text("error_message"),
    thinkingSummary: text("thinking_summary"),
    resultSummary: text("result_summary"),
    screenshotRef: varchar("screenshot_ref", { length: 2048 }),
    ...timestamps,
  },
  (table) => [
    uniqueIndex("agent_steps_run_sequence_uidx").on(
      table.runId,
      table.sequence,
    ),
  ],
);
