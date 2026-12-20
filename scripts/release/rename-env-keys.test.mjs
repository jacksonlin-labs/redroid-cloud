// Runs rename-env-keys.sh on temporary copies of a pre-1.3.0 bridge.env and
// api.env. The key list is the LAN host's (names only, 2026-10-04); every value
// is made up. Like the script, this file has to name the old keys.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const script = new URL("./rename-env-keys.sh", import.meta.url).pathname;

const bridgeBefore = [
  "# bridge, written before SR-T38",
  "HOST=127.0.0.1",
  "PORT=3100",
  "STF_BRIDGE_STF_URL=http://127.0.0.1:7100",
  "STF_BRIDGE_STF_TIMEOUT_MS=5000",
  "STF_BRIDGE_GET_ATTEMPTS=2",
  "STF_BRIDGE_CIRCUIT_FAILURES=5",
  "STF_BRIDGE_CIRCUIT_COOLDOWN_MS=30000",
  "STF_BRIDGE_SECRET_DIR=/var/lib/redroid-cloud/bridge/secrets",
  "STF_BRIDGE_ADMIN_TOKEN=value-admin-token-must-not-print",
  "STF_BRIDGE_SERVICE_KEY=value-service-key=with=equals",
  "STF_BRIDGE_PHASE4_ENABLED=true",
  "STF_BRIDGE_TRANSFER_DIR=/var/lib/redroid-cloud/bridge/transfers",
  "STF_BRIDGE_PLATFORM_URL=http://127.0.0.1:3000",
  "STF_BRIDGE_ALLOWED_ORIGINS=https://192.0.2.10",
  "STF_BRIDGE_ALLOWED_HOSTS=192.0.2.10",
  "STF_BRIDGE_APK_MAX_BYTES=2147483648",
  "STF_BRIDGE_SHELL_MODE=pty",
  "STF_BRIDGE_ADB_HOST=127.0.0.1",
  "STF_BRIDGE_ADB_PORT=5038",
  "STF_BRIDGE_STREAM_ENABLED=true",
  "STF_BRIDGE_STREAM_KEY=value stream key with spaces",
  "STF_BRIDGE_STREAM_MAX=8",
  "# STF_BRIDGE_SCREEN_ENCODER=OMX.google.h264.encoder",
  "STF_BRIDGE_REMOTE_ADB_PUBLIC_HOST=192.0.2.10",
  "STF_BRIDGE_REMOTE_ADB_PORTS=7400-7499",
  "STF_BRIDGE_NATIVE_GROUPS=commands,screen,remote-adb",
  "STF_BRIDGE_LEASE_MODE=platform",
  "STF_BRIDGE_WS_MAX_MESSAGE_BYTES=65536",
  "STF_BRIDGE_WS_MAX_BUFFERED_BYTES=2097152",
  "STF_BRIDGE_WS_COMMAND_RATE_PER_SECOND=120",
  "",
].join("\n");

const bridgeAfter = [
  "# bridge, written before SR-T38",
  "HOST=127.0.0.1",
  "PORT=3100",
  "REDROID_BRIDGE_SERVICE_KEY=value-service-key=with=equals",
  "REDROID_BRIDGE_PHASE4_ENABLED=true",
  "REDROID_BRIDGE_TRANSFER_DIR=/var/lib/redroid-cloud/bridge/transfers",
  "REDROID_BRIDGE_PLATFORM_URL=http://127.0.0.1:3000",
  "REDROID_BRIDGE_ALLOWED_ORIGINS=https://192.0.2.10",
  "REDROID_BRIDGE_ALLOWED_HOSTS=192.0.2.10",
  "REDROID_BRIDGE_APK_MAX_BYTES=2147483648",
  "REDROID_BRIDGE_ADB_HOST=127.0.0.1",
  "REDROID_BRIDGE_ADB_PORT=5038",
  "REDROID_BRIDGE_STREAM_ENABLED=true",
  "REDROID_BRIDGE_STREAM_KEY=value stream key with spaces",
  "REDROID_BRIDGE_STREAM_MAX=8",
  "# STF_BRIDGE_SCREEN_ENCODER=OMX.google.h264.encoder",
  "REDROID_BRIDGE_REMOTE_ADB_PUBLIC_HOST=192.0.2.10",
  "REDROID_BRIDGE_REMOTE_ADB_PORTS=7400-7499",
  "REDROID_BRIDGE_WS_MAX_MESSAGE_BYTES=65536",
  "REDROID_BRIDGE_WS_MAX_BUFFERED_BYTES=2097152",
  "REDROID_BRIDGE_WS_COMMAND_RATE_PER_SECOND=120",
  "",
].join("\n");

const apiBefore = [
  "DATABASE_URL=postgresql://value-db-must-not-print",
  "REDROID_CLOUD_PHASE3_ENABLED=true",
  "REDROID_CLOUD_STF_BRIDGE_URL=http://127.0.0.1:3100",
  "REDROID_CLOUD_STF_BRIDGE_KEY=value-service-key=with=equals",
  "REDROID_CLOUD_STF_BRIDGE_TIMEOUT_MS=8000",
  "REDROID_CLOUD_STF_SYSTEM_OWNER_EMAIL=system@example.invalid",
  "REDROID_CLOUD_STF_SYSTEM_OWNER_NAME=Value Owner Name",
  "REDROID_CLOUD_STF_CONTROL_LEASE_TIMEOUT_MS=86400000",
  "RC_MOBILE_RELEASES_DIR=/var/lib/redroid-cloud/mobile-releases",
  "",
].join("\n");

const apiAfter = [
  "DATABASE_URL=postgresql://value-db-must-not-print",
  "REDROID_CLOUD_PHASE3_ENABLED=true",
  "REDROID_CLOUD_BRIDGE_URL=http://127.0.0.1:3100",
  "REDROID_CLOUD_BRIDGE_KEY=value-service-key=with=equals",
  "REDROID_CLOUD_BRIDGE_TIMEOUT_MS=8000",
  "RC_MOBILE_RELEASES_DIR=/var/lib/redroid-cloud/mobile-releases",
  "",
].join("\n");

const fixture = (bridge = bridgeBefore, api = apiBefore) => {
  const directory = mkdtempSync(join(tmpdir(), "rc-env-rename-"));
  const bridgeEnv = join(directory, "bridge.env");
  const apiEnv = join(directory, "api.env");
  writeFileSync(bridgeEnv, bridge);
  writeFileSync(apiEnv, api);
  chmodSync(bridgeEnv, 0o640);
  chmodSync(apiEnv, 0o640);
  return { directory, bridgeEnv, apiEnv };
};

const run = ({ bridgeEnv, apiEnv }, ...extra) =>
  execFileSync(
    "bash",
    [script, ...extra, "--bridge-env", bridgeEnv, "--api-env", apiEnv],
    { encoding: "utf8" },
  );

const values = (content) =>
  content
    .split("\n")
    .filter((line) => /^[A-Z_]+=/.test(line))
    .map((line) => line.slice(line.indexOf("=") + 1))
    .filter((value) => value.length >= 4);

const assertNoValues = (output) => {
  for (const value of [...values(bridgeBefore), ...values(apiBefore)])
    assert.equal(output.includes(value), false, `printed a value: ${value}`);
};

test("rewrites both files, keeps the originals as backups and prints names only", () => {
  const files = fixture();
  const output = run(files);
  assert.equal(readFileSync(files.bridgeEnv, "utf8"), bridgeAfter);
  assert.equal(readFileSync(files.apiEnv, "utf8"), apiAfter);
  assert.equal(
    readFileSync(`${files.bridgeEnv}.bak-pre-rename`, "utf8"),
    bridgeBefore,
  );
  assert.equal(
    readFileSync(`${files.apiEnv}.bak-pre-rename`, "utf8"),
    apiBefore,
  );
  for (const file of [
    files.bridgeEnv,
    files.apiEnv,
    `${files.bridgeEnv}.bak-pre-rename`,
  ])
    assert.equal(statSync(file).mode & 0o777, 0o640, file);
  assertNoValues(output);
  assert.match(
    output,
    /^RC_ENV_RENAME bridge\.env rename STF_BRIDGE_SERVICE_KEY REDROID_BRIDGE_SERVICE_KEY$/m,
  );
  assert.match(
    output,
    /^RC_ENV_RENAME bridge\.env drop STF_BRIDGE_ADMIN_TOKEN$/m,
  );
  assert.match(
    output,
    /^RC_ENV_RENAME bridge\.env drop STF_BRIDGE_LEASE_MODE$/m,
  );
  assert.match(
    output,
    /^RC_ENV_RENAME api\.env rename REDROID_CLOUD_STF_BRIDGE_KEY REDROID_CLOUD_BRIDGE_KEY$/m,
  );
  assert.match(
    output,
    /^RC_ENV_RENAME api\.env drop REDROID_CLOUD_STF_SYSTEM_OWNER_NAME$/m,
  );
  assert.match(output, /^RC_ENV_RENAME bridge\.env written$/m);
  assert.deepEqual(readdirSync(files.directory).sort(), [
    "api.env",
    "api.env.bak-pre-rename",
    "bridge.env",
    "bridge.env.bak-pre-rename",
  ]);
});

test("a second run changes nothing and makes no backup", () => {
  const files = fixture();
  run(files);
  const output = run(files);
  assert.equal(
    output,
    "RC_ENV_RENAME bridge.env unchanged\nRC_ENV_RENAME api.env unchanged\n",
  );
  assert.equal(readFileSync(files.bridgeEnv, "utf8"), bridgeAfter);
  assert.equal(readFileSync(files.apiEnv, "utf8"), apiAfter);
  assert.equal(readdirSync(files.directory).length, 4);
});

test("--dry-run prints the plan and writes nothing", () => {
  const files = fixture();
  const output = run(files, "--dry-run");
  assert.match(
    output,
    /^RC_ENV_RENAME bridge\.env rename STF_BRIDGE_STREAM_KEY REDROID_BRIDGE_STREAM_KEY$/m,
  );
  assert.match(output, /^RC_ENV_RENAME api\.env dry-run, not written$/m);
  assertNoValues(output);
  assert.equal(readFileSync(files.bridgeEnv, "utf8"), bridgeBefore);
  assert.equal(readFileSync(files.apiEnv, "utf8"), apiBefore);
  assert.deepEqual(readdirSync(files.directory).sort(), [
    "api.env",
    "bridge.env",
  ]);
});

test("a key already under the new name keeps its value and the old line goes", () => {
  const files = fixture(
    "STF_BRIDGE_WS_MAX_MESSAGE_BYTES=1024\nREDROID_BRIDGE_WS_MAX_MESSAGE_BYTES=65536\n",
    "REDROID_CLOUD_BRIDGE_URL=http://127.0.0.1:3100\n",
  );
  const output = run(files);
  assert.equal(
    readFileSync(files.bridgeEnv, "utf8"),
    "REDROID_BRIDGE_WS_MAX_MESSAGE_BYTES=65536\n",
  );
  assert.match(
    output,
    /^RC_ENV_RENAME bridge\.env keep REDROID_BRIDGE_WS_MAX_MESSAGE_BYTES drop STF_BRIDGE_WS_MAX_MESSAGE_BYTES$/m,
  );
  assert.match(output, /^RC_ENV_RENAME api\.env unchanged$/m);
});

test("an existing pre-rename backup is never overwritten", () => {
  const files = fixture();
  run(files);
  // A rollback restores the old file; deploying again must keep the first backup.
  writeFileSync(files.bridgeEnv, bridgeBefore);
  const output = run(files);
  assert.equal(
    readFileSync(`${files.bridgeEnv}.bak-pre-rename`, "utf8"),
    bridgeBefore,
  );
  const second = readdirSync(files.directory).filter((name) =>
    /^bridge\.env\.bak-pre-rename-\d{8}T\d{6}Z$/.test(name),
  );
  assert.equal(second.length, 1);
  assert.match(output, new RegExp(`backup .*${second[0]}$`, "m"));
  assert.equal(readFileSync(files.bridgeEnv, "utf8"), bridgeAfter);
});

test("a missing file stops the script before anything is written", () => {
  const files = fixture();
  assert.throws(() =>
    execFileSync(
      "bash",
      [
        script,
        "--bridge-env",
        join(files.directory, "absent.env"),
        "--api-env",
        files.apiEnv,
      ],
      { stdio: "pipe" },
    ),
  );
  assert.equal(readFileSync(files.apiEnv, "utf8"), apiBefore);
});
