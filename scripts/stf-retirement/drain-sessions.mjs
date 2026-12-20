#!/usr/bin/env node
/**
 * SR-T28 · 06 §3.2 step 2: force-releases every active control session and
 * polls until there is none, before the lease moves between STF and the
 * platform. Runs as the parity token's user, who must be a group admin so
 * the list covers every user's sessions; the token is never printed.
 *
 *   node scripts/stf-retirement/drain-sessions.mjs [--timeout-seconds 60] [--dry-run]
 *
 * Prints one RC_SR_DRAIN line per session and RC_SR_DRAIN=ok|fail at the end.
 */

import { api, env, http, setSessionToken, sleep } from "./lib/client.mjs";

const argv = process.argv.slice(2);
const option = (name, fallback) => {
  const index = argv.indexOf(`--${name}`);
  return index >= 0 ? argv[index + 1] : fallback;
};
const timeoutMs = Number(option("timeout-seconds", "60")) * 1000;
const dryRun = argv.includes("--dry-run");
if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
  console.error("--timeout-seconds must be a positive number");
  process.exit(2);
}

const LIVE = ["requested", "acquiring", "active", "reconnecting", "releasing"];

const exchanged = await http("POST", "/api/v1/auth/api-token-session", {
  headers: { authorization: `Bearer ${env.RC_PARITY_TOKEN}` },
});
if (exchanged.status !== 200 && exchanged.status !== 201) {
  console.error(`api token exchange HTTP ${exchanged.status}`);
  console.log("RC_SR_DRAIN=fail");
  process.exit(1);
}
setSessionToken(JSON.parse(exchanged.body.toString()).data.sessionToken);

const live = async () =>
  (await api("GET", "/api/v1/control-sessions")).sessions.filter((session) =>
    LIVE.includes(session.status),
  );

const first = await live();
for (const session of first) {
  if (dryRun) {
    console.log(
      `RC_SR_DRAIN session=${session.id} instance=${session.instanceId} status=${session.status} (dry run)`,
    );
    continue;
  }
  const result = await api(
    "POST",
    `/api/v1/control-sessions/${session.id}/actions/force-release`,
    { confirm: session.id, reason: "SR-T28 lease switch maintenance" },
  ).then(
    () => "released",
    (error) => `failed: ${error.message}`,
  );
  console.log(
    `RC_SR_DRAIN session=${session.id} instance=${session.instanceId} ${result}`,
  );
}
if (dryRun) {
  console.log(`RC_SR_DRAIN=ok (dry run, ${first.length} live)`);
  process.exit(0);
}
const started = Date.now();
let remaining = await live();
while (remaining.length > 0 && Date.now() - started < timeoutMs) {
  await sleep(1_000);
  remaining = await live();
}
if (remaining.length > 0) {
  console.log(
    `RC_SR_DRAIN=fail still live: ${remaining.map((session) => session.id).join(" ")}`,
  );
  process.exit(1);
}
console.log(`RC_SR_DRAIN=ok released=${first.length}`);
