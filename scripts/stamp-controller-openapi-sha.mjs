/**
 * Stamp the current api/openapi.yaml digest into
 * packages/controller-client/src/index.ts.
 *
 * The client pins the contract it was generated against so a Controller and a
 * platform-api built from different revisions of the spec cannot silently
 * disagree. Editing the spec without restamping leaves the pin pointing at a
 * file that no longer exists in that form, which is worse than no pin at all.
 */

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const spec = join(root, "api/openapi.yaml");
const index = join(root, "packages/controller-client/src/index.ts");

const digest = createHash("sha256").update(readFileSync(spec)).digest("hex");
const source = readFileSync(index, "utf8");
const pattern = /(export const CONTROLLER_OPENAPI_SHA256 =\s*")[a-f0-9]{64}(" as const;)/;

if (!pattern.test(source)) {
  console.error(`CONTROLLER_OPENAPI_SHA256 not found in ${index}`);
  process.exit(1);
}

const updated = source.replace(pattern, `$1${digest}$2`);
if (updated === source) {
  console.log(`CONTROLLER_OPENAPI_SHA256 already ${digest}`);
} else {
  writeFileSync(index, updated);
  console.log(`CONTROLLER_OPENAPI_SHA256 -> ${digest}`);
}
