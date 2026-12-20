/**
 * A DevicePort that reaches the device the way this process is supposed to:
 * through the STF bridge.
 *
 * The bridge is the component that owns server-side ADB - it speaks the host
 * protocol directly against serials the Controller published. Driving a device
 * from here means asking it, not spawning an adb of our own, which would put a
 * second opinion about device access into the system.
 *
 * Shell and clipboard still go over the control websocket: they fit a 64 KiB
 * frame. Screenshots and file transfer do not, so those calls mint the same
 * kind of ticket and then use the bridge's content HTTP routes instead of
 * stuffing bytes into a command.ack.
 *
 * Every call is its own short-lived channel: mint a ticket for the control
 * session, do the work, take the answer, close. An HTTP request handles one
 * tool call, so there is no session to keep alive and nothing to leak if the
 * caller walks away.
 */

import { randomUUID } from "node:crypto";

import {
  pngDimensions,
  type CapturedScreenshot,
  type ContentTransfer,
  type DevicePort,
  type ShellResult,
} from "@redroid/mcp-tools";

import { type BridgeSocket, connectWebSocket } from "./ws-client.js";

/** Capabilities each operation needs the ticket to carry. */
const SHELL_CAPABILITIES = ["shell"] as const;
const CLIPBOARD_READ_CAPABILITIES = ["clipboard.read"] as const;
const CLIPBOARD_WRITE_CAPABILITIES = ["clipboard.write"] as const;

export interface BridgeTicket {
  ticket: string;
  /** Where the bridge said its control channel lives for this ticket. */
  websocketPath: string;
}

export interface BridgeDeviceDeps {
  /** Mints a one-time ticket for the control session holding this endpoint. */
  issueTicket(
    endpoint: string,
    capabilities: readonly string[],
  ): Promise<BridgeTicket>;
  /** The bridge's HTTP base URL; the control channel is ws:// on the same host. */
  bridgeBaseUrl: string;
  /**
   * Origin for links handed back to a client. Server fetches stay on
   * `bridgeBaseUrl`. Unset means withhold the link instead of returning an
   * address the client cannot reach.
   */
  publicBaseUrl?: string;
  /** The key the platform already uses for the bridge's REST surface. */
  serviceKey: string;
  /** The session the ticket belongs to. A server has no cookie to put it in. */
  sessionToken: string;
  connect?: (
    url: string,
    protocols: string[],
    headers: Record<string, string>,
  ) => BridgeSocket;
  /** Injectable so content-channel tests do not need a listening bridge. */
  fetch?: (input: string | URL, init?: RequestInit) => Promise<Response>;
}

interface AckPayload {
  accepted?: boolean;
  output?: string;
  truncated?: boolean;
  text?: string;
  [key: string]: unknown;
}

const defaultConnect = (
  url: string,
  protocols: string[],
  headers: Record<string, string>,
): BridgeSocket => connectWebSocket(url, protocols, headers);

/**
 * Sends one command and resolves with its ack payload.
 *
 * Only acks and errors are correlated. Some bridge commands answer with an
 * asynchronous event instead, and those are deliberately not used here: a
 * correlation rule that lives in the sender rather than the protocol is a rule
 * that drifts.
 */
async function sendOne(
  deps: BridgeDeviceDeps,
  endpoint: string,
  capabilities: readonly string[],
  type: string,
  payload: Record<string, unknown>,
  timeoutMs: number,
): Promise<AckPayload> {
  const { ticket, websocketPath } = await deps.issueTicket(
    endpoint,
    capabilities,
  );
  const connect = deps.connect ?? defaultConnect;
  const base = new URL(deps.bridgeBaseUrl);
  base.protocol = base.protocol === "https:" ? "wss:" : "ws:";
  const socket = connect(
    new URL(websocketPath, base).toString(),
    ["redroid-control-v1", `redroid-ticket.${ticket}`],
    {
      "x-redroid-bridge-key": deps.serviceKey,
      "x-redroid-session": deps.sessionToken,
    },
  );

  return new Promise<AckPayload>((resolve, reject) => {
    const messageId = `msg_${randomUUID().replaceAll("-", "")}`;
    let settled = false;
    const finish = (error: Error | null, value?: AckPayload) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(readyTimer);
      try {
        socket.close();
      } catch {
        /* closing a socket that never opened is not a failure */
      }
      if (error) reject(error);
      else resolve(value ?? {});
    };
    const timer = setTimeout(
      () => finish(new Error(`bridge 命令 ${type} 超时`)),
      timeoutMs,
    );
    // Waiting for session.ready and waiting for the command's ack fail for
    // different reasons (the device worker never attached vs. the command
    // hung), so a channel that never becomes ready says so instead of
    // surfacing later as a command timeout or a 4008 heartbeat close.
    const readyTimeoutMs = Math.min(timeoutMs, SESSION_READY_TIMEOUT_MS);
    const readyTimer = setTimeout(() => {
      if (!commandSent)
        finish(
          new Error(
            `BRIDGE_SESSION_NOT_READY: bridge 控制通道 ${readyTimeoutMs}ms 内未就绪，命令 ${type} 未发出`,
          ),
        );
    }, readyTimeoutMs);

    // The bridge attaches its message listener only after the worker connects,
    // then announces that with session.ready. A command sent on the socket
    // open is dropped, and with no session.ping the channel is closed at 40s
    // (4008 heartbeat_timeout) having never run the command.
    let commandSent = false;
    const sendCommand = () => {
      if (commandSent || settled) return;
      commandSent = true;
      socket.send(
        JSON.stringify({
          version: 1,
          id: messageId,
          sequence: 1,
          type,
          payload,
        }),
      );
    };
    socket.on("message", (raw: Buffer | string) => {
      let message: {
        type?: string;
        replyTo?: string;
        payload?: AckPayload;
        error?: { code?: string; message?: string };
      };
      try {
        message = JSON.parse(raw.toString()) as typeof message;
      } catch {
        return;
      }
      if (message.type === "session.ready") {
        sendCommand();
        return;
      }
      if (message.replyTo && message.replyTo !== messageId) return;
      if (message.type === "command.ack") finish(null, message.payload ?? {});
      else if (message.type === "command.error")
        finish(
          new Error(
            `${message.error?.code ?? "BRIDGE_COMMAND_FAILED"}: ${
              message.error?.message ?? "bridge 拒绝了该命令"
            }`,
          ),
        );
    });
    socket.on("error", (error: Error) => finish(error));
    socket.on("close", (code: number, reason: Buffer) =>
      finish(
        new Error(
          `bridge 控制通道关闭（${code}${
            reason.length > 0 ? ` ${reason.toString()}` : ""
          }）`,
        ),
      ),
    );
  });
}

// Long enough for the bridge to attach the STF device worker on a busy host,
// well inside the bridge's 40s heartbeat close.
const SESSION_READY_TIMEOUT_MS = 15_000;

const SESSION_FROM_PATH =
  /\/control\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;

const sessionIdFromPath = (websocketPath: string): string => {
  const match = websocketPath.match(SESSION_FROM_PATH);
  if (!match?.[1])
    throw new Error(`无法从控制通道路径解析会话: ${websocketPath}`);
  return match[1];
};

const objectRecord = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("bridge 返回了非对象响应");
  return value as Record<string, unknown>;
};

const stringField = (value: unknown, name: string): string => {
  if (typeof value !== "string" || value.trim() === "")
    throw new Error(`bridge 响应缺少 ${name}`);
  return value;
};

const numberField = (value: unknown, name: string): number => {
  if (typeof value !== "number" || !Number.isFinite(value))
    throw new Error(`bridge 响应缺少 ${name}`);
  return value;
};

const failHttp = async (
  response: Response,
  fallback: string,
): Promise<never> => {
  const text = await response.text();
  try {
    const parsed = objectRecord(JSON.parse(text) as unknown);
    const error = objectRecord(parsed.error ?? {});
    const code =
      typeof error.code === "string" && error.code.length > 0
        ? error.code
        : "BRIDGE_COMMAND_FAILED";
    const message =
      typeof error.message === "string" && error.message.length > 0
        ? error.message
        : fallback;
    throw new Error(`${code}: ${message}`);
  } catch (error) {
    if (error instanceof Error && error.message.includes(": ")) throw error;
    throw new Error(`${fallback}（HTTP ${response.status}）`);
  }
};

const serviceHeaders = (
  deps: BridgeDeviceDeps,
  ticket: string,
  extra?: HeadersInit,
): Headers => {
  const headers = new Headers(extra);
  headers.set("x-redroid-bridge-key", deps.serviceKey);
  headers.set("x-redroid-session", deps.sessionToken);
  headers.set("authorization", `Redroid-Ticket ${ticket}`);
  return headers;
};

const fetchBridge = (
  deps: BridgeDeviceDeps,
  input: string | URL,
  init: RequestInit,
): Promise<Response> => (deps.fetch ?? globalThis.fetch)(input, init);

const servicePost = async (
  deps: BridgeDeviceDeps,
  endpoint: string,
  capabilities: readonly string[],
  pathSuffix: string,
  timeoutMs: number,
  extra?: { json?: Record<string, unknown> },
): Promise<{ sessionId: string; body: Record<string, unknown> }> => {
  const issued = await deps.issueTicket(endpoint, capabilities);
  const sessionId = sessionIdFromPath(issued.websocketPath);
  const headers = serviceHeaders(
    deps,
    issued.ticket,
    extra?.json ? { "content-type": "application/json" } : undefined,
  );
  const response = await fetchBridge(
    deps,
    new URL(`/bridge/v1/control/${sessionId}${pathSuffix}`, deps.bridgeBaseUrl),
    {
      method: "POST",
      headers,
      body: extra?.json ? JSON.stringify(extra.json) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    },
  );
  if (!response.ok) await failHttp(response, `bridge ${pathSuffix} 失败`);
  const payload = objectRecord(JSON.parse(await response.text()) as unknown);
  return { sessionId, body: objectRecord(payload.data ?? {}) };
};

/** Where this process fetches the bytes. Never handed to a client. */
const internalDownloadUrl = (
  deps: BridgeDeviceDeps,
  downloadUrl: string,
): string => new URL(downloadUrl, deps.bridgeBaseUrl).toString();

/**
 * Where a client fetches the bytes. An absolute path replaces the base path,
 * so `https://platform.example` plus `/bridge/v1/...` keeps the token query.
 * Empty when no public origin is configured.
 */
const clientDownloadUrl = (
  deps: BridgeDeviceDeps,
  downloadUrl: string,
): string => {
  const base = deps.publicBaseUrl?.trim();
  if (!base) return "";
  return new URL(
    downloadUrl,
    base.endsWith("/") ? base : `${base}/`,
  ).toString();
};

export function createBridgeDevicePort(deps: BridgeDeviceDeps): DevicePort {
  return {
    async shell(endpoint, command, timeoutMs): Promise<ShellResult> {
      const ack = await sendOne(
        deps,
        endpoint,
        SHELL_CAPABILITIES,
        "shell.command",
        { command, timeoutMs },
        timeoutMs + 5_000,
      );
      const output = typeof ack.output === "string" ? ack.output : "";
      // The bridge reports its own truncation. Saying so beats handing back a
      // fragment that reads like the whole answer.
      return {
        stdout: ack.truncated
          ? `[bridge 已截断输出，只保留末尾部分]\n${output}`
          : output,
        // One-shot shell over the bridge carries output, not an exit status.
        exitCode: 0,
      };
    },
    async clipboardGet(endpoint) {
      const ack = await sendOne(
        deps,
        endpoint,
        CLIPBOARD_READ_CAPABILITIES,
        "clipboard.get",
        {},
        20_000,
      );
      return typeof ack.text === "string" ? ack.text : "";
    },
    async clipboardSet(endpoint, text) {
      await sendOne(
        deps,
        endpoint,
        CLIPBOARD_WRITE_CAPABILITIES,
        "clipboard.set",
        { text },
        20_000,
      );
    },
    // Bytes travel on the content routes, not on the 64 KiB control frame.
    // execOut / push / pull / install stay absent: those names mean a local
    // path on the machine running the server, which this process does not have.
    async captureScreenshot(endpoint, timeoutMs): Promise<CapturedScreenshot> {
      const { body } = await servicePost(
        deps,
        endpoint,
        ["screenshot"],
        "/screenshot",
        timeoutMs,
      );
      const relativeUrl = stringField(body.downloadUrl, "downloadUrl");
      const downloaded = await fetchBridge(
        deps,
        internalDownloadUrl(deps, relativeUrl),
        { signal: AbortSignal.timeout(timeoutMs) },
      );
      if (!downloaded.ok) await failHttp(downloaded, "截图下载失败");
      const png = Buffer.from(await downloaded.arrayBuffer());
      const { width, height } = pngDimensions(png);
      return {
        png,
        downloadUrl: clientDownloadUrl(deps, relativeUrl),
        width,
        height,
        contentId: stringField(body.id, "id"),
      };
    },
    async pullContent(
      endpoint,
      remotePath,
      timeoutMs,
    ): Promise<ContentTransfer> {
      const { body } = await servicePost(
        deps,
        endpoint,
        ["files.download"],
        "/file/pull",
        timeoutMs,
        { json: { path: remotePath } },
      );
      return {
        id: stringField(body.id, "id"),
        downloadUrl: clientDownloadUrl(
          deps,
          stringField(body.downloadUrl, "downloadUrl"),
        ),
        size: numberField(body.size, "size"),
      };
    },
    async pushContent(endpoint, contentId, remotePath, timeoutMs) {
      const { body } = await servicePost(
        deps,
        endpoint,
        ["files.upload"],
        "/file/push",
        timeoutMs,
        { json: { contentId, path: remotePath } },
      );
      return stringField(body.path, "path");
    },
    async installContent(endpoint, contentId, timeoutMs) {
      const { body } = await servicePost(
        deps,
        endpoint,
        ["apps.install"],
        "/app/install",
        timeoutMs,
        { json: { contentId } },
      );
      return stringField(body.output, "output");
    },
  };
}
