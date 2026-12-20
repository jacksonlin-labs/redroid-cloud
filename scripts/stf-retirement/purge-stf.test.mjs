// Runs purge-stf.sh against a host built in a temporary directory
// (RC_SR_PURGE_ROOT) and stub `docker`, `systemctl`, `curl`, `pgrep` and `id`
// that read and change one JSON state file. The backups are real gzip/tar
// files with real SHA256SUMS, so the checks run the same tools as on the host.
// Every test builds its own host, so they run concurrently.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";

const script = new URL("./purge-stf.sh", import.meta.url).pathname;
const SERVICE_KEY = "k".repeat(40);
const SECRET = "shadow-identity-secret-value";

// One stub for every command; the wrapper passes its own name first.
const stubSource = String.raw`
import { readFileSync, writeFileSync } from "node:fs";
const statePath = process.env.RC_TEST_STATE;
const state = JSON.parse(readFileSync(statePath, "utf8"));
const [command, ...args] = process.argv.slice(2);
const stdin = command === "curl" ? readFileSync(0, "utf8") : "";
state.calls.push([command, ...args]);
const save = () => writeFileSync(statePath, JSON.stringify(state));
const out = (lines) => { if (lines.length) process.stdout.write(lines.join("\n") + "\n"); };
const flag = (name) => { const i = args.indexOf(name); return i === -1 ? undefined : args[i + 1]; };
const filters = () => args.flatMap((a, i) => (args[i - 1] === "--filter" ? [a] : []));
const label = (labels, filter) => { const [k, v] = filter.slice(6).split("="); return labels?.[k] === v; };
const usedVolumes = () => Object.values(state.containers).flatMap((c) => c.volumes ?? []);
const finish = (code = 0) => { save(); process.exit(code); };

if (command === "id") { out(["0"]); finish(); }
if (command === "pgrep") finish(state.node20Process ? 0 : 1);
if (command === "curl") {
  const ok = stdin.trim() === "Authorization: Bearer " + state.serviceKey;
  if (!ok || !state.capabilities) finish(22);
  out([JSON.stringify({ data: state.capabilities })]);
  finish();
}
if (command === "systemctl") {
  const unit = state.units[args.at(-1)] ?? {};
  if (args[0] === "is-active") { out([unit.active ?? "inactive"]); finish(unit.active === "active" ? 0 : 3); }
  if (args[0] === "is-enabled") { out([unit.enabled ?? "not-found"]); finish(unit.enabled === "enabled" ? 0 : 1); }
  if (args[0] === "show") { out([unit[flag("-p")] ?? ""]); finish(); }
  if (args[0] === "daemon-reload" || args[0] === "reset-failed") finish();
  finish(9);
}
if (command === "docker") {
  const [group, verb] = args;
  if (group === "info") finish();
  if (group === "container" && verb === "inspect") {
    const c = state.containers[args.at(-1)];
    if (!c) finish(1);
    if (flag("-f")) out([String(c.running)]);
    finish();
  }
  if (group === "ps") {
    let names = Object.keys(state.containers);
    for (const f of filters()) {
      names = names.filter((n) => {
        const c = state.containers[n];
        if (f.startsWith("label=")) return label(c.labels, f);
        if (f.startsWith("ancestor=")) return c.image === f.slice(9);
        if (f.startsWith("volume=")) return (c.volumes ?? []).includes(f.slice(7));
        return false;
      });
    }
    out(names);
    finish();
  }
  if (group === "image" && verb === "ls") {
    if (args.includes("-q")) out(state.images.filter((i) => i.repo === "<none>").map((i) => i.id));
    else out(state.images.map((i) => i.repo + ":" + i.tag + " " + i.id));
    finish();
  }
  if (group === "image" && verb === "inspect") {
    const i = state.images.find((x) => x.id === args.at(-1));
    if (!i) finish(1);
    out([JSON.stringify(i.cmd)]);
    finish();
  }
  if (group === "rmi") {
    const ref = args[1];
    const at = state.images.findIndex((i) => i.id === ref || i.repo + ":" + i.tag === ref);
    if (at === -1) finish(1);
    if (Object.values(state.containers).some((c) => c.image === state.images[at].id)) finish(1);
    state.images.splice(at, 1);
    finish();
  }
  if (group === "rm") {
    if (!state.containers[args[1]]) finish(1);
    delete state.containers[args[1]];
    finish();
  }
  if (group === "volume") {
    const name = args.at(-1);
    if (verb === "inspect") {
      const v = state.volumes[name];
      if (!v) finish(1);
      const format = flag("-f");
      if (format === "{{json .Labels}}") out([JSON.stringify(v.labels)]);
      else if (format === "{{.Mountpoint}}") out([v.mountpoint]);
      finish();
    }
    if (verb === "ls") {
      let names = Object.keys(state.volumes);
      for (const f of filters()) {
        if (f === "dangling=true") names = names.filter((n) => !usedVolumes().includes(n));
        else names = names.filter((n) => label(state.volumes[n].labels, f));
      }
      out(names);
      finish();
    }
    if (verb === "rm") {
      if (!state.volumes[name] || usedVolumes().includes(name)) finish(1);
      delete state.volumes[name];
      finish();
    }
  }
  if (group === "network") {
    if (verb === "ls") {
      let names = Object.keys(state.networks);
      for (const f of filters()) names = names.filter((n) => label(state.networks[n].labels, f));
      out(names);
      finish();
    }
    if (verb === "rm") { delete state.networks[args.at(-1)]; finish(); }
  }
  finish(9);
}
finish(9);
`;

const put = (path, content, mode) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  if (mode) chmodSync(path, mode);
};
const sums = (dir, files, name) =>
  writeFileSync(
    join(dir, name),
    execFileSync("sha256sum", files, { cwd: dir, encoding: "utf8" }),
  );
const tarGz = (archive, cwd, members) =>
  execFileSync("tar", ["-czf", archive, "-C", cwd, ...members], {
    env: { ...process.env, COPYFILE_DISABLE: "1" },
  });

const IMAGES = [
  {
    repo: "redroid/stf",
    tag: "3.7.9-vendored-r2",
    id: "f2389222492a",
    cmd: ["stf", "--help"],
  },
  {
    repo: "redroid/stf",
    tag: "3.7.9-vendored",
    id: "eb6e3a97e466",
    cmd: ["stf", "--help"],
  },
  {
    repo: "rethinkdb",
    tag: "2.4.4-bookworm-slim",
    id: "576a028b0c64",
    cmd: ["rethinkdb", "--bind", "all"],
  },
  {
    repo: "devicefarmer/stf",
    tag: "3.7.9",
    id: "054e6034faab",
    cmd: ["stf", "--help"],
  },
  { repo: "<none>", tag: "<none>", id: "03d9e08360b4", cmd: ["stf", "--help"] },
  // Not STF: an untagged redroid build and a tagged image with a similar name.
  { repo: "<none>", tag: "<none>", id: "267eec129a91", cmd: null },
  { repo: "redroid/redroid", tag: "14.0.0", id: "aaaaaaaaaaaa", cmd: null },
];
const STF_IMAGE_TAGS = IMAGES.filter(
  (i) => i.repo !== "<none>" && i.repo !== "redroid/redroid",
).map((i) => `${i.repo}:${i.tag}`);

const world = (change = {}) => {
  const root = mkdtempSync(join(tmpdir(), "rc-purge-stf-"));
  const host = join(root, "host");
  const backups = join(host, "var/backups/redroid-cloud");

  // archive-rethinkdb.sh output.
  const archive = join(backups, "stf-final/20261003T171152Z");
  const tables = Object.fromEntries(
    ["accessTokens", "devices", "groups", "logs", "users", "vncauth"].map(
      (t) => [
        t,
        {
          primaryKey: "id",
          indexes: [],
          rows: t === "users" || t === "groups" ? [{ id: "x" }] : [],
        },
      ],
    ),
  );
  put(
    join(archive, "stf-rethinkdb-logical.json"),
    JSON.stringify({ database: "stf", tables }),
  );
  put(join(archive, "config/compose.yaml"), "services: {}\n");
  sums(
    archive,
    ["stf-rethinkdb-logical.json", "config/compose.yaml"],
    "BACKUPS.sha256",
  );

  // The pre-M5 backup.
  const preM5 = join(backups, "pre-m5-20261004T062343Z");
  const staging = join(root, "staging");
  put(join(staging, "opt/stf/compose.yaml"), "services: {}\n");
  put(join(staging, "images/manifest.json"), "[]\n");
  put(join(staging, "volume/rethinkdb_data/metadata"), "x\n");
  mkdirSync(preM5, { recursive: true });
  tarGz(join(preM5, "opt-stf.tar.gz"), staging, ["opt"]);
  tarGz(join(preM5, "stf-images.tar.gz"), join(staging, "images"), ["."]);
  tarGz(join(preM5, "rethinkdb-volume.tar.gz"), join(staging, "volume"), ["."]);
  writeFileSync(
    join(preM5, "stf-images.txt"),
    STF_IMAGE_TAGS.join("\n") + "\n",
  );
  sums(
    preM5,
    [
      "opt-stf.tar.gz",
      "stf-images.tar.gz",
      "rethinkdb-volume.tar.gz",
      "stf-images.txt",
    ],
    "SHA256SUMS",
  );

  // What the purge deletes.
  put(join(host, "opt/stf/compose.yaml"), "services: {}\n");
  put(join(host, "opt/stf/.env"), "STF_ADMIN_TOKEN=do-not-print\n", 0o640);
  const runtime = join(host, "opt/redroid-cloud/runtime");
  put(join(runtime, "node-v22.23.2-linux-x64/bin/node"), "");
  put(join(runtime, "node-v20.20.2-linux-x64/bin/node"), "");
  symlinkSync("node-v22.23.2-linux-x64", join(runtime, "node"));
  symlinkSync("node-v20.20.2-linux-x64", join(runtime, "node20"));
  const secrets = join(host, "var/lib/redroid-cloud/bridge/secrets");
  put(join(secrets, "27685b3a-1a3d-4374-bb5a-67a4bd49ee1e"), SECRET, 0o600);
  put(join(host, "var/lib/redroid-cloud/bridge/transfers/.keep"), "");
  const units = join(host, "etc/systemd/system");
  put(
    join(units, "redroid-stf-adb.service"),
    "[Service]\nExecStart=/usr/bin/adb -L tcp:5038 server nodaemon\n",
  );
  put(
    join(units, "redroid-stf-adb.service.d/20-controller-managed.conf"),
    "[Service]\nExecStartPost=\n",
  );
  put(
    join(units, "redroid-cloud-bridge.service"),
    "[Service]\nExecStart=/opt/redroid-cloud/runtime/node/bin/node x\n",
  );
  // Not a unit (systemd ignores the suffix), so naming node 20 is fine.
  put(
    join(units, "redroid-cloud-bridge.service.bak-sr-t1"),
    "ExecStart=/opt/redroid-cloud/runtime/node20/bin/node\n",
  );
  const env = join(host, "etc/redroid-cloud");
  put(
    join(env, "bridge.env"),
    `HOST=127.0.0.1\nREDROID_BRIDGE_SERVICE_KEY=${SERVICE_KEY}\n`,
    0o640,
  );
  put(
    join(env, "bridge.env.bak-pre-rename"),
    `STF_BRIDGE_ADMIN_TOKEN=do-not-print\nSTF_BRIDGE_SECRET_DIR=/var/lib/redroid-cloud/bridge/secrets\n`,
    0o640,
  );
  // An older layout named another directory; one outside the bridge's state
  // roots and transfers/ are never taken from a backup.
  put(
    join(env, "bridge.env.bak-sr-20260801T000000Z"),
    `STF_BRIDGE_SECRET_DIR="/var/lib/redroid-stf-bridge/secrets"\n`,
    0o640,
  );
  put(
    join(env, "bridge.env.bak-sr-20260802T000000Z"),
    "STF_BRIDGE_SECRET_DIR=/etc\n",
    0o640,
  );
  put(
    join(env, "bridge.env.bak-sr-20260803T000000Z"),
    "STF_BRIDGE_SECRET_DIR=/var/lib/redroid-cloud/bridge/transfers\n",
    0o640,
  );
  put(
    join(
      host,
      "var/lib/redroid-stf-bridge/secrets/58ac545c-eac5-4d76-82c5-88d483cc329d",
    ),
    SECRET,
    0o600,
  );

  const anonymous = join(root, "docker/volumes/3728/_data");
  put(join(anonymous, "rethinkdb_data/metadata"), "x\n");
  const unrelated = join(root, "docker/volumes/4444/_data");
  put(join(unrelated, "something-else"), "x\n");
  const named = join(root, "docker/volumes/stf_stf-rethinkdb-data/_data");
  put(join(named, "rethinkdb_data/metadata"), "x\n");

  const state = {
    calls: [],
    serviceKey: SERVICE_KEY,
    node20Process: false,
    capabilities: {
      contractVersion: "3.7.9",
      deviceBackend: {
        commands: "native",
        screen: "native",
        remoteAdb: "native",
        lease: "platform",
        remoteAdbPorts: null,
      },
    },
    containers: {
      stf: {
        running: false,
        image: "f2389222492a",
        labels: { "com.docker.compose.project": "stf" },
      },
      "stf-rethinkdb": {
        running: false,
        image: "576a028b0c64",
        labels: { "com.docker.compose.project": "stf" },
        volumes: ["stf_stf-rethinkdb-data"],
      },
      "redroid-a14-1": {
        running: true,
        image: "aaaaaaaaaaaa",
        labels: {},
        volumes: ["redroid-cloud-vision-content"],
      },
    },
    images: structuredClone(IMAGES),
    volumes: {
      "stf_stf-rethinkdb-data": {
        labels: {
          "com.docker.compose.project": "stf",
          "com.docker.compose.volume": "stf-rethinkdb-data",
        },
        mountpoint: named,
      },
      3728: {
        labels: { "com.docker.volume.anonymous": "" },
        mountpoint: anonymous,
      },
      4444: {
        labels: { "com.docker.volume.anonymous": "" },
        mountpoint: unrelated,
      },
      "redroid-cloud-vision-content": {
        labels: null,
        mountpoint: join(root, "docker/volumes/vision/_data"),
      },
    },
    networks: {
      stf_default: {
        labels: {
          "com.docker.compose.project": "stf",
          "com.docker.compose.network": "default",
        },
      },
      "redroid-net": { labels: {} },
    },
    units: {
      "redroid-cloud-bridge.service": {
        active: "active",
        enabled: "enabled",
        ExecStart:
          "{ path=/opt/redroid-cloud/runtime/node/bin/node ; argv[]=/opt/redroid-cloud/runtime/node/bin/node /opt/redroid-cloud/current/apps/redroid-bridge/dist/main.js ; ignore_errors=no ; start_time=[n/a] ; stop_time=[n/a] ; pid=0 ; code=(null) ; status=0/0 }",
        ReadWritePaths: "/var/lib/redroid-cloud/bridge/transfers",
      },
      "redroid-cloud-adb.service": { active: "active", enabled: "enabled" },
      "redroid-stf-adb.service": { active: "inactive", enabled: "disabled" },
    },
  };
  change.state?.(state);
  change.files?.({
    host,
    backups,
    archive,
    preM5,
    secrets,
    units,
    env,
    runtime,
  });

  const statePath = join(root, "state.json");
  writeFileSync(statePath, JSON.stringify(state));
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(join(root, "stub.mjs"), stubSource);
  for (const name of ["docker", "systemctl", "curl", "pgrep", "id"])
    put(
      join(bin, name),
      `#!/bin/sh\nexec "${process.execPath}" "${join(root, "stub.mjs")}" ${name} "$@"\n`,
      0o755,
    );
  return { root, host, backups, secrets, units, runtime, statePath };
};

const run = (w, ...args) =>
  new Promise((resolve, reject) => {
    const child = spawn("bash", [script, ...args], {
      env: {
        ...process.env,
        PATH: `${join(w.root, "bin")}:${process.env.PATH}`,
        RC_SR_PURGE_ROOT: w.host,
        RC_TEST_STATE: w.statePath,
      },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
const stateOf = (w) => JSON.parse(readFileSync(w.statePath, "utf8"));
const mutating = (w) =>
  stateOf(w).calls.filter(
    ([c, a, b]) =>
      (c === "docker" && (["rm", "rmi"].includes(a) || b === "rm")) ||
      (c === "systemctl" && ["daemon-reload", "reset-failed"].includes(a)),
  );
const markers = (stdout) =>
  Object.fromEntries(
    [...stdout.matchAll(/^RC_SR_(\w+)=(ok|fail)$/gm)].map((m) => [m[1], m[2]]),
  );
const leaks = (w, result) => {
  const all = result.stdout + result.stderr + JSON.stringify(stateOf(w).calls);
  assert.doesNotMatch(all, new RegExp(SERVICE_KEY));
  assert.doesNotMatch(all, new RegExp(SECRET));
  assert.doesNotMatch(all, /do-not-print/);
};

const EXPECTED_PLAN = [
  "container stf",
  "container stf-rethinkdb",
  "image redroid/stf:3.7.9-vendored-r2 (f2389222492a)",
  "image redroid/stf:3.7.9-vendored (eb6e3a97e466)",
  "image rethinkdb:2.4.4-bookworm-slim (576a028b0c64)",
  "image devicefarmer/stf:3.7.9 (054e6034faab)",
  "image 03d9e08360b4 (03d9e08360b4)",
  "volume stf_stf-rethinkdb-data",
  "volume 3728 (anonymous, rethinkdb_data only; backed up first)",
  "network stf_default",
];

describe("purge-stf.sh", { concurrency: true }, () => {
  test("--dry-run lists every STF object and deletes nothing", async () => {
    const w = world();
    const result = await run(w, "--dry-run");
    assert.equal(result.status, 0, result.stderr);
    const plan = [...result.stdout.matchAll(/^would delete: (.*)$/gm)].map(
      (m) => m[1],
    );
    for (const line of EXPECTED_PLAN)
      assert.ok(plan.includes(line), `${line}\n${result.stdout}`);
    for (const path of [
      "opt/stf",
      "opt/redroid-cloud/runtime/node20",
      "opt/redroid-cloud/runtime/node-v20.20.2-linux-x64",
    ])
      assert.ok(plan.includes(`path ${join(w.host, path)}`), path);
    assert.ok(plan.includes(`path ${w.secrets} (1 files; backed up first)`));
    assert.ok(
      plan.includes(
        `path ${join(w.host, "var/lib/redroid-stf-bridge/secrets")} (1 files; backed up first)`,
      ),
    );
    assert.doesNotMatch(result.stdout, /path .*\/(etc|transfers)$/m);
    assert.ok(
      plan.includes(
        `unit ${join(w.units, "redroid-stf-adb.service")} (backed up first)`,
      ),
    );
    assert.ok(
      plan.includes(
        `unit ${join(w.units, "redroid-stf-adb.service.d")} (backed up first)`,
      ),
    );
    // Not STF: the redroid images, the unrelated anonymous volume, other networks.
    assert.doesNotMatch(
      result.stdout,
      /267eec129a91|aaaaaaaaaaaa|4444|redroid-net|vision-content|node-v22/,
    );
    assert.match(
      result.stdout,
      /^keep: .*bridge\.env\.bak-pre-rename \(not STF-only\)$/m,
    );
    assert.match(result.stdout, /^objects: 17$/m);
    const marks = markers(result.stdout);
    for (const name of [
      "ROOT",
      "TOOLS",
      "INVENTORY",
      "ARCHIVE",
      "BACKUP",
      "CONTAINERS",
      "BRIDGE",
      "ADB",
      "NODE20",
      "PLAN",
      "DRY_RUN",
    ])
      assert.equal(marks[name], "ok", name);
    assert.deepEqual(mutating(w), []);
    for (const path of [
      "opt/stf/.env",
      "opt/redroid-cloud/runtime/node-v20.20.2-linux-x64/bin/node",
    ])
      assert.ok(existsSync(join(w.host, path)), path);
    assert.ok(existsSync(w.secrets));
    assert.ok(
      !readdirSync(w.backups).some((name) => name.includes("stf-purge")),
    );
    leaks(w, result);
  });

  test("the purge backs up, deletes everything listed, and a second run passes with nothing left", async () => {
    const w = world();
    const result = await run(w);
    assert.equal(result.status, 0, result.stderr);
    const marks = markers(result.stdout);
    for (const name of [
      "PURGE_BACKUP",
      "CONTAINERS_RM",
      "IMAGES_RM",
      "VOLUMES_RM",
      "NETWORKS_RM",
      "PATHS_RM",
      "UNIT_RM",
      "VERIFY",
    ])
      assert.equal(marks[name], "ok", name);
    const state = stateOf(w);
    assert.deepEqual(Object.keys(state.containers), ["redroid-a14-1"]);
    assert.deepEqual(
      state.images.map((i) => i.id),
      ["267eec129a91", "aaaaaaaaaaaa"],
    );
    assert.deepEqual(Object.keys(state.volumes).sort(), [
      "4444",
      "redroid-cloud-vision-content",
    ]);
    assert.deepEqual(Object.keys(state.networks), ["redroid-net"]);
    for (const path of [
      "opt/stf",
      "opt/redroid-cloud/runtime/node20",
      "opt/redroid-cloud/runtime/node-v20.20.2-linux-x64",
      "etc/systemd/system/redroid-stf-adb.service",
      "etc/systemd/system/redroid-stf-adb.service.d",
    ])
      assert.ok(!existsSync(join(w.host, path)), path);
    assert.ok(!existsSync(w.secrets));
    assert.ok(!existsSync(join(w.host, "var/lib/redroid-stf-bridge/secrets")));
    for (const path of [
      "opt/redroid-cloud/runtime/node-v22.23.2-linux-x64/bin/node",
      "etc",
      "var/lib/redroid-cloud/bridge/transfers/.keep",
      "etc/redroid-cloud/bridge.env.bak-pre-rename",
    ])
      assert.ok(existsSync(join(w.host, path)), path);
    assert.ok(
      state.calls.some(([c, a]) => c === "systemctl" && a === "daemon-reload"),
    );

    // The root-only backup holds the secrets, the old unit and the anonymous volume.
    const [purgeDir] = readdirSync(w.backups).filter((name) =>
      /^stf-purge-\d{8}T\d{6}Z$/.test(name),
    );
    assert.ok(purgeDir, readdirSync(w.backups).join(" "));
    const dir = join(w.backups, purgeDir);
    assert.equal(statSync(dir).mode & 0o777, 0o700);
    assert.deepEqual(readdirSync(dir).sort(), [
      "SHA256SUMS",
      "bridge-secrets.tar.gz",
      "stf-adb-unit.tar.gz",
      "volume-3728.tar.gz",
    ]);
    for (const file of readdirSync(dir))
      assert.equal(statSync(join(dir, file)).mode & 0o777, 0o600, file);
    execFileSync("sha256sum", ["-c", "SHA256SUMS"], { cwd: dir });
    const listing = (file) =>
      execFileSync("tar", ["-tzf", join(dir, file)], { encoding: "utf8" });
    assert.match(
      listing("bridge-secrets.tar.gz"),
      /var\/lib\/redroid-cloud\/bridge\/secrets\/27685b3a-1a3d-4374-bb5a-67a4bd49ee1e/,
    );
    assert.match(
      listing("bridge-secrets.tar.gz"),
      /var\/lib\/redroid-stf-bridge\/secrets\/58ac545c/,
    );
    assert.match(
      listing("stf-adb-unit.tar.gz"),
      /redroid-stf-adb\.service\.d\/20-controller-managed\.conf/,
    );
    assert.match(listing("volume-3728.tar.gz"), /rethinkdb_data\/metadata/);
    leaks(w, result);

    const again = await run(w);
    assert.equal(again.status, 0, again.stderr);
    assert.match(again.stdout, /^objects: 0$/m);
    assert.equal(markers(again.stdout).VERIFY, "ok");
    assert.equal(
      readdirSync(w.backups).filter((name) => name.startsWith("stf-purge-"))
        .length,
      1,
    );
  });

  // Each case breaks one precondition; one world breaks them all at once (the
  // checks are independent), so every reason must show up and its step fail.
  const refusals = [
    [
      "no verified RethinkDB archive",
      {
        files: ({ archive }) =>
          writeFileSync(join(archive, "stf-rethinkdb-logical.json"), "{}"),
      },
      "ARCHIVE",
      /no verified RethinkDB archive/,
    ],
    [
      "a pre-M5 tarball that fails gzip -t",
      {
        files: ({ preM5 }) => {
          writeFileSync(join(preM5, "rethinkdb-volume.tar.gz"), "not gzip");
          sums(
            preM5,
            [
              "opt-stf.tar.gz",
              "stf-images.tar.gz",
              "rethinkdb-volume.tar.gz",
              "stf-images.txt",
            ],
            "SHA256SUMS",
          );
        },
      },
      "BACKUP",
      /rethinkdb-volume\.tar\.gz fails gzip -t/,
    ],
    [
      "no pre-M5 backup",
      {
        files: ({ preM5 }) => execFileSync("rm", ["-rf", preM5]),
      },
      "BACKUP",
      /no .*pre-m5-<UTC time>/,
    ],
    [
      "an STF image the pre-M5 backup does not hold",
      {
        state: (s) =>
          s.images.push({
            repo: "redroid/stf",
            tag: "3.7.9-vendored-r3",
            id: "bbbbbbbbbbbb",
            cmd: ["stf"],
          }),
      },
      "BACKUP",
      /redroid\/stf:3\.7\.9-vendored-r3 is not in stf-images\.txt/,
    ],
    [
      "STF still running",
      {
        state: (s) => {
          s.containers.stf.running = true;
        },
      },
      "CONTAINERS",
      /stf is running/,
    ],
    [
      "another container on an STF image",
      {
        state: (s) => {
          s.containers.other = {
            running: false,
            image: "054e6034faab",
            labels: {},
          };
        },
      },
      "CONTAINERS",
      /other uses image devicefarmer\/stf:3\.7\.9/,
    ],
    [
      "a bridge that still answers with an STF backend",
      {
        state: (s) => {
          s.capabilities.deviceBackend.lease = "stf";
        },
      },
      "BRIDGE",
      /not all native/,
    ],
    [
      "a loaded bridge unit that still names the secrets directory",
      {
        state: (s) => {
          s.units["redroid-cloud-bridge.service"].ReadWritePaths =
            "/var/lib/redroid-cloud/bridge/secrets /var/lib/redroid-cloud/bridge/transfers";
        },
      },
      "BRIDGE",
      /ReadWritePaths=\/var\/lib\/redroid-cloud\/bridge\/secrets/,
    ],
    [
      "STF_BRIDGE_ keys left in bridge.env",
      {
        files: ({ env }) =>
          writeFileSync(
            join(env, "bridge.env"),
            `REDROID_BRIDGE_SERVICE_KEY=${SERVICE_KEY}\nSTF_BRIDGE_ADMIN_TOKEN=do-not-print\n`,
          ),
      },
      "BRIDGE",
      /still has STF_BRIDGE_ADMIN_TOKEN/,
    ],
    [
      "the old 5038 unit still enabled",
      {
        state: (s) => {
          s.units["redroid-stf-adb.service"].enabled = "enabled";
        },
      },
      "ADB",
      /redroid-stf-adb\.service is enabled/,
    ],
    [
      "the new 5038 unit not active",
      {
        state: (s) => {
          s.units["redroid-cloud-adb.service"].active = "failed";
        },
      },
      "ADB",
      /redroid-cloud-adb\.service is not active/,
    ],
    [
      "a unit that still runs node 20",
      {
        files: ({ units }) =>
          put(
            join(units, "redroid-cloud-legacy.service"),
            "ExecStart=/opt/redroid-cloud/runtime/node20/bin/node x\n",
          ),
      },
      "NODE20",
      /units name node 20/,
    ],
    [
      "a running node 20 process",
      {
        state: (s) => {
          s.node20Process = true;
        },
      },
      "NODE20",
      /running process uses node 20/,
    ],
  ];
  const combine = (cases) => ({
    state: (s) => cases.forEach(([, change]) => change.state?.(s)),
    files: (paths) => cases.forEach(([, change]) => change.files?.(paths)),
  });
  const refuses = (name, cases) =>
    test(`refuses and deletes nothing: ${name}`, async () => {
      const modes = [[], ["--dry-run"]].map((args) => ({
        args,
        w: world(combine(cases)),
      }));
      const results = await Promise.all(
        modes.map(({ args, w }) => run(w, ...args)),
      );
      modes.forEach(({ args, w }, at) => {
        const result = results[at];
        assert.equal(result.status, 1, `${args} ${result.stdout}`);
        for (const [what, , step, reason] of cases) {
          assert.equal(
            markers(result.stdout)[step],
            "fail",
            `${what}: ${result.stdout}`,
          );
          assert.match(result.stderr, reason, what);
        }
        assert.match(result.stderr, /nothing was deleted/);
        assert.deepEqual(mutating(w), []);
        assert.ok(existsSync(w.secrets));
        leaks(w, result);
      });
    });
  const noBackup = refusals.filter(([what]) => what === "no pre-M5 backup");
  refuses("no pre-M5 backup", noBackup);
  refuses(
    "every other precondition broken",
    refusals.filter((entry) => !noBackup.includes(entry)),
  );

  test("rejects unknown arguments", async () => {
    const w = world();
    const result = await run(w, "--force");
    assert.equal(result.status, 2);
    assert.deepEqual(stateOf(w).calls, []);
  });
});
