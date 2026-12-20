#!/usr/bin/env node
/**
 * SR-T6 · Ledger parity: drives one instance through every automatable Ledger
 * row of docs/platform/stf-retirement/00 §4 over the public protocol
 * (`redroid-control-v1` + the platform REST API, exactly what the console and
 * the App use) and checks each side effect independently on the device with
 * `ssh <host> adb -P 5038 -s <serial> exec-out …` (shell user, uid 2000 — never through the container runtime, which runs
 * as root and behaves differently).
 *
 *   node scripts/stf-retirement/parity.mjs --instance <id|name|serial> \
 *     [--backend stf|native] [--only APP-005 APP-007 …] [--skip-destructive] \
 *     [--apk <cloud.redroid.parity.apk>] [--out <dir>]
 *
 * Credentials: ~/.config/redroid-cloud/parity.env (mode 600, created by the
 * user) with RC_PARITY_BASE_URL and RC_PARITY_TOKEN (an API token); optional
 * RC_PARITY_CA_FILE (default mobile/assets/tls/platform-ca.pem) and
 * RC_PARITY_SSH_HOST (default redroid-host, an ssh alias). The token is read, never printed.
 *
 * Every row ends as one of: pass, fail, unsupported (the command refused with
 * CAPABILITY_UNSUPPORTED and the capability probe agrees), manual (covered by
 * journeys J1–J7, not automatable), skipped (--skip-destructive / --only),
 * blocked (a prerequisite failed). Writes parity-<backend>-<instance>-<time>
 * .json and .md to --out (default: current directory).
 */

import { createHash, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

// ---------------------------------------------------------------- arguments

const argv = process.argv.slice(2);
const option = (name) => {
  const index = argv.indexOf(`--${name}`);
  return index >= 0 ? argv[index + 1] : undefined;
};
const flag = (name) => argv.includes(`--${name}`);
const onlyIndex = argv.indexOf("--only");
const only =
  onlyIndex >= 0
    ? argv.slice(onlyIndex + 1).filter((value, index, all) => {
        const stop = all.findIndex((item) => item.startsWith("--"));
        return stop < 0 || index < stop;
      })
    : null;
const instanceArg = option("instance");
const backend = option("backend") ?? "stf";
const outDir = option("out") ?? process.cwd();
const apkPath = option("apk");
const skipDestructive = flag("skip-destructive");
if (!instanceArg || !["stf", "native"].includes(backend)) {
  console.error(
    "usage: parity.mjs --instance <id|name|serial> [--backend stf|native] [--only <Ledger ID…>] [--skip-destructive] [--apk <path>] [--out <dir>]",
  );
  process.exit(2);
}

/** Set when this run opened the session, so an abort can still release it. */
let acquiredHere = false;

import {
  api,
  androidAdbKey,
  controlSessionId,
  device,
  deviceText,
  downloadContent,
  env,
  http,
  imageSize,
  marker,
  openChannel,
  resumedPackage,
  serial,
  sessionToken,
  setControlSessionId,
  setSerial,
  setSessionToken,
  sleep,
  stamp,
  ticket,
  wmSize,
} from "./lib/client.mjs";

// ---------------------------------------------------------------- rows

const results = [];
const record = (id, status, detail, startedAt) =>
  results.push({
    id,
    status,
    detail,
    ms: startedAt ? Date.now() - startedAt : 0,
  });

let probe = {};
const isUnsupported = (error) => error?.code === "CAPABILITY_UNSUPPORTED";
/**
 * A refusal only counts as `unsupported` when the platform's capability probe
 * says the same; a refusal of a capability the probe calls supported is a fail.
 */
const unsupportedOrFail = (id, capability, error, startedAt) => {
  if (isUnsupported(error) && probe[capability] !== "supported")
    record(
      id,
      "unsupported",
      `CAPABILITY_UNSUPPORTED; probe ${capability}=${probe[capability] ?? "absent"}`,
      startedAt,
    );
  else
    record(id, "fail", `${error.code ?? "ERROR"}: ${error.message}`, startedAt);
};

const PARITY_PACKAGE = "cloud.redroid.parity";
const PARITY_ACTIVITY = "android.app.Activity";

/**
 * Each row: id, capabilities it needs on the ticket, destructive?, run(ch).
 * `run` records its own result(s); a thrown error records `fail`.
 */
/** The screen format to request: what session.ready offers, jpeg by default. */
const screenFormat = (ch) =>
  ch.ready?.screenFormats?.includes("video/h264") ? "video/h264" : "image/jpeg";

const ROWS = [
  {
    id: "CTL-001",
    caps: ["screen"],
    async run(ch) {
      const startedAt = Date.now();
      const before = ch.binaryFrames;
      // The format session.ready offers (native: video/h264; absent = jpeg).
      const format = screenFormat(ch);
      const ack = await ch.send("screen.configure", {
        enabled: true,
        width: 720,
        height: 1280,
        format,
      });
      // STF sends a frame only when the picture changes, so give it one.
      await sleep(500);
      await deviceText("input keyevent KEYCODE_HOME").catch(() => "");
      const deadline = Date.now() + 8_000;
      while (ch.binaryFrames - before < 1 && Date.now() < deadline)
        await sleep(100);
      await ch.send("screen.configure", {
        enabled: false,
        width: 720,
        height: 1280,
        format,
      });
      const frames = ch.binaryFrames - before;
      const first = ch.firstBinary;
      const kind = !first
        ? "none"
        : first[0] === 0xff
          ? "jpeg"
          : first[0] === 0x89
            ? "png"
            : first[0] === 0x02
              ? "h264-v2"
              : `0x${first[0].toString(16)}`;
      record(
        "CTL-001",
        frames >= 1 ? "pass" : "fail",
        `${frames} binary frames after a screen change, first frame ${kind}, ack ${JSON.stringify(ack)}`,
        startedAt,
      );
    },
  },
  { id: "CTL-002", manual: "触控：J1（点击设置、滑动列表）" },
  {
    id: "CTL-003",
    caps: ["keyboard-rotation"],
    async run(ch) {
      const startedAt = Date.now();
      // An EditText that every image has: the WebView shell's URL field.
      // Opening, focusing and clearing it is set-up on the device; only the
      // typing goes through the channel.
      await deviceText(
        "am start -W -n org.chromium.webview_shell/.WebViewBrowserActivity",
      );
      await sleep(1_000);
      const field = (xml) =>
        /<node [^>]*resource-id="org\.chromium\.webview_shell:id\/url_field"[^>]*>/.exec(
          xml,
        )?.[0] ?? "";
      const dump = () => deviceText("uiautomator dump /dev/tty", 30_000);
      const bounds = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(
        field(await dump()),
      );
      if (!bounds) {
        record("CTL-003", "blocked", "WebView shell URL field not found");
        return;
      }
      const [x1, y1, x2, y2] = bounds.slice(1).map(Number);
      await deviceText(
        `input tap ${Math.round((x1 + x2) / 2)} ${Math.round((y1 + y2) / 2)}`,
      );
      await deviceText(
        `input keyevent KEYCODE_MOVE_END ${"KEYCODE_DEL ".repeat(40)}`,
      );
      const text = "hello 世界";
      await ch.send("input.text", { text });
      await sleep(1_500);
      const typed = /text="([^"]*)"/.exec(field(await dump()))?.[1] ?? null;
      await deviceText("input keyevent KEYCODE_HOME").catch(() => "");
      record(
        "CTL-003",
        typed === text ? "pass" : "fail",
        `input.text "${text}" → URL field reads ${JSON.stringify(typed)} (uiautomator dump via exec-out)`,
        startedAt,
      );
    },
  },
  {
    id: "CTL-004",
    caps: ["input", "apps.launch"],
    async run(ch) {
      const startedAt = Date.now();
      await ch.send("settings.shortcut", { shortcut: "system-settings" });
      await sleep(1_500);
      const opened = await resumedPackage();
      await ch.send("input.key", { key: "home", action: "press" });
      await sleep(1_500);
      const afterHome = await resumedPackage();
      record(
        "CTL-004",
        opened === "com.android.settings" &&
          afterHome &&
          afterHome !== "com.android.settings"
          ? "pass"
          : "fail",
        `settings → resumed ${opened}; home → resumed ${afterHome}`,
        startedAt,
      );
    },
  },
  {
    id: "CTL-005",
    caps: ["keyboard-rotation"],
    async run(ch) {
      const startedAt = Date.now();
      const read = async () =>
        (await deviceText("settings get system user_rotation")).trim();
      const before = await read();
      await ch.send("device.rotate", { rotation: 90 });
      await sleep(1_500);
      const rotated = await read();
      await ch.send("device.rotate", { rotation: 0 });
      await sleep(1_500);
      const restored = await read();
      record(
        "CTL-005",
        rotated === "1" && restored === "0" ? "pass" : "fail",
        `user_rotation ${before} → 90°: ${rotated} → 0°: ${restored}`,
        startedAt,
      );
    },
  },
  { id: "CTL-006", manual: "显示 / 隐藏、适配、全屏：J1（浏览器内操作）" },
  {
    id: "APP-004",
    caps: ["clipboard.write", "clipboard.read"],
    async run(ch) {
      const startedAt = Date.now();
      const text = marker("clipboard");
      try {
        await ch.send("clipboard.set", { text });
      } catch (error) {
        unsupportedOrFail("APP-004", "clipboard.write", error, startedAt);
        record("APP-003", "blocked", "APP-004 clipboard.set did not succeed");
        return;
      }
      // reDroid has no `cmd clipboard` (it answers "No shell command
      // implementation" with exit 0), so the round trip is the check.
      const readAt = Date.now();
      try {
        const ack = await ch.send("clipboard.get", {});
        record(
          "APP-004",
          ack.text === text ? "pass" : "fail",
          `set then get returned ${ack.text === text ? "the same text" : "different text"}`,
          startedAt,
        );
        record(
          "APP-003",
          ack.text === text ? "pass" : "fail",
          `get returned ${typeof ack.text === "string" ? `${ack.text.length} chars` : "no text"}`,
          readAt,
        );
      } catch (error) {
        record(
          "APP-004",
          "manual",
          "clipboard.set acked; no independent read path (clipboard.get unavailable)",
          startedAt,
        );
        unsupportedOrFail("APP-003", "clipboard.read", error, readAt);
      }
    },
  },
  {
    id: "ADV-002",
    caps: ["advanced-input"],
    async run(ch) {
      const startedAt = Date.now();
      const music = async () => {
        const text = await deviceText("dumpsys audio");
        const block = text.split("- STREAM_MUSIC:")[1] ?? "";
        const match =
          /Current:[^\n]*?\(speaker\): (\d+)/.exec(block) ??
          /Current:\s*(?:\d+ \([a-z_]+\): \d+, )*?2 \(speaker\): (\d+)/.exec(
            block,
          );
        return match ? Number(match[1]) : null;
      };
      const before = await music();
      // The first press may only raise the volume panel, so down goes twice;
      // any observed step counts, which also covers a volume already at its
      // maximum (up then cannot move it).
      await ch.send("advanced-input.key", { key: "volume_down" });
      await sleep(800);
      await ch.send("advanced-input.key", { key: "volume_down" });
      await sleep(800);
      const down = await music();
      await ch.send("advanced-input.key", { key: "volume_up" });
      await sleep(800);
      const up = await music();
      await ch.send("advanced-input.key", { key: "mute" });
      await sleep(300);
      await ch.send("advanced-input.key", { key: "mute" });
      const moved =
        before !== null &&
        down !== null &&
        up !== null &&
        (down < before || up > down);
      record(
        "ADV-002",
        moved ? "pass" : "fail",
        `STREAM_MUSIC speaker index ${before} → down ×2 ${down} → up ${up}; mute ×2 acked`,
        startedAt,
      );
    },
  },
  {
    id: "ADV-001",
    caps: ["advanced-input"],
    async run(ch) {
      const startedAt = Date.now();
      const wakefulness = async () =>
        /mWakefulness=(\w+)/.exec(await deviceText("dumpsys power"))?.[1] ??
        null;
      const before = await wakefulness();
      await ch.send("advanced-input.key", { key: "power" });
      await sleep(1_500);
      const toggled = await wakefulness();
      if (toggled !== before) {
        await ch.send("advanced-input.key", { key: "power" });
        await sleep(1_500);
      }
      const restored = await wakefulness();
      for (const key of ["camera", "search", "switch_charset"])
        await ch.send("advanced-input.key", { key });
      await ch.send("input.key", { key: "home", action: "press" });
      record(
        "ADV-001",
        before && toggled && toggled !== before && restored === before
          ? "pass"
          : "fail",
        `power: mWakefulness ${before} → ${toggled} → ${restored}; camera / search / switch_charset acked (no observable side effect)`,
        startedAt,
      );
    },
  },
  {
    id: "ADV-003",
    caps: ["advanced-input"],
    async run(ch) {
      const startedAt = Date.now();
      for (const key of [
        "media_play_pause",
        "media_stop",
        "media_next",
        "media_previous",
        "media_rewind",
        "media_fast_forward",
      ])
        await ch.send("advanced-input.key", { key });
      record(
        "ADV-003",
        "pass",
        "6 media keys acked (no media session on the device to observe)",
        startedAt,
      );
    },
  },
  {
    id: "APP-012",
    caps: ["apps.list"],
    async run(ch) {
      const startedAt = Date.now();
      const ack = await ch.send("apps.list", { cursor: 0, limit: 200 }, 60_000);
      const listed = new Set(
        (ack.applications ?? []).map((app) => app.packageName),
      );
      const onDevice = new Set(
        (await deviceText("pm list packages -3"))
          .split("\n")
          .map((line) => line.trim().replace(/^package:/, ""))
          // The STF agent is hidden from the list on purpose.
          .filter((name) => name && name !== "jp.co.cyberagent.stf"),
      );
      const missing = [...onDevice].filter((name) => !listed.has(name));
      const ok =
        ack.total >= onDevice.size && (ack.total > 200 || missing.length === 0);
      record(
        "APP-012",
        ok ? "pass" : "fail",
        `listed ${ack.total}, device has ${onDevice.size} third-party packages, missing from list: ${missing.length}`,
        startedAt,
      );
    },
  },
  {
    id: "APP-005",
    caps: ["apps.install"],
    async run(ch) {
      const startedAt = Date.now();
      if (!apkPath)
        return record(
          "APP-005",
          "blocked",
          "no --apk given (scripts/stf-retirement/build-test-apk.sh)",
        );
      await deviceText(`pm uninstall ${PARITY_PACKAGE}`).catch(() => "");
      const bytes = readFileSync(apkPath);
      const issued = await ticket(["apps.install"]);
      const upload = await http(
        "POST",
        `/bridge/v1/control/${controlSessionId}/apk?ticket=${encodeURIComponent(issued.value)}`,
        {
          headers: {
            authorization: `Bearer ${sessionToken}`,
            "content-type": "application/vnd.android.package-archive",
            "content-length": String(bytes.length),
            "x-file-name": encodeURIComponent(path.basename(apkPath)),
            "x-launch": "false",
          },
          body: bytes,
          timeoutMs: 600_000,
        },
      );
      if (upload.status !== 201)
        return record(
          "APP-005",
          "fail",
          `upload HTTP ${upload.status}: ${upload.body.toString().slice(0, 200)}`,
          startedAt,
        );
      const { uploadRef } = JSON.parse(upload.body.toString()).data;
      const since = ch.events.length;
      const ack = await ch.send("app.install", { uploadRef }, 6 * 60_000);
      const progress = ch.events
        .slice(since)
        .filter(
          (event) =>
            event.type === "app.install.progress" &&
            event.payload.uploadRef === uploadRef,
        )
        .map((event) => event.payload.progress);
      const installed = (
        await deviceText(`pm list packages ${PARITY_PACKAGE}`)
      ).includes(`package:${PARITY_PACKAGE}`);
      const leftovers = (await deviceText("ls /data/local/tmp"))
        .split("\n")
        .filter((name) => /redroid-apk|\.apk$/.test(name));
      record(
        "APP-005",
        installed && ack.state === "installed" ? "pass" : "fail",
        `${bytes.length} B uploaded; ack ${JSON.stringify(ack)}; progress ${JSON.stringify(progress.slice(-5))}; pm list: ${installed ? "present" : "absent"}; /data/local/tmp apk leftovers: ${leftovers.length}`,
        startedAt,
      );
    },
  },
  {
    id: "CTL-008",
    manual: "拖放安装的界面部分：J2（安装路径与 APP-005 相同）",
  },
  {
    id: "APP-006",
    caps: ["apps.launch"],
    requires: ["APP-005"],
    async run(ch) {
      const startedAt = Date.now();
      await ch.send("app.launch", {
        packageName: PARITY_PACKAGE,
        activity: null,
      });
      await sleep(2_000);
      const top = await resumedPackage();
      record(
        "APP-006",
        top === PARITY_PACKAGE ? "pass" : "fail",
        `resumed after launch: ${top}`,
        startedAt,
      );
    },
  },
  {
    id: "APP-013",
    caps: ["apps.stop"],
    requires: ["APP-006"],
    async run(ch) {
      const startedAt = Date.now();
      const before = (
        await deviceText(`pidof ${PARITY_PACKAGE}`).catch(() => "")
      ).trim();
      await ch.send("app.stop", { packageName: PARITY_PACKAGE });
      await sleep(1_000);
      const after = (
        await deviceText(`pidof ${PARITY_PACKAGE}`).catch(() => "")
      ).trim();
      record(
        "APP-013",
        before && !after ? "pass" : "fail",
        `pidof before "${before}", after "${after}"`,
        startedAt,
      );
    },
  },
  {
    id: "APP-014",
    caps: ["apps.clear-data"],
    requires: ["APP-005"],
    async run(ch) {
      const startedAt = Date.now();
      await deviceText(
        `run-as ${PARITY_PACKAGE} sh -c "mkdir -p files && echo parity > files/marker"`,
      );
      const before = await deviceText(
        `run-as ${PARITY_PACKAGE} ls files`,
      ).catch((error) => error.message);
      await ch.send("app.clear-data", { packageName: PARITY_PACKAGE });
      const after = await deviceText(
        `run-as ${PARITY_PACKAGE} ls files/marker`,
      ).catch((error) => error.message);
      record(
        "APP-014",
        before.includes("marker") && !/^files\/marker\s*$/m.test(after)
          ? "pass"
          : "fail",
        `app data before: ${before.trim()}; after: ${after.trim().slice(0, 120)}`,
        startedAt,
      );
    },
  },
  {
    id: "APP-007",
    caps: ["apps.uninstall"],
    requires: ["APP-005"],
    async run(ch) {
      const startedAt = Date.now();
      await ch.send("app.uninstall", { packageName: PARITY_PACKAGE }, 60_000);
      const present = (
        await deviceText(`pm list packages ${PARITY_PACKAGE}`)
      ).includes(`package:${PARITY_PACKAGE}`);
      let missingAck = "";
      try {
        await ch.send(
          "app.uninstall",
          { packageName: "cloud.redroid.parity.missing" },
          60_000,
        );
        // STF acks a no-op uninstall; native reports DELETE_FAILED. Neither
        // changes the device, so it is reported, not judged.
        missingAck = "acked";
      } catch (error) {
        missingAck = `refused ${error.code}`;
      }
      record(
        "APP-007",
        !present ? "pass" : "fail",
        `pm list after uninstall: ${present ? "present" : "absent"}; uninstall of a missing package: ${missingAck}`,
        startedAt,
      );
    },
  },
  {
    id: "APP-009",
    caps: ["apps.launch"],
    async run(ch) {
      const startedAt = Date.now();
      await ch.send("settings.shortcut", { shortcut: "wifi" });
      await sleep(1_500);
      const top = await resumedPackage();
      await ch.send("settings.shortcut", { shortcut: "app-list" });
      await sleep(1_500);
      const second = await resumedPackage();
      record(
        "APP-009",
        top === "com.android.settings" && second === "com.android.settings"
          ? "pass"
          : "fail",
        `wifi → ${top}; app-list → ${second}`,
        startedAt,
      );
    },
  },
  {
    id: "APP-001",
    caps: ["navigation"],
    async run(ch) {
      const startedAt = Date.now();
      const tag = marker("url").toLowerCase();
      try {
        await ch.send("url.open", {
          url: `http://127.0.0.1:9/${tag}`,
          browser: null,
        });
      } catch (error) {
        return unsupportedOrFail("APP-001", "navigation", error, startedAt);
      }
      await sleep(2_000);
      const activities = await deviceText("dumpsys activity activities");
      const seen = activities.includes("dat=http://127.0.0.1");
      record(
        "APP-001",
        seen ? "pass" : "fail",
        `VIEW intent with dat=http://127.0.0.1… ${seen ? "found" : "not found"} in the activity stack; resumed ${await resumedPackage()}`,
        startedAt,
      );
    },
  },
  {
    id: "APP-010",
    caps: ["shell"],
    async run(ch) {
      const startedAt = Date.now();
      const sdkOnDevice = (
        await deviceText("getprop ro.build.version.sdk")
      ).trim();
      const ack = await ch.send(
        "shell.command",
        { command: "getprop ro.build.version.sdk" },
        40_000,
      );
      const tag = marker("shell");
      // shell is a sensitive capability: one command per 250 ms.
      await sleep(300);
      const echoed = await ch.send(
        "shell.command",
        { command: `echo ${tag}` },
        40_000,
      );
      const ok =
        String(ack.output ?? "").trim() === sdkOnDevice &&
        String(echoed.output ?? "").includes(tag);
      record(
        "APP-010",
        ok ? "pass" : "fail",
        `shell.command sdk "${String(ack.output ?? "").trim()}" vs device "${sdkOnDevice}"; echo marker ${String(echoed.output ?? "").includes(tag) ? "returned" : "missing"}; exitCode ${ack.exitCode ?? "n/a"}`,
        startedAt,
      );
    },
  },
  {
    id: "OBS-001",
    caps: ["logcat", "logcat.export"],
    async run(ch) {
      // OBS-001 start/stop, OBS-002 filters, OBS-003 clear view, OBS-004 export.
      const countLines = async () =>
        Number((await deviceText("logcat -d | wc -l", 60_000)).trim());
      const linesBefore = await countLines();
      let startedAt = Date.now();
      const tag = marker("log");
      const since = ch.events.length;
      await ch.send("logcat.start", {
        level: "verbose",
        filters: { pid: null, tid: null, tag: "", text: "", since: null },
      });
      await sleep(500);
      await deviceText(`log -t SRPARITY -p i ${tag}`);
      let entry = null;
      try {
        entry = await ch.waitEvent(
          "logcat.entry",
          (payload) => payload.text.includes(tag),
          15_000,
          since,
        );
      } catch {
        entry = null;
      }
      record(
        "OBS-001",
        entry &&
          entry.payload.tag === "SRPARITY" &&
          /^(4|i)/i.test(entry.payload.level)
          ? "pass"
          : "fail",
        entry
          ? `entry tag=${entry.payload.tag} level=${entry.payload.level} pid=${entry.payload.pid}`
          : "marker line never arrived",
        startedAt,
      );
      await ch.send("logcat.stop", {});
      startedAt = Date.now();
      const filterSince = ch.events.length;
      const info = marker("info");
      const warn = marker("warn");
      await ch.send("logcat.start", {
        level: "warn",
        filters: {
          pid: null,
          tid: null,
          tag: "SRPARITY",
          text: "",
          since: null,
        },
      });
      await sleep(500);
      await deviceText(`log -t SRPARITY -p i ${info}`);
      await deviceText(`log -t SRPARITY -p w ${warn}`);
      await deviceText(`log -t SROTHER -p w ${warn}-other`);
      let gotWarn = false;
      try {
        await ch.waitEvent(
          "logcat.entry",
          (payload) => payload.text.includes(warn),
          15_000,
          filterSince,
        );
        gotWarn = true;
      } catch {
        gotWarn = false;
      }
      await sleep(1_000);
      const after = ch.events
        .slice(filterSince)
        .filter((event) => event.type === "logcat.entry");
      const leakedInfo = after.some((event) =>
        event.payload.text.includes(info),
      );
      const leakedTag = after.some((event) => event.payload.tag === "SROTHER");
      record(
        "OBS-002",
        gotWarn && !leakedInfo && !leakedTag ? "pass" : "fail",
        `level=warn tag=SRPARITY: warn ${gotWarn ? "received" : "missing"}, info leaked ${leakedInfo}, other tag leaked ${leakedTag}`,
        startedAt,
      );
      startedAt = Date.now();
      const exportAck = await ch.send(
        "logcat.export",
        { format: "text" },
        60_000,
      );
      const exported = await downloadContent(exportAck.ref, "logcat.export");
      record(
        "OBS-004",
        exported.toString("utf8").includes(warn) ? "pass" : "fail",
        `export ${exported.length} B, contains the warn marker: ${exported.toString("utf8").includes(warn)}`,
        startedAt,
      );
      startedAt = Date.now();
      await ch.send("logcat.clear-view", {});
      const state = await ch
        .waitEvent(
          "logcat.state",
          (payload) => payload.retainedEntries === 0,
          5_000,
          ch.events.length - 1,
        )
        .catch(() => null);
      await ch.send("logcat.stop", {});
      const linesAfter = await countLines();
      record(
        "OBS-003",
        state && linesAfter >= linesBefore * 0.5 ? "pass" : "fail",
        `retainedEntries after clear-view ${state?.payload.retainedEntries ?? "no state"}; device buffer ${linesBefore} → ${linesAfter} lines (not cleared)`,
        startedAt,
      );
    },
  },
  {
    id: "OBS-005",
    caps: ["screenshot", "screenshot.download"],
    async run(ch) {
      let startedAt = Date.now();
      const ack = await ch.send("screenshot.capture", {}, 120_000);
      const list = await ch.waitEvent(
        "screenshot.list",
        (payload) => payload.items.some((item) => item.id === ack.id),
        10_000,
      );
      const item = list.payload.items.find((value) => value.id === ack.id);
      record(
        "OBS-005",
        item && item.size > 0 ? "pass" : "fail",
        `capture ${ack.id}, ${item?.size ?? 0} B listed`,
        startedAt,
      );
      startedAt = Date.now();
      const bytes = await downloadContent(
        item.downloadRef,
        "screenshot.download",
      );
      const size = imageSize(bytes);
      const screen = await wmSize();
      const matches =
        size &&
        screen &&
        ((size.width === screen.width && size.height === screen.height) ||
          (size.width === screen.height && size.height === screen.width));
      await ch.send("screenshot.clear", {});
      const cleared = await ch
        .waitEvent(
          "screenshot.list",
          (payload) => payload.items.length === 0,
          5_000,
          ch.events.length - 1,
        )
        .catch(() => null);
      record(
        "OBS-006",
        matches && cleared
          ? "pass"
          : size?.type === "jpeg" && cleared
            ? "pass"
            : "fail",
        `${size?.type ?? "unknown"} ${size?.width}x${size?.height}, wm size ${screen?.width}x${screen?.height}${size?.type === "jpeg" ? " (STF minicap JPEG is scaled; type checked only)" : ""}; clear → ${cleared ? "empty list" : "not cleared"}`,
        startedAt,
      );
    },
  },
  {
    id: "OBS-007",
    caps: ["files.list", "files.download"],
    async run(ch) {
      let startedAt = Date.now();
      const name = `${marker("file").toLowerCase()}.txt`;
      const remote = `/sdcard/Download/${name}`;
      await deviceText(`sh -c "head -c 300000 /dev/urandom > ${remote}"`);
      const deviceNames = new Set(
        (await deviceText("ls -1a /sdcard/Download/"))
          .split("\n")
          .map((line) => line.trim())
          .filter((line) => line && line !== "." && line !== ".."),
      );
      await ch.send("file.list", { path: "/sdcard/Download" }, 60_000);
      const listing = await ch.waitEvent(
        "file.list",
        (payload) => payload.entries.some((entry) => entry.name === name),
        10_000,
      );
      const listedNames = new Set(
        listing.payload.entries.map((entry) => entry.name),
      );
      const missing = [...deviceNames].filter(
        (value) => !listedNames.has(value),
      );
      record(
        "OBS-007",
        missing.length === 0 && listing.payload.parent ? "pass" : "fail",
        `path ${listing.payload.path}, parent ${listing.payload.parent}, ${listedNames.size} entries, missing vs device ls: ${missing.length}`,
        startedAt,
      );
      startedAt = Date.now();
      const entry = listing.payload.entries.find(
        (value) => value.name === name,
      );
      const dir = listing.payload.entries.find(
        (value) => value.type === "directory",
      );
      record(
        "OBS-008",
        entry?.type === "file" &&
          entry.size === 300_000 &&
          entry.modifiedAt &&
          entry.permission
          ? "pass"
          : "fail",
        `file: type ${entry?.type} size ${entry?.size} modifiedAt ${entry?.modifiedAt ? "set" : "null"} permission ${entry?.permission}; a directory entry: ${dir ? dir.type : "none"}`,
        startedAt,
      );
      startedAt = Date.now();
      const ack = await ch.send("file.download", { path: remote }, 180_000);
      const bytes = await downloadContent(ack.ref, "files.download");
      const local = createHash("sha256").update(bytes).digest("hex");
      const onDevice = (await deviceText(`sha256sum ${remote}`))
        .trim()
        .split(/\s+/)[0];
      let dirRefused = "";
      try {
        await ch.send("file.download", { path: "/sdcard/Download" }, 60_000);
        dirRefused = "acked (should refuse)";
      } catch (error) {
        dirRefused = error.code;
      }
      await deviceText(`rm -f ${remote}`);
      record(
        "OBS-009",
        local === onDevice && dirRefused === "PATH_INVALID" ? "pass" : "fail",
        `sha256 bridge ${local.slice(0, 16)}… device ${onDevice.slice(0, 16)}…; directory download → ${dirRefused}`,
        startedAt,
      );
    },
  },
  {
    id: "ADV-007",
    caps: ["store-account.list"],
    async run(ch) {
      const startedAt = Date.now();
      let ack;
      try {
        ack = await ch.send("store-account.list", {}, 30_000);
      } catch (error) {
        return unsupportedOrFail(
          "ADV-007",
          "store-account.list",
          error,
          startedAt,
        );
      }
      const onDevice =
        (await deviceText("dumpsys account")).match(
          /Account \{name=[^,]+, type=com\.google\}/g,
        ) ?? [];
      const unique = new Set(onDevice);
      record(
        "ADV-007",
        (ack.accounts ?? []).length === unique.size ? "pass" : "fail",
        `listed ${(ack.accounts ?? []).length} Google accounts, dumpsys account has ${unique.size}`,
        startedAt,
      );
    },
  },
  {
    id: "ADV-008",
    caps: [
      "device-settings.ringer",
      "device-settings.wifi",
      "device-settings.bluetooth",
    ],
    async run(ch) {
      for (const [id, setting] of [
        ["ADV-008", "ringer"],
        ["ADV-009", "wifi"],
        ["ADV-010", "bluetooth"],
      ]) {
        const startedAt = Date.now();
        try {
          const ack = await ch.send("device-settings.get", { setting }, 30_000);
          record(
            id,
            probe[`device-settings.${setting}`] === "supported"
              ? "pass"
              : "fail",
            `get acked ${JSON.stringify(ack)}; probe ${probe[`device-settings.${setting}`]}`,
            startedAt,
          );
        } catch (error) {
          unsupportedOrFail(id, `device-settings.${setting}`, error, startedAt);
        }
      }
    },
  },
  {
    id: "ADV-011",
    caps: ["device-info"],
    async run(ch) {
      const startedAt = Date.now();
      const since = ch.events.length;
      await ch.send("device-info.get", { reprobe: false }, 60_000);
      const info = await ch.waitEvent("device-info", () => true, 15_000, since);
      const fields = info.payload.fields ?? {};
      const value = (name) => fields[name]?.value;
      const screen = await wmSize();
      const sdk = (await deviceText("getprop ro.build.version.sdk")).trim();
      const dims = [value("displayWidth"), value("displayHeight")].map(Number);
      const displayOk =
        screen &&
        ((dims[0] === screen.width && dims[1] === screen.height) ||
          (dims[0] === screen.height && dims[1] === screen.width));
      record(
        "ADV-011",
        displayOk ? "pass" : "fail",
        `display ${dims.join("x")} vs wm size ${screen?.width}x${screen?.height}; density ${value("displayDensity")}; rotation ${value("rotation")}`,
        startedAt,
      );
      record(
        "ADV-012",
        ["supported", "unknown"].includes(fields.networkConnected?.state)
          ? "pass"
          : "fail",
        `networkConnected ${fields.networkConnected?.state}=${value("networkConnected")}; networkType ${fields.networkType?.state}`,
        startedAt,
      );
      record(
        "ADV-013",
        String(value("sdk")) === sdk && fields.cpuCores?.state === "supported"
          ? "pass"
          : "fail",
        `sdk ${value("sdk")} vs device ${sdk}; cpuCores ${value("cpuCores")}; ramMb ${value("ramMb")}`,
        startedAt,
      );
      for (const [id, name] of [
        ["ADV-014", "battery"],
        ["ADV-015", "sim"],
        ["ADV-016", "physicalDevice"],
      ])
        record(
          id,
          ["not-applicable", "unsupported"].includes(fields[name]?.state)
            ? "pass"
            : "fail",
          `${name} ${fields[name]?.state}`,
          startedAt,
        );
    },
  },
  {
    id: "APP-011",
    caps: [],
    async run() {
      const startedAt = Date.now();
      try {
        const opened = await api(
          "POST",
          `/api/v1/control-sessions/${controlSessionId}/remote-adb`,
        );
        const read = await api(
          "GET",
          `/api/v1/control-sessions/${controlSessionId}/remote-adb`,
        ).catch((error) => ({ error: error.code }));
        await api(
          "DELETE",
          `/api/v1/control-sessions/${controlSessionId}/remote-adb`,
        );
        const ok =
          /^[^:\s]+:\d{4,5}$/.test(opened.endpoint) && opened.serial === serial;
        record(
          "APP-011",
          ok ? "pass" : "fail",
          `endpoint ${opened.endpoint} for ${opened.serial}; read ${read.endpoint ?? read.error ?? "?"}; closed. adb connect itself: J4 / remote-adb-smoke.sh`,
          startedAt,
        );
        record(
          "DEV-013",
          ok ? "pass" : "fail",
          "remote connect / disconnect over REST (same as APP-011)",
          startedAt,
        );
      } catch (error) {
        record(
          "APP-011",
          "fail",
          `${error.code ?? ""} ${error.message}`,
          startedAt,
        );
        record("DEV-013", "blocked", "APP-011 failed");
      }
    },
  },
  {
    id: "SYS-004",
    caps: [],
    async run() {
      const startedAt = Date.now();
      const key = androidAdbKey(`srparity@${randomBytes(3).toString("hex")}`);
      const created = await api("POST", "/api/v1/adb-public-keys", {
        title: `SR parity ${stamp()}`,
        publicKey: key.text,
        // The platform checks the MD5 form against the key it decodes.
        expectedStfFingerprint: key.fingerprint,
      });
      const listed = await api("GET", "/api/v1/adb-public-keys");
      const keys = listed.keys ?? listed.items ?? listed ?? [];
      const found = (Array.isArray(keys) ? keys : []).find(
        (item) => item.id === created.id,
      );
      record(
        "SYS-004",
        found && created.fingerprint === key.sha256 ? "pass" : "fail",
        `created ${created.id}; SHA256 fingerprint ${created.fingerprint === key.sha256 ? "matches" : "differs"}; MD5 accepted as expectedStfFingerprint; syncStatus ${found?.syncStatus ?? created.syncStatus}`,
        startedAt,
      );
      const removedAt = Date.now();
      await api("DELETE", `/api/v1/adb-public-keys/${created.id}`);
      const after = await api("GET", "/api/v1/adb-public-keys");
      const remaining = (
        Array.isArray(after.keys ?? after.items ?? after)
          ? (after.keys ?? after.items ?? after)
          : []
      ).some((item) => item.id === created.id && !item.revokedAt);
      record(
        "SYS-005",
        !remaining ? "pass" : "fail",
        `deleted ${created.id}; still active in list: ${remaining}`,
        removedAt,
      );
    },
  },
  {
    id: "ADV-005",
    caps: ["port-forward", "port-forward.list"],
    async run(ch) {
      const startedAt = Date.now();
      // On these images STF's reverse-forward helper dies on the first
      // connection through it ("read: Bad file descriptor"), and STF restarts
      // the device worker, which drops the control session; the row therefore
      // runs last (see the ROWS order). It also truncates ports over 32767 to
      // a signed 16-bit value, so the port stays below that.
      const devicePort = 20_000 + Math.floor(Math.random() * 9_000);
      // The bridge itself (127.0.0.1:3100 on the host) is a listener that
      // answers HTTP; reaching it from inside the device proves the forward.
      // toybox nc quits when stdin ends, before the reply, so stdin stays
      // open for two seconds.
      const ack = await ch.send(
        "port-forward.create",
        { host: "127.0.0.1", targetPort: 3100, devicePort },
        30_000,
      );
      await sleep(1_000);
      await ch.send("port-forward.list", {});
      const event = await ch
        .waitEvent(
          "port-forward.list",
          (payload) => payload.items.some((item) => item.id === ack.id),
          5_000,
          ch.events.length - 1,
        )
        .catch(() => null);
      const reply = await deviceText(
        `sh -c "(printf \\"GET /health HTTP/1.0\\r\\n\\r\\n\\"; sleep 2) | nc 127.0.0.1 ${devicePort}"`,
      ).catch((error) => error.message);
      await ch.send("port-forward.remove", { id: ack.id });
      await sleep(1_000);
      const afterRemove = await deviceText(
        `sh -c "(printf \\"GET /health HTTP/1.0\\r\\n\\r\\n\\"; sleep 2) | nc 127.0.0.1 ${devicePort}"`,
      ).catch((error) => error.message);
      const reached = /^HTTP\/1\.[01] \d{3}/m.test(reply);
      const gone = !/^HTTP\/1\.[01] \d{3}/m.test(afterRemove);
      record(
        "ADV-005",
        reached && gone && event ? "pass" : "fail",
        `device tcp:${devicePort} → host :3100: ${reached ? "HTTP reply" : "no reply"}; listed ${event ? "yes" : "no"}; after remove: ${gone ? "unreachable" : "still reachable"}`,
        startedAt,
      );
    },
  },
  {
    id: "ADV-006",
    caps: ["device-reboot"],
    destructive: true,
    async run(ch) {
      const startedAt = Date.now();
      // /proc/uptime in a reDroid container is the host kernel's, so the age
      // of init (pid 1, `[[dd-]hh:]mm:ss`) is what a reboot resets.
      const initAge = async () => {
        const text = (await deviceText("ps -o ELAPSED= -p 1", 10_000)).trim();
        const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(text);
        if (!match) throw new Error(`init ELAPSED unreadable: ${text}`);
        const [, days, hours, minutes, seconds] = match.map(Number);
        return (
          (days || 0) * 86_400 + (hours || 0) * 3_600 + minutes * 60 + seconds
        );
      };
      const before = await initAge();
      const ack = await ch.send(
        "device.reboot",
        { confirm: "ANDROID_REBOOT" },
        60_000,
      );
      const ackedAt = Date.now();
      let booted = false;
      let after = null;
      const deadline = Date.now() + 240_000;
      await sleep(10_000);
      while (Date.now() < deadline) {
        try {
          if (
            (await deviceText("getprop sys.boot_completed", 10_000)).trim() ===
            "1"
          ) {
            after = await initAge();
            if (after <= (Date.now() - ackedAt) / 1000 + 2) {
              booted = true;
              break;
            }
          }
        } catch {
          /* adbd is restarting */
        }
        await sleep(5_000);
      }
      record(
        "ADV-006",
        booted && ack.phase === "accepted" ? "pass" : "fail",
        `ack ${JSON.stringify(ack)}; init age ${before} s → ${after ?? "?"} s; boot_completed ${booted ? `after reboot, ${((Date.now() - ackedAt) / 1000).toFixed(0)} s` : "not observed"} (power-off: manual, it stops the instance)`,
        startedAt,
      );
    },
  },
  { id: "DEV-011", manual: "管理员强制释放：J7 / 控制台会话中心" },
  { id: "DEV-012", manual: "心跳超时自动释放（90 s）：J7" },
];

// ---------------------------------------------------------------- run

const selected = (id) =>
  !only ||
  only.includes(id) ||
  (id === "OBS-001" && only.some((value) => /^OBS-00[1-4]$/.test(value))) ||
  (id === "OBS-005" && only.includes("OBS-006")) ||
  (id === "OBS-007" && only.some((value) => /^OBS-00[89]$/.test(value))) ||
  (id === "ADV-008" && only.some((value) => /^ADV-0(09|10)$/.test(value))) ||
  (id === "ADV-011" && only.some((value) => /^ADV-01[2-6]$/.test(value))) ||
  (id === "APP-004" && only.includes("APP-003")) ||
  (id === "APP-011" && only.includes("DEV-013")) ||
  (id === "SYS-004" && only.includes("SYS-005"));

const main = async () => {
  const runStarted = stamp();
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
    throw new Error(
      `instance ${instanceArg} has no loopback serial (${serial})`,
    );
  const androidRelease = (
    await deviceText("getprop ro.build.version.release")
  ).trim();
  const buildType = (await deviceText("getprop ro.build.type")).trim();

  let poolStart = Date.now();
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
  acquiredHere = !existing;
  if (!only || only.includes("DEV-009")) {
    const using = (await api("GET", "/api/v1/pool/instances")).instances.find(
      (item) => item.id === instance.id,
    );
    record(
      "DEV-009",
      session.status === "active" && using?.stf?.using !== false
        ? "pass"
        : "fail",
      `${existing ? "reused" : "acquired"} ${session.id}; pool using=${using?.stf?.using} owner=${using?.stf?.ownerLabel ? "set" : "none"}`,
      poolStart,
    );
  }
  if (
    !only ||
    only.some((value) =>
      ["DEV-001", "DEV-005", "DEV-006", "DEV-007"].includes(value),
    )
  )
    record(
      "DEV-001",
      instance.stf?.present === true && instance.stf?.ready === true
        ? "pass"
        : "fail",
      `pool: present=${instance.stf?.present} ready=${instance.stf?.ready} freshness=${instance.stf?.freshness}`,
      poolStart,
    );
  let workspace = await api(
    "GET",
    `/api/v1/control-sessions/${controlSessionId}/workspace`,
  );
  // Stale or never-probed (unknown) observations cannot be granted; the
  // console reprobes them first (remote-workspace.tsx), and so does this.
  if (
    Object.values(workspace.capabilities ?? {}).some(
      (state) => state === "stale" || state === "unknown",
    )
  )
    workspace = await api(
      "POST",
      `/api/v1/control-sessions/${controlSessionId}/capabilities:reprobe`,
    );
  probe = workspace.capabilities ?? {};

  const runnable = ROWS.filter((row) => selected(row.id));
  const capabilities = [
    ...new Set(runnable.flatMap((row) => row.caps ?? [])),
    // The platform refuses a ticket that asks for anything its probe does not
    // call supported; rows needing such a capability are recorded as
    // `unsupported` (or `fail`, if the probe disagrees) below.
  ].filter((capability) => probe[capability] === "supported");
  const channelCaps = capabilities.length > 0 ? capabilities : ["screen"];
  let channel = await openChannel(channelCaps);
  const passed = new Set(["DEV-009"]);
  for (const row of runnable) {
    if (row.manual) {
      record(row.id, "manual", row.manual);
      continue;
    }
    if (row.destructive && skipDestructive) {
      record(row.id, "skipped", "--skip-destructive");
      continue;
    }
    const blockedBy = (row.requires ?? []).find(
      (id) =>
        !results.some((result) => result.id === id && result.status === "pass"),
    );
    if (blockedBy) {
      record(row.id, "blocked", `${blockedBy} did not pass`);
      continue;
    }
    const missing = (row.caps ?? []).filter(
      (capability) => !channel.granted.includes(capability),
    );
    if (
      missing.length > 0 &&
      missing.every((capability) => probe[capability] !== "supported")
    ) {
      record(
        row.id,
        "unsupported",
        `ticket did not grant ${missing.join(", ")}; probe ${missing.map((capability) => `${capability}=${probe[capability] ?? "absent"}`).join(", ")}`,
      );
      continue;
    }
    if (channel.closed) {
      console.error(
        `control channel closed (${channel.closed.code} ${channel.closed.reason}) before ${row.id}; reopening`,
      );
      try {
        channel = await openChannel(channelCaps);
      } catch (error) {
        record(
          row.id,
          "blocked",
          `control channel could not be reopened: ${error.message}`,
        );
        continue;
      }
    }
    const startedAt = Date.now();
    try {
      await row.run(channel);
      passed.add(row.id);
    } catch (error) {
      if (!results.some((result) => result.id === row.id))
        record(
          row.id,
          "fail",
          `${error.code ?? "ERROR"}: ${error.message}`,
          startedAt,
        );
    }
    await sleep(300);
  }
  channel.close();

  if (
    !existing &&
    (!only || only.includes("DEV-010") || only.includes("CTL-007"))
  ) {
    poolStart = Date.now();
    await api("DELETE", `/api/v1/control-sessions/${controlSessionId}`);
    acquiredHere = false;
    let released = false;
    for (let attempt = 0; attempt < 20 && !released; attempt += 1) {
      await sleep(500);
      const item = (await api("GET", "/api/v1/pool/instances")).instances.find(
        (value) => value.id === instance.id,
      );
      released = item?.stf?.using === false;
    }
    record(
      "DEV-010",
      released ? "pass" : "fail",
      `released ${controlSessionId}; pool using=false within ${((Date.now() - poolStart) / 1000).toFixed(1)} s: ${released}`,
      poolStart,
    );
    record(
      "CTL-007",
      released ? "pass" : "fail",
      "release from the client (same path as DEV-010)",
      poolStart,
    );
  } else if (existing) {
    record(
      "DEV-010",
      "skipped",
      "reused an existing session of this user; not released",
    );
  }

  const summary = results.reduce(
    (counts, result) => ({
      ...counts,
      [result.status]: (counts[result.status] ?? 0) + 1,
    }),
    {},
  );
  const report = {
    backend,
    instance: {
      id: instance.id,
      displayName: instance.displayName,
      serial,
      androidRelease,
      buildType,
    },
    startedAt: runStarted,
    finishedAt: stamp(),
    options: {
      only,
      skipDestructive,
      apk: apkPath ? path.basename(apkPath) : null,
    },
    probe,
    summary,
    results,
  };
  const base = path.join(
    outDir,
    `parity-${backend}-${instance.displayName.replace(/[^A-Za-z0-9._-]/g, "_")}-${runStarted.replace(/[:.]/g, "")}`,
  );
  writeFileSync(`${base}.json`, `${JSON.stringify(report, null, 2)}\n`);
  const lines = [
    `# Ledger parity · ${backend} · ${instance.displayName} (Android ${androidRelease} ${buildType}, ${serial})`,
    "",
    `${runStarted} → ${report.finishedAt}  ·  ${Object.entries(summary)
      .map(([status, count]) => `${status} ${count}`)
      .join(" · ")}`,
    "",
    "| Ledger | 结果 | 说明 | 耗时 |",
    "| --- | --- | --- | --- |",
    ...results.map(
      (result) =>
        `| ${result.id} | ${result.status} | ${String(result.detail).replace(/\|/g, "\\|")} | ${result.ms ? `${(result.ms / 1000).toFixed(1)} s` : ""} |`,
    ),
    "",
  ];
  writeFileSync(`${base}.md`, lines.join("\n"));
  console.log(lines.join("\n"));
  console.log(`RC_SR_PARITY ${base}.json`);
  process.exitCode = results.some((result) => result.status === "fail") ? 1 : 0;
};

main()
  .catch((error) => {
    console.error(`parity aborted: ${error.code ?? ""} ${error.message}`);
    process.exitCode = 2;
  })
  .finally(async () => {
    // Never leave a device held by an aborted run.
    if (acquiredHere && controlSessionId)
      await api("DELETE", `/api/v1/control-sessions/${controlSessionId}`).catch(
        (error) => console.error(`release failed: ${error.message}`),
      );
  });
