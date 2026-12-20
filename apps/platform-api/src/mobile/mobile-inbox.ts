import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";

import {
  PERMISSIONS,
  announcementSchema,
  apiErrorSchema,
  apiSuccessSchema,
  mobileInboxResponseSchema,
  type LicenseState,
  type MobileInboxItem,
} from "@redroid/shared";
import type { Context } from "hono";

import { PlatformError } from "../auth/errors.js";
import type { AuthenticatedActor } from "../auth/model.js";

const DAY_MS = 86_400_000;
const DEFAULT_WINDOW_MS = 7 * DAY_MS;

export type InboxJob = {
  id: string;
  status: string;
  actorUserId: string;
  finishedAt: string | null;
};

export type InboxRun = {
  id: string;
  instanceId: string;
  status: string;
  actorUserId: string;
  createdAt: string;
  finishedAt: string | null;
};

export type InboxAnnouncement = {
  enabled: boolean;
  severity: "info" | "warning" | "critical";
  title: string;
  body: string;
  updatedAt: string | null;
};

const FINISHED_JOB = new Set(["succeeded", "failed", "cancelled", "partial"]);
const FINISHED_RUN = new Set([
  "succeeded",
  "failed",
  "cancelled",
  "budget_exhausted",
  "partial",
]);

const jobCopy: Record<string, { body: string; severity: MobileInboxItem["severity"] }> =
  {
    succeeded: { body: "作业已成功结束。", severity: "success" },
    failed: { body: "作业已失败。", severity: "danger" },
    cancelled: { body: "作业已取消。", severity: "warning" },
    partial: { body: "作业部分完成。", severity: "warning" },
  };

const runCopy: Record<string, { body: string; severity: MobileInboxItem["severity"] }> =
  {
    succeeded: { body: "Agent 任务已成功结束。", severity: "success" },
    failed: { body: "Agent 任务已失败。", severity: "danger" },
    cancelled: { body: "Agent 任务已取消。", severity: "warning" },
    budget_exhausted: { body: "Agent 任务已用尽预算。", severity: "warning" },
    partial: { body: "Agent 任务部分完成。", severity: "warning" },
  };

const licenseCopy: Record<
  "expiring" | "grace" | "expired",
  { title: string; body: string; severity: MobileInboxItem["severity"] }
> = {
  expiring: {
    title: "授权即将到期",
    body: "部署授权进入到期提醒。",
    severity: "warning",
  },
  grace: {
    title: "授权宽限期",
    body: "部署授权已过期，仍在宽限期内。",
    severity: "warning",
  },
  expired: {
    title: "授权已过期",
    body: "部署授权已超过宽限期。",
    severity: "danger",
  },
};

export function readAnnouncement(value: unknown): InboxAnnouncement | null {
  const parsed = announcementSchema.safeParse(value);
  if (!parsed.success || !parsed.data.enabled || !parsed.data.updatedAt) return null;
  return {
    enabled: true,
    severity: parsed.data.severity,
    title: parsed.data.title,
    body: parsed.data.body,
    updatedAt: parsed.data.updatedAt,
  };
}

export class MobileInboxService {
  constructor(
    private readonly options: {
      now?: () => Date;
      licenseState?: () => LicenseState;
      jobs?: () => Promise<readonly InboxJob[]>;
      runs?: (permissions: readonly string[]) => Promise<readonly InboxRun[]>;
      announcement?: () => Promise<InboxAnnouncement | null>;
    } = {},
  ) {}

  async list(input: {
    userId: string;
    permissions: readonly string[];
    since?: string;
    limit?: number;
  }) {
    const now = this.options.now?.() ?? new Date();
    const since = input.since
      ? parseSince(input.since)
      : new Date(now.getTime() - DEFAULT_WINDOW_MS);
    const limit = input.limit ?? 50;
    if (!Number.isInteger(limit) || limit < 1 || limit > 50)
      throw new PlatformError("VALIDATION_FAILED", "limit 必须在 1 到 50 之间", 400);
    const items: MobileInboxItem[] = [];
    if (
      input.permissions.includes(PERMISSIONS.AUTOMATION_JOB_VIEW) &&
      this.options.jobs
    ) {
      for (const job of await this.options.jobs()) {
        if (job.actorUserId !== input.userId || !job.finishedAt) continue;
        if (!FINISHED_JOB.has(job.status)) continue;
        if (Date.parse(job.finishedAt) <= since.getTime()) continue;
        const copy = jobCopy[job.status] ?? {
          body: "作业已结束。",
          severity: "info" as const,
        };
        items.push({
          id: `job:${job.id}`,
          kind: "job.finished",
          title: "作业已结束",
          body: copy.body,
          createdAt: job.finishedAt,
          severity: copy.severity,
          target: { type: "job", jobId: job.id },
        });
      }
    }
    if (
      input.permissions.includes(PERMISSIONS.AGENT_RUN_VIEW) &&
      this.options.runs
    ) {
      for (const run of await this.options.runs(input.permissions)) {
        if (run.actorUserId !== input.userId) continue;
        if (run.status === "paused") {
          if (Date.parse(run.createdAt) <= since.getTime()) continue;
          items.push({
            id: `agent:${run.id}:takeover`,
            kind: "agent.needs_takeover",
            title: "需要接管",
            body: "Agent 任务已暂停，等待人工接管。",
            createdAt: run.createdAt,
            severity: "warning",
            target: {
              type: "agent_run",
              runId: run.id,
              instanceId: run.instanceId,
            },
          });
          continue;
        }
        if (!run.finishedAt || !FINISHED_RUN.has(run.status)) continue;
        if (Date.parse(run.finishedAt) <= since.getTime()) continue;
        const copy = runCopy[run.status] ?? {
          body: "Agent 任务已结束。",
          severity: "info" as const,
        };
        items.push({
          id: `agent:${run.id}`,
          kind: "agent.finished",
          title: "Agent 任务已结束",
          body: copy.body,
          createdAt: run.finishedAt,
          severity: copy.severity,
          target: {
            type: "agent_run",
            runId: run.id,
            instanceId: run.instanceId,
          },
        });
      }
    }
    const announcement = this.options.announcement
      ? await this.options.announcement()
      : null;
    const stamp = announcement?.updatedAt ?? null;
    if (announcement?.enabled && stamp) {
      if (Date.parse(stamp) > since.getTime()) {
        const severity =
          announcement.severity === "critical"
            ? "danger"
            : announcement.severity === "warning"
              ? "warning"
              : "info";
        items.push({
          id: `announcement:${stamp}`,
          kind: "announcement",
          title: announcement.title.slice(0, 120),
          body: announcement.body.slice(0, 500),
          createdAt: stamp,
          severity,
          target: { type: "none" },
        });
      }
    }
    const state = this.options.licenseState?.();
    if (
      input.permissions.includes(PERMISSIONS.SYSTEM_LICENSE_VIEW) &&
      (state === "expiring" || state === "grace" || state === "expired")
    ) {
      const copy = licenseCopy[state];
      let cursor = Date.UTC(
        since.getUTCFullYear(),
        since.getUTCMonth(),
        since.getUTCDate(),
      );
      for (let guard = 0; guard < 400 && cursor <= now.getTime(); guard += 1) {
        if (cursor > since.getTime()) {
          const createdAt = new Date(cursor).toISOString();
          items.push({
            id: `license:${state}:${createdAt.slice(0, 10)}`,
            kind: `license.${state}`,
            title: copy.title,
            body: copy.body,
            createdAt,
            severity: copy.severity,
            target: { type: "license" },
          });
        }
        cursor += DAY_MS;
      }
    }
    items.sort((left, right) =>
      right.createdAt < left.createdAt
        ? -1
        : right.createdAt > left.createdAt
          ? 1
          : left.id < right.id
            ? -1
            : 1,
    );
    return mobileInboxResponseSchema.parse({
      items: items.slice(0, limit),
      serverTime: now.toISOString(),
    });
  }
}

function parseSince(value: string): Date {
  const parsed = z.string().datetime().safeParse(value);
  if (!parsed.success)
    throw new PlatformError("VALIDATION_FAILED", "since 不是合法时间", 400);
  return new Date(parsed.data);
}

type InboxEnv = {
  Variables: {
    requestId: string;
    correlationId: string;
    actor: AuthenticatedActor;
  };
};

const jsonResponse = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { "application/json": { schema } },
});

const inboxErrors = {
  400: jsonResponse(apiErrorSchema, "Inbox query was rejected."),
  401: jsonResponse(apiErrorSchema, "Authentication is required."),
  503: jsonResponse(apiErrorSchema, "Mobile inbox is unavailable."),
} as const;

const inboxRoute = createRoute({
  method: "get",
  path: "/api/v1/mobile/inbox",
  tags: ["mobile"],
  request: {
    query: z.object({
      since: z.string().datetime().optional(),
      limit: z.coerce.number().int().min(1).max(50).optional(),
    }),
  },
  responses: {
    200: jsonResponse(apiSuccessSchema(mobileInboxResponseSchema), "Derived mobile inbox."),
    ...inboxErrors,
  },
});

export function registerInboxRoutes(
  app: OpenAPIHono<InboxEnv>,
  deps: {
    inbox?: MobileInboxService;
    meta: (c: { get: (name: "requestId" | "correlationId") => string }) => {
      requestId: string;
      correlationId: string;
    };
    authenticate: (c: Context<InboxEnv>) => Promise<AuthenticatedActor>;
  },
): void {
  app.openapi(inboxRoute, async (c) => {
    if (!deps.inbox)
      throw new PlatformError("FEATURE_DISABLED", "移动端收件箱尚未启用", 503);
    const actor = await deps.authenticate(c);
    const query = c.req.valid("query");
    const data = await deps.inbox.list({
      userId: actor.user.id,
      permissions: actor.profile.permissions,
      since: query.since,
      limit: query.limit,
    });
    return c.json({ data, meta: deps.meta(c) }, 200);
  });
}
