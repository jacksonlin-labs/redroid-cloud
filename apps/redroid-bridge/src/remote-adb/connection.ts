/**
 * One `adb connect` to a remote-ADB endpoint (01 §5.11): the bridge plays
 * the device side of the ADB transport and relays each service stream to the
 * device through the local adb server (5038), never to adbd directly.
 *
 * Authentication: AUTH(TOKEN) with one random token per connection. A
 * signature is checked against every key the session holder registered; a
 * presented public key must first verify the client's last signature (proof
 * that it holds the private key) and is then accepted only if registered.
 * The holder's keys are read from the platform when the client connects and
 * again for a presented public key, so a key registered meanwhile counts.
 * An unregistered key that proved possession is offered to the holder's
 * workspace for confirmation (SR-T26); the relay then reads the keys every
 * 2 s and accepts once the key is registered, for up to 120 s. Without an
 * open workspace to ask, the key is refused at once.
 *
 * Only the authentication steps are asynchronous, and they run in order.
 * Once online, packets are handled synchronously so that back pressure on one
 * stream never holds up another.
 */

import { randomBytes } from "node:crypto";
import type { Socket } from "node:net";

import { openAdbService, type AdbServer } from "../adb-host.js";
import {
  parseAndroidPublicKey,
  verifyTokenSignature,
  type AndroidPublicKey,
} from "./auth.js";
import {
  A_AUTH,
  A_CLSE,
  A_CNXN,
  A_OKAY,
  A_OPEN,
  A_WRTE,
  AUTH_DEADLINE_MS,
  KEY_CONFIRM_POLL_MS,
  KEY_CONFIRM_WAIT_MS,
  AUTH_RSAPUBLICKEY,
  AUTH_SIGNATURE,
  AUTH_TOKEN,
  DENIED_SERVICE_PREFIXES,
  MAX_DATA,
  MAX_STREAMS_PER_CONNECTION,
  SERVICE_CATEGORIES,
  TOKEN_BYTES,
  VERSION_MIN,
  VERSION_SKIP_CHECKSUM,
} from "./constants.js";
import { encodePacket, PacketReader, type AdbPacket } from "./packet.js";

/** adb's MAX_PAYLOAD_V1; a client offering less cannot carry a CNXN banner. */
const MIN_MAX_DATA = 4096;
/**
 * Packets waiting behind an authentication step. A real client sends one at
 * a time and waits for the answer; more than this is a flood.
 */
const MAX_PENDING_AUTH_PACKETS = 8;
/**
 * The adb server answers these itself, even on a connection already switched
 * to a device (`host:transport:<other>`, `host:kill`, `host:connect:`, …), so
 * relaying one would hand the client the whole shared adb server.
 */
const HOST_SERVICE = /^host(?:[:-]|$)/;

export type ServiceCategory = (typeof SERVICE_CATEGORIES)[number][0] | "other";

export const serviceCategory = (service: string): ServiceCategory => {
  for (const [category, prefixes] of SERVICE_CATEGORIES)
    if (prefixes.some((prefix) => service.startsWith(prefix))) return category;
  return "other";
};

export const isDeniedService = (service: string): boolean =>
  HOST_SERVICE.test(service) ||
  DENIED_SERVICE_PREFIXES.some((prefix) => service.startsWith(prefix));

export interface RelayConnectionSummary {
  readonly authenticated: boolean;
  readonly fingerprint: string | null;
  /** From acceptance; 0 when never accepted. */
  readonly durationMs: number;
  readonly bytesIn: number;
  readonly bytesOut: number;
  readonly services: Readonly<Partial<Record<ServiceCategory, number>>>;
  readonly reason: string;
}

/** What the workspace's confirmation dialog shows (03 §4, item 5). */
export interface KeyConfirmationRequest {
  readonly fingerprint: string;
  readonly title: string;
  /** The key's base64, without the comment. */
  readonly publicKey: string;
  readonly remoteAddress?: string;
}

export interface RelayConnectionOptions {
  readonly socket: Socket;
  readonly adb: AdbServer;
  readonly serial: string;
  /** `device::ro.product.name=…;ro.product.model=…;ro.product.device=…;` */
  readonly banner: string;
  /** The session holder's registered public keys (`<base64> <comment>`). */
  readonly registeredKeys: () => Promise<readonly string[]>;
  /**
   * Runs before the connection is accepted (the connect audit); when it
   * rejects, the connection is refused.
   */
  readonly onAuthenticated: (info: {
    fingerprint: string;
    protocolVersion: number;
  }) => Promise<void>;
  readonly onClosed: (summary: RelayConnectionSummary) => void;
  /**
   * Asks the session holder's workspace to confirm an unregistered key;
   * false when there is no workspace to ask. Absent: refuse such keys.
   */
  readonly confirmKey?: (request: KeyConfirmationRequest) => boolean;
  readonly confirmWaitMs?: number;
  readonly confirmPollMs?: number;
  readonly authDeadlineMs?: number;
  readonly now?: () => number;
  /** Tests only: a fixed token, to replay the recorded handshake. */
  readonly token?: Buffer;
}

interface RelayStream {
  readonly localId: number;
  readonly remoteId: number;
  readonly upstream: Socket;
  /** WRTE payloads not yet sent to the client. */
  readonly queue: Buffer[];
  /** A WRTE to the client awaits its OKAY. */
  inFlight: boolean;
  /** The device side ended; CLSE once the queue is drained. */
  ended: boolean;
}

export class RelayConnection {
  private readonly reader = new PacketReader();
  private readonly token: Buffer;
  private readonly now: () => number;
  private readonly deadline: NodeJS.Timeout;
  private state: "connecting" | "authenticating" | "online" | "closed" =
    "connecting";
  private version = VERSION_MIN;
  private maxData = MAX_DATA;
  private keys: Promise<readonly string[]> | null = null;
  private lastSignature: Buffer | null = null;
  private fingerprint: string | null = null;
  private readonly streams = new Map<number, RelayStream>();
  /** Remote ids whose OPEN is still being set up on the device side. */
  private readonly opening = new Set<number>();
  private nextLocalId = 1;
  private work: Promise<void> = Promise.resolve();
  private pendingAuth = 0;
  private acceptedAt = 0;
  private bytesIn = 0;
  private bytesOut = 0;
  private readonly services: Partial<Record<ServiceCategory, number>> = {};
  private reason: string | null = null;

  constructor(private readonly options: RelayConnectionOptions) {
    this.now = options.now ?? Date.now;
    this.token = options.token ?? randomBytes(TOKEN_BYTES);
    const { socket } = options;
    socket.setNoDelay(true);
    this.deadline = setTimeout(() => {
      if (this.state !== "online") this.close("auth-timeout");
    }, options.authDeadlineMs ?? AUTH_DEADLINE_MS);
    this.deadline.unref();
    socket.on("data", (chunk: Buffer) => this.onData(chunk));
    socket.on("error", () => this.close("client-error"));
    socket.on("close", () => this.finish());
  }

  /** A method, not a field read, so checks after an await are not narrowed away. */
  private isClosed(): boolean {
    return this.state === "closed";
  }

  get authenticated(): boolean {
    return this.state === "online";
  }

  /** Ends the connection and every stream on it. */
  close(reason: string): void {
    if (this.isClosed()) return;
    this.reason ??= reason;
    this.options.socket.destroy();
    this.finish();
  }

  private finish(): void {
    if (this.isClosed()) return;
    const wasOnline = this.state === "online";
    this.state = "closed";
    clearTimeout(this.deadline);
    for (const stream of this.streams.values()) stream.upstream.destroy();
    this.streams.clear();
    this.opening.clear();
    this.options.onClosed({
      authenticated: wasOnline,
      fingerprint: this.fingerprint,
      durationMs: wasOnline ? this.now() - this.acceptedAt : 0,
      bytesIn: this.bytesIn,
      bytesOut: this.bytesOut,
      services: { ...this.services },
      reason: this.reason ?? "client-closed",
    });
  }

  private send(command: number, arg0: number, arg1: number, data?: Buffer) {
    if (this.isClosed()) return;
    this.options.socket.write(encodePacket(command, arg0, arg1, data));
  }

  private onData(chunk: Buffer): void {
    if (this.isClosed()) return;
    let packets: AdbPacket[];
    try {
      packets = this.reader.push(chunk);
    } catch {
      this.close("protocol-error");
      return;
    }
    for (const packet of packets) {
      if (this.state === "online") {
        this.handleOnline(packet);
        continue;
      }
      if (this.pendingAuth >= MAX_PENDING_AUTH_PACKETS) {
        this.close("auth-flood");
        return;
      }
      this.pendingAuth += 1;
      this.work = this.work
        .then(() =>
          this.state === "online"
            ? this.handleOnline(packet)
            : this.handleAuth(packet),
        )
        .catch(() => this.close("internal-error"))
        .finally(() => {
          this.pendingAuth -= 1;
        });
    }
  }

  private async handleAuth(packet: AdbPacket): Promise<void> {
    if (this.isClosed()) return;
    if (packet.command === A_CNXN) {
      if (packet.arg0 < VERSION_MIN || packet.arg1 < MIN_MAX_DATA) {
        this.close("protocol-version");
        return;
      }
      this.version = Math.min(packet.arg0, VERSION_SKIP_CHECKSUM);
      this.maxData = Math.min(packet.arg1, MAX_DATA);
      this.reader.negotiate(this.version, this.maxData);
      this.state = "authenticating";
      this.send(A_AUTH, AUTH_TOKEN, 0, this.token);
      return;
    }
    if (packet.command !== A_AUTH || this.state !== "authenticating") {
      this.close("protocol-error");
      return;
    }
    if (packet.arg0 === AUTH_SIGNATURE) {
      this.lastSignature = Buffer.from(packet.data);
      let registered: readonly string[];
      try {
        // Read once for every signature the client tries.
        this.keys ??= this.options.registeredKeys();
        registered = await this.keys;
      } catch {
        this.close("keys-unavailable");
        return;
      }
      for (const text of registered) {
        const key = parseAndroidPublicKey(text);
        if (key && verifyTokenSignature(key, this.token, this.lastSignature)) {
          await this.accept(key.fingerprint);
          return;
        }
      }
      this.send(A_AUTH, AUTH_TOKEN, 0, this.token);
      return;
    }
    if (packet.arg0 === AUTH_RSAPUBLICKEY) {
      const key = parseAndroidPublicKey(packet.data.toString("utf8"));
      if (!key) {
        this.close("bad-public-key");
        return;
      }
      if (
        !this.lastSignature ||
        !verifyTokenSignature(key, this.token, this.lastSignature)
      ) {
        this.close("signature-mismatch");
        return;
      }
      let registered: readonly string[];
      try {
        registered = await this.options.registeredKeys();
      } catch {
        this.close("keys-unavailable");
        return;
      }
      if (
        registered.some(
          (text) =>
            parseAndroidPublicKey(text)?.fingerprint === key.fingerprint,
        )
      ) {
        await this.accept(key.fingerprint);
        return;
      }
      await this.confirm(key);
      return;
    }
    this.close("protocol-error");
  }

  /** SR-T26: ask the holder, then wait for the key to be registered. */
  private async confirm(key: AndroidPublicKey): Promise<void> {
    const remoteAddress = this.options.socket.remoteAddress
      ?.replace(/^::ffff:/, "")
      .slice(0, 64);
    const asked =
      this.options.confirmKey?.({
        fingerprint: key.fingerprint,
        title: (key.comment || "ADB key").slice(0, 128),
        publicKey: key.raw.split(" ")[0]!,
        ...(remoteAddress ? { remoteAddress } : {}),
      }) ?? false;
    if (!asked) {
      this.close("key-not-registered");
      return;
    }
    const pollMs = this.options.confirmPollMs ?? KEY_CONFIRM_POLL_MS;
    const until =
      this.now() + (this.options.confirmWaitMs ?? KEY_CONFIRM_WAIT_MS);
    while (this.now() < until) {
      await new Promise<void>((resolve) => setTimeout(resolve, pollMs).unref());
      if (this.isClosed()) return;
      let registered: readonly string[];
      try {
        registered = await this.options.registeredKeys();
      } catch {
        this.close("keys-unavailable");
        return;
      }
      if (
        registered.some(
          (text) =>
            parseAndroidPublicKey(text)?.fingerprint === key.fingerprint,
        )
      ) {
        await this.accept(key.fingerprint);
        return;
      }
    }
    this.close("key-not-confirmed");
  }

  private async accept(fingerprint: string): Promise<void> {
    if (this.isClosed()) return;
    this.fingerprint = fingerprint;
    try {
      await this.options.onAuthenticated({
        fingerprint,
        protocolVersion: this.version,
      });
    } catch {
      this.close("audit-failed");
      return;
    }
    if (this.isClosed()) return;
    this.state = "online";
    this.acceptedAt = this.now();
    clearTimeout(this.deadline);
    this.send(
      A_CNXN,
      this.version,
      this.maxData,
      Buffer.from(this.options.banner, "utf8"),
    );
  }

  private handleOnline(packet: AdbPacket): void {
    switch (packet.command) {
      case A_OPEN:
        this.open(packet);
        return;
      case A_OKAY: {
        const stream = this.streams.get(packet.arg1);
        if (!stream || stream.remoteId !== packet.arg0) return;
        stream.inFlight = false;
        this.pump(stream);
        return;
      }
      case A_WRTE: {
        const stream = this.streams.get(packet.arg1);
        if (!stream || stream.remoteId !== packet.arg0) return;
        this.bytesIn += packet.data.length;
        const acknowledge = () => {
          if (this.streams.get(stream.localId) === stream)
            this.send(A_OKAY, stream.localId, stream.remoteId);
        };
        if (stream.upstream.write(packet.data)) acknowledge();
        else stream.upstream.once("drain", acknowledge);
        return;
      }
      case A_CLSE: {
        if (packet.arg1 === 0) {
          this.opening.delete(packet.arg0);
          return;
        }
        const stream = this.streams.get(packet.arg1);
        if (!stream || stream.remoteId !== packet.arg0) return;
        this.streams.delete(stream.localId);
        stream.upstream.destroy();
        return;
      }
      default:
        // A late CNXN or AUTH, or SYNC: nothing to do once online.
        return;
    }
  }

  private open(packet: AdbPacket): void {
    const remoteId = packet.arg0;
    if (remoteId === 0) return;
    // Only the trailing NUL ends the name, as in adbd: `abb_exec:` and
    // `abb:` separate their arguments with NULs inside it
    // (`abb_exec:package\0install\0-S\0<size>`), so cutting at the first
    // NUL turned `adb install` into a bare `package` (SR-T29-fix-1).
    let end = packet.data.length;
    while (end > 0 && packet.data[end - 1] === 0) end -= 1;
    const service = packet.data.subarray(0, end).toString("utf8");
    if (
      service.length === 0 ||
      isDeniedService(service) ||
      this.opening.has(remoteId) ||
      this.streams.size + this.opening.size >= MAX_STREAMS_PER_CONNECTION
    ) {
      this.send(A_CLSE, 0, remoteId);
      return;
    }
    const category = serviceCategory(service);
    this.services[category] = (this.services[category] ?? 0) + 1;
    this.opening.add(remoteId);
    this.connectUpstream(remoteId, service).catch(() => {
      if (this.opening.delete(remoteId)) this.send(A_CLSE, 0, remoteId);
    });
  }

  private async connectUpstream(remoteId: number, service: string) {
    const { socket: upstream, leftover } = await openAdbService({
      ...this.options.adb,
      serial: this.options.serial,
      service,
    });
    // The client closed the stream, or the connection, while it opened.
    if (this.isClosed() || !this.opening.delete(remoteId)) {
      upstream.destroy();
      return;
    }
    while (this.streams.has(this.nextLocalId))
      this.nextLocalId =
        this.nextLocalId >= 0xffffffff ? 1 : this.nextLocalId + 1;
    const stream: RelayStream = {
      localId: this.nextLocalId,
      remoteId,
      upstream,
      queue: [],
      inFlight: false,
      ended: false,
    };
    this.nextLocalId =
      this.nextLocalId >= 0xffffffff ? 1 : this.nextLocalId + 1;
    this.streams.set(stream.localId, stream);
    this.send(A_OKAY, stream.localId, remoteId);
    upstream.on("data", (chunk: Buffer) => this.downstream(stream, chunk));
    upstream.on("end", () => this.upstreamEnded(stream));
    upstream.on("close", () => this.upstreamEnded(stream));
    upstream.on("error", () => this.upstreamEnded(stream));
    if (leftover.length > 0) this.downstream(stream, leftover);
  }

  /** Device → client: queue in maxdata pieces, one WRTE in flight. */
  private downstream(stream: RelayStream, chunk: Buffer): void {
    if (this.streams.get(stream.localId) !== stream) return;
    stream.upstream.pause();
    for (let offset = 0; offset < chunk.length; offset += this.maxData)
      stream.queue.push(chunk.subarray(offset, offset + this.maxData));
    this.pump(stream);
  }

  private upstreamEnded(stream: RelayStream): void {
    if (stream.ended) return;
    stream.ended = true;
    this.pump(stream);
  }

  private pump(stream: RelayStream): void {
    if (this.streams.get(stream.localId) !== stream || stream.inFlight) return;
    const next = stream.queue.shift();
    if (next) {
      stream.inFlight = true;
      this.bytesOut += next.length;
      this.send(A_WRTE, stream.localId, stream.remoteId, next);
      return;
    }
    if (stream.ended) {
      this.streams.delete(stream.localId);
      stream.upstream.destroy();
      this.send(A_CLSE, stream.localId, stream.remoteId);
      return;
    }
    stream.upstream.resume();
  }
}
