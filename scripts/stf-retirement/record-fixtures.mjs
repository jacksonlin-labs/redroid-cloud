#!/usr/bin/env node
/**
 * SR-T4 · Records the bytes the native device backend parses, straight off the
 * local adb server (5038), as unit-test fixtures.
 *
 * Run on the LAN host as the ssh user (no root and never through the container runtime: every device
 * command runs as the shell user through adbd, the same path the bridge uses):
 *
 *   /opt/redroid-cloud/runtime/node/bin/node record-fixtures.mjs \
 *     --serial 127.0.0.1:56000 --version 13 --out /tmp/sr-fixtures \
 *     [--scrcpy-jar /tmp/scrcpy-server-v4.1]
 *
 * Side effects on the device, all transient: three log lines tagged
 * SRFIXTURE, a reverse forward on a high port that is removed again, the
 * clipboard set to a known string, and the scrcpy jar pushed to
 * /data/local/tmp (scrcpy deletes it itself, `cleanup=true`).
 *
 * Output: `<out>/<version>/*.bin` (raw replies, exactly as read from the
 * socket after the request was written), a few redacted `.txt` command
 * outputs, and `manifest.json` listing what each file is.
 */

import { randomBytes } from "node:crypto";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import path from "node:path";

const args = Object.fromEntries(
  process.argv.slice(2).reduce((pairs, value, index, all) => {
    if (value.startsWith("--")) pairs.push([value.slice(2), all[index + 1]]);
    return pairs;
  }, []),
);
const serial = args.serial;
const version = args.version;
const out = args.out;
const adbHost = args["adb-host"] ?? "127.0.0.1";
const adbPort = Number(args["adb-port"] ?? 5038);
if (
  !/^127\.0\.0\.1:\d{4,5}$/.test(serial ?? "") ||
  !/^[0-9a-z.-]{1,16}$/.test(version ?? "") ||
  !out
) {
  console.error(
    "usage: record-fixtures.mjs --serial 127.0.0.1:<port> --version <12|13|14|14-gms|15|16> --out <dir> [--scrcpy-jar <path>]",
  );
  process.exit(2);
}
const dir = path.join(out, version);
mkdirSync(dir, { recursive: true });
const manifest = {
  serial: "127.0.0.1:<port>",
  version,
  recordedAt: new Date().toISOString(),
  files: {},
};

const hostMessage = (service) => {
  const body = Buffer.from(service, "utf8");
  return Buffer.concat([
    Buffer.from(body.length.toString(16).padStart(4, "0")),
    body,
  ]);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Connects, writes each step, and collects everything read until close or `ms`. */
const exchange = (steps, { ms = 5_000, onOpen } = {}) =>
  new Promise((resolve, reject) => {
    const socket = connect(adbPort, adbHost);
    const chunks = [];
    let step = 0;
    let okays = 0;
    const timer = setTimeout(() => socket.destroy(), ms);
    socket.on("connect", () => socket.write(hostMessage(steps[step++])));
    socket.on("data", (chunk) => {
      chunks.push(chunk);
      // Advance after each OKAY of a transport step; the final service's reply
      // is part of the recording.
      if (step < steps.length) {
        const seen = Buffer.concat(chunks).toString("latin1");
        const count = seen.split("OKAY").length - 1;
        if (count > okays) {
          okays = count;
          chunks.length = 0;
          socket.write(hostMessage(steps[step++]));
          if (step === steps.length) onOpen?.(socket);
        }
      }
    });
    socket.on("error", reject);
    socket.on("close", () => {
      clearTimeout(timer);
      resolve(Buffer.concat(chunks));
    });
  });

const transport = `host:transport:${serial}`;
const save = (name, bytes, description) => {
  writeFileSync(path.join(dir, name), bytes);
  manifest.files[name] = { bytes: bytes.length, description };
  console.log(`RC_SR_FIXTURE ${version}/${name} ${bytes.length}`);
};
const shellV2 = (command, ms) =>
  exchange([transport, `shell,v2,raw:${command}`], { ms });
const shellText = async (command) => {
  const raw = await exchange([transport, `exec:${command}`]);
  return raw.subarray(4).toString("utf8");
};

// Strings that must never reach the repository. `scan-fixtures.mjs` checks
// the result independently.
const redact = (text) =>
  text
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, (match) =>
      match.endsWith("@redroid.invalid") ? match : "user@example.com",
    )
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, (match) =>
      match.startsWith("127.") ? match : "192.0.2.1",
    );

/**
 * Binary captures keep their record lengths, so personal data is masked with
 * the same number of bytes instead of being replaced.
 */
const redactInPlace = (bytes) => {
  const text = bytes.toString("latin1");
  const masked = text
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, (match) =>
      "x".repeat(match.length),
    )
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, (match) =>
      match.startsWith("127.") ? match : match.replace(/\d/g, "x"),
    );
  return Buffer.from(masked, "latin1");
};

// 1 host services
save(
  "host-devices-l.bin",
  await exchange(["host:devices-l"]),
  "host:devices-l reply (OKAY + hex length + text); other instances included",
);
save(
  "host-features.bin",
  await exchange([`host-serial:${serial}:features`]),
  "host-serial:<s>:features reply",
);

// 2 shell v2: stdout, stderr + exit status, wm size, rotation
save(
  "shell-v2-getprop-sdk.bin",
  await shellV2("getprop ro.build.version.sdk"),
  "shell,v2,raw: stdout + exit 0 frames (after the service OKAY)",
);
save(
  "shell-v2-stderr-exit.bin",
  await shellV2("ls /sdcard/sr-fixture-missing"),
  "shell,v2,raw: stderr + non-zero exit frames",
);
save("shell-v2-wm-size.bin", await shellV2("wm size"), "wm size");
save(
  "shell-v2-user-rotation.bin",
  await shellV2("settings get system user_rotation"),
  "settings get system user_rotation",
);
save(
  "exec-getprop-sdk.bin",
  await exchange([transport, "exec:getprop ro.build.version.sdk"]),
  "exec: raw stdout (no frames)",
);

// 3 logcat -B with known records
const marker = randomBytes(6).toString("hex");
manifest.logMarker = marker;
await shellV2(`log -t SRFIXTURE -p i 'info ${marker}'`);
await shellV2(`log -t SRFIXTURE -p w 'warn ${marker} 世界'`);
await shellV2(`log -t SRFIXTURE -p e 'error ${marker}'`);
// Binary mode ignores tag / priority filter specs (the whole buffer comes
// back), so the dump is bounded by count instead: the last 200 records, which
// end with the three SRFIXTURE ones written above.
save(
  "logcat-B-dump.bin",
  redactInPlace(
    await exchange([transport, "exec:logcat -B -d -t 200"], { ms: 5_000 }),
  ),
  `logcat -B -d -t 200 (last three records: SRFIXTURE marker ${marker}, levels I, W, E); emails / non-loopback IPv4 masked in place`,
);
const stream = exchange([transport, "exec:logcat -B -T 1"], { ms: 6_000 });
await sleep(1_500);
await shellV2(`log -t SRFIXTURE -p d 'stream ${marker}'`);
save(
  "logcat-B-stream.bin",
  redactInPlace(await stream),
  `logcat -B -T 1 streamed for 6 s (one SRFIXTURE D record "stream ${marker}" written 1.5 s in), ended by the recorder closing the socket; masked in place`,
);

// 4 sync: LIST, LIS2, STAT, STA2, LST2 on /sdcard
const syncRequest = (id, remote) => {
  const body = Buffer.from(remote, "utf8");
  const header = Buffer.alloc(8);
  header.write(id, 0, "ascii");
  header.writeUInt32LE(body.length, 4);
  return Buffer.concat([header, body]);
};
const sync = (id, remote) =>
  new Promise((resolve, reject) => {
    const socket = connect(adbPort, adbHost);
    const chunks = [];
    let phase = 0;
    let seen = Buffer.alloc(0);
    const timer = setTimeout(() => socket.destroy(), 5_000);
    socket.on("connect", () => socket.write(hostMessage(transport)));
    socket.on("data", (chunk) => {
      if (phase < 2) {
        seen = Buffer.concat([seen, chunk]);
        if (seen.length >= 4 && seen.subarray(0, 4).toString() === "OKAY") {
          const rest = seen.subarray(4);
          seen = Buffer.alloc(0);
          phase += 1;
          if (phase === 1) socket.write(hostMessage("sync:"));
          else {
            socket.write(syncRequest(id, remote));
            if (rest.length) chunks.push(rest);
            // DONE / STAT replies are fixed size; close once quiet.
            setTimeout(() => socket.end(syncRequest("QUIT", "")), 1_500);
          }
        }
        return;
      }
      chunks.push(chunk);
    });
    socket.on("error", reject);
    socket.on("close", () => {
      clearTimeout(timer);
      resolve(Buffer.concat(chunks));
    });
  });
save(
  "sync-list-sdcard.bin",
  await sync("LIST", "/sdcard/"),
  "LIST /sdcard/ (DENT... DONE)",
);
save(
  "sync-lis2-sdcard.bin",
  await sync("LIS2", "/sdcard/"),
  "LIS2 /sdcard/ (DNT2... DONE)",
);
save(
  "sync-stat-sdcard.bin",
  await sync("STAT", "/sdcard"),
  "STAT /sdcard (v1 is lstat: /sdcard is a symlink)",
);
save(
  "sync-sta2-sdcard.bin",
  await sync("STA2", "/sdcard"),
  "STA2 /sdcard (stat, follows the symlink)",
);
save(
  "sync-lst2-sdcard.bin",
  await sync("LST2", "/sdcard"),
  "LST2 /sdcard (lstat)",
);
save(
  "sync-sta2-missing.bin",
  await sync("STA2", "/sdcard/sr-fixture-missing"),
  "STA2 of a missing path (error = ENOENT)",
);

// 5 reverse forwards
const devicePort = 38_000 + Math.floor(Math.random() * 1_000);
save(
  "reverse-forward.bin",
  await exchange([
    transport,
    `reverse:forward:norebind:tcp:${devicePort};tcp:${devicePort}`,
  ]),
  "reverse:forward:norebind reply after the service OKAY",
);
save(
  "reverse-forward-rebind-fail.bin",
  await exchange([
    transport,
    `reverse:forward:norebind:tcp:${devicePort};tcp:${devicePort}`,
  ]),
  "same forward again: FAIL",
);
save(
  "reverse-list.bin",
  await exchange([transport, "reverse:list-forward"]),
  "reverse:list-forward reply",
);
save(
  "reverse-killforward.bin",
  await exchange([transport, `reverse:killforward:tcp:${devicePort}`]),
  "reverse:killforward reply",
);
save(
  "reverse-killforward-missing.bin",
  await exchange([transport, `reverse:killforward:tcp:${devicePort}`]),
  "killforward of a missing forward: FAIL",
);
save(
  "reverse-list-empty.bin",
  await exchange([transport, "reverse:list-forward"]),
  "reverse:list-forward after removal",
);

// 6 dumpsys account (redacted text; only the parser's input shape matters)
writeFileSync(
  path.join(dir, "dumpsys-account.txt"),
  redact(await shellText("dumpsys account")),
);
manifest.files["dumpsys-account.txt"] = {
  description: "dumpsys account stdout, emails and non-loopback IPs redacted",
};

// 7 scrcpy device messages (clipboard, ack-clipboard)
if (args["scrcpy-jar"]) {
  const scid = randomBytes(4).readUInt32BE(0) & 0x7fffffff;
  const scidHex = scid.toString(16).padStart(8, "0");
  const jar = `/data/local/tmp/redroid-scrcpy-v4.1-${scidHex}.jar`;
  const bytes = readFileSync(args["scrcpy-jar"]);
  await new Promise((resolve, reject) => {
    const socket = connect(adbPort, adbHost);
    let phase = 0;
    let seen = Buffer.alloc(0);
    socket.on("connect", () => socket.write(hostMessage(transport)));
    socket.on("data", (chunk) => {
      seen = Buffer.concat([seen, chunk]);
      if (phase < 2 && seen.subarray(0, 4).toString() === "OKAY") {
        seen = seen.subarray(4);
        phase += 1;
        if (phase === 1) socket.write(hostMessage("sync:"));
        else {
          socket.write(syncRequest("SEND", `${jar},33188`));
          for (let offset = 0; offset < bytes.length; offset += 65_536) {
            const part = bytes.subarray(offset, offset + 65_536);
            const header = Buffer.alloc(8);
            header.write("DATA", 0, "ascii");
            header.writeUInt32LE(part.length, 4);
            socket.write(Buffer.concat([header, part]));
          }
          const done = Buffer.alloc(8);
          done.write("DONE", 0, "ascii");
          done.writeUInt32LE(Math.floor(Date.now() / 1000), 4);
          socket.write(done);
        }
      } else if (phase === 2 && seen.length >= 8) {
        socket.end();
        if (seen.subarray(0, 4).toString() === "OKAY") resolve();
        else reject(new Error(`push failed: ${seen.subarray(8).toString()}`));
      }
    });
    socket.on("error", reject);
  });
  const server = exchange(
    [
      transport,
      `shell:CLASSPATH=${jar} app_process / com.genymobile.scrcpy.Server 4.1 scid=${scidHex} log_level=info tunnel_forward=true video=false audio=false control=true clipboard_autosync=true send_device_meta=false send_dummy_byte=true cleanup=true`,
    ],
    { ms: 12_000 },
  );
  let control = null;
  for (let attempt = 0; attempt < 50 && !control; attempt += 1) {
    await sleep(100);
    control = await new Promise((resolve) => {
      const socket = connect(adbPort, adbHost);
      let phase = 0;
      let seen = Buffer.alloc(0);
      socket.on("connect", () => socket.write(hostMessage(transport)));
      socket.on("data", (chunk) => {
        if (phase === 2) return;
        seen = Buffer.concat([seen, chunk]);
        if (seen.subarray(0, 4).toString() !== "OKAY") {
          if (seen.length >= 4) {
            socket.destroy();
            resolve(null);
          }
          return;
        }
        const rest = seen.subarray(4);
        seen = Buffer.alloc(0);
        phase += 1;
        if (phase === 1)
          socket.write(hostMessage(`localabstract:scrcpy_${scidHex}`));
        else {
          socket.removeAllListeners("data");
          socket.pause();
          resolve({ socket, rest });
        }
      });
      socket.on("error", () => resolve(null));
      socket.on("close", () => resolve(null));
    });
  }
  if (!control) throw new Error("scrcpy control socket did not open");
  const received = [control.rest];
  control.socket.on("data", (chunk) => received.push(chunk));
  control.socket.resume();
  await sleep(300);
  // SET_CLIPBOARD(seq=1, paste=false, text) → ACK_CLIPBOARD(1); GET_CLIPBOARD(copy_key=0) → CLIPBOARD
  const text = Buffer.from(`SRFIXTURE clipboard ${marker}`, "utf8");
  const set = Buffer.alloc(1 + 8 + 1 + 4);
  set.writeUInt8(9, 0);
  set.writeBigUInt64BE(1n, 1);
  set.writeUInt8(0, 9);
  set.writeUInt32BE(text.length, 10);
  control.socket.write(Buffer.concat([set, text]));
  await sleep(800);
  control.socket.write(Buffer.from([8, 0]));
  await sleep(800);
  control.socket.destroy();
  const scrcpyLog = await server;
  // The first byte is the dummy byte (send_dummy_byte=true) on the first socket.
  save(
    "scrcpy-control-device-messages.bin",
    Buffer.concat(received),
    `scrcpy 4.1 control socket, device → host, after the transport OKAYs (dummy byte first); clipboard text "SRFIXTURE clipboard ${marker}"`,
  );
  writeFileSync(
    path.join(dir, "scrcpy-server-log.txt"),
    redact(scrcpyLog.subarray(4).toString("utf8")),
  );
  manifest.files["scrcpy-server-log.txt"] = {
    description: "scrcpy-server stdout for the session above",
  };
}

writeFileSync(
  path.join(dir, "manifest.json"),
  `${JSON.stringify(manifest, null, 2)}\n`,
);
console.log(
  `RC_SR_FIXTURES_DONE ${version} ${Object.keys(manifest.files).length}`,
);
