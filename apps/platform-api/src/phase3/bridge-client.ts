import {
  StfContractError,
  stfBatchDeviceStatusSchema,
  bridgeHealthSchema,
  bridgeCapabilitiesSchema,
  stfDeviceSchema,
  stfStableErrorCodeSchema,
  type StfBatchDeviceStatus,
  type BridgeHealth,
  type BridgeCapabilities,
  type StfDevice,
} from "@redroid/redroid-contract";
import { z } from "@hono/zod-openapi";

export interface BridgeClientOptions {
  baseUrl: string;
  serviceKey: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

const envelope = <T extends z.ZodType>(schema: T) =>
  z.object({ data: schema }).strict();

/** 03 §3.4: a remote-ADB relay endpoint as the bridge reports it. */
export const remoteAdbEndpointSchema = z
  .object({
    controlSessionId: z.uuid(),
    serial: z.string().min(1),
    port: z.number().int().min(1024).max(65535),
    endpoint: z.string().min(1),
    openedAt: z.string().datetime({ offset: true }),
    connections: z.number().int().min(0),
  })
  .strict();
export type RemoteAdbEndpoint = z.infer<typeof remoteAdbEndpointSchema>;

export class BridgeClient {
  private readonly baseUrl: URL;
  private readonly timeoutMs: number;
  private readonly fetcher: typeof fetch;

  constructor(private readonly options: BridgeClientOptions) {
    this.baseUrl = new URL(
      options.baseUrl.endsWith("/") ? options.baseUrl : `${options.baseUrl}/`,
    );
    if (options.serviceKey.length < 32)
      throw new Error("Bridge service key is invalid");
    this.timeoutMs = options.timeoutMs ?? 8_000;
    this.fetcher = options.fetch ?? fetch;
  }

  private async request<T extends z.ZodType>(
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
    path: string,
    schema: T,
    context: { requestId: string; correlationId: string },
    body?: unknown,
    timeoutMs = this.timeoutMs,
  ): Promise<z.infer<T>> {
    let response: Response;
    try {
      response = await this.fetcher(
        new URL(path.replace(/^\//, ""), this.baseUrl),
        {
          method,
          headers: {
            authorization: `Bearer ${this.options.serviceKey}`,
            "content-type": "application/json",
            accept: "application/json",
            "x-request-id": context.requestId,
            "x-correlation-id": context.correlationId,
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          signal: AbortSignal.timeout(timeoutMs),
        },
      );
    } catch {
      throw new StfContractError(
        "STF_UNAVAILABLE",
        "STF Bridge 不可用",
        503,
        true,
      );
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new StfContractError(
        "EXTERNAL_STATE_UNKNOWN",
        "Bridge 返回了畸形响应",
        502,
      );
    }
    if (!response.ok) {
      const parsed = z
        .object({
          error: z.object({
            code: stfStableErrorCodeSchema,
            message: z.string(),
            retryable: z.boolean().optional(),
            details: z.record(z.string(), z.unknown()).optional(),
          }),
        })
        .safeParse(payload);
      if (!parsed.success)
        throw new StfContractError(
          "STF_UNAVAILABLE",
          "Bridge 请求失败",
          502,
          response.status >= 500,
        );
      throw new StfContractError(
        parsed.data.error.code,
        parsed.data.error.message,
        response.status,
        parsed.data.error.retryable ?? false,
        parsed.data.error.details,
      );
    }
    return envelope(schema).parse(payload).data;
  }

  health(context: {
    requestId: string;
    correlationId: string;
  }): Promise<BridgeHealth> {
    return this.request("GET", "/health", bridgeHealthSchema, context);
  }

  capabilities(context: {
    requestId: string;
    correlationId: string;
  }): Promise<BridgeCapabilities> {
    return this.request(
      "GET",
      "/internal/v1/capabilities",
      bridgeCapabilitiesSchema,
      context,
    );
  }

  listDevices(context: {
    requestId: string;
    correlationId: string;
  }): Promise<readonly StfDevice[]> {
    return this.request(
      "GET",
      "/internal/v1/devices",
      z.object({ devices: z.array(stfDeviceSchema) }).strict(),
      context,
    ).then((value) => value.devices);
  }

  getDevice(
    serial: string,
    context: { requestId: string; correlationId: string },
  ) {
    return this.request(
      "GET",
      `/internal/v1/devices/${encodeURIComponent(serial)}`,
      stfDeviceSchema,
      context,
    );
  }

  batchDeviceStatus(
    serials: readonly string[],
    context: { requestId: string; correlationId: string },
  ): Promise<StfBatchDeviceStatus> {
    return this.request(
      "POST",
      "/internal/v1/devices:batch-status",
      stfBatchDeviceStatusSchema,
      context,
      { serials },
    );
  }

  /**
   * 03 §3.3: closes everything the bridge holds for a released session
   * (control channel, relay endpoint, stream). 2 s: a release must not wait
   * on a bridge that does not answer.
   */
  async teardownControlSession(
    controlSessionId: string,
    context: { requestId: string; correlationId: string },
  ): Promise<{
    channels: number;
    remoteAdbConnections: number;
    streams: number;
  }> {
    return this.request(
      "POST",
      `/internal/v1/control-sessions/${encodeURIComponent(controlSessionId)}:teardown`,
      z
        .object({
          channels: z.number().int().min(0),
          remoteAdbConnections: z.number().int().min(0),
          streams: z.number().int().min(0),
        })
        .strict(),
      context,
      {},
      2_000,
    );
  }

  /** 03 §3.4: opens (idempotently) the relay endpoint of a session. */
  openRemoteAdbEndpoint(
    controlSessionId: string,
    input: { serial: string; userId: string; port: number },
    context: { requestId: string; correlationId: string },
  ): Promise<RemoteAdbEndpoint> {
    return this.request(
      "PUT",
      `/internal/v1/remote-adb/endpoints/${encodeURIComponent(controlSessionId)}`,
      remoteAdbEndpointSchema,
      context,
      input,
    );
  }

  /** Closes the endpoint and its connections; how many connections closed. */
  async closeRemoteAdbEndpoint(
    controlSessionId: string,
    context: { requestId: string; correlationId: string },
  ): Promise<number> {
    const result = await this.request(
      "DELETE",
      `/internal/v1/remote-adb/endpoints/${encodeURIComponent(controlSessionId)}`,
      z.object({ connections: z.number().int().min(0) }).strict(),
      context,
    );
    return result.connections;
  }

  async listRemoteAdbEndpoints(context: {
    requestId: string;
    correlationId: string;
  }): Promise<RemoteAdbEndpoint[]> {
    const result = await this.request(
      "GET",
      "/internal/v1/remote-adb/endpoints",
      z.object({ endpoints: z.array(remoteAdbEndpointSchema) }).strict(),
      context,
    );
    return result.endpoints;
  }
}
