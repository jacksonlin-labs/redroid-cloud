import type { Sql, TransactionSql } from "postgres";

export interface Phase3User {
  id: string;
  username: string;
  status: string;
}

export interface DeviceBindingRecord {
  id: string;
  controllerInstanceId: string;
  logicalSerial: string;
  adbSerial: string;
  status: string;
  /** SR-T27: the remote-ADB relay port, kept across sessions. */
  remoteAdbPort?: number | null;
}

export interface GroupRecord {
  id: string;
  name: string;
  groupClass: string;
  state: string;
  startAt: Date | null;
  stopAt: Date | null;
  repetitions: number;
  displayTimeZone: string;
  createdByUserId: string;
  instanceIds: string[];
  memberUserIds: string[];
  updatedAt: Date;
}

export interface ControlSessionRecord {
  id: string;
  userId: string;
  webSessionId: string;
  instanceId: string;
  bindingId: string;
  adbSerial: string;
  bridgeRef: string | null;
  status: string;
  startedAt: Date | null;
  lastHeartbeatAt: Date | null;
  releasedAt: Date | null;
  reason: string | null;
  adbOpenedAt: Date | null;
  adbExpiresAt: Date | null;
  adbPermanent: boolean;
}

export interface ConsumedControlTicket {
  controlSessionId: string;
  webSessionId: string;
  userId: string;
  authzVersion: number;
  instanceId: string;
  serial: string;
  capabilities: string[];
  expiresAt: Date;
  correlationId: string;
}

export class ControlTicketConsumeError extends Error {
  constructor(
    readonly code:
      | "CONTROL_TICKET_INVALID"
      | "CONTROL_TICKET_EXPIRED"
      | "CONTROL_TICKET_REPLAYED"
      | "CONTROL_SESSION_NOT_ACTIVE"
      | "PERMISSION_REVOKED",
  ) {
    super(code);
    this.name = "ControlTicketConsumeError";
  }
}

export interface MutationEvidence {
  actorId: string;
  actorLabel: string;
  requestId: string;
  correlationId: string;
  ipHash: string | null;
  userAgentSummary: string | null;
  source?: "web" | "api" | "worker" | "reconciler";
}

const binding = (row: Record<string, unknown>): DeviceBindingRecord => ({
  id: String(row.id),
  controllerInstanceId: String(row.controller_instance_id),
  logicalSerial: String(row.logical_serial),
  adbSerial: String(row.adb_serial),
  status: String(row.binding_status),
  remoteAdbPort:
    row.remote_adb_port === null || row.remote_adb_port === undefined
      ? null
      : Number(row.remote_adb_port),
});

/**
 * A group id arriving from a URL is untrusted text. Postgres raises 22P02 on a
 * malformed uuid, which would surface as a 500 rather than the 404 a bad id
 * deserves, so the lookup short-circuits instead.
 */
const isUuid = (value: string): boolean =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

const asStringArray = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];

const group = (row: Record<string, unknown>): GroupRecord => ({
  id: String(row.id),
  name: String(row.name),
  groupClass: String(row.group_class),
  state: String(row.state),
  startAt: row.start_at ? new Date(String(row.start_at)) : null,
  stopAt: row.stop_at ? new Date(String(row.stop_at)) : null,
  repetitions: Number(row.repetitions ?? 0),
  displayTimeZone: String(row.display_time_zone ?? "UTC"),
  createdByUserId: String(row.created_by_user_id),
  instanceIds: asStringArray(row.instance_ids),
  memberUserIds: asStringArray(row.member_user_ids),
  updatedAt: new Date(String(row.updated_at)),
});

const dateValue = (value: unknown): Date => {
  const parsed = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(parsed.getTime())) throw new Error("Invalid database date");
  return parsed;
};

const nullableDateValue = (value: unknown): Date | null =>
  value === null || value === undefined ? null : dateValue(value);

export class Phase3Repository {
  constructor(private readonly sql: Sql) {}

  async withGroupMutationLock<T>(
    groupId: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    let result!: T;
    await this.sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${groupId}, 0))`;
      result = await operation();
    });
    return result;
  }

  async featureEnabled(key: string): Promise<boolean> {
    const [row] = await this.sql<Array<{ enabled: boolean }>>`
      SELECT enabled FROM feature_flags WHERE key = ${key} AND scope = 'global'
    `;
    return row?.enabled === true;
  }

  async getUser(userId: string): Promise<Phase3User | null> {
    const [row] = await this.sql<Array<Phase3User & { username: string }>>`
      SELECT id, username, status FROM users WHERE id = ${userId}
    `;
    return row ?? null;
  }

  async addAdbPublicKey(input: {
    userId: string;
    title: string;
    fingerprint: string;
    publicKey: string;
  }): Promise<{
    id: string;
    title: string;
    fingerprint: string;
    syncStatus: string;
    lastErrorCode: string | null;
    createdAt: Date;
  }> {
    const [row] = await this.sql<Array<Record<string, unknown>>>`
      INSERT INTO adb_public_keys (user_id, title, fingerprint, public_key, sync_status)
      VALUES (${input.userId}, ${input.title}, ${input.fingerprint}, ${input.publicKey}, 'synced')
      ON CONFLICT (user_id, fingerprint) DO UPDATE SET
        title = EXCLUDED.title, public_key = EXCLUDED.public_key,
        sync_status = 'synced', deleted_at = NULL, last_error_code = NULL, updated_at = now()
      RETURNING *
    `;
    if (!row) throw new Error("ADB key upsert returned no row");
    return {
      id: String(row.id),
      title: String(row.title),
      fingerprint: String(row.fingerprint),
      syncStatus: String(row.sync_status),
      lastErrorCode: row.last_error_code ? String(row.last_error_code) : null,
      createdAt: dateValue(row.created_at),
    };
  }

  async getAdbPublicKey(userId: string, keyId: string) {
    const [row] = await this.sql<Array<Record<string, unknown>>>`
      SELECT id, fingerprint, public_key FROM adb_public_keys
      WHERE id = ${keyId} AND user_id = ${userId} AND deleted_at IS NULL
    `;
    return row
      ? {
          id: String(row.id),
          fingerprint: String(row.fingerprint),
          publicKey: String(row.public_key),
        }
      : null;
  }

  async deleteAdbPublicKey(keyId: string): Promise<void> {
    await this.sql`
      UPDATE adb_public_keys SET deleted_at = now(), updated_at = now()
      WHERE id = ${keyId}
    `;
  }

  /** Stored key texts (`<base64> <comment>`), for the remote-ADB relay. */
  async listAdbPublicKeyTexts(userId: string): Promise<string[]> {
    const rows = await this.sql<Array<{ public_key: string }>>`
      SELECT public_key FROM adb_public_keys
      WHERE user_id = ${userId} AND deleted_at IS NULL
      ORDER BY created_at
    `;
    return rows.map((row) => String(row.public_key));
  }

  async listAdbPublicKeys(userId: string) {
    const rows = await this.sql<Array<Record<string, unknown>>>`
      SELECT id, title, fingerprint, sync_status, last_error_code, created_at
      FROM adb_public_keys WHERE user_id = ${userId} AND deleted_at IS NULL
      ORDER BY created_at DESC
    `;
    return rows.map((row) => ({
      id: String(row.id),
      title: String(row.title),
      fingerprint: String(row.fingerprint),
      syncStatus: String(row.sync_status),
      lastErrorCode: row.last_error_code ? String(row.last_error_code) : null,
      createdAt: dateValue(row.created_at),
    }));
  }

  async upsertBinding(input: {
    controllerInstanceId: string;
    logicalSerial: string;
    adbSerial: string;
    controllerSeenAt: Date;
    adbSeenAt: Date | null;
    status: "active" | "pending" | "detached" | "conflict";
  }): Promise<DeviceBindingRecord> {
    return this.sql.begin(async (tx) => {
      const [previous] = await tx<Array<Record<string, unknown>>>`
        SELECT id, controller_instance_id
        FROM device_bindings
        WHERE adb_serial = ${input.adbSerial}
          AND controller_instance_id <> ${input.controllerInstanceId}
        FOR UPDATE
      `;
      if (previous) {
        const [activeSession] = await tx<Array<{ id: string }>>`
          SELECT id FROM control_session_records
          WHERE device_binding_id = ${String(previous.id)}
            AND status IN ('requested','acquiring','active','reconnecting','releasing','orphaned')
          LIMIT 1
        `;
        if (activeSession) throw new Error("CONTROL_SESSION_ACTIVE");
        const tombstone = `retired:${String(previous.id)}`;
        await tx`
          UPDATE device_bindings SET
            adb_serial = ${tombstone},
            binding_status = 'detached', last_error_code = 'SERIAL_REASSIGNED',
            remote_adb_port = NULL,
            last_reconciled_at = now(), updated_at = now()
          WHERE id = ${String(previous.id)}
        `;
      }
      const [row] = await tx<Array<Record<string, unknown>>>`
        INSERT INTO device_bindings
          (controller_instance_id, logical_serial, adb_serial,
           binding_status, controller_seen_at, adb_seen_at, last_reconciled_at)
        VALUES
          (${input.controllerInstanceId}, ${input.logicalSerial}, ${input.adbSerial},
           ${input.status}, ${input.controllerSeenAt.toISOString()},
           ${input.adbSeenAt?.toISOString() ?? null}, now())
        ON CONFLICT (controller_instance_id) DO UPDATE SET
          logical_serial = EXCLUDED.logical_serial,
          adb_serial = EXCLUDED.adb_serial,
          binding_status = EXCLUDED.binding_status,
          -- A detached binding gives its relay port back (03 §8.1).
          remote_adb_port = CASE WHEN EXCLUDED.binding_status = 'detached'
            THEN NULL ELSE device_bindings.remote_adb_port END,
          controller_seen_at = EXCLUDED.controller_seen_at,
          adb_seen_at = EXCLUDED.adb_seen_at,
          last_reconciled_at = now(), updated_at = now()
        RETURNING *
      `;
      if (!row) throw new Error("binding upsert returned no row");
      return binding(row);
    });
  }

  /**
   * 03 §8.1: the binding's relay port, allocated from `range` on first use
   * and kept afterwards. A port outside the current range (the range was
   * changed) is given up first. Null when every port in the range is taken.
   */
  async allocateRemoteAdbPort(
    bindingId: string,
    range: { min: number; max: number },
  ): Promise<number | null> {
    const read = async () => {
      const [row] = await this.sql<Array<{ remote_adb_port: number | null }>>`
        SELECT remote_adb_port FROM device_bindings WHERE id = ${bindingId}
      `;
      return row?.remote_adb_port ?? null;
    };
    const current = await read();
    if (current !== null && current >= range.min && current <= range.max)
      return current;
    if (current !== null)
      await this.sql`
        UPDATE device_bindings SET remote_adb_port = NULL, updated_at = now()
        WHERE id = ${bindingId} AND remote_adb_port = ${current}
      `;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const [row] = await this.sql<Array<{ remote_adb_port: number }>>`
          UPDATE device_bindings SET remote_adb_port = (
            SELECT p FROM generate_series(${range.min}::int, ${range.max}::int) AS p
            WHERE NOT EXISTS (SELECT 1 FROM device_bindings d WHERE d.remote_adb_port = p)
            ORDER BY p LIMIT 1), updated_at = now()
          WHERE id = ${bindingId} AND remote_adb_port IS NULL
          RETURNING remote_adb_port
        `;
        // No row: another request allocated it first; the read below sees it.
        if (row) return row.remote_adb_port ?? null;
        return await read();
      } catch (error) {
        // Two bindings took the same free port; the loser tries once more.
        if ((error as { code?: string }).code !== "23505" || attempt === 1)
          throw error;
      }
    }
    return null;
  }

  async getBindingForInstance(
    instanceId: string,
  ): Promise<DeviceBindingRecord | null> {
    const [row] = await this.sql<Array<Record<string, unknown>>>`
      SELECT * FROM device_bindings WHERE controller_instance_id = ${instanceId}
    `;
    return row ? binding(row) : null;
  }

  async mapInstanceIds(
    instanceIds: readonly string[],
  ): Promise<Map<string, DeviceBindingRecord>> {
    if (instanceIds.length === 0) return new Map();
    const rows = await this.sql<Array<Record<string, unknown>>>`
      SELECT * FROM device_bindings WHERE controller_instance_id = ANY(${instanceIds})
    `;
    return new Map(
      rows.map((row) => [String(row.controller_instance_id), binding(row)]),
    );
  }

  async mapSerials(
    serials: readonly string[],
  ): Promise<Map<string, DeviceBindingRecord>> {
    if (serials.length === 0) return new Map();
    const rows = await this.sql<Array<Record<string, unknown>>>`
      SELECT * FROM device_bindings WHERE adb_serial = ANY(${serials})
    `;
    return new Map(rows.map((row) => [String(row.adb_serial), binding(row)]));
  }

  /**
   * The active platform users among `userIds`. It read shadow identities
   * until SR-T37; nobody gets one under the platform lease, so a user created
   * after SR-T28 could not be named a group member.
   */
  async mapUsers(userIds: readonly string[]): Promise<Map<string, Phase3User>> {
    if (userIds.length === 0) return new Map();
    const rows = await this.sql<Array<Phase3User>>`
      SELECT id, username, status FROM users
      WHERE id = ANY(${userIds}) AND status = 'active'
    `;
    return new Map(rows.map((row) => [String(row.id), row]));
  }

  async listGroups(): Promise<GroupRecord[]> {
    const rows = await this.sql<Array<Record<string, unknown>>>`
      SELECT g.*,
        COALESCE(
          (SELECT array_agg(i.controller_instance_id ORDER BY i.controller_instance_id)
           FROM platform_group_instances i WHERE i.group_id = g.id), '{}'
        ) AS instance_ids,
        COALESCE(
          (SELECT array_agg(m.user_id::text ORDER BY m.user_id)
           FROM platform_group_members m WHERE m.group_id = g.id), '{}'
        ) AS member_user_ids
      FROM platform_groups g
      WHERE g.deleted_at IS NULL
      ORDER BY g.created_at
    `;
    return rows.map(group);
  }

  async getGroup(groupId: string): Promise<GroupRecord | null> {
    if (!isUuid(groupId)) return null;
    const rows = await this.sql<Array<Record<string, unknown>>>`
      SELECT g.*,
        COALESCE(
          (SELECT array_agg(i.controller_instance_id ORDER BY i.controller_instance_id)
           FROM platform_group_instances i WHERE i.group_id = g.id), '{}'
        ) AS instance_ids,
        COALESCE(
          (SELECT array_agg(m.user_id::text ORDER BY m.user_id)
           FROM platform_group_members m WHERE m.group_id = g.id), '{}'
        ) AS member_user_ids
      FROM platform_groups g
      WHERE g.deleted_at IS NULL AND g.id = ${groupId}
    `;
    return rows[0] ? group(rows[0]) : null;
  }

  /**
   * Create the group, its instances and its members in one transaction — a
   * half-created group was the failure the STF path needed a compensating
   * delete to clean up.
   */
  async createGroup(input: {
    name: string;
    groupClass: string;
    state: string;
    startAt: string | null;
    stopAt: string | null;
    repetitions: number;
    displayTimeZone: string;
    createdByUserId: string;
    instanceIds: readonly string[];
    memberUserIds: readonly string[];
  }): Promise<GroupRecord> {
    let created!: GroupRecord;
    await this.sql.begin(async (tx) => {
      const [row] = await tx<Array<{ id: string }>>`
        INSERT INTO platform_groups
          (name, group_class, state, start_at, stop_at, repetitions,
           display_time_zone, created_by_user_id)
        VALUES (${input.name}, ${input.groupClass}, ${input.state},
          ${input.startAt}, ${input.stopAt}, ${input.repetitions},
          ${input.displayTimeZone}, ${input.createdByUserId})
        RETURNING id
      `;
      if (!row) throw new Error("group insert returned no row");
      await this.replaceMembership(
        tx,
        row.id,
        input.instanceIds,
        input.memberUserIds,
      );
      created = (await this.getGroupIn(tx, row.id))!;
    });
    return created;
  }

  async updateGroup(
    groupId: string,
    input: {
      name: string;
      groupClass: string;
      state: string;
      startAt: string | null;
      stopAt: string | null;
      repetitions: number;
      displayTimeZone: string;
      instanceIds: readonly string[];
      memberUserIds: readonly string[];
    },
  ): Promise<GroupRecord> {
    let updated!: GroupRecord;
    await this.sql.begin(async (tx) => {
      const [row] = await tx<Array<{ id: string }>>`
        UPDATE platform_groups SET
          name = ${input.name}, group_class = ${input.groupClass},
          state = ${input.state}, start_at = ${input.startAt},
          stop_at = ${input.stopAt}, repetitions = ${input.repetitions},
          display_time_zone = ${input.displayTimeZone}, updated_at = now()
        WHERE id = ${groupId} AND deleted_at IS NULL
        RETURNING id
      `;
      if (!row) throw new Error("group update matched no row");
      await this.replaceMembership(
        tx,
        groupId,
        input.instanceIds,
        input.memberUserIds,
      );
      updated = (await this.getGroupIn(tx, groupId))!;
    });
    return updated;
  }

  async deleteGroup(groupId: string): Promise<boolean> {
    const rows = await this.sql<Array<{ id: string }>>`
      UPDATE platform_groups SET deleted_at = now(), updated_at = now()
      WHERE id = ${groupId} AND deleted_at IS NULL
      RETURNING id
    `;
    return rows.length > 0;
  }

  private async replaceMembership(
    tx: TransactionSql,
    groupId: string,
    instanceIds: readonly string[],
    memberUserIds: readonly string[],
  ) {
    await tx`DELETE FROM platform_group_instances WHERE group_id = ${groupId}`;
    for (const instanceId of new Set(instanceIds))
      await tx`
        INSERT INTO platform_group_instances (group_id, controller_instance_id)
        VALUES (${groupId}, ${instanceId})
        ON CONFLICT DO NOTHING
      `;
    await tx`DELETE FROM platform_group_members WHERE group_id = ${groupId}`;
    for (const userId of new Set(memberUserIds))
      await tx`
        INSERT INTO platform_group_members (group_id, user_id)
        VALUES (${groupId}, ${userId})
        ON CONFLICT DO NOTHING
      `;
  }

  private async getGroupIn(
    tx: TransactionSql,
    groupId: string,
  ): Promise<GroupRecord | null> {
    const rows = await tx<Array<Record<string, unknown>>>`
      SELECT g.*,
        COALESCE(
          (SELECT array_agg(i.controller_instance_id ORDER BY i.controller_instance_id)
           FROM platform_group_instances i WHERE i.group_id = g.id), '{}'
        ) AS instance_ids,
        COALESCE(
          (SELECT array_agg(m.user_id::text ORDER BY m.user_id)
           FROM platform_group_members m WHERE m.group_id = g.id), '{}'
        ) AS member_user_ids
      FROM platform_groups g
      WHERE g.id = ${groupId}
    `;
    return rows[0] ? group(rows[0]) : null;
  }

  async beginOperation(input: {
    type: string;
    actorId: string;
    targetType: string;
    targetId: string;
    idempotencyKey: string;
    requestHash: string;
    correlationId: string;
  }): Promise<{
    state: "new" | "pending" | "conflict" | "succeeded";
    response?: unknown;
  }> {
    return this.sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtext(${`${input.actorId}:${input.type}:${input.idempotencyKey}`}))`;
      const [existing] = await tx<Array<Record<string, unknown>>>`
        SELECT request_hash, status, external_refs FROM platform_operations
        WHERE actor_id = ${input.actorId} AND type = ${input.type}
          AND idempotency_key = ${input.idempotencyKey}
      `;
      if (existing) {
        if (existing.request_hash !== input.requestHash)
          return { state: "conflict" as const };
        if (existing.status === "succeeded")
          return {
            state: "succeeded" as const,
            response: existing.external_refs,
          };
        return { state: "pending" as const };
      }
      await tx`
        INSERT INTO platform_operations
          (type, actor_id, target_type, target_id, idempotency_key, request_hash,
           current_step, correlation_id)
        VALUES (${input.type}, ${input.actorId}, ${input.targetType}, ${input.targetId},
          ${input.idempotencyKey}, ${input.requestHash}, 'reserved', ${input.correlationId})
      `;
      return { state: "new" as const };
    });
  }

  async finishOperation(
    input: { type: string; actorId: string; idempotencyKey: string },
    result: "succeeded" | "failed",
    response: unknown,
    errorCode: string | null,
  ): Promise<void> {
    await this.sql`
      UPDATE platform_operations SET status = ${result}, current_step = 'finished',
        external_refs = ${JSON.stringify(response ?? null)}::jsonb, last_error_code = ${errorCode},
        finished_at = now(), updated_at = now()
      WHERE actor_id = ${input.actorId} AND type = ${input.type}
        AND idempotency_key = ${input.idempotencyKey}
    `;
  }

  async audit(
    evidence: MutationEvidence,
    input: {
      eventId?: string;
      action: string;
      targetType: string;
      targetId: string;
      result: string;
      metadata?: Record<string, unknown>;
    },
  ): Promise<void> {
    await this.sql.begin(async (tx) => {
      const insert = input.eventId
        ? tx<Array<{ id: string }>>`
        INSERT INTO platform_audit_events
          (id, actor_type, actor_id, actor_label, source, action, target_type, target_id,
           result, request_id, correlation_id, metadata_json, ip_hash, user_agent_summary)
        VALUES (${input.eventId}, 'user', ${evidence.actorId}, ${evidence.actorLabel}, ${evidence.source ?? "api"}, ${input.action},
          ${input.targetType}, ${input.targetId}, ${input.result}, ${evidence.requestId},
          ${evidence.correlationId}, ${JSON.stringify(input.metadata ?? {})}::jsonb,
          ${evidence.ipHash}, ${evidence.userAgentSummary})
        ON CONFLICT (id) DO NOTHING
        RETURNING id
      `
        : tx<Array<{ id: string }>>`
        INSERT INTO platform_audit_events
          (actor_type, actor_id, actor_label, source, action, target_type, target_id,
           result, request_id, correlation_id, metadata_json, ip_hash, user_agent_summary)
        VALUES ('user', ${evidence.actorId}, ${evidence.actorLabel}, ${evidence.source ?? "api"}, ${input.action},
          ${input.targetType}, ${input.targetId}, ${input.result}, ${evidence.requestId},
          ${evidence.correlationId}, ${JSON.stringify(input.metadata ?? {})}::jsonb,
          ${evidence.ipHash}, ${evidence.userAgentSummary})
        RETURNING id
      `;
      const [event] = await insert;
      if (!event && input.eventId) return;
      if (!event) throw new Error("Phase 3 audit insert returned no row");
      await tx`
        INSERT INTO audit_outbox
          (event_type, aggregate_type, aggregate_id, payload_json)
        VALUES ('platform.audit.created', 'platform_audit_event', ${event.id},
          ${JSON.stringify({ auditEventId: event.id, correlationId: evidence.correlationId })}::jsonb)
      `;
    });
  }

  async reserveControl(input: {
    userId: string;
    webSessionId: string;
    binding: DeviceBindingRecord;
  }): Promise<ControlSessionRecord> {
    try {
      const [row] = await this.sql<Array<Record<string, unknown>>>`
        INSERT INTO control_session_records
          (user_id, web_session_id, device_binding_id, mode, status)
        VALUES (${input.userId}, ${input.webSessionId}, ${input.binding.id}, 'control', 'requested')
        RETURNING id
      `;
      if (!row) throw new Error("control reservation returned no row");
      const session = await this.getControlSession(String(row.id));
      if (!session) throw new Error("control reservation cannot be read");
      return session;
    } catch (error) {
      if (
        error &&
        typeof error === "object" &&
        (error as { code?: string }).code === "23505"
      )
        throw new Error("CONTROL_SESSION_ACTIVE");
      throw error;
    }
  }

  async markControlActive(
    sessionId: string,
    bridgeRef: string,
  ): Promise<ControlSessionRecord> {
    await this.sql`
      UPDATE control_session_records SET status = 'active', bridge_session_ref = ${bridgeRef},
        started_at = now(), last_heartbeat_at = now(), updated_at = now()
      WHERE id = ${sessionId} AND status IN ('requested','acquiring')
    `;
    const session = await this.getControlSession(sessionId);
    if (!session) throw new Error("control session disappeared");
    return session;
  }

  async markControlFailed(sessionId: string, errorCode: string): Promise<void> {
    await this.sql`
      UPDATE control_session_records SET status = 'failed', last_error_code = ${errorCode},
        reason = 'acquire_failed', released_at = now(), updated_at = now()
      WHERE id = ${sessionId}
    `;
  }

  async getControlSession(
    sessionId: string,
  ): Promise<ControlSessionRecord | null> {
    const [row] = await this.sql<Array<Record<string, unknown>>>`
      SELECT c.id, c.user_id, c.web_session_id, c.status, c.bridge_session_ref,
        c.started_at, c.last_heartbeat_at, c.released_at, c.reason,
        c.adb_opened_at, c.adb_expires_at, c.adb_permanent,
        b.id AS binding_id, b.controller_instance_id, b.adb_serial
      FROM control_session_records c
      JOIN device_bindings b ON b.id = c.device_binding_id
      WHERE c.id = ${sessionId}
    `;
    if (!row) return null;
    return {
      id: String(row.id),
      userId: String(row.user_id),
      webSessionId: String(row.web_session_id),
      instanceId: String(row.controller_instance_id),
      bindingId: String(row.binding_id),
      adbSerial: String(row.adb_serial),
      bridgeRef: row.bridge_session_ref ? String(row.bridge_session_ref) : null,
      status: String(row.status),
      startedAt: nullableDateValue(row.started_at),
      lastHeartbeatAt: nullableDateValue(row.last_heartbeat_at),
      releasedAt: nullableDateValue(row.released_at),
      reason: row.reason ? String(row.reason) : null,
      adbOpenedAt: nullableDateValue(row.adb_opened_at),
      adbExpiresAt: nullableDateValue(row.adb_expires_at),
      adbPermanent: row.adb_permanent === true,
    };
  }

  /**
   * Timestamps are ISO strings, not `Date`s, and the signature says so on
   * purpose: this client runs with `prepare: false`, where postgres.js binds
   * every parameter as text and has no serializer for `Date` — one reaches
   * `Bytes.str()` and throws `ERR_INVALID_ARG_TYPE` at bind time, which
   * surfaces as an opaque 500. Every other timestamp in this file is passed
   * the same way; taking strings here makes that a type error rather than a
   * runtime one.
   */
  async setAdbEndpointWindow(
    sessionId: string,
    window: { openedAt: string; expiresAt: string } | null,
  ) {
    await this.sql`
      UPDATE control_session_records
      SET adb_opened_at = ${window?.openedAt ?? null},
          adb_expires_at = ${window?.expiresAt ?? null},
          -- A revoke clears the pin with the window; reopening keeps it.
          adb_permanent = adb_permanent AND ${window !== null},
          updated_at = now()
      WHERE id = ${sessionId}
    `;
  }

  /**
   * Pins the endpoint open, or unpins it with a fresh deadline. The deadline
   * is kept while pinned so the row still says when the window was opened,
   * but nothing reads it until the pin comes off.
   */
  async setAdbPermanent(
    sessionId: string,
    permanent: boolean,
    expiresAt: string,
  ) {
    await this.sql`
      UPDATE control_session_records
      SET adb_permanent = ${permanent},
          adb_expires_at = ${expiresAt},
          updated_at = now()
      WHERE id = ${sessionId}
    `;
  }

  async listControlSessions(userId?: string): Promise<ControlSessionRecord[]> {
    const rows = userId
      ? await this.sql<
          Array<{ id: string }>
        >`SELECT id FROM control_session_records WHERE user_id = ${userId} ORDER BY created_at DESC`
      : await this.sql<
          Array<{ id: string }>
        >`SELECT id FROM control_session_records ORDER BY created_at DESC`;
    const sessions = await Promise.all(
      rows.map((row) => this.getControlSession(row.id)),
    );
    return sessions.filter(
      (value): value is ControlSessionRecord => value !== null,
    );
  }

  async activeControlForInstance(
    instanceId: string,
  ): Promise<ControlSessionRecord | null> {
    const [row] = await this.sql<Array<{ id: string }>>`
      SELECT c.id FROM control_session_records c
      JOIN device_bindings b ON b.id = c.device_binding_id
      WHERE b.controller_instance_id = ${instanceId}
        AND c.status IN ('requested','acquiring','active','reconnecting','releasing')
      LIMIT 1
    `;
    return row ? this.getControlSession(row.id) : null;
  }

  async markControlReleasing(sessionId: string): Promise<void> {
    await this.sql`
      UPDATE control_session_records SET status = 'releasing', updated_at = now()
      WHERE id = ${sessionId} AND status IN ('requested','acquiring','active','reconnecting','orphaned')
    `;
  }

  async markControlReleased(
    sessionId: string,
    actorId: string,
    reason: string,
  ): Promise<void> {
    await this.sql.begin(async (tx) => {
      await tx`
        UPDATE control_session_records SET status = 'released', release_actor_id = ${actorId},
          reason = ${reason}, released_at = now(), updated_at = now()
        WHERE id = ${sessionId}
      `;
      await tx`
        UPDATE control_tickets SET revoked_at = COALESCE(revoked_at, now())
        WHERE session_record_id = ${sessionId}
      `;
    });
  }

  async heartbeat(
    sessionId: string,
    userId: string,
    webSessionId: string,
  ): Promise<void> {
    const rows = await this.sql`
      UPDATE control_session_records SET last_heartbeat_at = now(), updated_at = now()
      WHERE id = ${sessionId} AND user_id = ${userId}
        AND web_session_id = ${webSessionId} AND status = 'active'
      RETURNING id
    `;
    if (rows.length !== 1) throw new Error("CONTROL_SESSION_NOT_ACTIVE");
  }

  async createTicket(input: {
    sessionId: string;
    webSessionId: string;
    ticketHash: string;
    capabilities: readonly string[];
    authzVersion: number;
    correlationId: string;
    expiresAt: Date;
  }): Promise<void> {
    await this.sql`
      INSERT INTO control_tickets
        (session_record_id, ticket_hash, web_session_id, capabilities, authz_version,
         correlation_id, expires_at)
      VALUES (${input.sessionId}, ${input.ticketHash}, ${input.webSessionId},
        ${JSON.stringify(input.capabilities)}::jsonb, ${input.authzVersion},
        ${input.correlationId}, ${input.expiresAt.toISOString()})
    `;
  }

  async consumeTicket(
    ticketHash: string,
    sessionId: string,
    webSessionTokenHash: string,
  ): Promise<ConsumedControlTicket> {
    return this.sql.begin(async (tx) => {
      const [row] = await tx<Array<Record<string, unknown>>>`
        SELECT t.id, t.web_session_id, t.capabilities, t.authz_version,
          t.expires_at, t.consumed_at, t.revoked_at, t.correlation_id,
          c.id AS control_session_id, c.user_id, c.status,
          b.controller_instance_id, b.adb_serial,
          w.revoked_at AS web_revoked_at, w.idle_expires_at, w.absolute_expires_at,
          w.authz_version AS web_authz_version, u.authz_version AS user_authz_version,
          u.status AS user_status
        FROM control_tickets t
        JOIN control_session_records c ON c.id = t.session_record_id
        JOIN device_bindings b ON b.id = c.device_binding_id
        JOIN web_sessions w ON w.id = t.web_session_id
        JOIN users u ON u.id = c.user_id
        WHERE t.ticket_hash = ${ticketHash} AND c.id = ${sessionId}
          AND c.web_session_id = t.web_session_id
          AND w.user_id = c.user_id
          AND w.token_hash = ${webSessionTokenHash}
          AND b.binding_status = 'active'
        FOR UPDATE OF t
      `;
      if (!row) throw new ControlTicketConsumeError("CONTROL_TICKET_INVALID");
      if (row.consumed_at || row.revoked_at)
        throw new ControlTicketConsumeError("CONTROL_TICKET_REPLAYED");
      const now = new Date();
      if (dateValue(row.expires_at) <= now)
        throw new ControlTicketConsumeError("CONTROL_TICKET_EXPIRED");
      if (String(row.status) !== "active")
        throw new ControlTicketConsumeError("CONTROL_SESSION_NOT_ACTIVE");
      if (
        row.web_revoked_at ||
        String(row.user_status) !== "active" ||
        dateValue(row.idle_expires_at) <= now ||
        dateValue(row.absolute_expires_at) <= now ||
        Number(row.authz_version) !== Number(row.user_authz_version) ||
        Number(row.web_authz_version) !== Number(row.user_authz_version)
      )
        throw new ControlTicketConsumeError("PERMISSION_REVOKED");
      await tx`UPDATE control_tickets SET consumed_at = now() WHERE id = ${String(row.id)}`;
      return {
        controlSessionId: String(row.control_session_id),
        webSessionId: String(row.web_session_id),
        userId: String(row.user_id),
        authzVersion: Number(row.authz_version),
        instanceId: String(row.controller_instance_id),
        serial: String(row.adb_serial),
        capabilities: Array.isArray(row.capabilities)
          ? row.capabilities.map(String)
          : [],
        expiresAt: dateValue(row.expires_at),
        correlationId: String(row.correlation_id),
      };
    });
  }

  async activeSessionsForWebSession(
    webSessionId: string,
  ): Promise<ControlSessionRecord[]> {
    const rows = await this.sql<Array<{ id: string }>>`
      SELECT id FROM control_session_records WHERE web_session_id = ${webSessionId}
        AND status IN ('requested','acquiring','active','reconnecting','releasing','orphaned')
    `;
    const sessions = await Promise.all(
      rows.map((row) => this.getControlSession(row.id)),
    );
    return sessions.filter(
      (value): value is ControlSessionRecord => value !== null,
    );
  }

  async activeSessionsForUser(userId: string): Promise<ControlSessionRecord[]> {
    const rows = await this.sql<Array<{ id: string }>>`
      SELECT id FROM control_session_records WHERE user_id = ${userId}
        AND status IN ('requested','acquiring','active','reconnecting','releasing','orphaned')
    `;
    const sessions = await Promise.all(
      rows.map((row) => this.getControlSession(row.id)),
    );
    return sessions.filter(
      (value): value is ControlSessionRecord => value !== null,
    );
  }

  async validateControlGrant(input: {
    sessionId: string;
    webSessionId: string;
    userId: string;
    authzVersion: number;
    instanceId: string;
    serial: string;
  }): Promise<readonly string[]> {
    const [row] = await this.sql<Array<{ valid: boolean }>>`
      SELECT true AS valid
      FROM control_session_records c
      JOIN device_bindings b ON b.id = c.device_binding_id
      JOIN users u ON u.id = c.user_id
      JOIN web_sessions w ON w.id = c.web_session_id
      WHERE c.id = ${input.sessionId} AND c.status = 'active'
        AND c.web_session_id = ${input.webSessionId} AND c.user_id = ${input.userId}
        AND w.user_id = c.user_id
        AND b.controller_instance_id = ${input.instanceId} AND b.adb_serial = ${input.serial}
        AND b.binding_status = 'active'
        AND u.status = 'active' AND u.authz_version = ${input.authzVersion}
        AND w.authz_version = u.authz_version AND w.revoked_at IS NULL
        AND w.idle_expires_at > now() AND w.absolute_expires_at > now()
    `;
    if (!row) return [];
    await this.sql`
      UPDATE control_session_records
      SET last_heartbeat_at = now(), updated_at = now()
      WHERE id = ${input.sessionId}
        AND last_heartbeat_at < now() - interval '10 seconds'
    `;
    const permissions = await this.sql<Array<{ code: string }>>`
      SELECT DISTINCT p.code
      FROM user_roles ur
      JOIN roles r ON r.id = ur.role_id AND r.status = 'active'
      JOIN role_permissions rp ON rp.role_id = r.id
      JOIN permissions p ON p.id = rp.permission_id
      WHERE ur.user_id = ${input.userId}
    `;
    return permissions.map((permission) => permission.code);
  }

  async createApiToken(input: {
    userId: string;
    name: string;
    prefix: string;
    tokenHash: string;
    scopes: string[];
    expiresAt: Date | null;
  }) {
    const [row] = await this.sql<Array<Record<string, unknown>>>`
      INSERT INTO api_tokens (user_id, name, token_prefix, token_hash, scopes, expires_at)
      VALUES (${input.userId}, ${input.name}, ${input.prefix}, ${input.tokenHash}, ${JSON.stringify(input.scopes)}::jsonb, ${input.expiresAt?.toISOString() ?? null})
      RETURNING id, name, token_prefix, scopes, expires_at, last_used_at, revoked_at, created_at
    `;
    if (!row) throw new Error("API token insert returned no row");
    return this.apiTokenView(row);
  }

  async listApiTokens(userId: string) {
    const rows = await this.sql<Array<Record<string, unknown>>>`
      SELECT id, name, token_prefix, scopes, expires_at, last_used_at, revoked_at, created_at
      FROM api_tokens WHERE user_id = ${userId} ORDER BY created_at DESC
    `;
    return rows.map((row) => this.apiTokenView(row));
  }

  async revokeApiToken(userId: string, tokenId: string) {
    const rows = await this.sql`
      UPDATE api_tokens SET revoked_at = COALESCE(revoked_at, now())
      WHERE id = ${tokenId} AND user_id = ${userId}
      RETURNING id
    `;
    return rows.count > 0;
  }

  private apiTokenView(row: Record<string, unknown>) {
    const scopes = Array.isArray(row.scopes) ? row.scopes.map(String) : [];
    return {
      id: String(row.id),
      name: String(row.name),
      prefix: String(row.token_prefix),
      scopes,
      expiresAt: row.expires_at
        ? dateValue(row.expires_at).toISOString()
        : null,
      lastUsedAt: row.last_used_at
        ? dateValue(row.last_used_at).toISOString()
        : null,
      revokedAt: row.revoked_at
        ? dateValue(row.revoked_at).toISOString()
        : null,
      createdAt: dateValue(row.created_at).toISOString(),
    };
  }

  async getPreferences(userId: string) {
    const [row] = await this.sql<
      Array<{ value_json: unknown }>
    >`SELECT value_json FROM user_preferences WHERE user_id = ${userId}`;
    return (
      row?.value_json ?? {
        locale: "zh-CN",
        theme: "system",
        density: "comfortable",
      }
    );
  }

  async setPreferences(userId: string, value: unknown) {
    await this
      .sql`INSERT INTO user_preferences (user_id, value_json) VALUES (${userId}, ${JSON.stringify(value)}::jsonb) ON CONFLICT (user_id) DO UPDATE SET value_json = EXCLUDED.value_json, updated_at = now()`;
  }

  async getSystemSetting(key: string) {
    const [row] = await this.sql<
      Array<{ value_json: unknown; updated_at: Date }>
    >`SELECT value_json, updated_at FROM system_settings WHERE key = ${key}`;
    return row
      ? { value: row.value_json, updatedAt: dateValue(row.updated_at) }
      : null;
  }

  async setSystemSetting(key: string, value: unknown, userId: string) {
    const [row] = await this.sql<
      Array<{ updated_at: Date }>
    >`INSERT INTO system_settings (key, value_json, updated_by) VALUES (${key}, ${JSON.stringify(value)}::jsonb, ${userId}) ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_by = EXCLUDED.updated_by, updated_at = now() RETURNING updated_at`;
    return dateValue(row!.updated_at);
  }

  async capabilityObservations(bindingId: string) {
    const rows = await this.sql<
      Array<Record<string, unknown>>
    >`SELECT capability, state, observed_at, stale_at, stable_error_code FROM device_capability_observations WHERE device_binding_id = ${bindingId}`;
    return new Map(
      rows.map((row) => [
        String(row.capability),
        {
          state: String(row.state) as
            "supported" | "unsupported" | "unknown" | "stale",
          observedAt: row.observed_at ? dateValue(row.observed_at) : null,
          staleAt: row.stale_at ? dateValue(row.stale_at) : null,
          errorCode: row.stable_error_code
            ? String(row.stable_error_code)
            : null,
        },
      ]),
    );
  }

  async saveCapabilityObservation(input: {
    bindingId: string;
    capability: string;
    state: "supported" | "unsupported" | "unknown";
    source: "controller" | "policy";
    staleAt: Date;
    errorCode?: string | null;
  }) {
    await this
      .sql`INSERT INTO device_capability_observations (device_binding_id, capability, state, source, observed_at, stale_at, stable_error_code) VALUES (${input.bindingId}, ${input.capability}, ${input.state}, ${input.source}, now(), ${input.staleAt.toISOString()}, ${input.errorCode ?? null}) ON CONFLICT (device_binding_id, capability) DO UPDATE SET state = EXCLUDED.state, source = EXCLUDED.source, observed_at = EXCLUDED.observed_at, stale_at = EXCLUDED.stale_at, stable_error_code = EXCLUDED.stable_error_code`;
  }
}
