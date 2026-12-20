import { readFileSync } from "node:fs";
import { createPrivateKey, sign } from "node:crypto";
import { parseArgs } from "node:util";

import { canonicalJson } from "../../packages/shared/src/canonical-json.ts";
import { licensePayloadSchema } from "../../packages/shared/src/schemas/license.ts";

const { values } = parseArgs({
  options: {
    key: { type: "string" },
    payload: { type: "string" },
  },
});

if (!values.key || !values.payload) {
  process.stderr.write("usage: sign-license.mjs --key <private.pem> --payload <payload.json>\n");
  process.exit(1);
}

const payload = licensePayloadSchema.parse(
  JSON.parse(readFileSync(values.payload, "utf8")),
);
const privateKey = createPrivateKey(readFileSync(values.key));
const signature = sign(
  null,
  Buffer.from(canonicalJson(payload), "utf8"),
  privateKey,
).toString("base64");

process.stdout.write(`${JSON.stringify({ payload, signature })}\n`);
