/**
 * The seam between the control gateway and the code that drives the device.
 *
 * The gateway (`phase4-gateway.ts`) owns the protocol: handshake and ticket,
 * origin checks, message size, sequence, rate limits, capability checks,
 * authority re-validation, failure audit, ack / error encoding. Everything that
 * touches the device sits behind `DeviceSession`, one `GroupBackend` per
 * message group, all of them the bridge's own ADB code since the STF backend
 * was removed (SR-T37; docs/platform/stf-retirement/03 §2, ADR-021).
 */

import type {
  Phase4ClientMessage,
  Phase4TicketGrant,
} from "@redroid/redroid-contract";

export type DeviceGroup = "commands" | "screen" | "remote-adb";

export const DEVICE_GROUPS: readonly DeviceGroup[] = [
  "commands",
  "screen",
  "remote-adb",
];

/** Message type → group. Types outside it are the gateway's own. */
export const MESSAGE_GROUP: Readonly<Record<string, DeviceGroup>> = {
  "apps.list": "commands",
  "app.launch": "commands",
  "settings.shortcut": "commands",
  "app.stop": "commands",
  "app.clear-data": "commands",
  "app.uninstall": "commands",
  "app.install": "commands",
  "app.install.cancel": "commands",
  "shell.command": "commands",
  "shell.open": "commands",
  "shell.input": "commands",
  "shell.resize": "commands",
  "shell.close": "commands",
  "url.open": "commands",
  "logcat.start": "commands",
  "logcat.stop": "commands",
  "logcat.clear-view": "commands",
  "logcat.export": "commands",
  "screenshot.capture": "commands",
  "screenshot.list": "commands",
  "screenshot.clear": "commands",
  "file.list": "commands",
  "file.download": "commands",
  "port-forward.list": "commands",
  "port-forward.create": "commands",
  "port-forward.remove": "commands",
  "device.reboot": "commands",
  "device.power-off": "commands",
  "device-settings.get": "commands",
  "device-settings.set": "commands",
  "device-info.get": "commands",
  "store-account.list": "commands",
  "store-account.remove": "commands",
  "store-account.add": "commands",
  "screen.configure": "screen",
  "input.touch": "screen",
  "input.key": "screen",
  "input.text": "screen",
  "input.keyboard": "screen",
  "advanced-input.key": "screen",
  "device.rotate": "screen",
  "clipboard.get": "screen",
  "clipboard.set": "screen",
  "remote-debug.open": "remote-adb",
  "remote-debug.close": "remote-adb",
};

/** Handled by the gateway itself, never by a backend. */
export const GATEWAY_MESSAGE_TYPES: readonly string[] = [
  "session.ping",
  "app.install.status",
];

/** Client message types that are neither the gateway's own nor in a group. */
export const unroutedMessageTypes = (types: readonly string[]): string[] =>
  types.filter(
    (type) => !GATEWAY_MESSAGE_TYPES.includes(type) && !MESSAGE_GROUP[type],
  );

export type AuditMetadata = Record<string, string | number | boolean | null>;

/**
 * Returned by `GroupBackend.handle` when the backend acks later through
 * `DeviceChannel.reply` (`app.install` runs outside the command queue so its
 * cancel can still be read, SR-T11).
 */
export const ACK_DEFERRED: unique symbol = Symbol("ack-deferred");

/** What a backend may do on the control channel. It never sees the socket. */
export interface DeviceChannel {
  readonly grant: Phase4TicketGrant;
  /** Sends a server event; validated against phase4ServerMessageSchema. */
  emit(type: string, payload: unknown): void;
  /** Sends a binary frame; false (and nothing sent) under backpressure. */
  sendBinary(frame: Buffer): boolean;
  bufferedAmount(): number;
  /** A succeeded audit record, or `canceled` for a canceled transfer. */
  audit(
    action: string,
    metadata?: AuditMetadata,
    result?: "succeeded" | "canceled",
  ): Promise<void>;
  metrics(entry: Readonly<Record<string, unknown>>): void;
  /** Aborted when the control channel closes. */
  readonly signal: AbortSignal;
  /** Acks `message` now; only after `handle` returned `ACK_DEFERRED`. */
  reply(message: Phase4ClientMessage, payload?: Record<string, unknown>): void;
  /**
   * Fails a deferred `message` the way a thrown error would: failure audit,
   * `command.error`, and revocation for authority errors.
   */
  fail(message: Phase4ClientMessage, error: unknown): void;
  /** Closes the control channel (worker lost, slow consumer, audit down). */
  close(code: number, reason: string): void;
}

export interface SessionReadyInfo {
  screen: { width: number; height: number; rotation: 0 | 90 | 180 | 270 };
  screenFormats: ReadonlyArray<"image/jpeg" | "video/h264">;
}

export interface GroupBackend {
  /**
   * The ack payload (the gateway adds `accepted: true`), or `ACK_DEFERRED`.
   * Failures throw an Error whose `code` is in phase4StableErrorSchema.
   */
  handle(
    message: Phase4ClientMessage,
  ): Promise<Record<string, unknown> | typeof ACK_DEFERRED>;
  /** Idempotent; frees everything this channel holds on the device. */
  close(reason: string): Promise<void>;
}

export interface DeviceSession {
  readonly ready: SessionReadyInfo;
  readonly groups: Readonly<Record<DeviceGroup, GroupBackend>>;
  /** Counters the gateway reports when the channel closes. */
  stats?(): { droppedFrames: number };
}

export interface DeviceSessionFactory {
  open(channel: DeviceChannel): Promise<DeviceSession>;
}
