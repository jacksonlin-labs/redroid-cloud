#!/usr/bin/env node
/**
 * SR-T23 · Long run (00 §6): a control channel with the screen on, one
 * action every 5 s for `--minutes` (120 by default), in blocks of 10: seven
 * random swipes on the Settings start page, then three random taps on the
 * WebView shell's blank page.
 *
 * Taps never land in Settings: a random tap there once turned on Ethernet
 * tethering and airplane mode, which re-addresses eth0 and cuts the adb
 * transport of a reDroid instance. A swipe on the start page only scrolls.
 *
 * A swipe normally changes the picture, but not always (the end of the
 * list). So a swipe with no frame within 5 s is
 * followed by an action that always changes it (home, then Settings again);
 * a stall is when that one too brings no frame within 5 s. Taps are counted
 * but not judged.
 * The bridge's RSS is sampled every minute. Target: no stall, RSS growth at
 * most 50 MB.
 *
 *   node scripts/stf-retirement/soak.mjs --instance <serial|id|name> \
 *     [--minutes 120] [--out <dir>]
 */

import { execFile } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";

import {
  api,
  deviceText,
  env,
  http,
  openChannel,
  setControlSessionId,
  setSerial,
  setSessionToken,
  sleep,
  sshHost,
  stamp,
} from "./lib/client.mjs";

const argv = process.argv.slice(2);
const option = (name, fallback) => {
  const index = argv.indexOf(`--${name}`);
  return index >= 0 ? argv[index + 1] : fallback;
};
const instanceArg = option("instance");
const minutes = Number(option("minutes", 120));
const outDir = option("out", process.cwd());
if (!instanceArg) {
  console.error("usage: soak.mjs --instance <serial|id|name> [--minutes 120]");
  process.exit(2);
}

const STALL_MS = 5_000;
const ACTION_EVERY_MS = 5_000;

const bridgeRssKb = () =>
  new Promise((resolve) =>
    execFile(
      "ssh",
      [
        "-o",
        "BatchMode=yes",
        sshHost,
        "ps -o rss= -p $(systemctl show redroid-cloud-bridge -p MainPID --value)",
      ],
      { timeout: 20_000 },
      (error, stdout) => resolve(error ? null : Number(stdout.trim())),
    ),
  );

const main = async () => {
  const exchanged = await http("POST", "/api/v1/auth/api-token-session", {
    headers: { authorization: `Bearer ${env.RC_PARITY_TOKEN}` },
  });
  if (exchanged.status !== 200 && exchanged.status !== 201)
    throw new Error(`api token exchange HTTP ${exchanged.status}`);
  setSessionToken(JSON.parse(exchanged.body.toString()).data.sessionToken);
  const instance = (await api("GET", "/api/v1/pool/instances")).instances.find(
    (item) =>
      item.id === instanceArg ||
      item.displayName === instanceArg ||
      item.stf?.serial === instanceArg,
  );
  if (!instance) throw new Error(`instance ${instanceArg} not in the pool`);
  setSerial(instance.stf?.serial ?? "");
  const session = await api("POST", "/api/v1/control-sessions", {
    instanceId: instance.id,
    mode: "control",
    requestedCapabilities: [],
  });
  setControlSessionId(session.id);
  // A stopped run must not leave the device held.
  for (const signal of ["SIGINT", "SIGTERM"])
    process.once(signal, () => {
      api("DELETE", `/api/v1/control-sessions/${session.id}`)
        .catch(() => undefined)
        .finally(() => process.exit(130));
    });
  const report = {
    instance: { id: instance.id, displayName: instance.displayName },
    startedAt: stamp(),
  };
  try {
    // The console posts a control-session heartbeat every 15 s; without it
    // the web session's 30-minute idle expiry ends the channel (4003).
    const heartbeat = setInterval(() => {
      api("POST", `/api/v1/control-sessions/${session.id}/heartbeat`, {}).catch(
        () => undefined,
      );
    }, 15_000);
    heartbeat.unref();
    const channel = await openChannel(["screen", "input"]);
    const format = channel.ready?.screenFormats?.includes("video/h264")
      ? "video/h264"
      : "image/jpeg";
    let lastFrame = 0;
    let frames = 0;
    channel.socket.on("message", (_data, isBinary) => {
      if (isBinary) {
        lastFrame = Date.now();
        frames += 1;
      }
    });
    await channel.send(
      "screen.configure",
      { enabled: true, width: 720, height: 1280, format },
      30_000,
    );
    const openSettings = () =>
      deviceText("am start -W -a android.settings.SETTINGS").catch(() => "");
    // Starts at slot 1, so Settings first.
    await openSettings();
    await sleep(2_000);

    const touch = (action, x, y) =>
      channel.send("input.touch", { action, contact: 0, x, y, pressure: 0.5 });
    const swipe = async () => {
      const x = 0.3 + Math.random() * 0.4;
      const up = Math.random() < 0.5;
      const [from, to] = up ? [0.75, 0.3] : [0.3, 0.75];
      await touch("down", x, from);
      for (let step = 1; step <= 6; step += 1)
        await touch("move", x, from + ((to - from) * step) / 6);
      await touch("up", x, to);
    };
    const openBlank = () =>
      deviceText(
        "am start -W -n org.chromium.webview_shell/.WebViewBrowserActivity",
      ).catch(() => "");
    const tap = async () => {
      // The blank page below the WebView shell's URL bar: nothing to hit.
      const x = 0.15 + Math.random() * 0.7;
      const y = 0.35 + Math.random() * 0.5;
      await touch("down", x, y);
      await touch("up", x, y);
    };

    const rss = [{ at: 0, kb: await bridgeRssKb() }];
    const started = Date.now();
    let lastRss = started;
    const counts = {
      swipes: 0,
      taps: 0,
      unchangedSwipes: 0,
      stalls: 0,
      errors: 0,
      reopen: 0,
    };
    /** True when a frame arrives within STALL_MS after `since`. */
    const frameAfter = async (since) => {
      while (lastFrame < since && Date.now() - since < STALL_MS)
        await sleep(20);
      return lastFrame >= since;
    };
    let worstSwipeToFrameMs = 0;
    const stalls = [];
    let action = 0;
    while (Date.now() - started < minutes * 60_000 && !channel.closed) {
      const at = Date.now();
      action += 1;
      try {
        const slot = action % 10;
        if (slot === 0 || slot === 7) {
          counts.reopen += 1;
          await (slot === 0 ? openSettings() : openBlank());
        } else if (slot < 7) {
          counts.swipes += 1;
          await swipe();
          if (await frameAfter(at))
            worstSwipeToFrameMs = Math.max(worstSwipeToFrameMs, lastFrame - at);
          else {
            counts.unchangedSwipes += 1;
            const confirmAt = Date.now();
            await channel.send("input.key", { key: "home", action: "press" });
            if (!(await frameAfter(confirmAt))) {
              counts.stalls += 1;
              stalls.push(Math.round((at - started) / 1000));
            }
            await openSettings();
          }
        } else {
          counts.taps += 1;
          await tap();
        }
      } catch {
        counts.errors += 1;
      }
      if (Date.now() - lastRss >= 60_000) {
        lastRss = Date.now();
        rss.push({
          at: Math.round((lastRss - started) / 1000),
          kb: await bridgeRssKb(),
        });
        const elapsed = Math.round((Date.now() - started) / 60_000);
        console.log(
          `${elapsed} min: ${counts.swipes} swipes (${counts.unchangedSwipes} unchanged), ${counts.taps} taps, ${counts.stalls} stalls, ${counts.errors} errors, rss ${rss.at(-1).kb} KB`,
        );
      }
      await sleep(Math.max(0, ACTION_EVERY_MS - (Date.now() - at)));
    }
    clearInterval(heartbeat);
    const closedEarly = channel.closed ? channel.closed.code : null;
    channel.close();
    rss.push({
      at: Math.round((Date.now() - started) / 1000),
      kb: await bridgeRssKb(),
    });
    const first = rss.find((sample) => sample.kb)?.kb ?? null;
    const last = [...rss].reverse().find((sample) => sample.kb)?.kb ?? null;
    Object.assign(report, {
      format,
      minutes: Math.round(((Date.now() - started) / 60_000) * 10) / 10,
      frames,
      ...counts,
      stallsAtSecond: stalls,
      worstSwipeToFrameMs,
      channelClosedEarly: closedEarly,
      rssGrowthMb:
        first !== null && last !== null
          ? Math.round(((last - first) / 1024) * 10) / 10
          : null,
      rssKb: rss,
      pass:
        counts.stalls === 0 &&
        closedEarly === null &&
        last - first <= 50 * 1024,
    });
  } finally {
    await api("DELETE", `/api/v1/control-sessions/${session.id}`).catch(
      () => undefined,
    );
  }
  report.finishedAt = stamp();
  const file = path.join(
    outDir,
    `soak-${instance.displayName.replace(/[^A-Za-z0-9._-]/g, "_")}-${report.startedAt.replace(/[:.]/g, "")}.json`,
  );
  writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({ ...report, rssKb: undefined }));
  console.log(`RC_SR_SOAK ${file}`);
};

main().catch((error) => {
  console.error(`soak aborted: ${error.message}`);
  process.exitCode = 2;
});
