import type { IncomingMessage, ServerResponse } from "node:http";
import { createReadStream } from "node:fs";
import { posix } from "node:path";

import {
  phase4StableErrorSchema,
  type Phase4TicketGrant,
} from "@redroid/redroid-contract";

import { adbExecOut } from "./adb-shell.js";
import {
  adbSyncPull,
  adbSyncPush,
  type AdbSyncPullOptions,
  type AdbSyncPushOptions,
} from "./adb-sync.js";
import {
  canonicalAndroidPath,
  contentDownloadPath,
  type Phase5ContentRegistry,
} from "./phase5-content.js";
import {
  BRIDGE_SERVICE_SESSION_HEADER,
  BRIDGE_SERVICE_UPGRADE_HEADER,
  classifyBridgeCaller,
} from "./bridge-service-door.js";
import {
  chooseControlSession,
  presentedControlTicket,
} from "./bearer-session.js";
import {
  browserSessionToken,
  type PlatformTicketClient,
} from "./platform-client.js";

/**
 * Matches the `maxDownloadBytes` the `workspace.files` flag documents, so a
 * push and a pull have the same ceiling.
 */
export const DEFAULT_PHASE5_FILE_MAX_BYTES = 512 * 1024 * 1024;

/**
 * One push per control session. adb sync holds the transport for the whole
 * transfer, and two concurrent pushes on one device only make both slower.
 */
export class Phase5FileUploadGate {
  private readonly active = new Set<string>();

  start(sessionId: string) {
    if (this.active.has(sessionId))
      throw Object.assign(new Error("upload concurrency limit"), {
        code: "BACKPRESSURE_LIMIT",
      });
    this.active.add(sessionId);
  }

  finish(sessionId: string) {
    this.active.delete(sessionId);
  }
}

const uploadError = (code: string, message: string) =>
  Object.assign(new Error(message), { code });

/**
 * The name is a single path component, never a path: a slash here would let a
 * caller escape the directory the browser is showing even though the directory
 * itself is checked against the allowlist.
 */
export const uploadFileName = (value: string): string => {
  const name = value.trim();
  if (!name || name.length > 255)
    throw uploadError("PATH_INVALID", "文件名长度不受支持");
  if (name === "." || name === "..")
    throw uploadError("PATH_INVALID", "文件名不受支持");
  if (/[\0\r\n/]/.test(name))
    throw uploadError("PATH_INVALID", "文件名包含非法字符");
  return name;
};

const decodeHeader = (value: unknown): string => {
  const raw = String(value ?? "");
  try {
    return decodeURIComponent(raw);
  } catch {
    throw uploadError("PATH_INVALID", "请求头编码无效");
  }
};

const reply = (response: ServerResponse, status: number, value: unknown) => {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  response.end(JSON.stringify(value));
};

const statusFor = (code: string) =>
  code.startsWith("CONTROL_TICKET")
    ? code === "CONTROL_TICKET_INVALID"
      ? 401
      : 409
    : code === "CAPABILITY_UNSUPPORTED" ||
        code === "PERMISSION_REVOKED" ||
        code === "ORIGIN_NOT_ALLOWED" ||
        code === "TARGET_MISMATCH"
      ? 403
      : code === "MESSAGE_TOO_LARGE" || code === "CONTENT_TOO_LARGE"
        ? 413
        : code === "PATH_INVALID" ||
            code === "PATH_TRAVERSAL_REJECTED" ||
            code === "SYMLINK_REJECTED"
          ? 400
          : code === "CONTENT_RETENTION_EXPIRED"
            ? 410
            : code === "BACKPRESSURE_LIMIT" || code === "RATE_LIMITED"
              ? 429
              : 502;

type FileHandlerOptions = {
  platform: PlatformTicketClient;
  allowedOrigins: readonly string[];
  allowedHosts: readonly string[];
  gate: Phase5FileUploadGate;
  adbHost: string;
  adbPort: number;
  maxBytes?: number;
  serviceKey?: string;
  registry?: Phase5ContentRegistry;
  /** Injectable so the request handling can be tested without an adb server. */
  push?: (options: AdbSyncPushOptions) => Promise<{ bytes: number }>;
  pull?: (options: AdbSyncPullOptions) => Promise<Buffer>;
  exec?: (input: { serial: string; command: string }) => Promise<Buffer>;
};

const admitCaller = (
  request: IncomingMessage,
  response: ServerResponse,
  options: FileHandlerOptions,
): { sessionToken: string } | "handled" => {
  const caller = classifyBridgeCaller(
    String(request.headers[BRIDGE_SERVICE_UPGRADE_HEADER] ?? ""),
    options.serviceKey,
  );
  if (caller === "rejected") {
    reply(response, 403, {
      error: { code: "CONTROL_TICKET_INVALID", message: "服务认证失败" },
    });
    return "handled";
  }
  if (caller === "service") {
    return {
      sessionToken: String(
        request.headers[BRIDGE_SERVICE_SESSION_HEADER] ?? "",
      ),
    };
  }
  const origin = request.headers.origin ?? "";
  const host = String(request.headers.host ?? "").toLowerCase();
  if (
    !options.allowedOrigins.includes(origin) ||
    !options.allowedHosts.includes(host)
  ) {
    reply(response, 403, {
      error: { code: "ORIGIN_NOT_ALLOWED", message: "上传来源不受信任" },
    });
    return "handled";
  }
  return { sessionToken: browserSessionToken(request.headers.cookie) ?? "" };
};

const readJsonObject = async (
  request: IncomingMessage,
  maxBytes: number,
): Promise<Record<string, unknown>> => {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const value = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += value.length;
    if (size > maxBytes) throw uploadError("MESSAGE_TOO_LARGE", "请求体过大");
    chunks.push(value);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    throw uploadError("PATH_INVALID", "请求体不是有效 JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw uploadError("PATH_INVALID", "请求体不是对象");
  return parsed as Record<string, unknown>;
};

const handleFilePull = async (
  request: IncomingMessage,
  response: ServerResponse,
  sessionId: string,
  options: FileHandlerOptions,
) => {
  const admitted = admitCaller(request, response, options);
  if (admitted === "handled") return true;
  const authorization = String(request.headers.authorization ?? "");
  const ticket = authorization.startsWith("Redroid-Ticket ")
    ? authorization.slice("Redroid-Ticket ".length)
    : "";
  let grant: Phase4TicketGrant | null = null;
  let held: string | null = null;
  let remotePath = "";
  try {
    if (!options.registry)
      throw uploadError("STF_COMMAND_FAILED", "内容仓库不可用");
    const body = await readJsonObject(request, 8 * 1024);
    if (typeof body.path !== "string")
      throw uploadError("PATH_INVALID", "缺少文件路径");
    remotePath = canonicalAndroidPath(body.path);
    if (!admitted.sessionToken)
      throw uploadError("CONTROL_TICKET_INVALID", "会话缺失");
    grant = await options.platform.consume(
      ticket,
      sessionId,
      admitted.sessionToken,
    );
    options.gate.start(grant.controlSessionId);
    held = grant.controlSessionId;
    if (!grant.capabilities.includes("files.download"))
      throw uploadError("CAPABILITY_UNSUPPORTED", "缺少文件下载能力");
    const maxBytes = options.maxBytes ?? DEFAULT_PHASE5_FILE_MAX_BYTES;
    const bytes = await (options.pull ?? adbSyncPull)({
      host: options.adbHost,
      port: options.adbPort,
      serial: grant.serial,
      remotePath,
      maxBytes,
    });
    const stored = await options.registry.putBuffer({
      grant,
      kind: "file",
      capability: "files.download",
      fileName: posix.basename(remotePath),
      contentType: "application/octet-stream",
      bytes,
      maxBytes,
    });
    await options.platform.audit(grant, {
      action: "stf.control.file-download",
      result: "succeeded",
      metadata: { path: remotePath, bytes: stored.size },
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
    if (grant)
      await options.platform
        .audit(grant, {
          action: "stf.control.file-download",
          result: "failed",
          errorCode: code,
          metadata: { path: remotePath },
        })
        .catch(() => {});
    reply(response, statusFor(code), {
      error: { code, message: "文件拉取失败" },
    });
  } finally {
    if (held) options.gate.finish(held);
  }
  return true;
};

const CONTENT_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const requireContentId = (value: unknown): string => {
  if (typeof value !== "string" || !CONTENT_ID.test(value))
    throw uploadError("PATH_INVALID", "content id 不是有效的 UUID");
  return value.toLowerCase();
};

const consumeServiceGrant = async (
  request: IncomingMessage,
  sessionId: string,
  options: FileHandlerOptions,
  admitted: { sessionToken: string },
) => {
  if (!admitted.sessionToken)
    throw uploadError("CONTROL_TICKET_INVALID", "会话缺失");
  const authorization = String(request.headers.authorization ?? "");
  const ticket = authorization.startsWith("Redroid-Ticket ")
    ? authorization.slice("Redroid-Ticket ".length)
    : "";
  return options.platform.consume(ticket, sessionId, admitted.sessionToken);
};

const handleFilePushFromContent = async (
  request: IncomingMessage,
  response: ServerResponse,
  sessionId: string,
  options: FileHandlerOptions,
) => {
  const admitted = admitCaller(request, response, options);
  if (admitted === "handled") return true;
  let grant: Phase4TicketGrant | null = null;
  let held: string | null = null;
  let remotePath = "";
  try {
    if (!options.registry)
      throw uploadError("STF_COMMAND_FAILED", "内容仓库不可用");
    const body = await readJsonObject(request, 8 * 1024);
    const contentId = requireContentId(body.contentId);
    if (typeof body.path !== "string")
      throw uploadError("PATH_INVALID", "缺少文件路径");
    remotePath = canonicalAndroidPath(body.path);
    grant = await consumeServiceGrant(request, sessionId, options, admitted);
    options.gate.start(grant.controlSessionId);
    held = grant.controlSessionId;
    if (!grant.capabilities.includes("files.upload"))
      throw uploadError("CAPABILITY_UNSUPPORTED", "缺少文件上传能力");
    const record = options.registry.getOwned(contentId, grant);
    const pushed = await (options.push ?? adbSyncPush)({
      host: options.adbHost,
      port: options.adbPort,
      serial: grant.serial,
      remotePath,
      source: createReadStream(record.path),
    });
    await options.platform.audit(grant, {
      action: "stf.control.file-upload",
      result: "succeeded",
      metadata: { path: remotePath, bytes: pushed.bytes },
    });
    reply(response, 201, {
      data: { path: remotePath, size: pushed.bytes, state: "uploaded" },
    });
  } catch (error) {
    const parsed = phase4StableErrorSchema.safeParse(
      (error as { code?: unknown })?.code,
    );
    const code = parsed.success ? parsed.data : "STF_COMMAND_FAILED";
    if (grant)
      await options.platform
        .audit(grant, {
          action: "stf.control.file-upload",
          result: "failed",
          errorCode: code,
          metadata: { path: remotePath },
        })
        .catch(() => {});
    reply(response, statusFor(code), {
      error: { code, message: "文件推送失败" },
    });
  } finally {
    if (held) options.gate.finish(held);
  }
  return true;
};

const handleAppInstallFromContent = async (
  request: IncomingMessage,
  response: ServerResponse,
  sessionId: string,
  options: FileHandlerOptions,
) => {
  const admitted = admitCaller(request, response, options);
  if (admitted === "handled") return true;
  let grant: Phase4TicketGrant | null = null;
  let held: string | null = null;
  let remotePath = "";
  try {
    if (!options.registry)
      throw uploadError("STF_COMMAND_FAILED", "内容仓库不可用");
    const body = await readJsonObject(request, 8 * 1024);
    const contentId = requireContentId(body.contentId);
    grant = await consumeServiceGrant(request, sessionId, options, admitted);
    options.gate.start(grant.controlSessionId);
    held = grant.controlSessionId;
    if (!grant.capabilities.includes("apps.install"))
      throw uploadError("CAPABILITY_UNSUPPORTED", "缺少应用安装能力");
    const record = options.registry.getOwned(contentId, grant);
    remotePath = `/data/local/tmp/redroid-install-${contentId}.apk`;
    const exec =
      options.exec ??
      ((input: { serial: string; command: string }) =>
        adbExecOut({
          host: options.adbHost,
          port: options.adbPort,
          serial: input.serial,
          command: input.command,
          maxBytes: 1024 * 1024,
        }));
    await (options.push ?? adbSyncPush)({
      host: options.adbHost,
      port: options.adbPort,
      serial: grant.serial,
      remotePath,
      source: createReadStream(record.path),
    });
    const installed = await exec({
      serial: grant.serial,
      command: `pm install -r ${remotePath}`,
    });
    const output = installed.toString("utf8");
    await exec({
      serial: grant.serial,
      command: `rm -f ${remotePath}`,
    }).catch(() => undefined);
    if (!/Success/i.test(output))
      throw uploadError(
        "STF_COMMAND_FAILED",
        output.trim() || "pm install 未返回 Success",
      );
    await options.platform.audit(grant, {
      action: "stf.control.app-install",
      result: "succeeded",
      metadata: { bytes: record.size },
    });
    reply(response, 201, {
      data: { state: "installed", output: output.trim() },
    });
  } catch (error) {
    const parsed = phase4StableErrorSchema.safeParse(
      (error as { code?: unknown })?.code,
    );
    const code = parsed.success ? parsed.data : "STF_COMMAND_FAILED";
    if (grant)
      await options.platform
        .audit(grant, {
          action: "stf.control.app-install",
          result: "failed",
          errorCode: code,
          metadata: { path: remotePath },
        })
        .catch(() => {});
    reply(response, statusFor(code), {
      error: { code, message: "应用安装失败" },
    });
  } finally {
    if (held) options.gate.finish(held);
  }
  return true;
};

/**
 * `POST /bridge/v1/control/:sessionId/file` — streams the request body onto the
 * device with adb sync. The body is never buffered on the bridge, so an upload
 * costs one socket rather than disk space, and a client that disconnects
 * mid-transfer tears the adb connection down with it.
 *
 * `POST /bridge/v1/control/:sessionId/file/pull` stores the device file in the
 * content registry and returns a download URL that carries its own token.
 */
export const handlePhase5FileUpload = async (
  request: IncomingMessage,
  response: ServerResponse,
  options: FileHandlerOptions,
) => {
  const url = new URL(request.url ?? "/", "http://bridge.internal");
  const pullMatch = url.pathname.match(
    /^\/bridge\/v1\/control\/([0-9a-f-]{36})\/file\/pull$/i,
  );
  if (request.method === "POST" && pullMatch?.[1])
    return handleFilePull(request, response, pullMatch[1], options);
  const pushMatch = url.pathname.match(
    /^\/bridge\/v1\/control\/([0-9a-f-]{36})\/file\/push$/i,
  );
  if (request.method === "POST" && pushMatch?.[1])
    return handleFilePushFromContent(request, response, pushMatch[1], options);
  const installMatch = url.pathname.match(
    /^\/bridge\/v1\/control\/([0-9a-f-]{36})\/app\/install$/i,
  );
  if (request.method === "POST" && installMatch?.[1])
    return handleAppInstallFromContent(
      request,
      response,
      installMatch[1],
      options,
    );
  const match = url.pathname.match(
    /^\/bridge\/v1\/control\/([0-9a-f-]{36})\/file$/i,
  );
  if (request.method !== "POST" || !match?.[1]) return false;
  const sessionChoice = chooseControlSession({
    origin: request.headers.origin,
    cookie: request.headers.cookie,
    authorization: request.headers.authorization,
  });
  const serviceHeader = request.headers[BRIDGE_SERVICE_UPGRADE_HEADER];
  const bearerUpload =
    sessionChoice.kind === "bearer" &&
    (serviceHeader === undefined || serviceHeader === "");
  if (
    sessionChoice.kind === "invalid-bearer" &&
    (serviceHeader === undefined || serviceHeader === "")
  ) {
    reply(response, 401, {
      error: { code: "CONTROL_TICKET_INVALID", message: "会话令牌无效" },
    });
    return true;
  }
  let sessionToken = "";
  if (bearerUpload && sessionChoice.kind === "bearer") {
    sessionToken = sessionChoice.token;
  } else {
    const admitted = admitCaller(request, response, options);
    if (admitted === "handled") return true;
    sessionToken = admitted.sessionToken;
  }
  const size = Number(request.headers["content-length"] ?? 0);
  const maxBytes = options.maxBytes ?? DEFAULT_PHASE5_FILE_MAX_BYTES;
  if (!Number.isSafeInteger(size) || size <= 0 || size > maxBytes) {
    reply(response, 413, {
      error: { code: "MESSAGE_TOO_LARGE", message: "文件大小不受支持" },
    });
    return true;
  }
  const authorization = String(request.headers.authorization ?? "");
  const ticket = bearerUpload
    ? presentedControlTicket({
        origin: request.headers.origin,
        authorization,
        ticketQuery: url.searchParams.get("ticket"),
      })
    : authorization.startsWith("Redroid-Ticket ")
      ? authorization.slice("Redroid-Ticket ".length)
      : "";
  let grant: Phase4TicketGrant | null = null;
  let held: string | null = null;
  let remotePath = "";
  try {
    const directory = canonicalAndroidPath(
      decodeHeader(request.headers["x-target-dir"]),
    );
    const fileName = uploadFileName(
      decodeHeader(request.headers["x-file-name"]),
    );
    remotePath = canonicalAndroidPath(posix.join(directory, fileName));
    if (!sessionToken)
      throw uploadError("CONTROL_TICKET_INVALID", "会话缺失");
    grant = await options.platform.consume(
      ticket,
      match[1],
      sessionToken,
    );
    options.gate.start(grant.controlSessionId);
    held = grant.controlSessionId;
    if (!grant.capabilities.includes("files.upload"))
      throw uploadError("CAPABILITY_UNSUPPORTED", "缺少文件上传能力");
    let received = 0;
    const body = (async function* () {
      for await (const chunk of request) {
        received += chunk.length;
        if (received > size)
          throw uploadError("MESSAGE_TOO_LARGE", "请求体超过声明长度");
        yield chunk as Buffer;
      }
      if (received !== size)
        throw uploadError("TRANSFER_CANCELED", "请求体长度与声明不一致");
    })();
    const pushed = await (options.push ?? adbSyncPush)({
      host: options.adbHost,
      port: options.adbPort,
      serial: grant.serial,
      remotePath,
      source: body,
    });
    await options.platform.audit(grant, {
      action: "stf.control.file-upload",
      result: "succeeded",
      metadata: { path: remotePath, bytes: pushed.bytes },
    });
    reply(response, 201, {
      data: { path: remotePath, size: pushed.bytes, state: "uploaded" },
    });
  } catch (error) {
    const parsed = phase4StableErrorSchema.safeParse(
      (error as { code?: unknown })?.code,
    );
    const code = parsed.success ? parsed.data : "STF_COMMAND_FAILED";
    if (grant)
      await options.platform
        .audit(grant, {
          action: "stf.control.file-upload",
          result: code === "TRANSFER_CANCELED" ? "canceled" : "failed",
          errorCode: code,
          metadata: { path: remotePath },
        })
        .catch(() => {});
    reply(response, statusFor(code), {
      error: { code, message: "文件上传失败" },
    });
  } finally {
    if (held) options.gate.finish(held);
  }
  return true;
};
