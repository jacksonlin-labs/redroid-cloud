#!/usr/bin/env node
/**
 * SR-T28 acceptance: two users want the same device. The first acquires; the
 * second must get CONTROL_SESSION_ACTIVE; after the first releases, the
 * second gets it. Tokens come from parity.env by name and are never printed.
 *
 *   node scripts/stf-retirement/contend.mjs <instance name> [FIRST_VAR] [SECOND_VAR]
 *   (defaults RC_PARITY_TOKEN and RC_PARITY_TOKEN_2)
 */

import { env, http } from "./lib/client.mjs";

const [name, firstVar = "RC_PARITY_TOKEN", secondVar = "RC_PARITY_TOKEN_2"] =
  process.argv.slice(2);
if (!name) {
  console.error("usage: contend.mjs <instance name> [FIRST_VAR] [SECOND_VAR]");
  process.exit(2);
}
for (const variable of [firstVar, secondVar])
  if (!/^RC_[A-Z0-9_]+$/.test(variable) || !env[variable]) {
    console.error(`${variable} is not set in parity.env`);
    process.exit(2);
  }

/** A session for one API token; requests carry it as lib/client.mjs does. */
const sessionFor = async (variable) => {
  const exchanged = await http("POST", "/api/v1/auth/api-token-session", {
    headers: { authorization: `Bearer ${env[variable]}` },
  });
  const token = JSON.parse(exchanged.body.toString()).data.sessionToken;
  return async (method, path, body) => {
    const response = await http(method, path, {
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "idempotency-key": crypto.randomUUID(),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = response.body.toString();
    return { status: response.status, json: text ? JSON.parse(text) : null };
  };
};

const first = await sessionFor(firstVar);
const second = await sessionFor(secondVar);
const pool = await first("GET", "/api/v1/pool/instances");
const instance = pool.json.data.instances.find(
  (item) => item.displayName === name,
);
if (!instance) throw new Error(`instance ${name} not in the pool`);
const acquire = (as) =>
  as("POST", "/api/v1/control-sessions", {
    instanceId: instance.id,
    mode: "control",
    requestedCapabilities: [],
  });

const held = await acquire(first);
console.log(`first acquire: HTTP ${held.status}`);
const refused = await acquire(second);
console.log(
  `second acquire while held: HTTP ${refused.status} ${refused.json?.error?.code ?? ""}`,
);
const seen = await second("GET", "/api/v1/pool/instances");
const row = seen.json.data.instances.find((item) => item.id === instance.id);
console.log(
  `second user's pool row: using=${row?.device?.using} owner=${JSON.stringify(row?.device?.ownerLabel)} controllable=${row?.access?.controllable}`,
);
await first("DELETE", `/api/v1/control-sessions/${held.json.data.id}`);
const after = await acquire(second);
console.log(`second acquire after release: HTTP ${after.status}`);
if (after.json?.data?.id)
  await second("DELETE", `/api/v1/control-sessions/${after.json.data.id}`);
const pass =
  held.status === 201 &&
  refused.status === 409 &&
  refused.json?.error?.code === "CONTROL_SESSION_ACTIVE" &&
  after.status === 201;
console.log(`RC_SR_CONTEND=${pass ? "ok" : "fail"}`);
process.exitCode = pass ? 0 : 1;
