/**
 * Remote-ADB endpoints (03 §3.4): one listening port per control session,
 * opened and closed only by the platform. Each accepted socket becomes a
 * RelayConnection for the endpoint's device; connections beyond the
 * per-endpoint limit are dropped before any byte is read.
 *
 * Opening reads the three banner properties once and caches them, so a
 * client's connect costs no device round trip before authentication.
 */

import { createHash } from "node:crypto";
import { createServer, type Server, type Socket } from "node:net";

import { AdbExecutor } from "../adb-exec.js";
import type { AdbServer } from "../adb-host.js";
import { isLoopbackAdbSerial } from "../adb-shell.js";
import { FEATURE_ALLOWLIST } from "./constants.js";
import type { RemoteAdbKeys } from "../platform-client.js";
import type { BridgeRemoteAdbRuntime } from "../runtime-limits.js";
import {
  RelayConnection,
  type KeyConfirmationRequest,
  type RelayConnectionSummary,
} from "./connection.js";

export class RemoteAdbError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "RemoteAdbError";
  }
}

export interface RemoteAdbOpen {
  serial: string;
  userId: string;
  port: number;
}

export interface RemoteAdbEndpoint {
  controlSessionId: string;
  serial: string;
  port: number;
  endpoint: string;
  openedAt: string;
  /** Authenticated connections. */
  connections: number;
}

export interface RemoteAdbPlatform {
  remoteAdbKeys(controlSessionId: string): Promise<RemoteAdbKeys>;
  remoteAdbAudit(input: {
    controlSessionId: string;
    action:
      "stf.control.remote-adb-connect" | "stf.control.remote-adb-disconnect";
    result: "succeeded" | "failed" | "canceled";
    metadata?: Record<string, string | number | boolean | null>;
  }): Promise<void>;
}

/** Sends the confirmation to the session's control channel; false if none. */
export type KeyConfirmer = (
  controlSessionId: string,
  request: KeyConfirmationRequest,
) => boolean;

export interface RemoteAdbRegistryOptions {
  runtime: BridgeRemoteAdbRuntime;
  adb: AdbServer;
  platform: RemoteAdbPlatform;
  /** The cached banner; reads the three properties over adb by default. */
  readBanner?: (serial: string) => Promise<string>;
  metrics?: (entry: Record<string, unknown>) => void;
  now?: () => Date;
  /** Tests only: shorter confirmation wait and poll. */
  confirmWaitMs?: number;
  confirmPollMs?: number;
}

interface OpenEndpoint {
  readonly controlSessionId: string;
  readonly serial: string;
  readonly userId: string;
  readonly port: number;
  readonly server: Server;
  readonly openedAt: Date;
  readonly banner: string;
  readonly connections: Set<RelayConnection>;
}

const BANNER_PROPERTIES = [
  "ro.product.name",
  "ro.product.model",
  "ro.product.device",
] as const;

/** Banner values must not carry the `;` / `:` / `=` separators. */
const bannerValue = (value: string) =>
  value.replace(/[^A-Za-z0-9 ._+-]/g, "").slice(0, 64);

/**
 * The relay's CNXN banner. `features` (SR-T29) is the device's own feature
 * set cut down to 03 §7's allowlist, in allowlist order: features a client
 * negotiates through services (shell v2, sync v2, abb …) pass straight
 * through the relay. Transport features are never offered (`delayed_ack`
 * would change the packet flow the relay itself speaks).
 */
export const deviceBanner = (
  values: readonly string[],
  features: ReadonlySet<string> = new Set(),
): string => {
  const offered = FEATURE_ALLOWLIST.filter((feature) => features.has(feature));
  return `device::${BANNER_PROPERTIES.map(
    (name, index) => `${name}=${bannerValue(values[index] ?? "")};`,
  ).join("")}${offered.length > 0 ? `features=${offered.join(",")}` : ""}`;
};

const readDeviceBanner =
  (adb: AdbServer) =>
  async (serial: string): Promise<string> => {
    const executor = new AdbExecutor(adb);
    const [result, features] = await Promise.all([
      executor.runShell(
        serial,
        BANNER_PROPERTIES.map((name) => `getprop ${name}`).join("; "),
        { timeoutMs: 5_000, maxBytes: 4_096 },
      ),
      executor.featuresOf(serial),
    ]);
    return deviceBanner(result.stdout.toString("utf8").split("\n"), features);
  };

export const remoteAddressHash = (address: string): string =>
  createHash("sha256").update(address).digest("hex").slice(0, 16);

export class RemoteAdbRegistry {
  private readonly endpoints = new Map<string, OpenEndpoint>();
  private readonly readBanner: (serial: string) => Promise<string>;
  private readonly metrics: (entry: Record<string, unknown>) => void;
  private readonly now: () => Date;
  /** open / close run one at a time, so port moves cannot interleave. */
  private lock: Promise<unknown> = Promise.resolve();
  private confirmer: KeyConfirmer | null = null;

  constructor(private readonly options: RemoteAdbRegistryOptions) {
    this.readBanner = options.readBanner ?? readDeviceBanner(options.adb);
    this.metrics = options.metrics ?? (() => undefined);
    this.now = options.now ?? (() => new Date());
  }

  private exclusive<T>(task: () => Promise<T>): Promise<T> {
    const run = this.lock.then(task);
    this.lock = run.catch(() => undefined);
    return run;
  }

  /**
   * The control-channel gateway, which exists only after the server is up;
   * until it is set, unregistered keys are refused.
   */
  setKeyConfirmer(confirmer: KeyConfirmer): void {
    this.confirmer = confirmer;
  }

  /** The ports the platform may open, for the capabilities answer. */
  get ports(): { min: number; max: number } {
    return this.options.runtime.ports;
  }

  list(): RemoteAdbEndpoint[] {
    return [...this.endpoints.values()].map((endpoint) => this.view(endpoint));
  }

  /** Idempotent for the same session, serial and port (03 §3.4). */
  open(
    controlSessionId: string,
    input: RemoteAdbOpen,
  ): Promise<RemoteAdbEndpoint> {
    const { ports } = this.options.runtime;
    if (
      !Number.isInteger(input.port) ||
      input.port < ports.min ||
      input.port > ports.max
    )
      return Promise.reject(
        new RemoteAdbError(
          "VALIDATION_FAILED",
          `端口不在 ${ports.min}-${ports.max} 内`,
          400,
        ),
      );
    if (!isLoopbackAdbSerial(input.serial))
      return Promise.reject(
        new RemoteAdbError("ADB_TARGET_REJECTED", "serial 不是回环地址", 403),
      );
    return this.exclusive(async () => {
      const existing = this.endpoints.get(controlSessionId);
      if (
        existing &&
        existing.port === input.port &&
        existing.serial === input.serial &&
        existing.userId === input.userId
      )
        return this.view(existing);
      if (existing) this.shut(existing, "endpoint-replaced");
      for (const other of this.endpoints.values())
        if (other.port === input.port) this.shut(other, "endpoint-replaced");
      let banner: string;
      try {
        banner = await this.readBanner(input.serial);
      } catch {
        throw new RemoteAdbError("ADB_UNAVAILABLE", "读取设备信息失败", 503);
      }
      const connections = new Set<RelayConnection>();
      const server = createServer();
      const endpoint: OpenEndpoint = {
        controlSessionId,
        serial: input.serial,
        userId: input.userId,
        port: input.port,
        server,
        openedAt: this.now(),
        banner,
        connections,
      };
      server.on("connection", (socket) => this.accept(endpoint, socket));
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(input.port, this.options.runtime.bind, () => {
          server.off("error", reject);
          resolve();
        });
      }).catch(() => {
        throw new RemoteAdbError(
          "ENDPOINT_NOT_ALLOWED",
          `端口 ${input.port} 无法监听`,
          409,
        );
      });
      server.on("error", () =>
        this.metric(endpoint.port, "closed", "listener-error"),
      );
      this.endpoints.set(controlSessionId, endpoint);
      return this.view(endpoint);
    });
  }

  /** Closes the listener and every connection; returns how many closed. */
  close(controlSessionId: string): Promise<number> {
    return this.exclusive(async () => {
      const endpoint = this.endpoints.get(controlSessionId);
      return endpoint ? this.shut(endpoint, "endpoint-closed") : 0;
    });
  }

  private shut(endpoint: OpenEndpoint, reason: string): number {
    if (this.endpoints.get(endpoint.controlSessionId) === endpoint)
      this.endpoints.delete(endpoint.controlSessionId);
    endpoint.server.close();
    const count = endpoint.connections.size;
    for (const connection of [...endpoint.connections])
      connection.close(reason);
    return count;
  }

  private view(endpoint: OpenEndpoint): RemoteAdbEndpoint {
    return {
      controlSessionId: endpoint.controlSessionId,
      serial: endpoint.serial,
      port: endpoint.port,
      endpoint: `${this.options.runtime.publicHost}:${endpoint.port}`,
      openedAt: endpoint.openedAt.toISOString(),
      connections: [...endpoint.connections].filter(
        (connection) => connection.authenticated,
      ).length,
    };
  }

  private metric(port: number, state: string, reason: string) {
    this.metrics({
      event: "bridge.remote-adb.connection",
      port,
      state,
      reason,
    });
  }

  private accept(endpoint: OpenEndpoint, socket: Socket): void {
    if (this.endpoints.get(endpoint.controlSessionId) !== endpoint) {
      socket.destroy();
      return;
    }
    if (endpoint.connections.size >= this.options.runtime.maxConnections) {
      // Sockets that never authenticate must not hold every slot: make room
      // by dropping the oldest unauthenticated one. Only when all slots are
      // authenticated is the newcomer refused.
      const waiting = [...endpoint.connections].find(
        (connection) => !connection.authenticated,
      );
      if (!waiting) {
        socket.destroy();
        this.metric(endpoint.port, "rejected", "connection-limit");
        return;
      }
      waiting.close("evicted");
    }
    const { platform } = this.options;
    const sessionId = endpoint.controlSessionId;
    const addressHash = remoteAddressHash(socket.remoteAddress ?? "");
    const connection: RelayConnection = new RelayConnection({
      socket,
      adb: this.options.adb,
      serial: endpoint.serial,
      banner: endpoint.banner,
      registeredKeys: async () => {
        const result = await platform.remoteAdbKeys(sessionId);
        // The endpoint belongs to one holder; a session that changed hands
        // must not admit the new holder's keys here.
        if (result.userId !== endpoint.userId)
          throw new RemoteAdbError(
            "CONTROL_SESSION_NOT_ACTIVE",
            "会话持有人已变更",
            409,
          );
        return result.keys.map((key) => key.publicKey);
      },
      onAuthenticated: async ({ fingerprint, protocolVersion }) => {
        await platform.remoteAdbAudit({
          controlSessionId: sessionId,
          action: "stf.control.remote-adb-connect",
          result: "succeeded",
          metadata: {
            fingerprint,
            remoteAddressHash: addressHash,
            protocolVersion,
          },
        });
        this.metric(endpoint.port, "authenticated", "accepted");
      },
      confirmKey: (request) => this.confirmer?.(sessionId, request) ?? false,
      ...(this.options.confirmWaitMs !== undefined
        ? { confirmWaitMs: this.options.confirmWaitMs }
        : {}),
      ...(this.options.confirmPollMs !== undefined
        ? { confirmPollMs: this.options.confirmPollMs }
        : {}),
      onClosed: (summary) => this.closed(endpoint, connection, summary),
    });
    endpoint.connections.add(connection);
  }

  private closed(
    endpoint: OpenEndpoint,
    connection: RelayConnection,
    summary: RelayConnectionSummary,
  ): void {
    endpoint.connections.delete(connection);
    this.metric(
      endpoint.port,
      summary.authenticated ? "closed" : "rejected",
      summary.reason,
    );
    if (!summary.authenticated) return;
    this.options.platform
      .remoteAdbAudit({
        controlSessionId: endpoint.controlSessionId,
        action: "stf.control.remote-adb-disconnect",
        result: "succeeded",
        metadata: {
          durationMs: summary.durationMs,
          bytesIn: summary.bytesIn,
          bytesOut: summary.bytesOut,
          services: JSON.stringify(summary.services),
          reason: summary.reason,
        },
      })
      .catch(() => this.metric(endpoint.port, "closed", "audit-failed"));
  }
}
