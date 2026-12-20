import type { Sql } from "postgres";

import { jsonbParameter } from "./json-value.js";

/**
 * Audit for automation configuration changes (scripts; uploaded contents are
 * audited by their routes through the job audit sink):
 * what exists and who changed it, as opposed to what ran on a device (job
 * audit). Same platform_audit_events + audit_outbox pair as the schedule and
 * webhook sinks.
 */
export type ConfigAuditTargetType = "automation_script";

/** Who asked, for the audit row; routes pass the signed-in user. */
export type ConfigAuditContext = {
  actorLabel: string;
  correlationId: string;
};

export type ConfigAuditEvent = {
  actorId: string;
  actorLabel: string;
  action: string;
  targetType: ConfigAuditTargetType;
  targetId: string;
  correlationId: string;
  metadata: Record<string, unknown>;
};

export interface ConfigAuditSink {
  record(event: ConfigAuditEvent): Promise<void>;
}

export const noopConfigAudit: ConfigAuditSink = {
  async record() {},
};

export class MemoryConfigAuditSink implements ConfigAuditSink {
  readonly events: ConfigAuditEvent[] = [];

  async record(event: ConfigAuditEvent): Promise<void> {
    this.events.push(event);
  }
}

/** Fills the actor label and correlation id when a caller had none. */
export const auditContext = (
  actorUserId: string,
  context: ConfigAuditContext | undefined,
  fallbackCorrelation: string,
): ConfigAuditContext => ({
  actorLabel: context?.actorLabel ?? actorUserId,
  correlationId: context?.correlationId ?? fallbackCorrelation,
});

export class PostgresConfigAuditSink implements ConfigAuditSink {
  constructor(private readonly sql: Sql) {}

  async record(event: ConfigAuditEvent): Promise<void> {
    const [audit] = await this.sql<Array<{ id: string }>>`
      INSERT INTO platform_audit_events (
        actor_type, actor_id, actor_label, source, action, target_type, target_id,
        result, request_id, correlation_id, metadata_json
      )
      VALUES (
        'user',
        ${event.actorId},
        ${event.actorLabel},
        'api',
        ${event.action},
        ${event.targetType},
        ${event.targetId},
        'succeeded',
        ${event.correlationId},
        ${event.correlationId},
        ${jsonbParameter(this.sql, event.metadata)}::jsonb
      )
      RETURNING id
    `;
    if (!audit) throw new Error("config audit insert returned no row");
    await this.sql`
      INSERT INTO audit_outbox (event_type, aggregate_type, aggregate_id, payload_json)
      VALUES (
        'platform.audit.created',
        'platform_audit_event',
        ${audit.id},
        ${jsonbParameter(this.sql, {
          auditEventId: audit.id,
          correlationId: event.correlationId,
        })}::jsonb
      )
    `;
  }
}
