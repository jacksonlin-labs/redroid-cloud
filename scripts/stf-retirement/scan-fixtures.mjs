#!/usr/bin/env node
/**
 * SR-T4 · Refuses fixtures that carry personal or secret data: e-mail
 * addresses, non-loopback IPv4 addresses, Google account ids, and token-shaped
 * strings (JWTs, long base64 / hex runs, `ya29.` OAuth tokens). Binary files are
 * scanned as latin1 text, which is how such strings sit inside logcat records.
 *
 *   node scripts/stf-retirement/scan-fixtures.mjs [dir …]
 *
 * Default directory: apps/redroid-bridge/fixtures. Exits 1 on any hit and prints
 * file, offset and the rule — never the matched text itself.
 *
 * The one exemption is the test-only remote-ADB key pair (SR-T24,
 * fixtures/remote-adb/README.md): base64 runs that appear verbatim in it are
 * key material by design, wherever they recur (the recorded handshake carries
 * the public key). Every other rule still applies to those files.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const roots = process.argv.slice(2).length
  ? process.argv.slice(2)
  : [path.join(repoRoot, "apps/redroid-bridge/fixtures")];

/** Addresses that are documentation, loopback or deliberate placeholders. */
const allowedIp = (ip) => {
  const [a, b, c] = ip.split(".").map(Number);
  return (
    a === 127 ||
    a === 0 ||
    (a === 192 && b === 0 && c === 2) || // TEST-NET-1
    (a === 198 && b === 51 && c === 100) || // TEST-NET-2
    (a === 203 && b === 0 && c === 113) || // TEST-NET-3
    ip === "255.255.255.255"
  );
};
const validIp = (ip) => ip.split(".").every((part) => Number(part) <= 255);

const LONG_BASE64 =
  /(?<![A-Za-z0-9+/])[A-Za-z0-9+/]{48,}={0,2}(?![A-Za-z0-9+/=])/g;
const testKeyRuns = new Set(
  ["test-adbkey", "test-adbkey.pub"]
    .map((name) =>
      path.join(repoRoot, "apps/redroid-bridge/fixtures/remote-adb", name),
    )
    .filter((file) => existsSync(file))
    .flatMap((file) =>
      Array.from(
        readFileSync(file, "latin1").matchAll(LONG_BASE64),
        (match) => match[0],
      ),
    ),
);

const RULES = [
  {
    name: "email",
    pattern: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
    allow: (match) =>
      /@(?:example\.(?:com|org|net)|redroid\.invalid)$/i.test(match),
  },
  {
    name: "ipv4",
    pattern: /(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/g,
    allow: (match) => !validIp(match) || allowedIp(match),
  },
  { name: "google-account-id", pattern: /(?<!\d)1\d{20}(?!\d)/g },
  {
    name: "jwt",
    pattern: /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  },
  { name: "oauth-token", pattern: /ya29\.[A-Za-z0-9_-]{20,}/g },
  {
    name: "long-hex",
    pattern: /(?<![A-Fa-f0-9])[A-Fa-f0-9]{40,}(?![A-Fa-f0-9])/g,
  },
  {
    name: "long-base64",
    pattern: LONG_BASE64,
    allow: (match) => testKeyRuns.has(match),
  },
];

const files = [];
const walk = (target) => {
  const stat = statSync(target);
  if (stat.isDirectory())
    for (const name of readdirSync(target).sort())
      walk(path.join(target, name));
  else if (stat.isFile()) files.push(target);
};
for (const root of roots) walk(root);

let hits = 0;
for (const file of files) {
  const text = readFileSync(file).toString("latin1");
  for (const rule of RULES) {
    for (const match of text.matchAll(rule.pattern)) {
      if (rule.allow?.(match[0])) continue;
      hits += 1;
      console.log(
        `RC_SR_SCAN_HIT ${path.relative(repoRoot, file)} offset=${match.index} rule=${rule.name} length=${match[0].length}`,
      );
    }
  }
}
console.log(`RC_SR_SCAN files=${files.length} hits=${hits}`);
process.exitCode = hits === 0 ? 0 : 1;
