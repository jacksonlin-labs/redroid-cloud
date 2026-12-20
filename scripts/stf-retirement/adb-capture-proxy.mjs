#!/usr/bin/env node
/**
 * SR-T24 · Records what a real `adb connect` client sends during the
 * handshake, for the remote-ADB fixtures (apps/redroid-bridge/fixtures/remote-adb).
 *
 * By default it stands in for the device: it answers the client's CNXN with
 * AUTH(TOKEN) carrying a fixed token, answers the first AUTH(SIGNATURE) with
 * the same token again, and closes after the client sends AUTH(RSAPUBLICKEY).
 * Because the token is fixed, the recorded signature can be verified offline.
 * With `--upstream host:port` it is a plain relay to a real adbd instead and
 * records the client's bytes only.
 *
 * Run the client against its own adb server with only the test key, so no
 * personal key is ever offered. adb ignores the comment in adbkey.pub and
 * sends `$LOGNAME@$HOSTNAME` instead, so both are set to neutral values:
 *
 *   node scripts/stf-retirement/adb-capture-proxy.mjs --out <dir> [--listen 5560]
 *   T=$(mktemp -d); mkdir $T/.android
 *   cp apps/redroid-bridge/fixtures/remote-adb/test-adbkey $T/.android/adbkey
 *   cp apps/redroid-bridge/fixtures/remote-adb/test-adbkey.pub $T/.android/adbkey.pub
 *   export HOME=$T ANDROID_USER_HOME=$T/.android LOGNAME=sr-t24-test-only HOSTNAME=fixture
 *   adb -P 5099 connect 127.0.0.1:5560
 *   adb -P 5099 kill-server
 *
 * Writes client.bin (every byte the client sent, in order), token.bin and
 * signature.bin (the first AUTH(SIGNATURE) payload). The fixture copy of
 * client.bin is connect-client.bin.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";

const argv = process.argv.slice(2);
const option = (name, fallback) => {
  const index = argv.indexOf(`--${name}`);
  return index >= 0 ? argv[index + 1] : fallback;
};
const outDir = option("out");
const listen = Number(option("listen", "5560"));
const upstream = option("upstream");
if (!outDir || !Number.isInteger(listen) || listen < 1 || listen > 65535) {
  console.error(
    "usage: adb-capture-proxy.mjs --out <dir> [--listen <port>] [--upstream host:port]",
  );
  process.exit(2);
}
if (upstream !== undefined && !/^[A-Za-z0-9.-]+:\d{1,5}$/.test(upstream)) {
  console.error("--upstream must be host:port");
  process.exit(2);
}

const A_CNXN = 0x4e584e43;
const A_AUTH = 0x48545541;
const AUTH_TOKEN = 1;
const AUTH_SIGNATURE = 2;
const AUTH_RSAPUBLICKEY = 3;
// Fixed so the fixture signature stays verifiable: bytes 0x00..0x13.
const TOKEN = Buffer.from(Array.from({ length: 20 }, (_, index) => index));

const packet = (command, arg0, arg1, data) => {
  const header = Buffer.alloc(24);
  let sum = 0;
  for (const byte of data) sum = (sum + byte) >>> 0;
  header.writeUInt32LE(command, 0);
  header.writeUInt32LE(arg0, 4);
  header.writeUInt32LE(arg1, 8);
  header.writeUInt32LE(data.length, 12);
  header.writeUInt32LE(sum, 16);
  header.writeUInt32LE((command ^ 0xffffffff) >>> 0, 20);
  return Buffer.concat([header, data]);
};

mkdirSync(outDir, { recursive: true });
const recorded = [];
let signature = null;
const finish = (reason) => {
  writeFileSync(path.join(outDir, "client.bin"), Buffer.concat(recorded));
  if (!upstream) writeFileSync(path.join(outDir, "token.bin"), TOKEN);
  if (signature) writeFileSync(path.join(outDir, "signature.bin"), signature);
  console.log(
    `RC_SR_ADB_CAPTURE ${reason}: client ${Buffer.concat(recorded).length} bytes, signature ${signature ? signature.length : 0} bytes`,
  );
  process.exit(0);
};

const server = net.createServer((client) => {
  server.close();
  if (upstream) {
    const [host, port] = upstream.split(":");
    const device = net.connect(Number(port), host);
    client.on("data", (chunk) => {
      recorded.push(Buffer.from(chunk));
      device.write(chunk);
    });
    device.on("data", (chunk) => client.write(chunk));
    const end = () => {
      client.destroy();
      device.destroy();
      finish("relay closed");
    };
    client.on("close", end);
    device.on("close", end);
    client.on("error", end);
    device.on("error", end);
    return;
  }
  let buffered = Buffer.alloc(0);
  client.on("data", (chunk) => {
    recorded.push(Buffer.from(chunk));
    buffered = Buffer.concat([buffered, chunk]);
    while (buffered.length >= 24) {
      const length = buffered.readUInt32LE(12);
      if (buffered.length < 24 + length) return;
      const command = buffered.readUInt32LE(0);
      const arg0 = buffered.readUInt32LE(4);
      const data = buffered.subarray(24, 24 + length);
      buffered = buffered.subarray(24 + length);
      if (command === A_CNXN) {
        client.write(packet(A_AUTH, AUTH_TOKEN, 0, TOKEN));
      } else if (command === A_AUTH && arg0 === AUTH_SIGNATURE) {
        signature ??= Buffer.from(data);
        client.write(packet(A_AUTH, AUTH_TOKEN, 0, TOKEN));
      } else if (command === A_AUTH && arg0 === AUTH_RSAPUBLICKEY) {
        client.destroy();
        finish("public key received");
        return;
      }
    }
  });
  client.on("error", () => finish("client error"));
  client.on("close", () => finish("client closed"));
});
server.listen(listen, "127.0.0.1", () =>
  console.log(`listening on 127.0.0.1:${listen}`),
);
