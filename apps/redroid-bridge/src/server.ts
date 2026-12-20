import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { timingSafeEqual } from "node:crypto";

import {
  StfContractError,
  stfBatchDeviceStatusRequestSchema,
} from "@redroid/redroid-contract";

import type { BridgeStatus } from "./bridge-status.js";
import type { PlatformTicketClient } from "./platform-client.js";
import { attachPhase4Gateway } from "./phase4-gateway.js";
import { abortStartedResponse, logResponseFailure } from "./response-guard.js";
import { handlePhase4Upload, Phase4UploadRegistry } from "./phase4-upload.js";
import {
  handlePhase5Content,
  Phase5ContentRegistry,
} from "./phase5-content.js";
import { handleServiceAdb } from "./service-adb.js";
import {
  handlePhase5FileUpload,
  Phase5FileUploadGate,
} from "./phase5-file-upload.js";
import { StreamHub } from "./service-stream.js";
import type {
  BridgeScreenRuntime,
  BridgeStreamRuntime,
} from "./runtime-limits.js";
import type { DeviceInventory } from "./device-inventory.js";
import {
  RemoteAdbError,
  type RemoteAdbRegistry,
} from "./remote-adb/registry.js";

export interface StfBridgeServerOptions {
  /** Answers `/health` and `/internal/v1/capabilities`. */
  status: BridgeStatus;
  serviceKey: string;
  host?: string;
  port?: number;
  phase4?: {
    platform: PlatformTicketClient;
    allowedOrigins: readonly string[];
    allowedHosts: readonly string[];
    transferDirectory: string;
    apkMaxBytes: number;
    fileMaxBytes: number;
    maxMessageBytes: number;
    maxBufferedBytes: number;
    commandRatePerSecond: number;
    adbHost: string;
    adbPort: number;
    /** scrcpy profile of the native screen; the 01 §5.3 default when absent. */
    screenProfile?: BridgeScreenRuntime;
  };
  stream?: BridgeStreamRuntime;
  /** The remote-ADB relay; its routes answer 503 when absent. */
  remoteAdb?: RemoteAdbRegistry;
  /** The 5038 device list behind the device routes (03 §3.2). */
  inventory: DeviceInventory;
  /** Set by startStfBridgeServer: closes a session's channel and stream. */
  teardown?: {
    channels(controlSessionId: string): number;
    streams(controlSessionId: string): number;
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REMOTE_ADB_ENDPOINT = /^\/internal\/v1\/remote-adb\/endpoints\/([^/]+)$/;
const CONTROL_SESSION_TEARDOWN =
  /^\/internal\/v1\/control-sessions\/([^/]+):teardown$/;

/** PUT body of 03 §3.4; null when malformed. */
const remoteAdbOpenInput = (value: unknown) => {
  if (typeof value !== "object" || value === null) return null;
  const { serial, userId, port, ...rest } = value as Record<string, unknown>;
  if (
    Object.keys(rest).length > 0 ||
    typeof serial !== "string" ||
    typeof userId !== "string" ||
    !UUID.test(userId) ||
    typeof port !== "number" ||
    !Number.isInteger(port)
  )
    return null;
  return { serial, userId, port };
};

const json = (response: ServerResponse, status: number, value: unknown) => {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  response.end(JSON.stringify(value));
};

const safeEqual = (left: string, right: string) => {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
};

const body = async (request: IncomingMessage) => {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const value = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += value.length;
    if (size > 1_048_576)
      throw new StfContractError("VALIDATION_FAILED", "请求体过大", 413);
    chunks.push(value);
  }
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new StfContractError("VALIDATION_FAILED", "请求体不是有效 JSON", 400);
  }
};

export const createStfBridgeServer = (
  options: StfBridgeServerOptions,
  uploadRegistry?: Phase4UploadRegistry,
  contentRegistry?: Phase5ContentRegistry,
  streamHub?: StreamHub,
) => {
  if (options.serviceKey.length < 32)
    throw new Error("Bridge service key must be at least 32 characters");
  const fileUploadGate = new Phase5FileUploadGate();
  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    try {
      if (streamHub && (await streamHub.handleHttp(request, response))) return;
      if (
        options.phase4 &&
        contentRegistry &&
        (await handleServiceAdb(request, response, {
          serviceKey: options.serviceKey,
          adbHost: options.phase4.adbHost,
          adbPort: options.phase4.adbPort,
          registry: contentRegistry,
          maxUploadBytes: options.phase4.apkMaxBytes,
        }))
      )
        return;
      if (
        options.phase4 &&
        contentRegistry &&
        (await handlePhase5Content(request, response, {
          platform: options.phase4.platform,
          allowedOrigins: options.phase4.allowedOrigins,
          allowedHosts: options.phase4.allowedHosts,
          registry: contentRegistry,
          serviceKey: options.serviceKey,
          adbHost: options.phase4.adbHost,
          adbPort: options.phase4.adbPort,
          maxBytes: options.phase4.fileMaxBytes,
        }))
      )
        return;
      if (
        options.phase4 &&
        uploadRegistry &&
        (await handlePhase4Upload(request, response, {
          platform: options.phase4.platform,
          allowedOrigins: options.phase4.allowedOrigins,
          allowedHosts: options.phase4.allowedHosts,
          registry: uploadRegistry,
          maxBytes: options.phase4.apkMaxBytes,
        }))
      )
        return;
      if (
        options.phase4 &&
        (await handlePhase5FileUpload(request, response, {
          platform: options.phase4.platform,
          allowedOrigins: options.phase4.allowedOrigins,
          allowedHosts: options.phase4.allowedHosts,
          gate: fileUploadGate,
          adbHost: options.phase4.adbHost,
          adbPort: options.phase4.adbPort,
          maxBytes: options.phase4.fileMaxBytes,
          serviceKey: options.serviceKey,
          registry: contentRegistry,
        }))
      )
        return;
      const authorization = request.headers.authorization ?? "";
      if (
        !authorization.startsWith("Bearer ") ||
        !safeEqual(authorization.slice(7), options.serviceKey)
      ) {
        json(response, 401, {
          error: { code: "AUTH_REQUIRED", message: "服务认证失败" },
        });
        return;
      }
      const url = new URL(request.url ?? "/", "http://bridge.internal");
      if (request.method === "GET" && url.pathname === "/health") {
        json(response, 200, { data: await options.status.health() });
        return;
      }
      if (
        request.method === "GET" &&
        url.pathname === "/internal/v1/capabilities"
      ) {
        json(response, 200, {
          data: options.status.capabilities(
            options.phase4 !== undefined,
            options.remoteAdb?.ports ?? null,
          ),
        });
        return;
      }
      // 03 §3.2: devices come from the 5038 inventory in the STF-era DTO.
      const inventory = options.inventory;
      if (request.method === "GET" && url.pathname === "/internal/v1/devices") {
        json(response, 200, { data: { devices: await inventory.list() } });
        return;
      }
      const deviceMatch = url.pathname.match(
        /^\/internal\/v1\/devices\/([^/]+)$/,
      );
      if (request.method === "GET" && deviceMatch?.[1]) {
        const serial = decodeURIComponent(deviceMatch[1]);
        json(response, 200, { data: await inventory.get(serial) });
        return;
      }
      if (
        request.method === "POST" &&
        url.pathname === "/internal/v1/devices:batch-status"
      ) {
        const input = stfBatchDeviceStatusRequestSchema.parse(
          await body(request),
        );
        json(response, 200, { data: await inventory.batch(input.serials) });
        return;
      }
      const teardownPath = url.pathname.match(CONTROL_SESSION_TEARDOWN);
      if (request.method === "POST" && teardownPath) {
        const sessionId = teardownPath[1] ?? "";
        if (!UUID.test(sessionId)) {
          json(response, 400, {
            error: { code: "VALIDATION_FAILED", message: "会话 ID 无效" },
          });
          return;
        }
        // 03 §3.3: idempotent; a session the bridge never saw answers zeros.
        json(response, 200, {
          data: {
            channels: options.teardown?.channels(sessionId) ?? 0,
            remoteAdbConnections: options.remoteAdb
              ? await options.remoteAdb.close(sessionId)
              : 0,
            streams: options.teardown?.streams(sessionId) ?? 0,
          },
        });
        return;
      }
      const endpointPath = url.pathname.match(REMOTE_ADB_ENDPOINT);
      if (
        url.pathname === "/internal/v1/remote-adb/endpoints" ||
        endpointPath
      ) {
        const registry = options.remoteAdb;
        if (!registry) {
          json(response, 503, {
            error: { code: "FEATURE_DISABLED", message: "远程 ADB 中继未启用" },
          });
          return;
        }
        if (!endpointPath && request.method === "GET") {
          json(response, 200, { data: { endpoints: registry.list() } });
          return;
        }
        const sessionId = endpointPath?.[1] ?? "";
        if (UUID.test(sessionId) && request.method === "PUT") {
          const input = remoteAdbOpenInput(await body(request));
          if (!input) {
            json(response, 400, {
              error: { code: "VALIDATION_FAILED", message: "请求体无效" },
            });
            return;
          }
          json(response, 200, { data: await registry.open(sessionId, input) });
          return;
        }
        if (UUID.test(sessionId) && request.method === "DELETE") {
          json(response, 200, {
            data: { connections: await registry.close(sessionId) },
          });
          return;
        }
      }
      json(response, 404, {
        error: { code: "RESOURCE_NOT_VISIBLE", message: "内部路由不存在" },
      });
    } catch (error) {
      // A handler that failed after its headers went out: answering again
      // would throw ERR_HTTP_HEADERS_SENT out of the listener (SR-T37).
      if (
        abortStartedResponse(
          response,
          "bridge.http.error-after-headers",
          error,
          request,
        )
      )
        return;
      if (error instanceof RemoteAdbError) {
        json(response, error.status, {
          error: { code: error.code, message: error.message },
        });
        return;
      }
      if (error instanceof StfContractError) {
        json(response, error.status, {
          error: {
            code: error.code,
            message: error.message,
            retryable: error.retryable,
            ...(error.details ? { details: error.details } : {}),
          },
        });
        return;
      }
      json(response, 500, {
        error: { code: "INTERNAL_ERROR", message: "Bridge 内部错误" },
      });
    }
  };
  // Nothing a single request does may reject out of the listener: one
  // unhandled rejection ends the process and every session with it.
  return createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      logResponseFailure(
        "bridge.http.unhandled-error",
        error,
        response,
        request,
      );
      response.destroy();
    });
  });
};

export const startStfBridgeServer = (options: StfBridgeServerOptions) => {
  const uploadRegistry = options.phase4
    ? new Phase4UploadRegistry(options.phase4.transferDirectory)
    : undefined;
  const contentRegistry = options.phase4
    ? new Phase5ContentRegistry(
        `${options.phase4.transferDirectory}/phase5-content`,
      )
    : undefined;
  if (options.stream?.enabled && !options.phase4)
    throw new Error(
      "REDROID_BRIDGE_STREAM_ENABLED requires REDROID_BRIDGE_PHASE4_ENABLED",
    );
  const streamHub =
    options.phase4 && options.stream
      ? new StreamHub({
          enabled: options.stream.enabled,
          streamKey: options.stream.streamKey,
          maxStreams: options.stream.maxStreams,
          platform: options.phase4.platform,
          adbHost: options.phase4.adbHost,
          adbPort: options.phase4.adbPort,
        })
      : undefined;
  // The gateway exists only after the server; teardown reads it late.
  let closeChannel: ((controlSessionId: string) => number) | null = null;
  const server = createStfBridgeServer(
    {
      ...options,
      teardown: {
        channels: (controlSessionId) => closeChannel?.(controlSessionId) ?? 0,
        streams: (controlSessionId) =>
          streamHub?.closeSession(controlSessionId) ?? 0,
      },
    },
    uploadRegistry,
    contentRegistry,
    streamHub,
  );
  const gateway = options.phase4
    ? attachPhase4Gateway({
        server,
        platform: options.phase4.platform,
        allowedOrigins: options.phase4.allowedOrigins,
        allowedHosts: options.phase4.allowedHosts,
        // The same key the platform already uses for the REST surface; this only
        // extends that existing trust relationship to the control channel.
        serviceKey: options.serviceKey,
        uploadRegistry: uploadRegistry!,
        contentRegistry: contentRegistry!,
        maxMessageBytes: options.phase4.maxMessageBytes,
        maxBufferedBytes: options.phase4.maxBufferedBytes,
        commandRatePerSecond: options.phase4.commandRatePerSecond,
        adbHost: options.phase4.adbHost,
        adbPort: options.phase4.adbPort,
        ...(options.phase4.screenProfile
          ? { screenProfile: options.phase4.screenProfile }
          : {}),
        metrics: (entry) => process.stdout.write(`${JSON.stringify(entry)}\n`),
      })
    : null;
  // SR-T26: unregistered remote-ADB keys are confirmed in the workspace.
  if (gateway) {
    options.remoteAdb?.setKeyConfirmer(gateway.confirmAdbKey);
    closeChannel = gateway.teardown;
  }
  streamHub?.attach(server);
  server.listen(options.port ?? 3100, options.host ?? "127.0.0.1");
  return server;
};
