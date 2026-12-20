import { randomUUID } from "node:crypto";
import { access, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";

import {
  PERMISSIONS,
  apiErrorSchema,
  apiSuccessSchema,
  mobileDiagnosticsEntrySchema,
  mobileDiagnosticsUploadResponseSchema,
  type MobileDiagnosticsEntry,
} from "@redroid/shared";
import type { Context } from "hono";

import { PlatformError } from "../auth/errors.js";
import type { AuthenticatedActor, RequestEvidence } from "../auth/model.js";
import type { MobileAuditRecord } from "../auth/repository.js";

const MAX_BYTES = 5 * 1024 * 1024;
const RETENTION_MS = 30 * 86_400_000;
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

const uploadFields = z
  .object({
    note: z.string().max(500),
    platform: z.enum(["android", "ios"]),
    appVersion: z.string().min(1).max(64),
  })
  .strict();

export class MobileDiagnosticsService {
  constructor(
    private readonly options: {
      directory: string;
      audit: (record: MobileAuditRecord) => Promise<void>;
      now?: () => Date;
    },
  ) {}

  async upload(input: {
    actor: AuthenticatedActor;
    evidence: RequestEvidence;
    bytes: Buffer;
    note: string;
    platform: string;
    appVersion: string;
  }) {
    const fields = uploadFields.safeParse({
      note: input.note,
      platform: input.platform,
      appVersion: input.appVersion,
    });
    if (!fields.success)
      throw new PlatformError("VALIDATION_FAILED", "诊断包字段不合法", 400);
    if (
      input.bytes.length < ZIP_MAGIC.length ||
      !input.bytes.subarray(0, 4).equals(ZIP_MAGIC)
    )
      throw new PlatformError("VALIDATION_FAILED", "诊断包不是 zip", 400);
    if (input.bytes.length > MAX_BYTES)
      throw new PlatformError("TRANSFER_TOO_LARGE", "诊断包超过 5 MB", 413);
    const receivedAt = (this.options.now?.() ?? new Date()).toISOString();
    const id = randomUUID();
    const directory = path.join(this.options.directory, receivedAt.slice(0, 7));
    await mkdir(directory, { recursive: true });
    const entry = mobileDiagnosticsEntrySchema.parse({
      id,
      userId: input.actor.user.id,
      username: input.actor.user.username,
      platform: fields.data.platform,
      appVersion: fields.data.appVersion,
      note: fields.data.note,
      sizeBytes: input.bytes.length,
      receivedAt,
    });
    await writeFile(path.join(directory, `${id}.zip`), input.bytes);
    await writeFile(
      path.join(directory, `${id}.json`),
      `${JSON.stringify(entry)}\n`,
    );
    await this.options.audit({
      action: "mobile.diagnostics.upload",
      userId: input.actor.user.id,
      actorLabel: input.actor.user.username,
      sessionId: input.actor.storedSession.id,
      evidence: input.evidence,
      metadata: { id, sizeBytes: input.bytes.length },
    });
    return mobileDiagnosticsUploadResponseSchema.parse({
      id,
      sizeBytes: input.bytes.length,
      receivedAt,
    });
  }

  async list(now = this.options.now?.() ?? new Date()): Promise<MobileDiagnosticsEntry[]> {
    const cutoff = now.getTime() - RETENTION_MS;
    const entries: MobileDiagnosticsEntry[] = [];
    for (const file of await this.metadataFiles()) {
      let parsed: ReturnType<typeof mobileDiagnosticsEntrySchema.safeParse>;
      try {
        parsed = mobileDiagnosticsEntrySchema.safeParse(
          JSON.parse(await readFile(file, "utf8")),
        );
      } catch (error) {
        if (error instanceof SyntaxError) continue;
        throw error;
      }
      if (!parsed.success) continue;
      if (Date.parse(parsed.data.receivedAt) < cutoff) continue;
      entries.push(parsed.data);
    }
    entries.sort((left, right) =>
      right.receivedAt < left.receivedAt ? -1 : right.receivedAt > left.receivedAt ? 1 : 0,
    );
    return entries;
  }

  async content(id: string): Promise<Buffer> {
    if (!z.string().uuid().safeParse(id).success)
      throw new PlatformError("VALIDATION_FAILED", "诊断包不存在", 404);
    const located = await this.locate(id);
    if (!located)
      throw new PlatformError("RESOURCE_NOT_VISIBLE", "诊断包不存在", 404);
    return readFile(located.zip);
  }

  async purge(now = this.options.now?.() ?? new Date()): Promise<void> {
    const cutoff = now.getTime() - RETENTION_MS;
    for (const file of await this.metadataFiles()) {
      let receivedAt = Number.NaN;
      try {
        const parsed = JSON.parse(await readFile(file, "utf8")) as {
          receivedAt?: unknown;
        };
        receivedAt =
          typeof parsed.receivedAt === "string" ? Date.parse(parsed.receivedAt) : Number.NaN;
      } catch (error) {
        if (error instanceof SyntaxError) continue;
        throw error;
      }
      if (!Number.isFinite(receivedAt) || receivedAt >= cutoff) continue;
      const zip = file.replace(/\.json$/, ".zip");
      await rm(file, { force: true });
      await rm(zip, { force: true });
    }
  }

  private async metadataFiles(): Promise<string[]> {
    let months: string[];
    try {
      months = await readdir(this.options.directory);
    } catch (error) {
      if (isMissing(error)) return [];
      throw error;
    }
    const files: string[] = [];
    for (const month of months) {
      const directory = path.join(this.options.directory, month);
      let names: string[];
      try {
        names = await readdir(directory);
      } catch (error) {
        if (isMissing(error)) continue;
        throw error;
      }
      for (const name of names) {
        if (name.endsWith(".json")) files.push(path.join(directory, name));
      }
    }
    return files;
  }

  private async locate(id: string): Promise<{ zip: string } | null> {
    let months: string[];
    try {
      months = await readdir(this.options.directory);
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
    for (const month of months) {
      const zip = path.join(this.options.directory, month, `${id}.zip`);
      try {
        await access(zip);
        return { zip };
      } catch (error) {
        if (isMissing(error)) continue;
        throw error;
      }
    }
    return null;
  }
}

function isMissing(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "ENOENT"
  );
}

type DiagnosticsEnv = {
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

const diagnosticsErrors = {
  400: jsonResponse(apiErrorSchema, "Diagnostic upload was rejected."),
  401: jsonResponse(apiErrorSchema, "Authentication is required."),
  403: jsonResponse(apiErrorSchema, "Permission rejected the request."),
  404: jsonResponse(apiErrorSchema, "Diagnostic bundle was not found."),
  413: jsonResponse(apiErrorSchema, "Diagnostic bundle exceeds 5 MB."),
  503: jsonResponse(apiErrorSchema, "Diagnostics storage is unavailable."),
} as const;

const uploadRoute = createRoute({
  method: "post",
  path: "/api/v1/mobile/diagnostics",
  tags: ["mobile"],
  responses: {
    200: jsonResponse(
      apiSuccessSchema(mobileDiagnosticsUploadResponseSchema),
      "Diagnostic bundle stored.",
    ),
    ...diagnosticsErrors,
  },
});

const listRoute = createRoute({
  method: "get",
  path: "/api/v1/mobile/diagnostics",
  tags: ["mobile"],
  responses: {
    200: jsonResponse(
      apiSuccessSchema(z.array(mobileDiagnosticsEntrySchema)),
      "Diagnostic bundles from the last 30 days.",
    ),
    ...diagnosticsErrors,
  },
});

const contentRoute = createRoute({
  method: "get",
  path: "/api/v1/mobile/diagnostics/{id}/content",
  tags: ["mobile"],
  request: { params: z.object({ id: z.uuid() }) },
  responses: {
    200: {
      description: "Diagnostic zip.",
      content: {
        "application/zip": {
          schema: z.string().openapi({ format: "binary" }),
        },
      },
    },
    ...diagnosticsErrors,
  },
});

export function registerDiagnosticsRoutes(
  app: OpenAPIHono<DiagnosticsEnv>,
  deps: {
    diagnostics?: MobileDiagnosticsService;
    meta: (c: { get: (name: "requestId" | "correlationId") => string }) => {
      requestId: string;
      correlationId: string;
    };
    evidence: (c: Context<DiagnosticsEnv>) => RequestEvidence;
    authenticate: (c: Context<DiagnosticsEnv>) => Promise<AuthenticatedActor>;
  },
): void {
  app.openapi(uploadRoute, async (c) => {
    const service = requireService(deps.diagnostics);
    const actor = await deps.authenticate(c);
    const body = await c.req.parseBody();
    const bundle = body.bundle;
    if (!(bundle instanceof File))
      throw new PlatformError("VALIDATION_FAILED", "缺少诊断包", 400);
    const bytes = Buffer.from(await bundle.arrayBuffer());
    const data = await service.upload({
      actor,
      evidence: deps.evidence(c),
      bytes,
      note: typeof body.note === "string" ? body.note : "",
      platform: typeof body.platform === "string" ? body.platform : "",
      appVersion: typeof body.appVersion === "string" ? body.appVersion : "",
    });
    return c.json({ data, meta: deps.meta(c) }, 200);
  });

  app.openapi(listRoute, async (c) => {
    const service = requireService(deps.diagnostics);
    const actor = await deps.authenticate(c);
    if (!actor.profile.permissions.includes(PERMISSIONS.SYSTEM_MOBILE_MANAGE))
      throw new PlatformError("PERMISSION_DENIED", "没有查看诊断包的权限", 403);
    return c.json({ data: await service.list(), meta: deps.meta(c) }, 200);
  });

  app.openapi(contentRoute, async (c) => {
    const service = requireService(deps.diagnostics);
    const actor = await deps.authenticate(c);
    if (!actor.profile.permissions.includes(PERMISSIONS.SYSTEM_MOBILE_MANAGE))
      throw new PlatformError("PERMISSION_DENIED", "没有下载诊断包的权限", 403);
    const bytes = await service.content(c.req.valid("param").id);
    c.header("Content-Type", "application/zip");
    c.header(
      "Content-Disposition",
      `attachment; filename="diag-${c.req.valid("param").id}.zip"`,
    );
    return c.body(new Uint8Array(bytes), 200);
  });
}

function requireService(
  service: MobileDiagnosticsService | undefined,
): MobileDiagnosticsService {
  if (!service)
    throw new PlatformError("FEATURE_DISABLED", "诊断包存储尚未启用", 503);
  return service;
}
