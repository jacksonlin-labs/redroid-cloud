#!/usr/bin/env node
// Build the on-disk release manifest (03 §3.2). stdout is that JSON.
// `android` matches mobileReleaseSchema. The APK basename is generated from
// the version and build so any input file can be packed.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

function flag(name) {
  const index = process.argv.indexOf(name);
  const value = index === -1 ? undefined : process.argv[index + 1];
  if (!value || value.startsWith("--")) {
    process.stderr.write(`missing ${name}\n`);
    process.exit(1);
  }
  return value;
}

function optional(name) {
  const index = process.argv.indexOf(name);
  if (index === -1) return "";
  const value = process.argv[index + 1];
  if (!value || value.startsWith("--")) return "";
  return value;
}

const apkPath = flag("--apk");
const version = flag("--version");
const build = flag("--build");
const notes = optional("--notes");

if (!/^\d+\.\d+\.\d+$/.test(version)) {
  process.stderr.write("version must be major.minor.patch\n");
  process.exit(1);
}
if (!/^[1-9]\d*$/.test(build)) {
  process.stderr.write("build must be a positive integer\n");
  process.exit(1);
}
if (notes.length > 2000) {
  process.stderr.write("notes exceed 2000 characters\n");
  process.exit(1);
}

const bytes = readFileSync(apkPath);
const fileName = `redroid-cloud-${version}-${build}.apk`;
const manifest = {
  schema: 1,
  android: {
    version,
    buildNumber: Number(build),
    fileName,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    sizeBytes: bytes.length,
    notes,
    publishedAt: new Date().toISOString(),
  },
};

process.stdout.write(`${JSON.stringify(manifest)}\n`);
