import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";

import { WebSocket, WebSocketServer, type RawData } from "ws";
import {
  phase4ClientMessageSchema,
  phase4ServerMessageSchema,
  type Phase4Capability,
  type Phase4ClientMessage,
  type Phase4TicketGrant,
} from "@redroid/redroid-contract";

import { chooseControlSession } from "./bearer-session.js";
import {
  browserSessionToken,
  PlatformTicketClient,
} from "./platform-client.js";
import type { Phase4UploadRegistry } from "./phase4-upload.js";
import {
  BRIDGE_SERVICE_SESSION_HEADER,
  BRIDGE_SERVICE_UPGRADE_HEADER,
  serviceKeyMatches,
} from "./bridge-service-door.js";
import type { Phase5ContentRegistry } from "./phase5-content.js";
import {
  ACK_DEFERRED,
  GATEWAY_MESSAGE_TYPES,
  MESSAGE_GROUP,
  type DeviceChannel,
  type DeviceSession,
  type DeviceSessionFactory,
} from "./device-backend.js";
import { phase4ErrorCode, phase4ErrorReason } from "./device-shared.js";
import type { ScrcpyVideoProfile } from "./scrcpy-session.js";
import type { KeyConfirmationRequest } from "./remote-adb/connection.js";
import { createDeviceSessionFactory } from "./device-sessions.js";

export {
  BRIDGE_SERVICE_SESSION_HEADER,
  BRIDGE_SERVICE_UPGRADE_HEADER,
} from "./bridge-service-door.js";
// Device-side helpers live with the backends now; re-exported so existing
// importers (and the gateway tests) keep one entry point.
export {
  adbStableError,
  androidFailureReason,
  androidLogPriority,
  appClearDataFailureReason,
  appLaunchFailureReason,
  DEVICE_FACT_PROBE,
  deviceFactsFromProbe,
  developerModeEnabled,
  parseResolvedLauncherActivity,
  parseThirdPartyPackages,
  phase4ErrorReason,
  SHELL_INIT_MARKER,
  settingsShortcutTargets,
  shellComponentArgument,
  shellInitCommand,
  shellInitGate,
  transactionText,
} from "./device-shared.js";

export interface Phase4GatewayOptions {
  server: Server;
  platform: PlatformTicketClient;
  allowedOrigins: readonly string[];
  allowedHosts: readonly string[];
  /**
   * Lets the platform open a control channel of its own. Absent means only the
   * browser door exists, which is what every deployment had before this.
   */
  serviceKey?: string;
  maxMessageBytes?: number;
  maxBufferedBytes?: number;
  commandRatePerSecond?: number;
  validateIntervalMs?: number;
  adbHost?: string;
  adbPort?: number;
  uploadRegistry: Phase4UploadRegistry;
  contentRegistry: Phase5ContentRegistry;
  metrics?: (entry: Readonly<Record<string, unknown>>) => void;
  /** Opens the device side of a channel; the bridge's ADB backends when absent. */
  deviceSessions?: DeviceSessionFactory;
  /** scrcpy profile and encoder of the native screen (REDROID_BRIDGE_SCREEN_*). */
  screenProfile?: ScrcpyVideoProfile & { encoder?: string };
}

/**
 * A PTY sends one message per keystroke, so the 250ms sensitive-command
 * throttle cannot apply to it. Terminal input is budgeted in bytes instead:
 * typing is roughly 10 B/s and a few-KiB paste passes in one go, while a flood
 * still converges to the refill rate.
 */
const SHELL_INPUT_BUCKET_BYTES = 8 * 1024;
const SHELL_INPUT_REFILL_BYTES_PER_SECOND = 2 * 1024;

/** Refills the terminal-input bucket and charges one message against it. */
export const shellInputBudget = (
  tokens: number,
  refilledAt: number,
  now: number,
  cost: number,
): { allowed: boolean; tokens: number } => {
  const refilled = Math.min(
    SHELL_INPUT_BUCKET_BYTES,
    tokens +
      (Math.max(0, now - refilledAt) / 1_000) *
        SHELL_INPUT_REFILL_BYTES_PER_SECOND,
  );
  return cost > refilled
    ? { allowed: false, tokens: refilled }
    : { allowed: true, tokens: refilled - cost };
};

export const capabilityFor = (
  message: Phase4ClientMessage,
): Phase4Capability | null => {
  if (message.type === "session.ping") return null;
  if (message.type === "screen.configure") return "screen";
  if (message.type === "input.touch" || message.type === "input.key")
    return "input";
  if (
    message.type === "input.text" ||
    message.type === "input.keyboard" ||
    message.type === "device.rotate"
  )
    return "keyboard-rotation";
  if (message.type === "clipboard.get") return "clipboard.read";
  if (message.type === "clipboard.set") return "clipboard.write";
  if (message.type === "apps.list") return "apps.list";
  if (message.type === "app.launch") return "apps.launch";
  if (message.type === "settings.shortcut") return "apps.launch";
  if (message.type === "app.stop") return "apps.stop";
  if (message.type === "app.uninstall") return "apps.uninstall";
  if (message.type === "app.clear-data") return "apps.clear-data";
  if (message.type.startsWith("app.install")) return "apps.install";
  if (message.type.startsWith("shell.")) return "shell";
  if (message.type === "url.open") return "navigation";
  if (message.type === "remote-debug.open") return "remote-debug";
  if (message.type === "remote-debug.close") return "remote-debug.revoke";
  if (message.type === "logcat.export") return "logcat.export";
  if (message.type.startsWith("logcat.")) return "logcat";
  if (message.type.startsWith("screenshot.")) return "screenshot";
  if (message.type === "file.list") return "files.list";
  if (message.type === "file.download") return "files.download";
  if (message.type === "advanced-input.key") return "advanced-input";
  if (message.type === "port-forward.list") return "port-forward.list";
  if (message.type.startsWith("port-forward.")) return "port-forward";
  if (message.type === "device.reboot") return "device-reboot";
  if (message.type === "device.power-off") return "device-reboot";
  if (message.type === "store-account.list") return "store-account.list";
  if (message.type === "store-account.remove") return "store-account.remove";
  if (message.type === "store-account.add") return "store-account.add";
  if (
    message.type === "device-settings.get" ||
    message.type === "device-settings.set"
  )
    return `device-settings.${message.payload.setting}` as Phase4Capability;
  if (message.type === "device-info.get") return "device-info";
  return null;
};

const closeUpgrade = (socket: Duplex, status: number, code: string) => {
  socket.end(
    `HTTP/1.1 ${status} ${status === 401 ? "Unauthorized" : "Forbidden"}\r\n` +
      "Connection: close\r\nContent-Type: application/json\r\n\r\n" +
      JSON.stringify({ error: { code, message: "控制通道握手失败" } }),
  );
};

export const parsePhase4Upgrade = (
  request: Pick<IncomingMessage, "url" | "headers">,
  allowedOrigins: readonly string[],
  allowedHosts: readonly string[],
  serviceKey?: string,
):
  | {
      ok: true;
      controlSessionId: string;
      ticket: string;
      caller: "browser" | "service";
    }
  | { ok: false; status: number; code: string } => {
  const url = new URL(request.url ?? "/", "http://bridge.internal");
  const match = url.pathname.match(/^\/ws\/v1\/control\/([0-9a-f-]{36})$/i);
  const sessionChoice = chooseControlSession({
    origin: request.headers.origin,
    cookie: request.headers.cookie,
    authorization: Array.isArray(request.headers.authorization)
      ? request.headers.authorization[0]
      : request.headers.authorization,
  });
  const bearerUpgrade = sessionChoice.kind === "bearer";
  if (!match?.[1] || (url.search.length > 0 && !bearerUpgrade))
    return { ok: false, status: 404, code: "CONTROL_TICKET_INVALID" };
  if (sessionChoice.kind === "invalid-bearer")
    return { ok: false, status: 401, code: "CONTROL_TICKET_INVALID" };
  const presentedKey = String(
    request.headers[BRIDGE_SERVICE_UPGRADE_HEADER] ?? "",
  );
  const caller: "browser" | "service" = serviceKeyMatches(
    presentedKey,
    serviceKey,
  )
    ? "service"
    : "browser";
  // A wrong key is not a browser falling back: something presented a credential
  // and got it wrong, and letting it through the browser door would hide that.
  if (caller === "browser" && presentedKey.length > 0)
    return { ok: false, status: 403, code: "CONTROL_TICKET_INVALID" };
  if (caller === "browser" && !bearerUpgrade) {
    const origin = request.headers.origin ?? "";
    const host = String(request.headers.host ?? "").toLowerCase();
    if (!allowedOrigins.includes(origin) || !allowedHosts.includes(host))
      return { ok: false, status: 403, code: "ORIGIN_NOT_ALLOWED" };
  }
  const protocols = String(request.headers["sec-websocket-protocol"] ?? "")
    .split(",")
    .map((value) => value.trim());
  if (!protocols.includes("redroid-control-v1"))
    return {
      ok: false,
      status: 403,
      code: "PROTOCOL_MESSAGE_UNSUPPORTED",
    };
  const encodedTicket = protocols.find((value) =>
    value.startsWith("redroid-ticket."),
  );
  const protocolTicket = encodedTicket?.slice("redroid-ticket.".length) ?? "";
  const ticket =
    protocolTicket ||
    (bearerUpgrade ? (url.searchParams.get("ticket") ?? "") : "");
  if (!ticket)
    return { ok: false, status: 401, code: "CONTROL_TICKET_INVALID" };
  return { ok: true, controlSessionId: match[1], ticket, caller };
};

export const attachPhase4Gateway = (options: Phase4GatewayOptions) => {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: options.maxMessageBytes ?? 64 * 1024,
    handleProtocols: (protocols) =>
      protocols.has("redroid-control-v1") ? "redroid-control-v1" : false,
  });
  const active = new Map<string, WebSocket>();
  /** Per session: shows a remote-ADB key confirmation in its workspace. */
  const keyConfirmers = new Map<
    string,
    (payload: KeyConfirmationRequest) => boolean
  >();
  const maxBuffered = options.maxBufferedBytes ?? 2 * 1024 * 1024;
  const rate = options.commandRatePerSecond ?? 120;

  options.server.on("upgrade", (request, socket, head) => {
    void (async () => {
      const parsed = parsePhase4Upgrade(
        request,
        options.allowedOrigins,
        options.allowedHosts,
        options.serviceKey,
      );
      if (!parsed.ok) return closeUpgrade(socket, parsed.status, parsed.code);
      // Same token either way - the session the ticket was issued for. Only
      // where it is carried differs, because a server has no cookie jar.
      const sessionChoice = chooseControlSession({
        origin: request.headers.origin,
        cookie: request.headers.cookie,
        authorization: Array.isArray(request.headers.authorization)
          ? request.headers.authorization[0]
          : request.headers.authorization,
      });
      const webSessionToken =
        parsed.caller === "service"
          ? String(request.headers[BRIDGE_SERVICE_SESSION_HEADER] ?? "")
          : sessionChoice.kind === "bearer"
            ? sessionChoice.token
            : browserSessionToken(request.headers.cookie);
      if (!webSessionToken)
        return closeUpgrade(socket, 401, "CONTROL_TICKET_INVALID");
      try {
        const grant = await options.platform.consume(
          parsed.ticket,
          parsed.controlSessionId,
          webSessionToken,
        );
        wss.handleUpgrade(request, socket, head, (client: WebSocket) => {
          wss.emit("connection", client, request, grant);
        });
      } catch (error) {
        closeUpgrade(
          socket,
          401,
          phase4ErrorCode(error, "CONTROL_TICKET_INVALID"),
        );
      }
    })();
  });

  wss.on(
    "connection",
    (
      client: WebSocket,
      _request: IncomingMessage,
      grant: Phase4TicketGrant,
    ) => {
      const previous = active.get(grant.controlSessionId);
      if (previous && previous !== client)
        previous.close(4009, "replaced_by_new_connection");
      active.set(grant.controlSessionId, client);
      const deviceSessions =
        options.deviceSessions ??
        createDeviceSessionFactory({
          remoteAdb: options.platform,
          native: {
            adb: {
              host: options.adbHost ?? "127.0.0.1",
              port: options.adbPort ?? 5038,
            },
            uploadRegistry: options.uploadRegistry,
            contentRegistry: options.contentRegistry,
          },
          ...(options.screenProfile
            ? {
                screen: {
                  profile: {
                    maxSize: options.screenProfile.maxSize,
                    bitRate: options.screenProfile.bitRate,
                    maxFps: options.screenProfile.maxFps,
                  },
                  ...(options.screenProfile.encoder
                    ? { videoEncoder: options.screenProfile.encoder }
                    : {}),
                },
              }
            : {}),
        });
      const channelClosed = new AbortController();
      let session: DeviceSession | null = null;
      let lastSequence = -1;
      let lastValidatedAt = 0;
      let messageQueue = Promise.resolve();
      let windowStarted = Date.now();
      let commandCount = 0;
      const lastSensitiveAction = new Map<string, number>();
      let shellInputTokens = SHELL_INPUT_BUCKET_BYTES;
      let shellInputRefilledAt = Date.now();
      let lastClientHeartbeat = Date.now();
      const connectedAt = Date.now();

      // The platform holds the lease (SR-T28): its own grant check is the
      // whole authority.
      const validateAuthority = () => options.platform.validate(grant);

      const sendJson = (value: unknown) => {
        if (client.bufferedAmount > maxBuffered) {
          client.close(4013, "slow_consumer");
          return;
        }
        const encoded = JSON.stringify(phase4ServerMessageSchema.parse(value));
        if (Buffer.byteLength(encoded) > 256 * 1024) {
          client.close(1009, "outgoing_message_too_large");
          return;
        }
        if (client.readyState === WebSocket.OPEN) client.send(encoded);
      };
      const ack = (
        message: Phase4ClientMessage,
        payload: Record<string, unknown> = {},
      ) =>
        sendJson({
          version: 1,
          type: "command.ack",
          replyTo: message.id,
          sequence: message.sequence,
          payload: { accepted: true, ...payload },
        });
      const fail = (
        message: { id?: string; sequence?: number },
        code: string,
        text: string,
      ) =>
        sendJson({
          version: 1,
          type: "command.error",
          ...(message.id ? { replyTo: message.id } : {}),
          ...(message.sequence !== undefined
            ? { sequence: message.sequence }
            : {}),
          error: { code, message: text },
        });
      const event = (type: string, payload: unknown) =>
        sendJson({ version: 1, type, payload });
      // SR-T26: the native relay asks here. Only a channel that may use
      // remote debugging gets the dialog.
      const confirmAdbKey = (payload: KeyConfirmationRequest) => {
        if (!grant.capabilities.includes("remote-debug")) return false;
        event("adb-key.confirmation-required", payload);
        return true;
      };
      keyConfirmers.set(grant.controlSessionId, confirmAdbKey);
      const audit = (
        action: string,
        metadata?: Record<string, string | number | boolean | null>,
        result: "succeeded" | "canceled" = "succeeded",
      ) =>
        options.platform.audit(grant, {
          action,
          result,
          metadata,
        });
      const auditFailure = async (
        message: Phase4ClientMessage,
        errorCode: string,
      ) => {
        const action =
          message.type === "clipboard.get"
            ? "stf.control.clipboard-read"
            : message.type === "clipboard.set"
              ? "stf.control.clipboard-write"
              : message.type === "app.install" ||
                  message.type === "app.install.cancel"
                ? "stf.control.app-install"
                : message.type === "app.launch"
                  ? "stf.control.app-launch"
                  : message.type === "app.stop"
                    ? "stf.control.app-stop"
                    : message.type === "app.uninstall"
                      ? "stf.control.app-uninstall"
                      : message.type === "app.clear-data"
                        ? "stf.control.app-clear-data"
                        : message.type === "shell.open"
                          ? "stf.control.shell-open"
                          : message.type === "shell.close"
                            ? "stf.control.shell-close"
                            : message.type === "shell.input"
                              ? "stf.control.shell-command"
                              : message.type === "url.open"
                                ? "stf.control.url-open"
                                : message.type === "remote-debug.open"
                                  ? "stf.control.remote-debug-open"
                                  : message.type === "remote-debug.close"
                                    ? "stf.control.remote-debug-close"
                                    : message.type.startsWith("logcat.")
                                      ? `stf.control.${message.type.replace(".", "-")}`
                                      : message.type.startsWith("screenshot.")
                                        ? `stf.control.${message.type.replace(".", "-")}`
                                        : message.type.startsWith("file.")
                                          ? `stf.control.${message.type.replace(".", "-")}`
                                          : message.type.startsWith(
                                                "port-forward.",
                                              )
                                            ? `stf.control.${message.type.replace(".", "-")}`
                                            : message.type === "device.reboot"
                                              ? "stf.control.android-reboot"
                                              : message.type.startsWith(
                                                    "device-settings.",
                                                  )
                                                ? "stf.control.device-setting"
                                                : message.type.startsWith(
                                                      "store-account.",
                                                    )
                                                  ? `stf.control.${message.type.replace(".", "-")}`
                                                  : message.type ===
                                                      "advanced-input.key"
                                                    ? "stf.control.advanced-input"
                                                    : null;
        if (!action) return;
        const metadata:
          Record<string, string | number | boolean | null> | undefined =
          "packageName" in message.payload
            ? { packageName: String(message.payload.packageName) }
            : "shellSessionId" in message.payload
              ? { shellSessionId: String(message.payload.shellSessionId) }
              : undefined;
        await options.platform.audit(grant, {
          action,
          result: "failed",
          errorCode,
          metadata,
        });
      };
      /** Error reply, failure audit and revocation for one command. */
      const failCommand = async (
        message: Phase4ClientMessage,
        error: unknown,
      ) => {
        const code = phase4ErrorCode(error, "STF_COMMAND_FAILED");
        options.metrics?.({
          event: "bridge.command.error",
          sessionId: grant.controlSessionId,
          command: message.type,
          code,
        });
        await auditFailure(message, code).catch(() =>
          client.close(1011, "audit_unavailable"),
        );
        fail(message, code, phase4ErrorReason(error));
        if (
          [
            "CONTROL_SESSION_NOT_ACTIVE",
            "OWNER_MISMATCH",
            "PERMISSION_REVOKED",
            "FEATURE_DISABLED",
            "TARGET_MISMATCH",
          ].includes(code)
        )
          queueMicrotask(() => client.close(4003, "authorization_revoked"));
      };
      const channel: DeviceChannel = {
        grant,
        emit: event,
        sendBinary: (frame) => {
          client.send(frame, { binary: true });
          return true;
        },
        bufferedAmount: () => client.bufferedAmount,
        audit,
        metrics: (entry) => options.metrics?.(entry),
        signal: channelClosed.signal,
        reply: (message, payload) => ack(message, payload),
        fail: (message, error) => {
          void failCommand(message, error).catch(() =>
            client.close(1011, "command_queue_failed"),
          );
        },
        close: (code, reason) => client.close(code, reason),
      };

      const validationTimer = setInterval(() => {
        if (Date.now() - lastClientHeartbeat > 40_000) {
          client.close(4008, "heartbeat_timeout");
          return;
        }
        void validateAuthority().catch(() =>
          client.close(4003, "authorization_revoked"),
        );
      }, options.validateIntervalMs ?? 2_000);

      void deviceSessions
        .open(channel)
        .then(async (opened) => {
          session = opened;
          event("session.ready", {
            sessionId: grant.controlSessionId,
            instanceId: grant.instanceId,
            serial: grant.serial,
            capabilities: grant.capabilities,
            screen: opened.ready.screen,
            screenFormats: opened.ready.screenFormats,
          });

          client.on("message", (raw: RawData, binary: boolean) => {
            messageQueue = messageQueue
              .then(async () => {
                if (
                  binary ||
                  Buffer.byteLength(raw.toString()) >
                    (options.maxMessageBytes ?? 64 * 1024)
                )
                  return fail(
                    {},
                    "MESSAGE_TOO_LARGE",
                    "控制消息格式或大小不受支持",
                  );
                let message: Phase4ClientMessage;
                try {
                  message = phase4ClientMessageSchema.parse(
                    JSON.parse(raw.toString()),
                  );
                } catch {
                  return fail(
                    {},
                    "PROTOCOL_MESSAGE_UNSUPPORTED",
                    "控制消息不符合 v1 schema",
                  );
                }
                if (message.sequence <= lastSequence)
                  return fail(
                    message,
                    "SEQUENCE_REPLAYED",
                    "命令 sequence 已处理",
                  );
                lastSequence = message.sequence;
                const now = Date.now();
                if (now - windowStarted >= 1_000) {
                  windowStarted = now;
                  commandCount = 0;
                }
                if (++commandCount > rate)
                  return fail(message, "RATE_LIMITED", "控制命令过快");
                const capability = capabilityFor(message);
                if (capability && !grant.capabilities.includes(capability))
                  return fail(
                    message,
                    "CAPABILITY_UNSUPPORTED",
                    "ticket 未授权该能力",
                  );
                if (message.type === "shell.input") {
                  // Terminal keystrokes are budgeted by volume; the discrete
                  // shell.open/close/resize commands stay on the throttle below.
                  const budget = shellInputBudget(
                    shellInputTokens,
                    shellInputRefilledAt,
                    now,
                    Buffer.byteLength(message.payload.data),
                  );
                  shellInputTokens = budget.tokens;
                  shellInputRefilledAt = now;
                  if (!budget.allowed)
                    return fail(message, "RATE_LIMITED", "终端输入过快");
                } else if (
                  capability &&
                  [
                    "clipboard.read",
                    "clipboard.write",
                    "apps.install",
                    "shell",
                  ].includes(capability)
                ) {
                  const previousAction =
                    lastSensitiveAction.get(capability) ?? 0;
                  if (now - previousAction < 250)
                    return fail(message, "RATE_LIMITED", "敏感控制命令过快");
                  lastSensitiveAction.set(capability, now);
                }
                try {
                  if (now - lastValidatedAt >= 250) {
                    await validateAuthority();
                    lastValidatedAt = Date.now();
                  }
                  const commandStartedAt = Date.now();
                  switch (message.type) {
                    case "session.ping":
                      lastClientHeartbeat = Date.now();
                      ack(message, { serverTime: new Date().toISOString() });
                      break;
                    case "app.install.status":
                      ack(message, {
                        transfers: options.uploadRegistry.list(grant),
                      });
                      break;
                    default: {
                      const group = MESSAGE_GROUP[message.type];
                      if (!group)
                        throw Object.assign(new Error("message has no group"), {
                          code: "PROTOCOL_MESSAGE_UNSUPPORTED",
                        });
                      const payload =
                        await opened.groups[group].handle(message);
                      if (payload !== ACK_DEFERRED) ack(message, payload);
                    }
                  }
                  options.metrics?.({
                    event: "bridge.command.latency",
                    sessionId: grant.controlSessionId,
                    command: message.type,
                    latencyMs: Date.now() - commandStartedAt,
                  });
                } catch (error) {
                  await failCommand(message, error);
                }
              })
              .catch(() => client.close(1011, "command_queue_failed"));
          });
        })
        .catch((error) => {
          fail(
            {},
            phase4ErrorCode(error, "STF_WORKER_UNAVAILABLE"),
            "设备连接失败",
          );
          client.close(1011, "worker_unavailable");
        });

      client.on("close", () => {
        clearInterval(validationTimer);
        // The backends converge on abort (screen, logcat, forwards, shells,
        // worker); close() is idempotent and covers a session that opened.
        channelClosed.abort();
        const opened = session as DeviceSession | null;
        if (opened)
          for (const backend of new Set(Object.values(opened.groups)))
            void backend.close("session-closed").catch(() => undefined);
        if (active.get(grant.controlSessionId) === client)
          active.delete(grant.controlSessionId);
        if (keyConfirmers.get(grant.controlSessionId) === confirmAdbKey)
          keyConfirmers.delete(grant.controlSessionId);
        options.metrics?.({
          event: "bridge.control.disconnected",
          sessionId: grant.controlSessionId,
          durationMs: Date.now() - connectedAt,
          droppedFrames: opened?.stats?.().droppedFrames ?? 0,
        });
      });
    },
  );

  return {
    close: () => wss.close(),
    activeConnections: () => active.size,
    /**
     * 03 §3.3 teardown: closes the session's control channel as released
     * (4003). The channel's own close handler frees its device side.
     */
    teardown: (controlSessionId: string): number => {
      const client = active.get(controlSessionId);
      if (!client) return 0;
      client.close(4003, "released");
      return 1;
    },
    /** False when the session has no control channel that may be asked. */
    confirmAdbKey: (
      controlSessionId: string,
      payload: KeyConfirmationRequest,
    ): boolean => keyConfirmers.get(controlSessionId)?.(payload) ?? false,
  };
};
