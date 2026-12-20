import { readFileSync, statSync } from "node:fs";

const bundleUrl = new URL(
  "../apps/redroid-bridge/dist/main.js",
  import.meta.url,
);
const source = readFileSync(bundleUrl, "utf8");

if (statSync(bundleUrl).size < 100_000) {
  throw new Error("Bridge production bundle is unexpectedly small");
}

for (const runtimeImport of ['from "ws"', 'from "./phase4-gateway.js"']) {
  if (source.includes(runtimeImport)) {
    throw new Error(`Bridge production bundle leaked ${runtimeImport}`);
  }
}

process.stdout.write("Bridge production bundle is self-contained.\n");
