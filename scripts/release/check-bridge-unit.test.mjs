// Runs check-bridge-unit.sh against a stub `systemctl` that reports a loaded
// ExecStart in the format systemd prints it, and a real tar artifact / release
// directory.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const script = new URL("./check-bridge-unit.sh", import.meta.url).pathname;
const execStart = (entry) =>
  `{ path=/opt/redroid-cloud/runtime/node/bin/node ; argv[]=/opt/redroid-cloud/runtime/node/bin/node /opt/redroid-cloud/current/${entry} ; ignore_errors=no ; start_time=[n/a] ; stop_time=[n/a] ; pid=0 ; code=(null) ; status=0/0 }`;

const world = (loadedEntry) => {
  const root = mkdtempSync(join(tmpdir(), "rc-bridge-unit-"));
  const bin = join(root, "bin");
  mkdirSync(bin);
  const stub = join(bin, "systemctl");
  writeFileSync(
    stub,
    `#!/bin/sh\n[ "$*" = "show -p ExecStart --value redroid-cloud-bridge.service" ] || exit 9\necho '${loadedEntry === null ? "" : execStart(loadedEntry)}'\n`,
  );
  chmodSync(stub, 0o755);
  const release = join(root, "release");
  mkdirSync(join(release, "apps/redroid-bridge/dist"), { recursive: true });
  writeFileSync(join(release, "apps/redroid-bridge/dist/main.js"), "");
  mkdirSync(join(release, "apps/platform-api"), { recursive: true });
  const artifact = join(root, "rc-test.tar.gz");
  execFileSync("tar", ["-czf", artifact, "-C", release, "apps"], {
    env: { ...process.env, COPYFILE_DISABLE: "1" },
  });
  return { bin, release, artifact };
};

const check = ({ bin }, ...args) =>
  spawnSync("bash", [script, ...args], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
  });

test("passes when the loaded unit runs a file the artifact and release have", () => {
  const w = world("apps/redroid-bridge/dist/main.js");
  for (const args of [
    ["--artifact", w.artifact],
    ["--release", w.release],
  ]) {
    const result = check(w, ...args);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(
      result.stdout,
      "RC_BRIDGE_UNIT entry=apps/redroid-bridge/dist/main.js\n",
    );
  }
});

test("refuses a unit that runs a path the release does not have", () => {
  const w = world("apps/previous-bridge/dist/main.js");
  for (const args of [
    ["--artifact", w.artifact],
    ["--release", w.release],
  ]) {
    const result = check(w, ...args);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /apps\/previous-bridge\/dist\/main\.js/);
    assert.match(result.stderr, /daemon-reload/);
  }
});

test("refuses when no unit is loaded or it does not run from current", () => {
  for (const loaded of [null, "../elsewhere/main.js"]) {
    const w = world(loaded);
    const result = check(w, "--release", w.release);
    assert.equal(result.status, 1, `${loaded}`);
  }
});

test("needs a mode and a path", () => {
  const w = world("apps/redroid-bridge/dist/main.js");
  assert.equal(check(w).status, 2);
  assert.equal(check(w, "--release").status, 2);
});
