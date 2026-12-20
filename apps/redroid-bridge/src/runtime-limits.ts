import { SCRCPY_ENCODER_NAME } from "./scrcpy-session.js";

export interface BridgeRuntimeLimits {
  maxMessageBytes: number;
  maxBufferedBytes: number;
  commandRatePerSecond: number;
}

const boundedInteger = (
  environment: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
  minimum: number,
  maximum: number,
): number => {
  const value = Number(environment[name] ?? fallback);
  if (!Number.isInteger(value) || value < minimum || value > maximum)
    throw new Error(`${name} must be an integer from ${minimum} to ${maximum}`);
  return value;
};

export const bridgeRuntimeLimits = (
  environment: NodeJS.ProcessEnv,
): BridgeRuntimeLimits => ({
  maxMessageBytes: boundedInteger(
    environment,
    "REDROID_BRIDGE_WS_MAX_MESSAGE_BYTES",
    64 * 1024,
    4 * 1024,
    256 * 1024,
  ),
  maxBufferedBytes: boundedInteger(
    environment,
    "REDROID_BRIDGE_WS_MAX_BUFFERED_BYTES",
    2 * 1024 * 1024,
    64 * 1024,
    8 * 1024 * 1024,
  ),
  commandRatePerSecond: boundedInteger(
    environment,
    "REDROID_BRIDGE_WS_COMMAND_RATE_PER_SECOND",
    120,
    10,
    240,
  ),
});

export interface BridgeShellRuntime {
  adbHost: string;
  adbPort: number;
}

/**
 * Every device group dials the adb server directly. Only a loopback address is
 * accepted: `redroid-cloud-bridge.service` allows localhost egress alone, and a
 * routable adb host would turn a bridge misconfiguration into an outbound
 * connection to somebody else's device.
 */
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost"]);

export interface BridgeStreamRuntime {
  enabled: boolean;
  streamKey: string;
  maxStreams: number;
}

/**
 * Stream door for the mobile gateway. Off by default so enabling phase 4
 * does not expose scrcpy until the dedicated stream key is set.
 */
export const bridgeStreamRuntime = (
  environment: NodeJS.ProcessEnv,
): BridgeStreamRuntime => {
  const enabled = environment.REDROID_BRIDGE_STREAM_ENABLED === "true";
  const streamKey = environment.REDROID_BRIDGE_STREAM_KEY ?? "";
  if (enabled && streamKey.length < 32)
    throw new Error("REDROID_BRIDGE_STREAM_KEY must be at least 32 characters");
  return {
    enabled,
    streamKey,
    maxStreams: boundedInteger(
      environment,
      "REDROID_BRIDGE_STREAM_MAX",
      8,
      1,
      32,
    ),
  };
};

export const bridgeShellRuntime = (
  environment: NodeJS.ProcessEnv,
): BridgeShellRuntime => {
  // The shell is always the PTY (SR-T37); there is no shell-mode key.
  const adbHost = environment.REDROID_BRIDGE_ADB_HOST ?? "127.0.0.1";
  if (!LOOPBACK_HOSTS.has(adbHost))
    throw new Error("REDROID_BRIDGE_ADB_HOST must be a loopback address");
  return {
    adbHost,
    adbPort: boundedInteger(
      environment,
      "REDROID_BRIDGE_ADB_PORT",
      5038,
      1024,
      65535,
    ),
  };
};

export interface BridgeScreenRuntime {
  maxSize: number;
  bitRate: number;
  maxFps: number;
  /** REDROID_BRIDGE_SCREEN_ENCODER: a MediaCodec encoder name for scrcpy. */
  encoder?: string;
}

const SCREEN_MAX_SIZES = [720, 1080, 1280, 1920];

/** The native screen's scrcpy profile (01 §5.3). */
export const bridgeScreenRuntime = (
  environment: NodeJS.ProcessEnv,
): BridgeScreenRuntime => {
  const maxSize = Number(environment.REDROID_BRIDGE_SCREEN_MAX_SIZE ?? 1280);
  if (!SCREEN_MAX_SIZES.includes(maxSize))
    throw new Error(
      `REDROID_BRIDGE_SCREEN_MAX_SIZE must be one of ${SCREEN_MAX_SIZES.join(", ")}`,
    );
  const encoder =
    environment.REDROID_BRIDGE_SCREEN_ENCODER?.trim() || undefined;
  if (encoder !== undefined && !SCRCPY_ENCODER_NAME.test(encoder))
    throw new Error(
      "REDROID_BRIDGE_SCREEN_ENCODER must be a MediaCodec encoder name (letters, digits, . _ -)",
    );
  return {
    ...(encoder ? { encoder } : {}),
    maxSize,
    bitRate: boundedInteger(
      environment,
      "REDROID_BRIDGE_SCREEN_BIT_RATE",
      4_000_000,
      250_000,
      20_000_000,
    ),
    maxFps: boundedInteger(
      environment,
      "REDROID_BRIDGE_SCREEN_MAX_FPS",
      30,
      1,
      60,
    ),
  };
};

export interface BridgeRemoteAdbRuntime {
  /** REDROID_BRIDGE_REMOTE_ADB_BIND: the IPv4 address endpoints listen on. */
  bind: string;
  /** REDROID_BRIDGE_REMOTE_ADB_PORTS: the ports the platform may open. */
  ports: { min: number; max: number };
  /** REDROID_BRIDGE_REMOTE_ADB_PUBLIC_HOST: what users `adb connect` to. */
  publicHost: string;
  /** REDROID_BRIDGE_REMOTE_ADB_MAX_CONNECTIONS: per endpoint. */
  maxConnections: number;
}

const IPV4 =
  /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
const HOSTNAME =
  /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;
const MAX_REMOTE_ADB_PORTS = 1000;

/**
 * The remote-ADB relay (03 §1.1). Null when no public host is configured:
 * then the bridge runs no relay and its endpoint routes answer 503.
 */
export const bridgeRemoteAdbRuntime = (
  environment: NodeJS.ProcessEnv,
): BridgeRemoteAdbRuntime | null => {
  const publicHost = environment.REDROID_BRIDGE_REMOTE_ADB_PUBLIC_HOST?.trim();
  if (!publicHost) return null;
  if (!HOSTNAME.test(publicHost))
    throw new Error(
      "REDROID_BRIDGE_REMOTE_ADB_PUBLIC_HOST must be a host name or an IPv4 address",
    );
  const bind = environment.REDROID_BRIDGE_REMOTE_ADB_BIND?.trim() || "0.0.0.0";
  if (!IPV4.test(bind))
    throw new Error("REDROID_BRIDGE_REMOTE_ADB_BIND must be an IPv4 address");
  const range = (
    environment.REDROID_BRIDGE_REMOTE_ADB_PORTS?.trim() || "7400-7499"
  ).match(/^(\d{4,5})-(\d{4,5})$/);
  const min = Number(range?.[1]);
  const max = Number(range?.[2]);
  if (
    !range ||
    min < 1024 ||
    max > 65535 ||
    min > max ||
    max - min + 1 > MAX_REMOTE_ADB_PORTS
  )
    throw new Error(
      `REDROID_BRIDGE_REMOTE_ADB_PORTS must be min-max with 1024 <= min <= max <= 65535 and at most ${MAX_REMOTE_ADB_PORTS} ports`,
    );
  return {
    bind,
    ports: { min, max },
    publicHost,
    maxConnections: boundedInteger(
      environment,
      "REDROID_BRIDGE_REMOTE_ADB_MAX_CONNECTIONS",
      4,
      1,
      16,
    ),
  };
};
