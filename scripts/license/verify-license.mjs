import { readFileSync } from "node:fs";
import { createPrivateKey, createPublicKey, verify } from "node:crypto";
import { parseArgs } from "node:util";

import { canonicalJson } from "../../packages/shared/src/canonical-json.ts";
import { licenseFileSchema } from "../../packages/shared/src/schemas/license.ts";

const { values } = parseArgs({
  options: {
    key: { type: "string" },
    file: { type: "string" },
  },
});

if (!values.key || !values.file) {
  process.stderr.write("usage: verify-license.mjs --key <pem> --file <license.json>\n");
  process.exit(1);
}

const parsed = licenseFileSchema.safeParse(
  JSON.parse(readFileSync(values.file, "utf8")),
);
if (!parsed.success) {
  process.stderr.write("license file does not match the schema\n");
  process.exit(1);
}

const pem = readFileSync(values.key);
const publicKey = publicKeyFrom(pem);
const signature = Buffer.from(parsed.data.signature, "base64");
const ok =
  signature.length === 64 &&
  verify(
    null,
    Buffer.from(canonicalJson(parsed.data.payload), "utf8"),
    publicKey,
    signature,
  );

if (!ok) {
  process.stderr.write("signature invalid\n");
  process.exit(1);
}

process.stdout.write("valid\n");

function publicKeyFrom(pem) {
  try {
    return createPublicKey(pem);
  } catch {
    return createPublicKey(createPrivateKey(pem));
  }
}
