import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { mobileReleaseSchema } from "@redroid/shared";
import { describe, expect, it } from "vitest";

describe("mobile release manifest", () => {
  it("hashes an arbitrary file into a schema-valid android release", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "mobile-manifest-"));
    const apk = path.join(directory, "blob.bin");
    const bytes = Buffer.from("not-an-apk-but-any-file");
    writeFileSync(apk, bytes);
    const root = fileURLToPath(new URL("../../../../", import.meta.url));
    const stdout = execFileSync(
      process.execPath,
      [
        path.join(root, "scripts/release/mobile-manifest.mjs"),
        "--apk",
        apk,
        "--version",
        "2.0.0",
        "--build",
        "200",
        "--notes",
        "lan build",
      ],
      { cwd: root, encoding: "utf8" },
    );
    const manifest = JSON.parse(stdout) as {
      schema: number;
      android: unknown;
    };
    expect(manifest.schema).toBe(1);
    expect(mobileReleaseSchema.parse(manifest.android)).toMatchObject({
      version: "2.0.0",
      buildNumber: 200,
      fileName: "redroid-cloud-2.0.0-200.apk",
      sha256: createHash("sha256").update(bytes).digest("hex"),
      sizeBytes: bytes.length,
      notes: "lan build",
    });
  });
});
