import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { ADB_UNITS, collectComponents } from "./host-exporter.mjs";

const deployment = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

// Plain async fakes that record their calls (no mocking library).
const recordingProbe = (inactiveUnits = new Set()) => {
  const calls = { http: [], unit: [] };
  return {
    calls,
    probe: {
      http: async (url, options) => {
        calls.http.push({ url, options });
        return 1;
      },
      unit: async (unit) => {
        calls.unit.push(unit);
        return inactiveUnits.has(unit) ? 0 : 1;
      },
    },
  };
};

test("components no longer include stf or rethinkdb (SR-T34)", async () => {
  const { probe, calls } = recordingProbe();
  const components = await collectComponents("bridge-key", probe);

  assert.deepEqual(components, [
    ["gateway", 1],
    ["api", 1],
    ["bridge", 1],
    ["controller", 1],
    ["adb", 1],
  ]);
  for (const [component] of components)
    assert.doesNotMatch(component, /stf|rethink/i);
  // Nothing probes the STF web (7100) or RethinkDB (28015) any more.
  for (const { url } of calls.http) assert.doesNotMatch(url, /:(7100|28015)\b/);
  assert.equal(
    calls.http.find(({ url }) => url.endsWith(":3100/health"))?.options.headers
      .Authorization,
    "Bearer bridge-key",
  );
});

test("adb checks only the 5038 server unit", async () => {
  assert.deepEqual(ADB_UNITS, ["redroid-cloud-adb.service"]);
  const { probe, calls } = recordingProbe();
  await collectComponents("bridge-key", probe);
  assert.deepEqual(calls.unit, ["redroid-cloud-adb.service"]);
});

test("adb is down when its unit is not active", async () => {
  const { probe } = recordingProbe(new Set(["redroid-cloud-adb.service"]));
  const components = new Map(await collectComponents("bridge-key", probe));
  assert.equal(components.get("adb"), 0);
  assert.equal(components.get("controller"), 1);
});

test("every adb unit ships in deployment/", async () => {
  const shipped = new Set(
    (await readdir(deployment, { recursive: true })).map(
      (path) => path.split("/").at(-1) ?? path,
    ),
  );
  for (const unit of ADB_UNITS)
    assert.ok(shipped.has(unit), `${unit} is not a unit file in deployment/`);
});
