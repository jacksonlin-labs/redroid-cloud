import { startStfBridgeServer } from "./server.js";
import { PlatformTicketClient } from "./platform-client.js";
import { installGracefulShutdown } from "./graceful-shutdown.js";
import {
  bridgeRemoteAdbRuntime,
  bridgeRuntimeLimits,
  bridgeScreenRuntime,
  bridgeShellRuntime,
  bridgeStreamRuntime,
} from "./runtime-limits.js";
import { DEFAULT_PHASE5_FILE_MAX_BYTES } from "./phase5-file-upload.js";
import { clearReverseForwards } from "./native-forwards.js";
import { RemoteAdbRegistry } from "./remote-adb/registry.js";
import { DeviceInventory } from "./device-inventory.js";
import { BridgeStatus } from "./bridge-status.js";

const required = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
};

const positiveInteger = (name: string, fallback: number) => {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value <= 0)
    throw new Error(`${name} must be a positive integer`);
  return value;
};

const list = (name: string) =>
  required(name)
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);

// Every key is REDROID_BRIDGE_* (03 §10). deploy.sh rewrites a pre-1.3.0
// bridge.env once and drops the keys the STF backend used to read
// (scripts/release/rename-env-keys.sh); keys under the old prefix are not read.
const phase4Enabled = process.env.REDROID_BRIDGE_PHASE4_ENABLED === "true";
const runtimeLimits = bridgeRuntimeLimits(process.env);
const shellRuntime = bridgeShellRuntime(process.env);
const screenProfile = bridgeScreenRuntime(process.env);
const streamRuntime = bridgeStreamRuntime(process.env);
const remoteAdbRuntime = bridgeRemoteAdbRuntime(process.env);
const serviceKey = required("REDROID_BRIDGE_SERVICE_KEY");
const adb = { host: shellRuntime.adbHost, port: shellRuntime.adbPort };

if (phase4Enabled) {
  // Forwards left by a previous process have no channel to own them any more.
  const cleared = await clearReverseForwards(adb).catch((error: unknown) => ({
    cleared: 0,
    failed: -1,
    error: error instanceof Error ? error.message : "unknown",
  }));
  process.stdout.write(
    `${JSON.stringify({ event: "bridge.startup.reverse-forwards", ...cleared })}\n`,
  );
}
const platformClient = phase4Enabled
  ? new PlatformTicketClient({
      baseUrl: required("REDROID_BRIDGE_PLATFORM_URL"),
      serviceKey,
    })
  : null;
// Remote ADB has only the relay now (03 §1.1: the public host is required
// whenever the remote-adb group is native, which it always is).
if (phase4Enabled && !remoteAdbRuntime) {
  console.error(
    "REDROID_BRIDGE_PHASE4_ENABLED=true needs REDROID_BRIDGE_REMOTE_ADB_PUBLIC_HOST: remote ADB is served by the bridge's relay (03 §1.1)",
  );
  process.exit(1);
}
if (remoteAdbRuntime && !platformClient) {
  console.error(
    "REDROID_BRIDGE_REMOTE_ADB_PUBLIC_HOST requires REDROID_BRIDGE_PHASE4_ENABLED (the relay reads keys from the platform)",
  );
  process.exit(1);
}
const remoteAdb =
  remoteAdbRuntime && platformClient
    ? new RemoteAdbRegistry({
        runtime: remoteAdbRuntime,
        adb,
        platform: platformClient,
        metrics: (entry) => process.stdout.write(`${JSON.stringify(entry)}\n`),
      })
    : undefined;
const server = startStfBridgeServer({
  status: new BridgeStatus({ adb }),
  serviceKey,
  host: process.env.HOST ?? "127.0.0.1",
  port: positiveInteger("PORT", 3100),
  ...(platformClient
    ? {
        phase4: {
          platform: platformClient,
          allowedOrigins: list("REDROID_BRIDGE_ALLOWED_ORIGINS"),
          allowedHosts: list("REDROID_BRIDGE_ALLOWED_HOSTS").map((value) =>
            value.toLowerCase(),
          ),
          transferDirectory: required("REDROID_BRIDGE_TRANSFER_DIR"),
          apkMaxBytes: positiveInteger(
            "REDROID_BRIDGE_APK_MAX_BYTES",
            2 * 1024 * 1024 * 1024,
          ),
          fileMaxBytes: positiveInteger(
            "REDROID_BRIDGE_FILE_MAX_BYTES",
            DEFAULT_PHASE5_FILE_MAX_BYTES,
          ),
          ...runtimeLimits,
          ...shellRuntime,
          screenProfile,
        },
      }
    : {}),
  stream: streamRuntime,
  ...(remoteAdb ? { remoteAdb } : {}),
  inventory: new DeviceInventory({ adb }),
});
installGracefulShutdown(server);
