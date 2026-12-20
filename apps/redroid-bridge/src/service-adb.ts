/**
 * Ticket-less ADB for unattended jobs.
 *
 * The control channel still requires a ticket bound to an STF owner. Jobs must
 * not acquire that owner (ADR-018 §5), so they come through this door instead:
 * the same service-key header as T7, a Controller-published loopback serial,
 * and the bridge's own adb exec-out / sync. The key decides who may ask; the
 * serial allowlist decides which device they may touch.
 */

import { createReadStream } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { pipeline } from "node:stream/promises";

import {
  phase4StableErrorSchema,
  type Phase4TicketGrant,
} from "@redroid/redroid-contract";

import { adbExecOut, isLoopbackAdbSerial } from "./adb-shell.js";
import { abortStartedResponse } from "./response-guard.js";
import { adbSyncPush, type AdbSyncPushOptions } from "./adb-sync.js";
import {
  BRIDGE_SERVICE_UPGRADE_HEADER,
  classifyBridgeCaller,
} from "./bridge-service-door.js";
import {
  assertPngCapture,
  canonicalAndroidPath,
  type Phase5ContentRegistry,
} from "./phase5-content.js";

const CONTENT_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const serviceContentDownloadPath = (ref: string, token: string) =>
  `/bridge/v1/service/content/${ref}?token=${encodeURIComponent(token)}`;

export type ServiceAdbHandlerOptions = {
  serviceKey: string;
  adbHost: string;
  adbPort: number;
  registry?: Phase5ContentRegistry;
  exec?: (input: { serial: string; command: string }) => Promise<Buffer>;
  capture?: (input: { serial: string }) => Promise<Buffer>;
  push?: (options: AdbSyncPushOptions) => Promise<{ bytes: number }>;
  /** Upper bound for one automation upload (REDROID_BRIDGE_APK_MAX_BYTES). */
  maxUploadBytes?: number;
};

const SERVICE_CONTROL_SESSION = "00000000-0000-4000-8000-0000000000db";
const SERVICE_WEB_SESSION = "00000000-0000-4000-8000-0000000000dd";
const SERVICE_USER = "00000000-0000-4000-8000-0000000000dc";

const serviceGrant = (serial: string): Phase4TicketGrant => ({
  protocol: "redroid-control-v1",
  controlSessionId: SERVICE_CONTROL_SESSION,
  webSessionId: SERVICE_WEB_SESSION,
  userId: SERVICE_USER,
  authzVersion: 1,
  instanceId: serial,
  serial,
  capabilities: [
    "screenshot",
    "screenshot.download",
    "files.upload",
    "files.download",
    "apps.install",
  ],
  expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
  correlationId: "service-adb",
});

const reply = (response: ServerResponse, status: number, value: unknown) => {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  response.end(JSON.stringify(value));
};

const statusFor = (code: string) =>
  code === "CONTROL_TICKET_INVALID" ||
  code === "ORIGIN_NOT_ALLOWED" ||
  code === "ADB_TARGET_REJECTED" ||
  code === "TARGET_MISMATCH" ||
  code === "CAPABILITY_UNSUPPORTED"
    ? 403
    : code === "PATH_INVALID"
      ? 400
      : code === "MESSAGE_TOO_LARGE"
        ? 413
        : code === "CONTENT_RETENTION_EXPIRED"
          ? 410
          : 502;

const fail = (code: string, message: string) =>
  Object.assign(new Error(message), { code });

/**
 * A failure whose message is the device's own output (pm install, a push),
 * which the service caller needs to see: "应用安装失败" alone hid, on LAN, that
 * an API 33 device refused an APK built for API 34.
 */
const deviceFail = (message: string) =>
  Object.assign(new Error(message), {
    code: "STF_COMMAND_FAILED",
    exposeMessage: true,
  });

const admitService = (
  request: IncomingMessage,
  response: ServerResponse,
  options: ServiceAdbHandlerOptions,
): boolean => {
  const caller = classifyBridgeCaller(
    String(request.headers[BRIDGE_SERVICE_UPGRADE_HEADER] ?? ""),
    options.serviceKey,
  );
  if (caller === "rejected") {
    reply(response, 403, {
      error: { code: "CONTROL_TICKET_INVALID", message: "服务认证失败" },
    });
    return false;
  }
  if (caller !== "service") {
    reply(response, 403, {
      error: { code: "ORIGIN_NOT_ALLOWED", message: "来源不受信任" },
    });
    return false;
  }
  return true;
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
    if (size > maxBytes) throw fail("MESSAGE_TOO_LARGE", "请求体过大");
    chunks.push(value);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    throw fail("PATH_INVALID", "请求体不是有效 JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw fail("PATH_INVALID", "请求体不是对象");
  return parsed as Record<string, unknown>;
};

const requireSerial = (value: unknown): string => {
  if (typeof value !== "string" || value.trim() === "")
    throw fail("PATH_INVALID", "缺少 serial");
  if (!isLoopbackAdbSerial(value))
    throw fail("ADB_TARGET_REJECTED", "serial is not a loopback adb endpoint");
  return value;
};

const requireCommand = (value: unknown): string => {
  if (typeof value !== "string" || value.trim() === "")
    throw fail("PATH_INVALID", "缺少 command");
  return value;
};

const requireContentId = (value: unknown): string => {
  if (typeof value !== "string" || !CONTENT_ID.test(value))
    throw fail("PATH_INVALID", "content id 不是有效的 UUID");
  return value.toLowerCase();
};

const runExec = (
  options: ServiceAdbHandlerOptions,
  serial: string,
  command: string,
): Promise<Buffer> =>
  (
    options.exec ??
    ((input) =>
      adbExecOut({
        host: options.adbHost,
        port: options.adbPort,
        serial: input.serial,
        command: input.command,
        maxBytes: 32 * 1024 * 1024,
      }))
  )({ serial, command });

const handleCaught = (
  response: ServerResponse,
  error: unknown,
  fallback: string,
) => {
  if (abortStartedResponse(response, "bridge.service.response-aborted", error))
    return;
  const parsed = phase4StableErrorSchema.safeParse(
    (error as { code?: unknown })?.code,
  );
  const code = parsed.success ? parsed.data : "STF_COMMAND_FAILED";
  const exposed =
    (error as { exposeMessage?: unknown })?.exposeMessage === true &&
    error instanceof Error
      ? `${fallback}：${error.message.slice(0, 1000)}`
      : fallback;
  reply(response, statusFor(code), { error: { code, message: exposed } });
};

const handleShell = async (
  request: IncomingMessage,
  response: ServerResponse,
  options: ServiceAdbHandlerOptions,
) => {
  try {
    const body = await readJsonObject(request, 8 * 1024);
    const serial = requireSerial(body.serial);
    const command = requireCommand(body.command);
    const stdout = (await runExec(options, serial, command)).toString("utf8");
    reply(response, 200, { data: { stdout, exitCode: 0 } });
  } catch (error) {
    handleCaught(response, error, "shell 失败");
  }
  return true;
};

const handleExecOut = async (
  request: IncomingMessage,
  response: ServerResponse,
  options: ServiceAdbHandlerOptions,
) => {
  try {
    const body = await readJsonObject(request, 8 * 1024);
    const serial = requireSerial(body.serial);
    const command = requireCommand(body.command);
    const bytes = await runExec(options, serial, command);
    response.writeHead(200, {
      "content-type": "application/octet-stream",
      "content-length": String(bytes.length),
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    response.end(bytes);
  } catch (error) {
    handleCaught(response, error, "exec-out 失败");
  }
  return true;
};

const handleScreenshot = async (
  request: IncomingMessage,
  response: ServerResponse,
  options: ServiceAdbHandlerOptions,
) => {
  try {
    if (!options.registry) throw fail("STF_COMMAND_FAILED", "内容仓库不可用");
    const body = await readJsonObject(request, 8 * 1024);
    const serial = requireSerial(body.serial);
    const capture =
      options.capture ??
      ((input: { serial: string }) =>
        adbExecOut({
          host: options.adbHost,
          port: options.adbPort,
          serial: input.serial,
          command: "screencap -p",
          maxBytes: 32 * 1024 * 1024,
        }));
    const bytes = assertPngCapture(await capture({ serial }));
    const stored = await options.registry.putBuffer({
      grant: serviceGrant(serial),
      kind: "screenshot",
      capability: "screenshot.download",
      fileName: `screenshot-${Date.now()}.png`,
      contentType: "image/png",
      bytes,
      maxBytes: 32 * 1024 * 1024,
      maxItems: 50,
    });
    reply(response, 201, {
      data: {
        id: stored.ref,
        downloadUrl: serviceContentDownloadPath(stored.ref, stored.token),
        size: stored.size,
        contentType: "image/png",
        expiresAt: stored.expiresAt,
      },
    });
  } catch (error) {
    handleCaught(response, error, "截图失败");
  }
  return true;
};

const handlePush = async (
  request: IncomingMessage,
  response: ServerResponse,
  options: ServiceAdbHandlerOptions,
) => {
  try {
    if (!options.registry) throw fail("STF_COMMAND_FAILED", "内容仓库不可用");
    const body = await readJsonObject(request, 8 * 1024);
    const serial = requireSerial(body.serial);
    const contentId = requireContentId(body.contentId);
    if (typeof body.path !== "string")
      throw fail("PATH_INVALID", "缺少文件路径");
    const remotePath = canonicalAndroidPath(body.path);
    const record = options.registry.getForSerial(contentId, serial);
    const pushed = await (options.push ?? adbSyncPush)({
      host: options.adbHost,
      port: options.adbPort,
      serial,
      remotePath,
      source: createReadStream(record.path),
    });
    discardServiceUpload(options, contentId, record);
    reply(response, 201, {
      data: { path: remotePath, size: pushed.bytes, state: "uploaded" },
    });
  } catch (error) {
    handleCaught(response, error, "文件推送失败");
  }
  return true;
};

// Automation content is stored by the platform, not by a control session, so a
// batch job can install one APK on every target. The worker streams the bytes
// here once per device; the record is bound to that serial exactly like a
// screenshot taken through this door, and is discarded once it is installed or
// pushed. The gateway returns 403 for every POST under /bridge/v1/service/, so
// only the worker and the API on this host can reach it.
const SERVICE_UPLOAD_TTL_MS = 15 * 60_000;

const handleContentUpload = async (
  request: IncomingMessage,
  response: ServerResponse,
  options: ServiceAdbHandlerOptions,
) => {
  try {
    if (!options.registry) throw fail("STF_COMMAND_FAILED", "内容仓库不可用");
    const url = new URL(request.url ?? "/", "http://bridge.local");
    const serial = requireSerial(url.searchParams.get("serial"));
    const fileName = url.searchParams.get("fileName")?.trim() || "upload.bin";
    const maxBytes = options.maxUploadBytes ?? 2 * 1024 * 1024 * 1024;
    const declared = Number(request.headers["content-length"] ?? 0);
    if (declared > maxBytes) throw fail("CONTENT_TOO_LARGE", "上传内容过大");
    const stored = await options.registry.putStream({
      grant: serviceGrant(serial),
      kind: "file",
      capability: "files.upload",
      fileName,
      contentType: "application/octet-stream",
      source: request,
      maxBytes,
      ttlMs: SERVICE_UPLOAD_TTL_MS,
    });
    reply(response, 201, {
      data: { id: stored.ref, size: stored.size, expiresAt: stored.expiresAt },
    });
  } catch (error) {
    handleCaught(response, error, "上传内容失败");
  }
  return true;
};

const discardServiceUpload = (
  options: ServiceAdbHandlerOptions,
  contentId: string,
  record: { grant: { userId: string } },
) => {
  if (record.grant.userId === SERVICE_USER)
    options.registry?.discard(contentId);
};

const handleInstall = async (
  request: IncomingMessage,
  response: ServerResponse,
  options: ServiceAdbHandlerOptions,
) => {
  let remotePath = "";
  try {
    if (!options.registry) throw fail("STF_COMMAND_FAILED", "内容仓库不可用");
    const body = await readJsonObject(request, 8 * 1024);
    const serial = requireSerial(body.serial);
    const contentId = requireContentId(body.contentId);
    const record = options.registry.getForSerial(contentId, serial);
    remotePath = `/data/local/tmp/redroid-install-${contentId}.apk`;
    await (options.push ?? adbSyncPush)({
      host: options.adbHost,
      port: options.adbPort,
      serial,
      remotePath,
      source: createReadStream(record.path),
    });
    const installed = await runExec(
      options,
      serial,
      // pm writes the reason for a refusal to stderr; exec-out only returns
      // stdout, so without this the caller learns nothing about why.
      `pm install -r ${remotePath} 2>&1`,
    );
    const output = installed.toString("utf8");
    await runExec(options, serial, `rm -f ${remotePath}`).catch(
      () => undefined,
    );
    if (!/Success/i.test(output))
      throw deviceFail(output.trim() || "pm install 未返回 Success");
    discardServiceUpload(options, contentId, record);
    reply(response, 201, {
      data: { state: "installed", output: output.trim() },
    });
  } catch (error) {
    handleCaught(response, error, "应用安装失败");
  }
  return true;
};

const handleDownload = async (
  request: IncomingMessage,
  response: ServerResponse,
  ref: string,
  options: ServiceAdbHandlerOptions,
) => {
  const url = new URL(request.url ?? "/", "http://bridge.internal");
  const token = url.searchParams.get("token") ?? "";
  try {
    if (!options.registry) throw fail("STF_COMMAND_FAILED", "内容仓库不可用");
    const record = options.registry.getByToken(ref, token);
    response.writeHead(200, {
      "content-type": record.contentType,
      "content-length": String(record.size),
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox",
    });
    await pipeline(createReadStream(record.path), response);
  } catch (error) {
    handleCaught(response, error, "内容下载失败");
  }
  return true;
};

export const handleServiceAdb = async (
  request: IncomingMessage,
  response: ServerResponse,
  options: ServiceAdbHandlerOptions,
): Promise<boolean> => {
  const url = new URL(request.url ?? "/", "http://bridge.internal");
  const download = url.pathname.match(
    /^\/bridge\/v1\/service\/content\/([0-9a-f-]{36})$/i,
  );
  if (request.method === "GET" && download?.[1])
    return handleDownload(request, response, download[1], options);

  const routes: Record<
    string,
    (
      request: IncomingMessage,
      response: ServerResponse,
      options: ServiceAdbHandlerOptions,
    ) => Promise<boolean>
  > = {
    "/bridge/v1/service/adb/shell": handleShell,
    "/bridge/v1/service/adb/exec-out": handleExecOut,
    "/bridge/v1/service/adb/screenshot": handleScreenshot,
    "/bridge/v1/service/adb/file/push": handlePush,
    "/bridge/v1/service/adb/app/install": handleInstall,
    "/bridge/v1/service/adb/content": handleContentUpload,
  };
  const handler = request.method === "POST" ? routes[url.pathname] : undefined;
  if (!handler) return false;
  if (!admitService(request, response, options)) return true;
  return handler(request, response, options);
};
