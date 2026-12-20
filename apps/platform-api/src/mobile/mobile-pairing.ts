import { createHash, randomBytes, randomUUID } from "node:crypto";

import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import {
  PERMISSIONS,
  apiErrorSchema,
  apiSuccessSchema,
  mobileDeviceSchema,
  mobileLoginResponseSchema,
  mobilePairRequestSchema,
  mobilePairingCreateResponseSchema,
  mobilePairingStatusSchema,
  type MobileDevice,
  type MobilePairingStatus,
} from "@redroid/shared";
import type { Context } from "hono";
import type { Sql } from "postgres";

import { PlatformError } from "../auth/errors.js";
import type { AuthenticatedActor, RequestEvidence } from "../auth/model.js";
import type { AuthService } from "../auth/service.js";
import {
  assertMobileSlot,
  issueMobileCredential,
  mobileTokenName,
} from "../auth/mobile-login.js";
import { isoTimestamp, isoTimestampOrNull } from "../automation/timestamps.js";
import type { LicenseService } from "../license/license-service.js";
import type { MobileConfigService } from "./mobile-config.js";
import type { MobileTrustService } from "./mobile-trust.js";

const PAIRING_TTL_MS = 5 * 60 * 1000;
const PAIRING_KEEP_MS = 24 * 60 * 60 * 1000;
const PENDING_LIMIT = 3;

export type PairingRow = {
  id: string;
  userId: string;
  webSessionId: string;
  expiresAt: Date;
  consumedAt: Date | null;
  deviceName: string | null;
  tokenId: string | null;
};

export interface PairingStore {
  countPending(userId: string, now: Date): Promise<number>;
  insert(input: {
    id: string;
    codeHash: Buffer;
    userId: string;
    webSessionId: string;
    expiresAt: Date;
  }): Promise<void>;
  get(id: string): Promise<PairingRow | null>;
  redeem(
    codeHash: Buffer,
    now: Date,
    deviceName: string,
    check: (row: PairingRow) => Promise<void>,
  ): Promise<PairingRow | "invalid">;
  finish(id: string, tokenId: string): Promise<void>;
  purge(now: Date): Promise<void>;
}

export class MemoryPairingStore implements PairingStore {
  private readonly rows: (PairingRow & { codeHash: Buffer })[] = [];
  private chain: Promise<unknown> = Promise.resolve();

  countPending(userId: string, now: Date): Promise<number> {
    return Promise.resolve(
      this.rows.filter(
        (row) =>
          row.userId === userId &&
          row.consumedAt === null &&
          row.expiresAt.getTime() > now.getTime(),
      ).length,
    );
  }

  insert(input: {
    id: string;
    codeHash: Buffer;
    userId: string;
    webSessionId: string;
    expiresAt: Date;
  }): Promise<void> {
    this.rows.push({
      id: input.id,
      codeHash: input.codeHash,
      userId: input.userId,
      webSessionId: input.webSessionId,
      expiresAt: input.expiresAt,
      consumedAt: null,
      deviceName: null,
      tokenId: null,
    });
    return Promise.resolve();
  }

  get(id: string): Promise<PairingRow | null> {
    const row = this.rows.find((candidate) => candidate.id === id);
    return Promise.resolve(row ? publicRow(row) : null);
  }

  redeem(
    codeHash: Buffer,
    now: Date,
    deviceName: string,
    check: (row: PairingRow) => Promise<void>,
  ): Promise<PairingRow | "invalid"> {
    return this.exclusive(async () => {
      const row = this.rows.find((candidate) =>
        candidate.codeHash.equals(codeHash),
      );
      if (!row || row.consumedAt || row.expiresAt.getTime() <= now.getTime())
        return "invalid";
      await check(publicRow(row));
      row.consumedAt = now;
      row.deviceName = deviceName;
      return publicRow(row);
    });
  }

  finish(id: string, tokenId: string): Promise<void> {
    const row = this.rows.find((candidate) => candidate.id === id);
    if (row) row.tokenId = tokenId;
    return Promise.resolve();
  }

  purge(now: Date): Promise<void> {
    const cutoff = now.getTime() - PAIRING_KEEP_MS;
    for (let index = this.rows.length - 1; index >= 0; index -= 1) {
      const row = this.rows[index];
      if (row && row.expiresAt.getTime() < cutoff) this.rows.splice(index, 1);
    }
    return Promise.resolve();
  }

  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.chain.then(work, work);
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}

export class PostgresPairingStore implements PairingStore {
  constructor(private readonly sql: Sql) {}

  async countPending(userId: string, now: Date): Promise<number> {
    const nowIso = now.toISOString();
    const [row] = await this.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM mobile_pairings
      WHERE user_id = ${userId}
        AND consumed_at IS NULL
        AND expires_at > ${nowIso}::timestamptz
    `;
    return row?.n ?? 0;
  }

  async insert(input: {
    id: string;
    codeHash: Buffer;
    userId: string;
    webSessionId: string;
    expiresAt: Date;
  }): Promise<void> {
    const expiresAtIso = input.expiresAt.toISOString();
    await this.sql`
      INSERT INTO mobile_pairings (
        id, code_sha256, user_id, web_session_id, expires_at
      ) VALUES (
        ${input.id}, ${input.codeHash}, ${input.userId},
        ${input.webSessionId}, ${expiresAtIso}::timestamptz
      )
    `;
  }

  async get(id: string): Promise<PairingRow | null> {
    const [row] = await this.sql<DbPairing[]>`
      SELECT id, user_id, web_session_id, expires_at, consumed_at,
             consumed_device_name, consumed_token_id
      FROM mobile_pairings WHERE id = ${id}
    `;
    return row ? fromDb(row) : null;
  }

  async redeem(
    codeHash: Buffer,
    now: Date,
    deviceName: string,
    check: (row: PairingRow) => Promise<void>,
  ): Promise<PairingRow | "invalid"> {
    return this.sql.begin(async (tx) => {
      const [row] = await tx<DbPairing[]>`
        SELECT id, user_id, web_session_id, expires_at, consumed_at,
               consumed_device_name, consumed_token_id
        FROM mobile_pairings
        WHERE code_sha256 = ${codeHash}
        FOR UPDATE
      `;
      const pairing = row ? fromDb(row) : null;
      if (
        !pairing ||
        pairing.consumedAt ||
        pairing.expiresAt.getTime() <= now.getTime()
      )
        return "invalid";
      await check(pairing);
      const nowIso = now.toISOString();
      await tx`
        UPDATE mobile_pairings
        SET consumed_at = ${nowIso}::timestamptz, consumed_device_name = ${deviceName}
        WHERE id = ${pairing.id}
      `;
      return { ...pairing, consumedAt: now, deviceName };
    }) as Promise<PairingRow | "invalid">;
  }

  async finish(id: string, tokenId: string): Promise<void> {
    await this.sql`
      UPDATE mobile_pairings SET consumed_token_id = ${tokenId} WHERE id = ${id}
    `;
  }

  async purge(now: Date): Promise<void> {
    const cutoffIso = new Date(now.getTime() - PAIRING_KEEP_MS).toISOString();
    await this.sql`
      DELETE FROM mobile_pairings WHERE expires_at < ${cutoffIso}::timestamptz
    `;
  }
}

type DbPairing = {
  id: string;
  user_id: string;
  web_session_id: string;
  expires_at: Date | string;
  consumed_at: Date | string | null;
  consumed_device_name: string | null;
  consumed_token_id: string | null;
};

function fromDb(row: DbPairing): PairingRow {
  return {
    id: row.id,
    userId: row.user_id,
    webSessionId: row.web_session_id,
    expiresAt: new Date(isoTimestamp(row.expires_at)),
    consumedAt: readTime(row.consumed_at),
    deviceName: row.consumed_device_name,
    tokenId: row.consumed_token_id,
  };
}

function readTime(value: Date | string | null): Date | null {
  const iso = isoTimestampOrNull(value);
  return iso === null ? null : new Date(iso);
}

function publicRow(row: PairingRow): PairingRow {
  return {
    id: row.id,
    userId: row.userId,
    webSessionId: row.webSessionId,
    expiresAt: row.expiresAt,
    consumedAt: row.consumedAt,
    deviceName: row.deviceName,
    tokenId: row.tokenId,
  };
}

export function pairingQrUri(input: {
  origin: string;
  serverSha256: string;
  anchorSha256: string | null;
  code: string;
  productName: string;
}): string {
  const params = new URLSearchParams({
    v: "1",
    o: input.origin,
    s: input.serverSha256,
    a: input.anchorSha256 ?? "",
    c: input.code,
    n: input.productName,
  });
  return `rcloud://pair?${params.toString()}`;
}

function codeHash(code: string): Buffer {
  return createHash("sha256").update(code).digest();
}

function statusOf(row: PairingRow, now: Date): MobilePairingStatus["status"] {
  if (row.consumedAt) return "consumed";
  if (row.expiresAt.getTime() <= now.getTime()) return "expired";
  return "pending";
}

export class MobilePairingService {
  constructor(
    private readonly options: {
      store: PairingStore;
      auth: AuthService;
      license?: LicenseService;
      config?: MobileConfigService;
      trust?: MobileTrustService;
      now?: () => Date;
      releaseControlSessions?: (
        webSessionIds: readonly string[],
        evidence: RequestEvidence,
      ) => Promise<void>;
    },
  ) {}

  private now(): Date {
    return this.options.now?.() ?? new Date();
  }

  async create(
    actor: AuthenticatedActor,
    origin: string,
    evidence: RequestEvidence,
  ) {
    if (!origin.startsWith("https://"))
      throw new PlatformError(
        "VALIDATION_FAILED",
        "配对二维码需要 https 来源",
        400,
      );
    if (!actor.profile.permissions.includes(PERMISSIONS.CONTROL_SESSION_OPEN))
      throw new PlatformError(
        "PERMISSION_DENIED",
        "没有远程控制权限，不能生成配对码",
        403,
      );
    this.options.license?.assertFeature("mobile");
    const now = this.now();
    if (
      (await this.options.store.countPending(actor.user.id, now)) >=
      PENDING_LIMIT
    )
      throw new PlatformError(
        "MOBILE_PAIRING_LIMIT",
        "生成过于频繁，请稍后再试",
        429,
      );
    const trust = await this.requireTrust();
    const config = await this.requireConfig();
    const code = randomBytes(32).toString("base64url");
    const id = randomUUID();
    const expiresAt = new Date(now.getTime() + PAIRING_TTL_MS);
    await this.options.store.insert({
      id,
      codeHash: codeHash(code),
      userId: actor.user.id,
      webSessionId: actor.storedSession.id,
      expiresAt,
    });
    await this.options.auth.recordMobileAudit({
      action: "auth.mobile.pairing.create",
      userId: actor.user.id,
      actorLabel: actor.user.username,
      sessionId: actor.storedSession.id,
      evidence,
      metadata: { pairingId: id },
    });
    return mobilePairingCreateResponseSchema.parse({
      pairingId: id,
      qrUri: pairingQrUri({
        origin,
        serverSha256: trust.serverSha256,
        anchorSha256: trust.anchorSha256,
        code,
        productName: config.branding.productName,
      }),
      expiresAt: expiresAt.toISOString(),
    });
  }

  async status(
    actor: AuthenticatedActor,
    pairingId: string,
  ): Promise<MobilePairingStatus> {
    const row = await this.options.store.get(pairingId);
    if (!row || row.userId !== actor.user.id)
      throw new PlatformError("RESOURCE_NOT_VISIBLE", "配对不存在", 404);
    return mobilePairingStatusSchema.parse({
      pairingId: row.id,
      status: statusOf(row, this.now()),
      deviceName: row.deviceName,
    });
  }

  async pair(
    input: { code: string; deviceName: string; platform: "android" | "ios" },
    evidence: RequestEvidence,
  ) {
    await this.options.auth.consumeIpLoginAttempt(evidence, this.now());
    const license = this.options.license;
    const taken = await this.options.store.redeem(
      codeHash(input.code),
      this.now(),
      input.deviceName,
      async (row) => {
        const user = await this.options.auth.findUserById(row.userId);
        if (!user || user.status !== "active")
          throw new PlatformError("ACCOUNT_DISABLED", "账号不可用", 403);
        await assertMobileSlot(
          this.options.auth,
          license,
          row.userId,
          mobileTokenName(input.platform, input.deviceName),
          this.now(),
        );
      },
    );
    if (taken === "invalid")
      throw new PlatformError(
        "MOBILE_PAIRING_INVALID",
        "二维码已失效，请在网页上重新生成",
        400,
      );
    const user = await this.options.auth.findUserById(taken.userId);
    if (!user)
      throw new PlatformError(
        "MOBILE_PAIRING_INVALID",
        "二维码已失效，请在网页上重新生成",
        400,
      );
    const issued = await issueMobileCredential(
      this.options.auth,
      {
        userId: user.id,
        username: user.username,
        nickname: user.nickname,
        permissions: user.permissions,
        platform: input.platform,
        deviceName: input.deviceName,
        auditAction: "auth.mobile.pair",
        auditMetadata: { pairingId: taken.id, deviceName: input.deviceName },
      },
      evidence,
      { releaseControlSessions: this.options.releaseControlSessions },
    );
    await this.options.store.finish(taken.id, issued.apiToken.id);
    await this.options.auth.settleIpLoginAttempt(evidence);
    return issued;
  }

  async devices(actor: AuthenticatedActor): Promise<MobileDevice[]> {
    const current = await this.options.auth.findMobileLoginApiTokenId(
      actor.storedSession.id,
    );
    const rows = await this.options.auth.listMobileDevices(actor.user.id);
    return rows.flatMap((row) => {
      const parsed = parseMobileTokenName(row.name);
      if (!parsed || !row.expiresAt) return [];
      return [
        mobileDeviceSchema.parse({
          tokenId: row.id,
          deviceName: parsed.deviceName,
          platform: parsed.platform,
          createdAt: row.createdAt.toISOString(),
          lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
          expiresAt: row.expiresAt.toISOString(),
          current: row.id === current,
        }),
      ];
    });
  }

  async releaseControlSessions(
    webSessionIds: readonly string[],
    evidence: RequestEvidence,
  ): Promise<void> {
    await this.options.releaseControlSessions?.(webSessionIds, evidence);
  }

  async revokeDevice(
    actor: AuthenticatedActor,
    tokenId: string,
    evidence: RequestEvidence,
  ): Promise<void> {
    const token = await this.options.auth.findMobileApiToken(tokenId);
    if (
      !token ||
      token.userId !== actor.user.id ||
      !token.name.startsWith("mobile:")
    )
      throw new PlatformError("RESOURCE_NOT_VISIBLE", "登录设备不存在", 404);
    const sessionIds = await this.options.auth.listMobileSessionIds(tokenId);
    await this.options.auth.revokeMobileApiToken(tokenId);
    for (const sessionId of sessionIds)
      await this.options.auth.revokeSessionById(
        sessionId,
        "mobile_device_revoked",
        actor.user.username,
        evidence,
      );
    await this.options.releaseControlSessions?.(sessionIds, evidence);
    await this.options.auth.recordMobileAudit({
      action: "auth.mobile.device.revoke",
      userId: actor.user.id,
      actorLabel: actor.user.username,
      sessionId: actor.storedSession.id,
      evidence,
      metadata: { tokenId },
    });
  }

  purge(): Promise<void> {
    return this.options.store.purge(this.now());
  }

  private async requireTrust() {
    if (!this.options.trust)
      throw new PlatformError(
        "FEATURE_DISABLED",
        "移动端信任信息尚未启用",
        503,
      );
    return this.options.trust.read();
  }

  private async requireConfig() {
    if (!this.options.config)
      throw new PlatformError("FEATURE_DISABLED", "移动端配置尚未启用", 503);
    return this.options.config.config();
  }
}

function parseMobileTokenName(
  name: string,
): { platform: "android" | "ios"; deviceName: string } | null {
  const match = /^mobile:(android|ios):(.*)$/.exec(name);
  if (!match?.[1] || !match[2]) return null;
  return {
    platform: match[1] === "ios" ? "ios" : "android",
    deviceName: match[2],
  };
}

type PairingEnv = {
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

const csrfHeaders = z.object({
  "x-csrf-token": z.string().min(43).optional(),
});

const pairingErrors = {
  400: jsonResponse(apiErrorSchema, "Pairing request was rejected."),
  401: jsonResponse(apiErrorSchema, "Authentication is required."),
  403: jsonResponse(
    apiErrorSchema,
    "Permission or license rejected the request.",
  ),
  404: jsonResponse(apiErrorSchema, "Pairing or device was not found."),
  429: jsonResponse(
    apiErrorSchema,
    "Too many pairing codes or login attempts.",
  ),
  503: jsonResponse(apiErrorSchema, "Mobile pairing is unavailable."),
} as const;

const createPairingRoute = createRoute({
  method: "post",
  path: "/api/v1/mobile/pairings",
  tags: ["mobile"],
  request: { headers: csrfHeaders },
  responses: {
    201: jsonResponse(
      apiSuccessSchema(mobilePairingCreateResponseSchema),
      "Pairing QR created.",
    ),
    ...pairingErrors,
  },
});

const pairingStatusRoute = createRoute({
  method: "get",
  path: "/api/v1/mobile/pairings/{id}",
  tags: ["mobile"],
  request: { params: z.object({ id: z.uuid() }) },
  responses: {
    200: jsonResponse(
      apiSuccessSchema(mobilePairingStatusSchema),
      "Pairing status.",
    ),
    ...pairingErrors,
  },
});

const pairRoute = createRoute({
  method: "post",
  path: "/api/v1/auth/mobile/pair",
  tags: ["auth"],
  request: {
    body: {
      content: { "application/json": { schema: mobilePairRequestSchema } },
    },
  },
  responses: {
    200: {
      description:
        "Mobile session issued from a pairing code. No cookie is set.",
      content: { "application/json": { schema: mobileLoginResponseSchema } },
    },
    ...pairingErrors,
  },
});

const devicesRoute = createRoute({
  method: "get",
  path: "/api/v1/auth/mobile/devices",
  tags: ["auth"],
  responses: {
    200: jsonResponse(
      apiSuccessSchema(
        z.object({ devices: z.array(mobileDeviceSchema) }).strict(),
      ),
      "Mobile devices signed in for the current user.",
    ),
    ...pairingErrors,
  },
});

const revokeDeviceRoute = createRoute({
  method: "delete",
  path: "/api/v1/auth/mobile/devices/{tokenId}",
  tags: ["auth"],
  request: {
    headers: csrfHeaders,
    params: z.object({ tokenId: z.uuid() }),
  },
  responses: {
    204: {
      description:
        "Mobile device token, its sessions, and their control sessions were revoked.",
    },
    ...pairingErrors,
  },
});

export type PairingRouteDeps = {
  pairing?: MobilePairingService;
  meta: (c: { get: (name: "requestId" | "correlationId") => string }) => {
    requestId: string;
    correlationId: string;
  };
  evidence: (c: Context<PairingEnv>) => RequestEvidence;
  authenticate: (c: Context<PairingEnv>) => Promise<AuthenticatedActor>;
  bearerSessionToken: (c: Context<PairingEnv>) => string | null;
  enforceBrowserMutationBoundary: (c: Context<PairingEnv>) => void;
  verifyCsrf: (actor: AuthenticatedActor, token: string | null) => void;
  publicOrigin?: string;
};

function requirePairing(deps: PairingRouteDeps): MobilePairingService {
  if (!deps.pairing)
    throw new PlatformError("FEATURE_DISABLED", "扫码配对尚未启用", 503);
  return deps.pairing;
}

export function registerPairingRoutes(
  app: OpenAPIHono<PairingEnv>,
  deps: PairingRouteDeps,
): void {
  app.openapi(createPairingRoute, async (c) => {
    const bearer = deps.bearerSessionToken(c) !== null;
    if (!bearer) deps.enforceBrowserMutationBoundary(c);
    const actor = await deps.authenticate(c);
    if (!bearer) deps.verifyCsrf(actor, c.req.header("x-csrf-token") ?? null);
    const origin = c.req.header("origin") ?? deps.publicOrigin ?? "";
    const data = await requirePairing(deps).create(
      actor,
      origin,
      deps.evidence(c),
    );
    return c.json({ data, meta: deps.meta(c) }, 201);
  });

  app.openapi(pairingStatusRoute, async (c) => {
    const actor = await deps.authenticate(c);
    const data = await requirePairing(deps).status(
      actor,
      c.req.valid("param").id,
    );
    return c.json({ data, meta: deps.meta(c) }, 200);
  });

  app.openapi(pairRoute, async (c) => {
    const body = c.req.valid("json");
    const data = await requirePairing(deps).pair(body, deps.evidence(c));
    return c.json(data, 200);
  });

  app.openapi(devicesRoute, async (c) => {
    const actor = await deps.authenticate(c);
    return c.json(
      {
        data: { devices: await requirePairing(deps).devices(actor) },
        meta: deps.meta(c),
      },
      200,
    );
  });

  app.openapi(revokeDeviceRoute, async (c) => {
    const bearer = deps.bearerSessionToken(c) !== null;
    if (!bearer) deps.enforceBrowserMutationBoundary(c);
    const actor = await deps.authenticate(c);
    if (!bearer) deps.verifyCsrf(actor, c.req.header("x-csrf-token") ?? null);
    await requirePairing(deps).revokeDevice(
      actor,
      c.req.valid("param").tokenId,
      deps.evidence(c),
    );
    return c.body(null, 204);
  });
}
