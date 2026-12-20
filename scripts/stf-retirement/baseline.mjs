#!/usr/bin/env node
/**
 * SR-T5 · Measures the 00 §6 baseline on one instance through the public path
 * the console uses (platform API + `redroid-control-v1` over the Bearer door),
 * and reads the bridge's own metric lines for the same session from the
 * host journal. Run once per backend; the numbers are comparable because the
 * path, device and load are the same.
 *
 *   node scripts/stf-retirement/baseline.mjs --instance <id|name|serial> \
 *     [--backend stf|native] [--first-frames 20] [--scroll-runs 5] \
 *     [--scroll-seconds 30] [--commands 20] [--remote-adb-rounds 0] \
 *     [--apk <file>] [--soak-minutes 0] [--no-release-check] [--out <dir>]
 *
 * - first frame: `screen.configure` sent → first showable frame (an image or
 *   an H.264 keyframe) on the client,
 *   N channels, with the screen kept changing (STF only sends on a change);
 *   plus `bridge.screen.first-frame` from the journal;
 * - frame rate / bitrate: frames and bytes per second on the client while
 *   Settings scrolls (`input swipe` in a loop on the host), N × S seconds;
 *   plus `bridge.screen.interval`;
 * - CPU: `pidstat` of the bridge and `docker stats` of the instance
 *   containers during the first scroll run (percent of one core);
 * - command latency: client round trip (ack) of each command class, N each,
 *   plus `bridge.command.latency`;
 * - remote ADB (optional): registers this machine's adb key, opens the
 *   session's endpoint, runs remote-adb-smoke.sh, closes it and removes the key;
 * - soak (optional): a swipe or home press every 5 s, stalls (no frame within
 *   5 s of an action) and bridge RSS;
 * - release convergence (last, only for a session this script acquired):
 *   with a channel, a reverse forward and a remote ADB connection open,
 *   releases the session and times when each one is gone.
 *
 * Writes baseline-<backend>-<instance>-<time>.json. Reads the token from
 * parity.env and never prints it.
 */

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import {
  api,
  controlSessionId,
  deviceText,
  env,
  http,
  openChannel,
  repoRoot,
  serial,
  setControlSessionId,
  setSerial,
  setSessionToken,
  sleep,
  sshHost,
  stamp,
  wmSize,
} from "./lib/client.mjs";

const argv = process.argv.slice(2);
const option = (name, fallback) => {
  const index = argv.indexOf(`--${name}`);
  return index >= 0 ? argv[index + 1] : fallback;
};
const instanceArg = option("instance");
const backend = option("backend", "stf");
const firstFrames = Number(option("first-frames", 20));
const scrollRuns = Number(option("scroll-runs", 5));
const scrollSeconds = Number(option("scroll-seconds", 30));
const commandRuns = Number(option("commands", 20));
const remoteAdbRounds = Number(option("remote-adb-rounds", 0));
const apkPath = option("apk", "");
const soakMinutes = Number(option("soak-minutes", 0));
const releaseCheck = !argv.includes("--no-release-check");
const outDir = option("out", process.cwd());
if (!instanceArg) {
  console.error("usage: baseline.mjs --instance <id|name|serial> [options]");
  process.exit(2);
}

const percentile = (values, p) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length
    ? sorted[
        Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)
      ]
    : null;
};
const round1 = (value) =>
  value === null || Number.isNaN(value) ? null : Math.round(value * 10) / 10;
const stats = (values) => ({
  n: values.length,
  p50: round1(percentile(values, 50)),
  p95: round1(percentile(values, 95)),
  min: values.length ? round1(Math.min(...values)) : null,
  max: values.length ? round1(Math.max(...values)) : null,
});
const mean = (values) =>
  values.length
    ? round1(values.reduce((sum, value) => sum + value, 0) / values.length)
    : null;

/** A fixed command on the host. Commands are literals built in this file. */
const host = (command, timeoutMs = 120_000) =>
  new Promise((resolve, reject) =>
    execFile(
      "ssh",
      ["-o", "BatchMode=yes", sshHost, command],
      { timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 },
      (error, stdout, stderr) =>
        error
          ? reject(new Error(stderr.trim() || error.message))
          : resolve(stdout),
    ),
  );

/** The bridge's metric lines for this control session since `since` (ms). */
const bridgeMetrics = async (event, since) => {
  const seconds = Math.ceil((Date.now() - since) / 1000) + 5;
  const text = await host(
    `journalctl -u redroid-cloud-bridge --since "-${seconds}s" --no-pager -o cat | grep -F '"event":"${event}"' | grep -F '"sessionId":"${controlSessionId}"' || true`,
  );
  return text
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line));
};

/** Swipes the current screen up and down on the host for `seconds`. */
const scroller = (size, seconds) => {
  const x = Math.round(size.width / 2);
  const low = Math.round(size.height * 0.75);
  const high = Math.round(size.height * 0.3);
  return host(
    `end=$((SECONDS+${seconds})); i=0; while [ $SECONDS -lt $end ]; do if [ $((i%2)) -eq 0 ]; then a=${low}; b=${high}; else a=${high}; b=${low}; fi; adb -P 5038 -s ${serial} shell input swipe ${x} $a ${x} $b 250; i=$((i+1)); done`,
    (seconds + 30) * 1000,
  );
};

const SCREEN = { width: 720, height: 1280, format: "image/jpeg" };
/** Updated from the first session.ready: native offers only video/h264. */
const negotiate = (channel) => {
  if (channel.ready?.screenFormats?.includes("video/h264"))
    SCREEN.format = "video/h264";
};

const measureFirstFrames = async (size) => {
  const started = Date.now();
  await deviceText("am start -W -a android.settings.SETTINGS").catch(() => "");
  // Each run takes about a second; the loop outlasts them and is cut short.
  const changing = scroller(size, firstFrames * 4 + 10).catch(() => "");
  const samples = [];
  for (let run = 0; run < firstFrames; run += 1) {
    const channel = await openChannel(["screen"]);
    negotiate(channel);
    // A frame that can be shown: an image, or an H.264 keyframe (v2 flag
    // bit 1). The config packet that precedes it is not a picture.
    let shownAt = null;
    channel.socket.on("message", (data, isBinary) => {
      if (!isBinary || shownAt !== null) return;
      const frame = Buffer.from(data);
      if (frame[0] !== 0x02 || (frame[1] & 0x02) !== 0) shownAt = Date.now();
    });
    const sentAt = Date.now();
    await channel.send("screen.configure", { enabled: true, ...SCREEN });
    while (shownAt === null && Date.now() - sentAt < 10_000) await sleep(2);
    if (shownAt !== null) samples.push(shownAt - sentAt);
    channel.close();
    await sleep(500);
  }
  await host(`pkill -f 'SECONDS[+]${firstFrames * 4 + 10}' || true`).catch(
    () => "",
  );
  await changing;
  const bridge = await bridgeMetrics("bridge.screen.first-frame", started);
  return {
    clientMs: { ...stats(samples), failed: firstFrames - samples.length },
    bridgeMs: stats(bridge.map((entry) => entry.latencyMs)),
    note: "client: screen.configure sent → first showable frame (image or H.264 keyframe); bridge: its own first-frame metric for the same channels",
  };
};

const sampleCpu = async (seconds) => {
  const port = serial.split(":")[1];
  const window = Math.max(10, Math.min(60, seconds - 5));
  const text = await host(
    `pid=$(systemctl show redroid-cloud-bridge -p MainPID --value); c=$(docker ps --filter publish=${port} --format '{{.Names}}' | head -1); (LC_ALL=C pidstat -h -u -p "$pid" ${window} 1 | awk '$1 ~ /^[0-9:]+$/ {print "bridge", $8}') & end=$((SECONDS+${window})); while [ $SECONDS -lt $end ]; do docker stats --no-stream --format '{{.Name}} {{.CPUPerc}}' "$c" | sed -e "s/^$c /instance /" -e 's/%$//'; done; wait`,
    (window + 60) * 1000,
  );
  const values = (name) =>
    [...text.matchAll(new RegExp(`^${name} ([0-9.]+)`, "gm"))].map((match) =>
      Number(match[1]),
    );
  return {
    bridgePercent: mean(values("bridge")),
    instanceContainerPercent: mean(values("instance")),
    dockerSamples: values("instance").length,
    seconds: window,
    note: "pidstat over the window for the bridge; docker stats back to back for the instance; percent of one core",
  };
};

const measureScroll = async (size) => {
  const runs = [];
  let cpu = null;
  const started = Date.now();
  for (let run = 0; run < scrollRuns; run += 1) {
    const channel = await openChannel(["screen"]);
    negotiate(channel);
    const frames = [];
    channel.socket.on("message", (data, isBinary) => {
      if (isBinary) frames.push({ at: Date.now(), bytes: data.length });
    });
    await deviceText("am start -W -a android.settings.SETTINGS").catch(
      () => "",
    );
    await channel.send("screen.configure", { enabled: true, ...SCREEN });
    await sleep(1_000);
    const from = Date.now();
    const scrolling = scroller(size, scrollSeconds);
    const cpuRun = run === 0 ? sampleCpu(scrollSeconds) : null;
    await scrolling;
    const to = Date.now();
    if (cpuRun) cpu = await cpuRun.catch((error) => ({ error: error.message }));
    const window = frames.filter((frame) => frame.at >= from && frame.at <= to);
    const seconds = (to - from) / 1000;
    const bytes = window.reduce((sum, frame) => sum + frame.bytes, 0);
    runs.push({
      seconds: round1(seconds),
      frames: window.length,
      fps: round1(window.length / seconds),
      kbps: round1((bytes * 8) / 1000 / seconds),
      meanFrameBytes: window.length ? Math.round(bytes / window.length) : null,
    });
    channel.close();
    await deviceText("input keyevent KEYCODE_HOME").catch(() => "");
    await sleep(1_000);
  }
  const intervals = await bridgeMetrics("bridge.screen.interval", started);
  return {
    runs,
    fps: stats(runs.map((run) => run.fps)),
    kbps: stats(runs.map((run) => run.kbps)),
    bridgeIntervalFps: stats(
      intervals.map((entry) => entry.fps).filter((fps) => fps > 0),
    ),
    cpu,
  };
};

/**
 * [message type (`#label` distinguishes two rows of one type), capabilities,
 * payload]; payloads are what the console sends.
 */
const COMMANDS = [
  ["shell.command", ["shell"], { command: "getprop ro.build.version.sdk" }],
  // A command that prints nothing: STF's one-shot shell waits for output.
  ["shell.command#silent", ["shell"], { command: "true" }],
  ["apps.list", ["apps.list"], { cursor: 0, limit: 100 }],
  ["file.list", ["files.list"], { path: "/sdcard/Download" }],
  [
    "app.launch",
    ["apps.launch"],
    { packageName: "com.android.settings", activity: null },
  ],
  ["settings.shortcut", ["apps.launch"], { shortcut: "wifi" }],
  [
    "url.open",
    ["navigation"],
    { url: "http://127.0.0.1:9/sr-baseline", browser: null },
  ],
  ["input.key", ["input"], { key: "home", action: "press" }],
  ["device-info.get", ["device-info"], { reprobe: false }],
];

const measureCommands = async (probe) => {
  const wanted = [...new Set(COMMANDS.flatMap(([, caps]) => caps))];
  const capabilities = wanted.filter(
    (capability) => probe[capability] === "supported",
  );
  const channel = await openChannel(capabilities);
  const started = Date.now();
  const results = {};
  for (const [label, caps, payload] of COMMANDS) {
    const type = label.split("#")[0];
    const missing = caps.filter((c) => !channel.granted.includes(c));
    if (missing.length) {
      results[label] = { skipped: `not granted: ${missing.join(", ")}` };
      continue;
    }
    const samples = [];
    const errors = {};
    for (let run = 0; run < commandRuns; run += 1) {
      const sentAt = Date.now();
      try {
        await channel.send(type, payload, 60_000);
        samples.push(Date.now() - sentAt);
      } catch (error) {
        const code = error.code ?? "ERROR";
        errors[code] = (errors[code] ?? 0) + 1;
      }
      // Sensitive commands are throttled to one per 250 ms.
      await sleep(300);
    }
    results[label] = { clientMs: stats(samples), errors };
  }
  channel.close();
  await deviceText("input keyevent KEYCODE_HOME").catch(() => "");
  const lines = await bridgeMetrics("bridge.command.latency", started);
  // Rows of one type ran one after the other, so the bridge's lines for that
  // type split in the same order (a failed command writes no latency line).
  const remaining = new Map();
  for (const entry of lines) {
    if (!remaining.has(entry.command)) remaining.set(entry.command, []);
    remaining.get(entry.command).push(entry.latencyMs);
  }
  for (const [label] of COMMANDS) {
    const result = results[label];
    const queue = remaining.get(label.split("#")[0]);
    if (!result?.clientMs || !queue?.length) continue;
    result.bridgeMs = stats(queue.splice(0, result.clientMs.n));
  }
  return results;
};

const measureRemoteAdb = () =>
  withWorkstationKey(async () => {
    const adb =
      env.RC_PARITY_ADB ??
      path.join(homedir(), "Library/Android/sdk/platform-tools/adb");
    const opened = await api(
      "POST",
      `/api/v1/control-sessions/${controlSessionId}/remote-adb`,
    );
    const output = await new Promise((resolve) =>
      execFile(
        "bash",
        [
          path.join(repoRoot, "scripts/stf-retirement/remote-adb-smoke.sh"),
          opened.endpoint,
          String(remoteAdbRounds),
          apkPath,
        ],
        {
          env: { ...process.env, ADB: adb },
          timeout: remoteAdbRounds * 600_000,
          maxBuffer: 16 * 1024 * 1024,
        },
        (error, stdout, stderr) =>
          resolve(`${stdout}${error ? `\n${stderr}\n${error.message}` : ""}`),
      ),
    );
    await api(
      "DELETE",
      `/api/v1/control-sessions/${controlSessionId}/remote-adb`,
    ).catch(() => undefined);
    console.log(output.trim());
    const summary = /^RC_SR_ADB_SUMMARY (\{.*\})$/m.exec(output)?.[1];
    return summary ? JSON.parse(summary) : { error: output.slice(-2000) };
  });

/** This machine's adb key, registered for the duration of `run`. */
const withWorkstationKey = async (run) => {
  const publicKey = readFileSync(
    path.join(homedir(), ".android/adbkey.pub"),
    "utf8",
  ).trim();
  const md5 = createHash("md5")
    .update(Buffer.from(publicKey.split(/\s+/)[0], "base64"))
    .digest("hex")
    .match(/../g)
    .join(":");
  const created = await api("POST", "/api/v1/adb-public-keys", {
    title: `SR baseline ${stamp()}`,
    publicKey,
    expectedStfFingerprint: md5,
  });
  try {
    return await run();
  } finally {
    await api("DELETE", `/api/v1/adb-public-keys/${created.id}`).catch(
      () => undefined,
    );
  }
};
const localAdb = (args, timeoutMs = 15_000) =>
  new Promise((resolve) =>
    execFile(
      env.RC_PARITY_ADB ??
        path.join(homedir(), "Library/Android/sdk/platform-tools/adb"),
      args,
      { timeout: timeoutMs },
      (error, stdout, stderr) =>
        resolve({ ok: !error, text: `${stdout}${stderr}`.trim() }),
    ),
  );

/**
 * 00 §6 「释放后收敛」: with a control channel, a device-side reverse forward
 * and a remote ADB connection from this machine all open, release the
 * session and time when each one is gone. Ends the session.
 */
const measureReleaseConvergence = async (probe) =>
  withWorkstationKey(async () => {
    const forwardable =
      probe["port-forward"] === "supported" &&
      probe["port-forward.list"] === "supported";
    const channel = await openChannel(
      forwardable
        ? ["screen", "port-forward", "port-forward.list"]
        : ["screen"],
    );
    // Below 32768: STF truncates larger ports. No traffic goes through it
    // (STF's forward helper dies on the first connection).
    const devicePort = 20_000 + Math.floor(Math.random() * 9_000);
    const reverseEntries = async () =>
      (await host(`adb -P 5038 -s ${serial} reverse --list || true`, 10_000))
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
    // Whatever the backend puts in `reverse --list` for this forward: STF's
    // entry need not name the device port and appears after the ack.
    const baseline = new Set(await reverseEntries());
    const added = async () =>
      (await reverseEntries()).filter((entry) => !baseline.has(entry));
    let created = [];
    if (forwardable) {
      await channel.send(
        "port-forward.create",
        { host: "127.0.0.1", targetPort: 3100, devicePort },
        30_000,
      );
      for (let i = 0; i < 25 && created.length === 0; i += 1) {
        created = await added();
        if (created.length === 0) await sleep(200);
      }
    }
    const opened = await api(
      "POST",
      `/api/v1/control-sessions/${controlSessionId}/remote-adb`,
    );
    await localAdb(["connect", opened.endpoint]);
    let adbState = "";
    for (let i = 0; i < 40 && adbState !== "device"; i += 1) {
      adbState = (await localAdb(["-s", opened.endpoint, "get-state"])).text;
      if (adbState !== "device") await sleep(250);
    }
    const reverseListed = async () => {
      const now = new Set(await reverseEntries());
      return created.some((entry) => now.has(entry));
    };
    const before = {
      channelOpen: channel.closed === null,
      remoteAdb: adbState,
      reverseEntriesAdded: forwardable ? created.length : null,
    };
    const releasedAt = Date.now();
    await api("DELETE", `/api/v1/control-sessions/${controlSessionId}`);
    const gone = { channel: null, remoteAdb: null, reverse: null };
    while (Date.now() - releasedAt < 15_000) {
      const at = () => Date.now() - releasedAt;
      if (gone.channel === null && channel.closed) gone.channel = at();
      if (gone.remoteAdb === null) {
        const state = await localAdb(
          ["-s", opened.endpoint, "shell", "true"],
          3_000,
        );
        if (!state.ok) gone.remoteAdb = at();
      }
      if (
        gone.reverse === null &&
        (created.length === 0 || !(await reverseListed()))
      )
        gone.reverse = created.length ? at() : "not listed";
      if (Object.values(gone).every((value) => value !== null)) break;
      await sleep(100);
    }
    await localAdb(["disconnect", opened.endpoint]);
    return {
      before,
      goneAfterMs: gone,
      closeCode: channel.closed?.code ?? null,
      note: "ms after DELETE /control-sessions/{id} returned; remote ADB probed with `adb shell true` from this machine, reverse with `adb reverse --list` on the host (each probe adds its own latency); null = still present after 15 s",
    };
  });

/**
 * 00 §6 「长跑」: every 5 s alternately swipe up (app drawer) and press home
 * through the control channel; a stall is an action after which no frame
 * arrives within 5 s. Samples the bridge RSS every minute.
 */
const measureSoak = async (minutes) => {
  const channel = await openChannel(["screen", "input"]);
  negotiate(channel);
  let lastFrame = Date.now();
  channel.socket.on("message", (_data, isBinary) => {
    if (isBinary) lastFrame = Date.now();
  });
  await channel.send("screen.configure", { enabled: true, ...SCREEN });
  const rss = async () =>
    Number(
      (
        await host(
          "ps -o rss= -p $(systemctl show redroid-cloud-bridge -p MainPID --value)",
        )
      ).trim(),
    );
  const rssKb = [{ at: 0, kb: await rss() }];
  const started = Date.now();
  let actions = 0;
  let stalls = 0;
  let maxGapMs = 0;
  let errors = 0;
  let lastRss = started;
  while (Date.now() - started < minutes * 60_000 && !channel.closed) {
    const actedAt = Date.now();
    try {
      if (actions % 2 === 0) {
        const steps = [0.8, 0.65, 0.5, 0.35, 0.2];
        await channel.send("input.touch", {
          action: "down",
          contact: 0,
          x: 0.5,
          y: 0.85,
          pressure: 0.5,
        });
        for (const y of steps)
          await channel.send("input.touch", {
            action: "move",
            contact: 0,
            x: 0.5,
            y,
            pressure: 0.5,
          });
        await channel.send("input.touch", {
          action: "up",
          contact: 0,
          x: 0.5,
          y: 0.2,
          pressure: 0.5,
        });
      } else await channel.send("input.key", { key: "home", action: "press" });
    } catch {
      errors += 1;
    }
    actions += 1;
    while (lastFrame < actedAt && Date.now() - actedAt < 5_000) await sleep(20);
    if (lastFrame < actedAt) stalls += 1;
    else maxGapMs = Math.max(maxGapMs, lastFrame - actedAt);
    if (Date.now() - lastRss >= 60_000) {
      lastRss = Date.now();
      rssKb.push({
        at: Math.round((lastRss - started) / 1000),
        kb: await rss().catch(() => null),
      });
    }
    await sleep(Math.max(0, 5_000 - (Date.now() - actedAt)));
  }
  const closed = channel.closed;
  channel.close();
  rssKb.push({
    at: Math.round((Date.now() - started) / 1000),
    kb: await rss(),
  });
  return {
    minutes: round1((Date.now() - started) / 60_000),
    actions,
    stalls,
    errors,
    maxActionToFrameMs: maxGapMs,
    channelClosedEarly: closed ? closed.code : null,
    rssGrowthMb: round1((rssKb.at(-1).kb - rssKb[0].kb) / 1024),
    rssKb,
  };
};

const main = async () => {
  const report = { backend, startedAt: stamp() };
  const exchanged = await http("POST", "/api/v1/auth/api-token-session", {
    headers: { authorization: `Bearer ${env.RC_PARITY_TOKEN}` },
  });
  if (exchanged.status !== 200 && exchanged.status !== 201)
    throw new Error(`api token exchange HTTP ${exchanged.status}`);
  setSessionToken(JSON.parse(exchanged.body.toString()).data.sessionToken);
  const pool = (await api("GET", "/api/v1/pool/instances")).instances;
  const instance = pool.find(
    (item) =>
      item.id === instanceArg ||
      item.displayName === instanceArg ||
      item.stf?.serial === instanceArg,
  );
  if (!instance) throw new Error(`instance ${instanceArg} not in the pool`);
  setSerial(instance.stf?.serial ?? "");
  if (!/^127\.0\.0\.1:\d{4,5}$/.test(serial))
    throw new Error(`instance ${instanceArg} has no loopback serial`);
  const size = await wmSize();
  if (!size) throw new Error("wm size unreadable");
  report.instance = {
    id: instance.id,
    displayName: instance.displayName,
    serial,
    androidRelease: (
      await deviceText("getprop ro.build.version.release")
    ).trim(),
    buildType: (await deviceText("getprop ro.build.type")).trim(),
    size,
  };
  report.host = {
    release: (
      await host('basename "$(readlink -f /opt/redroid-cloud/current)"')
    ).trim(),
    bridgeNode: (
      await host("/opt/redroid-cloud/runtime/node/bin/node -v")
    ).trim(),
  };

  const existing = (await api("GET", "/api/v1/control-sessions")).sessions.find(
    (session) =>
      session.instanceId === instance.id && session.status === "active",
  );
  const session =
    existing ??
    (await api("POST", "/api/v1/control-sessions", {
      instanceId: instance.id,
      mode: "control",
      requestedCapabilities: [],
    }));
  setControlSessionId(session.id);
  const release = () =>
    existing
      ? Promise.resolve()
      : api("DELETE", `/api/v1/control-sessions/${controlSessionId}`).catch(
          () => undefined,
        );
  process.once("SIGINT", () => {
    release()
      .catch(() => undefined)
      .finally(() => process.exit(130));
  });
  try {
    let workspace = await api(
      "GET",
      `/api/v1/control-sessions/${controlSessionId}/workspace`,
    );
    if (
      Object.values(workspace.capabilities ?? {}).some(
        (state) => state === "stale" || state === "unknown",
      )
    )
      workspace = await api(
        "POST",
        `/api/v1/control-sessions/${controlSessionId}/capabilities:reprobe`,
      );
    const probe = workspace.capabilities ?? {};
    if (firstFrames > 0) {
      console.log(`first frame × ${firstFrames}…`);
      report.firstFrame = await measureFirstFrames(size);
    }
    if (scrollRuns > 0) {
      console.log(`scroll × ${scrollRuns} × ${scrollSeconds} s…`);
      report.scroll = await measureScroll(size);
    }
    if (commandRuns > 0) {
      console.log(`commands × ${commandRuns}…`);
      report.commands = await measureCommands(probe);
    }
    if (remoteAdbRounds > 0) {
      console.log(`remote ADB × ${remoteAdbRounds}…`);
      report.remoteAdb = await measureRemoteAdb();
    }
    if (soakMinutes > 0) {
      console.log(`soak ${soakMinutes} min…`);
      report.soak = await measureSoak(soakMinutes);
    }
    // Last: it ends the session.
    if (releaseCheck && !existing) {
      console.log("release convergence…");
      report.releaseConvergence = await measureReleaseConvergence(probe);
    }
  } finally {
    await release();
  }
  report.finishedAt = stamp();
  const file = path.join(
    outDir,
    `baseline-${backend}-${instance.displayName.replace(/[^A-Za-z0-9._-]/g, "_")}-${report.startedAt.replace(/[:.]/g, "")}.json`,
  );
  writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report, null, 2));
  console.log(`RC_SR_BASELINE ${file}`);
};

main().catch((error) => {
  console.error(`baseline aborted: ${error.code ?? ""} ${error.message}`);
  process.exitCode = 2;
});
