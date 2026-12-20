import { randomUUID } from "node:crypto";

import {
  controlSessionSchema,
  poolInstanceSchema,
  remoteAdbEndpointSchema,
  type ControlSession,
  type PoolInstance,
  type RemoteAdbEndpoint,
} from "@redroid/shared";
import { z } from "zod";

const apiTokenSessionSchema = z
  .object({
    sessionToken: z.string().min(32),
    expiresAt: z.string(),
    profile: z.object({ username: z.string() }).loose(),
  })
  .loose();

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** Pulls the platform's `{ error: { code, message } }` envelope out of a body. */
export const apiErrorFrom = (status: number, body: unknown): ApiError => {
  const error =
    body && typeof body === "object" && "error" in body
      ? ((body as { error?: { code?: unknown; message?: unknown } }).error ??
        {})
      : {};
  return new ApiError(
    status,
    typeof error.code === "string" ? error.code : "REQUEST_FAILED",
    typeof error.message === "string" ? error.message : `HTTP ${status}`,
  );
};

export class PlatformClient {
  constructor(
    private readonly baseUrl: string,
    private readonly bearer: string,
  ) {}

  private async request(
    path: string,
    init: { method?: string; body?: unknown } = {},
  ): Promise<unknown> {
    const response = await fetch(new URL(path, this.baseUrl), {
      method: init.method ?? "GET",
      headers: {
        // No CSRF token and no Origin: this is a bearer credential, which the
        // platform exempts from the browser-only checks on purpose.
        authorization: `Bearer ${this.bearer}`,
        "x-correlation-id": `cli-${randomUUID()}`,
        ...(init.body === undefined
          ? {}
          : { "content-type": "application/json" }),
        ...(init.method && init.method !== "GET"
          ? { "idempotency-key": randomUUID() }
          : {}),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    const text = await response.text();
    const parsed = text === "" ? {} : (JSON.parse(text) as unknown);
    if (!response.ok) throw apiErrorFrom(response.status, parsed);
    return (parsed as { data?: unknown }).data;
  }

  static async exchangeToken(baseUrl: string, apiToken: string) {
    const response = await fetch(
      new URL("/api/v1/auth/api-token-session", baseUrl),
      {
        method: "POST",
        headers: { authorization: `Bearer ${apiToken}` },
      },
    );
    const text = await response.text();
    const parsed = text === "" ? {} : (JSON.parse(text) as unknown);
    if (!response.ok) throw apiErrorFrom(response.status, parsed);
    return apiTokenSessionSchema.parse((parsed as { data: unknown }).data);
  }

  /**
   * The permissions this session actually holds. The MCP server filters its
   * tool list with them, so a token issued for one narrow job does not present
   * an agent with tools it will only be refused on.
   */
  async permissions(): Promise<string[]> {
    const data = (await this.request("/api/v1/auth/session")) as {
      profile?: { permissions?: unknown };
    };
    const permissions = data.profile?.permissions;
    return Array.isArray(permissions) ? permissions.map(String) : [];
  }

  async listInstances(): Promise<PoolInstance[]> {
    const data = (await this.request("/api/v1/pool/instances")) as {
      instances?: unknown;
    };
    return poolInstanceSchema.array().parse(data.instances);
  }

  async listControlSessions(): Promise<ControlSession[]> {
    const data = (await this.request("/api/v1/control-sessions")) as {
      sessions?: unknown;
    };
    return controlSessionSchema.array().parse(data.sessions);
  }

  async acquireControl(instanceId: string): Promise<ControlSession> {
    return controlSessionSchema.parse(
      await this.request("/api/v1/control-sessions", {
        method: "POST",
        body: { instanceId, mode: "control", requestedCapabilities: [] },
      }),
    );
  }

  async releaseControl(sessionId: string): Promise<void> {
    await this.request(
      `/api/v1/control-sessions/${encodeURIComponent(sessionId)}`,
      { method: "DELETE" },
    );
  }

  async openRemoteAdb(sessionId: string): Promise<RemoteAdbEndpoint> {
    return remoteAdbEndpointSchema.parse(
      await this.request(
        `/api/v1/control-sessions/${encodeURIComponent(sessionId)}/remote-adb`,
        { method: "POST" },
      ),
    );
  }

  async closeRemoteAdb(sessionId: string): Promise<void> {
    await this.request(
      `/api/v1/control-sessions/${encodeURIComponent(sessionId)}/remote-adb`,
      { method: "DELETE" },
    );
  }
}

/**
 * Picks the caller's live control session for an instance, if there is one.
 * Reusing it is what lets `redroid scrcpy` run against a device the operator
 * already has open in the console instead of fighting them for it.
 */
export const activeSessionFor = (
  sessions: readonly ControlSession[],
  instanceId: string,
): ControlSession | null =>
  sessions.find(
    (session) =>
      session.instanceId === instanceId && session.status === "active",
  ) ?? null;
