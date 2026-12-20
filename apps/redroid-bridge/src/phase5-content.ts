import {
  get as httpGet,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { get as httpsGet } from "node:https";
import { createWriteStream, mkdirSync, readdirSync, rmSync } from "node:fs";
import { basename, join, posix } from "node:path";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";

import type {
  Phase4Capability,
  Phase4TicketGrant,
} from "@redroid/redroid-contract";
import { phase4StableErrorSchema } from "@redroid/redroid-contract";

import {
  browserSessionToken,
  type PlatformTicketClient,
} from "./platform-client.js";
import {
  BRIDGE_SERVICE_SESSION_HEADER,
  BRIDGE_SERVICE_UPGRADE_HEADER,
  classifyBridgeCaller,
} from "./bridge-service-door.js";
import { adbExecOut } from "./adb-shell.js";
import { abortStartedResponse } from "./response-guard.js";

export const contentDownloadPath = (
  sessionId: string,
  ref: string,
  token: string,
) =>
  `/bridge/v1/control/${sessionId}/content/${ref}?token=${encodeURIComponent(token)}`;

const mintDownloadToken = () => randomBytes(32).toString("base64url");

/**
 * GETs `url` as a classic Node stream. Not `fetch`: on Node 22 a fetch body
 * that backpressure has paused asserts inside undici (`assert(!this.paused)`
 * in `Parser.finish`) when the server closes the connection — STF storage
 * answers `Connection: close` — and the uncaught assertion kills the whole
 * bridge (SR-T1-fix-1). Redirects are refused, as `redirect: "error"` did.
 */
export const httpGetStream = (url: URL, timeoutMs: number) =>
  new Promise<IncomingMessage>((resolve, reject) => {
    const get = url.protocol === "https:" ? httpsGet : httpGet;
    const request = get(url, { timeout: timeoutMs }, (response) => {
      const status = response.statusCode ?? 0;
      if (status >= 300 && status < 400) {
        response.resume();
        reject(
          Object.assign(new Error("storage redirect refused"), {
            code: "STF_COMMAND_FAILED",
          }),
        );
        return;
      }
      // The timeout covers the whole transfer, not only the headers.
      const deadline = setTimeout(
        () =>
          response.destroy(
            Object.assign(new Error("storage download timed out"), {
              code: "STF_COMMAND_FAILED",
            }),
          ),
        timeoutMs,
      );
      response.once("close", () => clearTimeout(deadline));
      resolve(response);
    });
    request.once("timeout", () =>
      request.destroy(
        Object.assign(new Error("storage timed out"), {
          code: "STF_COMMAND_FAILED",
        }),
      ),
    );
    request.once("error", () =>
      reject(
        Object.assign(new Error("storage unavailable"), {
          code: "STF_COMMAND_FAILED",
        }),
      ),
    );
  });

const tokenMatches = (presented: string, expected: string) => {
  if (presented.length === 0 || expected.length === 0) return false;
  const left = Buffer.from(presented);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
};

const PNG_SIGNATURE = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

export const assertPngCapture = (bytes: Buffer) => {
  if (
    bytes.length < PNG_SIGNATURE.length ||
    !bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)
  )
    throw Object.assign(new Error("screenshot capture empty"), {
      code: "STF_COMMAND_FAILED",
    });
  return bytes;
};

export type Phase5ContentKind = "logcat" | "screenshot" | "file";

type ContentRecord = {
  grant: Pick<
    Phase4TicketGrant,
    "controlSessionId" | "userId" | "instanceId" | "serial"
  >;
  kind: Phase5ContentKind;
  capability: Phase4Capability;
  fileName: string;
  contentType: string;
  path: string;
  size: number;
  token: string;
  createdAt: string;
  expiresAt: number;
};

const safeFileName = (value: string) => {
  if (/\r|\n/.test(value))
    throw Object.assign(new Error("header injection"), {
      code: "HEADER_INJECTION_REJECTED",
    });
  const safe = basename(value)
    .replace(/[^A-Za-z0-9._ -]/g, "_")
    .slice(0, 180);
  if (!safe || safe === "." || safe === "..")
    throw Object.assign(new Error("invalid filename"), {
      code: "PATH_INVALID",
    });
  return safe;
};

export const canonicalAndroidPath = (
  value: string,
  roots = ["/storage/emulated/0"],
) => {
  if (/\0|\r|\n/.test(value) || !value.startsWith("/"))
    throw Object.assign(new Error("invalid path"), { code: "PATH_INVALID" });
  if (value.split("/").includes(".."))
    throw Object.assign(new Error("path traversal"), {
      code: "PATH_TRAVERSAL_REJECTED",
    });
  // /sdcard is the path agents and people actually type; on every Android the
  // platform runs it is a symlink to the primary user's shared storage. Map the
  // prefix before normalizing, so the allowlist below still decides.
  const aliased =
    value === "/sdcard" || value.startsWith("/sdcard/")
      ? `/storage/emulated/0${value.slice("/sdcard".length)}`
      : value;
  const normalized = posix.normalize(aliased);
  if (
    !roots.some(
      (root) => normalized === root || normalized.startsWith(`${root}/`),
    )
  )
    throw Object.assign(new Error("path outside allowlist"), {
      code: "PATH_TRAVERSAL_REJECTED",
    });
  return normalized;
};

export const androidFileType = (value: {
  type?: unknown;
  kind?: unknown;
  mode?: unknown;
}) => {
  const label = String(value.type ?? value.kind ?? "").toLowerCase();
  const numericMode = typeof value.mode === "number" ? value.mode : Number.NaN;
  const modeType = Number.isFinite(numericMode) ? numericMode & 0o170000 : 0;
  const stringMode = typeof value.mode === "string" ? value.mode.trim() : "";
  if (
    label.includes("link") ||
    modeType === 0o120000 ||
    stringMode.startsWith("l")
  )
    return "symlink" as const;
  if (
    label.includes("dir") ||
    modeType === 0o040000 ||
    stringMode.startsWith("d")
  )
    return "directory" as const;
  if (
    label.includes("file") ||
    modeType === 0o100000 ||
    stringMode.startsWith("-")
  )
    return "file" as const;
  return "other" as const;
};

export class Phase5ContentRegistry {
  private readonly records = new Map<string, ContentRecord>();

  constructor(private readonly directory: string) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    for (const name of readdirSync(directory))
      rmSync(join(directory, name), { force: true });
  }

  private prune() {
    for (const [id, record] of this.records)
      if (record.expiresAt <= Date.now()) this.remove(id, record);
  }

  private remove(id: string, record = this.records.get(id)) {
    if (!record) return;
    this.records.delete(id);
    rmSync(record.path, { force: true });
  }

  async putBuffer(input: {
    grant: Phase4TicketGrant;
    kind: Phase5ContentKind;
    capability: Phase4Capability;
    fileName: string;
    contentType: string;
    bytes: Buffer;
    maxBytes: number;
    ttlMs?: number;
    maxItems?: number;
  }) {
    if (input.bytes.length > input.maxBytes)
      throw Object.assign(new Error("content too large"), {
        code: "CONTENT_TOO_LARGE",
      });
    const id = randomUUID();
    const target = join(this.directory, id);
    await import("node:fs/promises").then(({ writeFile }) =>
      writeFile(target, input.bytes, { mode: 0o600, flag: "wx" }),
    );
    return this.record(id, target, input, input.bytes.length);
  }

  async putUrl(input: {
    grant: Phase4TicketGrant;
    kind: Phase5ContentKind;
    capability: Phase4Capability;
    fileName: string;
    contentType: string;
    url: URL;
    maxBytes: number;
    ttlMs?: number;
    maxItems?: number;
  }) {
    if (!input.url.pathname.startsWith("/s/"))
      throw Object.assign(new Error("storage URL rejected"), {
        code: "TARGET_MISMATCH",
      });
    const response = await httpGetStream(input.url, 120_000);
    const declared = Number(response.headers["content-length"] ?? 0);
    const status = response.statusCode ?? 0;
    if (status < 200 || status >= 300 || declared > input.maxBytes) {
      response.resume();
      throw status < 200 || status >= 300
        ? Object.assign(new Error("storage unavailable"), {
            code: "STF_COMMAND_FAILED",
          })
        : Object.assign(new Error("content too large"), {
            code: "CONTENT_TOO_LARGE",
          });
    }
    return this.putStream({ ...input, source: response });
  }

  /**
   * Streams a body of unknown length to disk, enforcing maxBytes as it goes
   * rather than trusting a declared length. Used for storage fetches and for
   * the service door's automation uploads, which can be a 2 GiB APK.
   */
  async putStream(input: {
    grant: ContentRecord["grant"];
    kind: Phase5ContentKind;
    capability: Phase4Capability;
    fileName: string;
    contentType: string;
    source: Readable;
    maxBytes: number;
    ttlMs?: number;
    maxItems?: number;
  }) {
    const id = randomUUID();
    const target = join(this.directory, id);
    let size = 0;
    const { source } = input;
    source.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > input.maxBytes)
        source.destroy(
          Object.assign(new Error("content too large"), {
            code: "CONTENT_TOO_LARGE",
          }),
        );
    });
    try {
      await pipeline(
        source,
        createWriteStream(target, { mode: 0o600, flags: "wx" }),
      );
    } catch (error) {
      rmSync(target, { force: true });
      throw error;
    }
    return this.record(id, target, input, size);
  }

  /** Drops one record and its bytes, e.g. a one-shot upload once consumed. */
  discard(ref: string) {
    this.remove(ref);
  }

  private record(
    id: string,
    target: string,
    input: {
      grant: ContentRecord["grant"];
      kind: Phase5ContentKind;
      capability: Phase4Capability;
      fileName: string;
      contentType: string;
      ttlMs?: number;
      maxItems?: number;
    },
    size: number,
  ) {
    const now = Date.now();
    const record: ContentRecord = {
      grant: input.grant,
      kind: input.kind,
      capability: input.capability,
      fileName: safeFileName(input.fileName),
      contentType: input.contentType,
      path: target,
      size,
      token: mintDownloadToken(),
      createdAt: new Date(now).toISOString(),
      expiresAt: now + (input.ttlMs ?? 30 * 60_000),
    };
    this.records.set(id, record);
    this.prune();
    const matching = [...this.records].filter(
      ([, candidate]) =>
        candidate.kind === input.kind && this.matches(candidate, input.grant),
    );
    while (matching.length > (input.maxItems ?? Number.POSITIVE_INFINITY)) {
      const oldest = matching.shift();
      if (oldest) this.remove(oldest[0], oldest[1]);
    }
    return {
      ref: id,
      token: record.token,
      size,
      createdAt: record.createdAt,
      expiresAt: new Date(record.expiresAt).toISOString(),
    };
  }

  list(grant: Phase4TicketGrant, kind: Phase5ContentKind) {
    this.prune();
    return [...this.records].flatMap(([id, record]) =>
      record.kind === kind && this.matches(record, grant)
        ? [
            {
              id,
              capturedAt: record.createdAt,
              size: record.size,
              downloadRef: id,
            },
          ]
        : [],
    );
  }

  clear(grant: Phase4TicketGrant, kind: Phase5ContentKind) {
    for (const [id, record] of this.records)
      if (record.kind === kind && this.matches(record, grant))
        this.remove(id, record);
  }

  get(ref: string, grant: Phase4TicketGrant) {
    this.prune();
    const record = this.records.get(ref);
    if (!record)
      throw Object.assign(new Error("content expired"), {
        code: "CONTENT_RETENTION_EXPIRED",
      });
    if (
      !this.matches(record, grant) ||
      !grant.capabilities.includes(record.capability)
    )
      throw Object.assign(new Error("content target mismatch"), {
        code: "TARGET_MISMATCH",
      });
    return record;
  }

  /**
   * Looks up content the grant's user/device already owns, without requiring
   * the record's original capability. Push and install consume a file that was
   * stored under a different ticket than the one that now places it.
   */
  getOwned(ref: string, grant: Phase4TicketGrant) {
    this.prune();
    const record = this.records.get(ref);
    if (!record)
      throw Object.assign(new Error("content expired"), {
        code: "CONTENT_RETENTION_EXPIRED",
      });
    if (!this.matches(record, grant))
      throw Object.assign(new Error("content target mismatch"), {
        code: "TARGET_MISMATCH",
      });
    return record;
  }

  /**
   * The download URL carries this token so a GET does not need Origin, Referer
   * or a browser cookie. Possession of the token is the credential.
   */
  getByToken(ref: string, token: string) {
    this.prune();
    const record = this.records.get(ref);
    if (!record)
      throw Object.assign(new Error("content expired"), {
        code: "CONTENT_RETENTION_EXPIRED",
      });
    if (!tokenMatches(token, record.token))
      throw Object.assign(new Error("download token invalid"), {
        code: "CONTROL_TICKET_INVALID",
      });
    return record;
  }

  /**
   * Unattended jobs have no control session, so they look content up by the
   * Controller-published serial rather than a ticket grant.
   */
  getForSerial(ref: string, serial: string) {
    this.prune();
    const record = this.records.get(ref);
    if (!record)
      throw Object.assign(new Error("content expired"), {
        code: "CONTENT_RETENTION_EXPIRED",
      });
    if (record.grant.serial !== serial)
      throw Object.assign(new Error("content target mismatch"), {
        code: "TARGET_MISMATCH",
      });
    return record;
  }

  /**
   * Screenshots are an artifact the operator deliberately collects, so they
   * stay visible to the same user on the same device across reconnects —
   * leaving the workspace opens a new control session, which would otherwise
   * hide every shot taken moments earlier. Transient transfers stay pinned to
   * the control session. Ownership never widens past the user and device, so
   * a later owner of the same device never sees them.
   */
  private matches(record: ContentRecord, grant: ContentRecord["grant"]) {
    return (
      (record.kind === "screenshot" ||
        record.grant.controlSessionId === grant.controlSessionId) &&
      record.grant.userId === grant.userId &&
      record.grant.instanceId === grant.instanceId &&
      record.grant.serial === grant.serial
    );
  }
}

const reply = (response: ServerResponse, status: number, value: unknown) => {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  response.end(JSON.stringify(value));
};

const sendContent = async (
  response: ServerResponse,
  record: { contentType: string; size: number; fileName: string; path: string },
) => {
  response.writeHead(200, {
    "content-type": record.contentType,
    "content-length": String(record.size),
    "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(record.fileName)}`,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "content-security-policy": "sandbox",
  });
  await pipeline(
    (await import("node:fs")).createReadStream(record.path),
    response,
  );
};

const downloadErrorStatus = (code: string) =>
  code === "CONTROL_TICKET_INVALID"
    ? 401
    : code === "CONTENT_RETENTION_EXPIRED"
      ? 410
      : 403;

const captureErrorStatus = (code: string) =>
  code.startsWith("CONTROL_TICKET")
    ? code === "CONTROL_TICKET_INVALID"
      ? 401
      : 409
    : code === "CAPABILITY_UNSUPPORTED" ||
        code === "PERMISSION_REVOKED" ||
        code === "ORIGIN_NOT_ALLOWED" ||
        code === "TARGET_MISMATCH"
      ? 403
      : code === "PATH_INVALID"
        ? 400
        : code === "CONTENT_RETENTION_EXPIRED"
          ? 410
          : code === "CONTENT_TOO_LARGE" || code === "MESSAGE_TOO_LARGE"
            ? 413
            : 502;

export type Phase5ContentHandlerOptions = {
  platform: PlatformTicketClient;
  allowedOrigins: readonly string[];
  allowedHosts: readonly string[];
  registry: Phase5ContentRegistry;
  serviceKey?: string;
  adbHost?: string;
  adbPort?: number;
  capture?: (input: { serial: string }) => Promise<Buffer>;
  maxBytes?: number;
};

const handleScreenshotCapture = async (
  request: IncomingMessage,
  response: ServerResponse,
  sessionId: string,
  options: Phase5ContentHandlerOptions,
) => {
  const caller = classifyBridgeCaller(
    String(request.headers[BRIDGE_SERVICE_UPGRADE_HEADER] ?? ""),
    options.serviceKey,
  );
  if (caller === "rejected") {
    reply(response, 403, {
      error: { code: "CONTROL_TICKET_INVALID", message: "服务认证失败" },
    });
    return true;
  }
  if (caller !== "service") {
    reply(response, 403, {
      error: { code: "ORIGIN_NOT_ALLOWED", message: "截图来源不受信任" },
    });
    return true;
  }
  const authorization = String(request.headers.authorization ?? "");
  const ticket = authorization.startsWith("Redroid-Ticket ")
    ? authorization.slice("Redroid-Ticket ".length)
    : "";
  const webSessionToken = String(
    request.headers[BRIDGE_SERVICE_SESSION_HEADER] ?? "",
  );
  try {
    if (!webSessionToken)
      throw Object.assign(new Error("service session missing"), {
        code: "CONTROL_TICKET_INVALID",
      });
    const grant = await options.platform.consume(
      ticket,
      sessionId,
      webSessionToken,
    );
    if (!grant.capabilities.includes("screenshot"))
      throw Object.assign(new Error("missing screenshot capability"), {
        code: "CAPABILITY_UNSUPPORTED",
      });
    const capture =
      options.capture ??
      ((input: { serial: string }) =>
        adbExecOut({
          host: options.adbHost ?? "127.0.0.1",
          port: options.adbPort ?? 5037,
          serial: input.serial,
          command: "screencap -p",
          maxBytes: 32 * 1024 * 1024,
        }));
    const bytes = assertPngCapture(await capture({ serial: grant.serial }));
    const stored = await options.registry.putBuffer({
      grant,
      kind: "screenshot",
      capability: "screenshot.download",
      fileName: `screenshot-${Date.now()}.png`,
      contentType: "image/png",
      bytes,
      maxBytes: 32 * 1024 * 1024,
      maxItems: 50,
    });
    await options.platform.audit(grant, {
      action: "stf.control.screenshot-capture",
      result: "succeeded",
      metadata: { bytes: stored.size },
    });
    reply(response, 201, {
      data: {
        id: stored.ref,
        downloadUrl: contentDownloadPath(sessionId, stored.ref, stored.token),
        size: stored.size,
        contentType: "image/png",
        expiresAt: stored.expiresAt,
      },
    });
  } catch (error) {
    const parsed = phase4StableErrorSchema.safeParse(
      (error as { code?: unknown })?.code,
    );
    const code = parsed.success ? parsed.data : "STF_COMMAND_FAILED";
    reply(response, captureErrorStatus(code), {
      error: { code, message: "截图失败" },
    });
  }
  return true;
};

const readBody = async (
  request: IncomingMessage,
  maxBytes: number,
): Promise<Buffer> => {
  const size = Number(request.headers["content-length"] ?? 0);
  if (!Number.isSafeInteger(size) || size <= 0 || size > maxBytes)
    throw Object.assign(new Error("content too large"), {
      code: "MESSAGE_TOO_LARGE",
    });
  const chunks: Buffer[] = [];
  let received = 0;
  for await (const chunk of request) {
    const value = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    received += value.length;
    if (received > size)
      throw Object.assign(new Error("body longer than declared"), {
        code: "MESSAGE_TOO_LARGE",
      });
    chunks.push(value);
  }
  if (received !== size)
    throw Object.assign(new Error("body shorter than declared"), {
      code: "TRANSFER_CANCELED",
    });
  return Buffer.concat(chunks);
};

const handleContentStore = async (
  request: IncomingMessage,
  response: ServerResponse,
  sessionId: string,
  options: Phase5ContentHandlerOptions,
) => {
  const caller = classifyBridgeCaller(
    String(request.headers[BRIDGE_SERVICE_UPGRADE_HEADER] ?? ""),
    options.serviceKey,
  );
  if (caller === "rejected") {
    reply(response, 403, {
      error: { code: "CONTROL_TICKET_INVALID", message: "服务认证失败" },
    });
    return true;
  }
  if (caller !== "service") {
    reply(response, 403, {
      error: { code: "ORIGIN_NOT_ALLOWED", message: "上传来源不受信任" },
    });
    return true;
  }
  const authorization = String(request.headers.authorization ?? "");
  const ticket = authorization.startsWith("Redroid-Ticket ")
    ? authorization.slice("Redroid-Ticket ".length)
    : "";
  const webSessionToken = String(
    request.headers[BRIDGE_SERVICE_SESSION_HEADER] ?? "",
  );
  try {
    if (!webSessionToken)
      throw Object.assign(new Error("service session missing"), {
        code: "CONTROL_TICKET_INVALID",
      });
    const grant = await options.platform.consume(
      ticket,
      sessionId,
      webSessionToken,
    );
    const capability = grant.capabilities.includes("files.upload")
      ? ("files.upload" as const)
      : grant.capabilities.includes("apps.install")
        ? ("apps.install" as const)
        : null;
    if (!capability)
      throw Object.assign(new Error("missing upload capability"), {
        code: "CAPABILITY_UNSUPPORTED",
      });
    const maxBytes = options.maxBytes ?? 512 * 1024 * 1024;
    const bytes = await readBody(request, maxBytes);
    let fileName = "upload.bin";
    const rawName = String(request.headers["x-file-name"] ?? "").trim();
    if (rawName.length > 0) {
      let decoded: string;
      try {
        decoded = decodeURIComponent(rawName);
      } catch {
        throw Object.assign(new Error("file name encoding invalid"), {
          code: "PATH_INVALID",
        });
      }
      if (
        !decoded ||
        decoded.length > 255 ||
        decoded === "." ||
        decoded === ".." ||
        /[\0\r\n/]/.test(decoded)
      )
        throw Object.assign(new Error("file name unsupported"), {
          code: "PATH_INVALID",
        });
      fileName = decoded;
    }
    const stored = await options.registry.putBuffer({
      grant,
      kind: "file",
      capability,
      fileName,
      contentType:
        String(request.headers["content-type"] ?? "")
          .split(";")[0]
          ?.trim() || "application/octet-stream",
      bytes,
      maxBytes,
    });
    await options.platform.audit(grant, {
      action: "stf.control.file-store",
      result: "succeeded",
      metadata: { bytes: stored.size },
    });
    reply(response, 201, {
      data: {
        id: stored.ref,
        downloadUrl: contentDownloadPath(sessionId, stored.ref, stored.token),
        size: stored.size,
        expiresAt: stored.expiresAt,
      },
    });
  } catch (error) {
    const parsed = phase4StableErrorSchema.safeParse(
      (error as { code?: unknown })?.code,
    );
    const code = parsed.success ? parsed.data : "STF_COMMAND_FAILED";
    reply(response, captureErrorStatus(code), {
      error: { code, message: "内容上传失败" },
    });
  }
  return true;
};

export const handlePhase5Content = async (
  request: IncomingMessage,
  response: ServerResponse,
  options: Phase5ContentHandlerOptions,
) => {
  const url = new URL(request.url ?? "/", "http://bridge.internal");
  const screenshot = url.pathname.match(
    /^\/bridge\/v1\/control\/([0-9a-f-]{36})\/screenshot$/i,
  );
  if (request.method === "POST" && screenshot?.[1])
    return handleScreenshotCapture(request, response, screenshot[1], options);
  const store = url.pathname.match(
    /^\/bridge\/v1\/control\/([0-9a-f-]{36})\/content$/i,
  );
  if (request.method === "POST" && store?.[1])
    return handleContentStore(request, response, store[1], options);
  const match = url.pathname.match(
    /^\/bridge\/v1\/control\/([0-9a-f-]{36})\/content\/([0-9a-f-]{36})$/i,
  );
  if (request.method !== "GET" || !match?.[1] || !match[2]) return false;
  const offeredToken = url.searchParams.get("token");
  if (offeredToken !== null) {
    try {
      const record = options.registry.getByToken(match[2], offeredToken);
      await sendContent(response, record);
    } catch (error) {
      if (
        abortStartedResponse(response, "bridge.content.download-aborted", error)
      )
        return true;
      const parsed = phase4StableErrorSchema.safeParse(
        (error as { code?: unknown })?.code,
      );
      const code = parsed.success ? parsed.data : "STF_COMMAND_FAILED";
      reply(response, downloadErrorStatus(code), {
        error: { code, message: "内容下载失败" },
      });
    }
    return true;
  }
  let effectiveOrigin = request.headers.origin ?? "";
  if (!effectiveOrigin && request.headers.referer) {
    try {
      effectiveOrigin = new URL(request.headers.referer).origin;
    } catch {
      effectiveOrigin = "";
    }
  }
  const site = String(request.headers["sec-fetch-site"] ?? "").toLowerCase();
  /*
   * A same-origin GET carries no `Origin` header at all, and the gateway sends
   * `Referrer-Policy: no-referrer`, which strips the `Referer` fallback too —
   * so this route saw neither and rejected every download the console made.
   * `Sec-Fetch-Site` is the header that survives both, and a cross-site caller
   * cannot forge it: the browser, not the page, sets it. Requests that do carry
   * an origin are still checked against the allow-list, and a client that
   * offers no evidence at all — no origin, no fetch metadata — is still
   * refused rather than waved through.
   *
   * MCP and other service callers are not browsers, so the download URL minted
   * above carries its own token and never enters this gate.
   */
  const originAllowed = effectiveOrigin
    ? options.allowedOrigins.includes(effectiveOrigin)
    : site === "same-origin";
  const siteAllowed = site
    ? ["same-origin", "same-site"].includes(site)
    : Boolean(effectiveOrigin);
  if (
    !originAllowed ||
    !siteAllowed ||
    !options.allowedHosts.includes(
      String(request.headers.host ?? "").toLowerCase(),
    )
  ) {
    reply(response, 403, {
      error: { code: "ORIGIN_NOT_ALLOWED", message: "下载来源不受信任" },
    });
    return true;
  }
  try {
    const authorization = String(request.headers.authorization ?? "");
    const ticket = authorization.startsWith("Redroid-Ticket ")
      ? authorization.slice(15)
      : "";
    const webSessionToken = browserSessionToken(request.headers.cookie);
    if (!webSessionToken)
      throw Object.assign(new Error("browser session missing"), {
        code: "CONTROL_TICKET_INVALID",
      });
    const grant = await options.platform.consume(
      ticket,
      match[1],
      webSessionToken,
    );
    const record = options.registry.get(match[2], grant);
    await sendContent(response, record);
  } catch (error) {
    if (
      abortStartedResponse(response, "bridge.content.download-aborted", error)
    )
      return true;
    const parsed = phase4StableErrorSchema.safeParse(
      (error as { code?: unknown })?.code,
    );
    const code = parsed.success ? parsed.data : "STF_COMMAND_FAILED";
    reply(response, downloadErrorStatus(code), {
      error: { code, message: "内容下载失败" },
    });
  }
  return true;
};
