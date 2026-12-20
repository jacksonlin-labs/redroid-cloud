import {
  phase4TicketGrantSchema,
  type Phase4TicketGrant,
} from "@redroid/redroid-contract";
import { randomUUID } from "node:crypto";

export interface RemoteAdbKeys {
  userId: string;
  keys: Array<{ fingerprint: string; publicKey: string }>;
}

export interface PlatformTicketClientOptions {
  baseUrl: string;
  serviceKey: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

export const browserSessionToken = (
  cookieHeader: string | undefined,
): string | null => {
  for (const part of (cookieHeader ?? "").split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() !== "__Host-redroid_session") continue;
    const value = part.slice(separator + 1).trim();
    return value.length >= 32 && value.length <= 256 ? value : null;
  }
  return null;
};

export class PlatformTicketClient {
  private readonly baseUrl: URL;
  private readonly fetcher: typeof fetch;
  private readonly timeoutMs: number;

  constructor(private readonly options: PlatformTicketClientOptions) {
    this.baseUrl = new URL(
      options.baseUrl.endsWith("/") ? options.baseUrl : `${options.baseUrl}/`,
    );
    this.fetcher = options.fetch ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 5_000;
  }

  private post(path: string, input: unknown): Promise<unknown> {
    return this.send("POST", path, input);
  }

  private async send(
    method: "POST" | "DELETE",
    path: string,
    input: unknown,
  ): Promise<unknown> {
    const response = await this.fetcher(
      new URL(path.replace(/^\//, ""), this.baseUrl),
      {
        method,
        headers: {
          authorization: `Bearer ${this.options.serviceKey}`,
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(this.timeoutMs),
      },
    );
    const payload = (await response.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (!response.ok) {
      const error = payload?.error as Record<string, unknown> | undefined;
      const code =
        typeof error?.code === "string" ? error.code : "CONTROL_TICKET_INVALID";
      throw Object.assign(new Error("Platform 拒绝控制通道"), {
        code,
        status: response.status,
      });
    }
    return payload?.data;
  }

  async consume(
    ticket: string,
    sessionId: string,
    webSessionToken: string,
  ): Promise<Phase4TicketGrant> {
    return phase4TicketGrantSchema.parse(
      await this.post("/internal/v1/control-tickets:consume", {
        ticket,
        sessionId,
        webSessionToken,
      }),
    );
  }

  async validate(grant: Phase4TicketGrant): Promise<boolean> {
    const value = await this.post("/internal/v1/control-sessions:validate", {
      sessionId: grant.controlSessionId,
      webSessionId: grant.webSessionId,
      userId: grant.userId,
      authzVersion: grant.authzVersion,
      instanceId: grant.instanceId,
      serial: grant.serial,
      capabilities: grant.capabilities,
    });
    return value !== null;
  }

  async audit(
    grant: Phase4TicketGrant,
    input: {
      action: string;
      result: "succeeded" | "failed" | "canceled";
      errorCode?: string;
      metadata?: Record<string, string | number | boolean | null>;
    },
  ): Promise<void> {
    const payload = { grant, eventId: randomUUID(), ...input };
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await this.post("/internal/v1/control-actions:audit", payload);
        return;
      } catch (error) {
        lastError = error;
        if ((error as { status?: number }).status === 401) throw error;
      }
    }
    throw lastError;
  }

  /** 03 §3.5: the session holder's registered keys, for the relay. */
  async remoteAdbKeys(controlSessionId: string): Promise<RemoteAdbKeys> {
    const value = (await this.post("/internal/v1/remote-adb:keys", {
      controlSessionId,
    })) as Record<string, unknown> | null;
    const keys = value?.keys;
    if (
      typeof value?.userId !== "string" ||
      !Array.isArray(keys) ||
      !keys.every(
        (key): key is { fingerprint: string; publicKey: string } =>
          typeof key === "object" &&
          key !== null &&
          typeof (key as Record<string, unknown>).fingerprint === "string" &&
          typeof (key as Record<string, unknown>).publicKey === "string",
      )
    )
      throw Object.assign(new Error("Platform 返回的 ADB 公钥列表无效"), {
        code: "EXTERNAL_STATE_UNKNOWN",
      });
    return {
      userId: value.userId,
      keys: keys.map(({ fingerprint, publicKey }) => ({
        fingerprint,
        publicKey,
      })),
    };
  }

  /** Relay connect / disconnect audit, keyed by control session (03 §9.1). */
  async remoteAdbAudit(input: {
    controlSessionId: string;
    action:
      "stf.control.remote-adb-connect" | "stf.control.remote-adb-disconnect";
    result: "succeeded" | "failed" | "canceled";
    errorCode?: string;
    metadata?: Record<string, string | number | boolean | null>;
  }): Promise<void> {
    const payload = { eventId: randomUUID(), ...input };
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await this.post("/internal/v1/remote-adb:audit", payload);
        return;
      } catch (error) {
        lastError = error;
        const status = (error as { status?: number }).status;
        // 4xx other than a timeout will not change on retry.
        if (status !== undefined && status >= 400 && status < 500) throw error;
      }
    }
    throw lastError;
  }

  /**
   * 03 §3.6: `remote-debug.open` of the native remote-adb group. The platform
   * allocates the port, opens the relay endpoint, records the window and
   * audits, as for the REST route.
   */
  async remoteAdbOpenForChannel(
    controlSessionId: string,
  ): Promise<{ endpoint: string; expiresAt: string }> {
    const value = (await this.send(
      "POST",
      `/internal/v1/control-sessions/${encodeURIComponent(controlSessionId)}/remote-adb:open`,
      {},
    )) as Record<string, unknown> | null;
    if (
      typeof value?.endpoint !== "string" ||
      typeof value.expiresAt !== "string"
    )
      throw Object.assign(new Error("Platform 返回的远程 ADB 端点无效"), {
        code: "EXTERNAL_STATE_UNKNOWN",
      });
    return { endpoint: value.endpoint, expiresAt: value.expiresAt };
  }

  /** 03 §3.6: `remote-debug.close`. */
  async remoteAdbCloseForChannel(controlSessionId: string): Promise<void> {
    await this.send(
      "DELETE",
      `/internal/v1/control-sessions/${encodeURIComponent(controlSessionId)}/remote-adb:open`,
      {},
    );
  }
}
