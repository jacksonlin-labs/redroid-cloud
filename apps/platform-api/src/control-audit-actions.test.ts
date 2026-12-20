import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { controlAuditActionSchema } from "./app.js";

// The bridge reports every control action to the platform, which validates it
// against controlAuditActionSchema. An action missing from the enum makes the
// audit call 500 after the bridge has already done the work, so the caller is
// told the operation failed when it did not (stf.control.file-store did this).
// Collect what the bridge can send and require the enum to cover it.
const bridgeSource = fileURLToPath(
  new URL("../../redroid-bridge/src/", import.meta.url),
);

// Recursive: the remote-ADB relay reports from src/remote-adb/.
const sources = readdirSync(bridgeSource, { recursive: true })
  .map(String)
  .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
  .map((name) => readFileSync(`${bridgeSource}${name}`, "utf8"));

const literalActions = (): Set<string> =>
  new Set(
    sources.flatMap((source) =>
      [...source.matchAll(/"(stf\.control\.[a-z0-9-]+)"/g)].map(
        (match) => match[1]!,
      ),
    ),
  );

// phase4-gateway derives some actions from the message type:
//   message.type.startsWith("logcat.") ? `stf.control.${type.replace(".", "-")}`
// Read those prefixes from the source rather than listing them here, then
// expand them with every message type the gateway handles.
const derivedActions = (): Set<string> => {
  const gateway = readFileSync(`${bridgeSource}phase4-gateway.ts`, "utf8");
  const prefixes = [
    ...gateway.matchAll(
      /message\.type\.startsWith\(\s*"([a-z-]+)\.",?\s*\)\s*\?\s*`stf\.control\.\$\{message\.type\.replace\("\.", "-"\)\}`/g,
    ),
  ].map((match) => match[1]!);
  const types = new Set(
    [
      ...gateway.matchAll(/case "([a-z-]+\.[a-z-]+)"/g),
      ...gateway.matchAll(/message\.type === "([a-z-]+\.[a-z-]+)"/g),
    ].map((match) => match[1]!),
  );
  return new Set(
    [...types]
      .filter((type) => prefixes.includes(type.split(".")[0]!))
      .map((type) => `stf.control.${type.replace(".", "-")}`),
  );
};

describe("control audit actions", () => {
  it("finds the derived-action prefixes in the gateway", () => {
    // Guards the regex above: if the gateway is refactored so it no longer
    // matches, the derived set would silently become empty.
    expect(derivedActions().size).toBeGreaterThan(0);
  });

  it("accepts every action the bridge can report", () => {
    const accepted = new Set<string>(controlAuditActionSchema.options);
    const missing = [...literalActions(), ...derivedActions()]
      .filter((action) => !accepted.has(action))
      .sort();
    expect(missing).toEqual([]);
  });
});
