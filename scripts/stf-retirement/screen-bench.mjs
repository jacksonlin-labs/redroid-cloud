#!/usr/bin/env node
/**
 * SR-T23 · Browser first frame (00 §6): opens the workspace in Google Chrome
 * (Playwright, headless) N times and reads `performance` for the
 * `redroid:first-frame` mark the console sets when its first frame is shown
 * (H.264: decoded and drawn; JPEG: first image loaded). The web session comes
 * from the API token in parity.env exchanged for a session cookie; no
 * password is typed.
 *
 *   node scripts/stf-retirement/screen-bench.mjs --instance <serial|id|name> \
 *     [--runs 20] [--out <dir>]
 *
 * Needs Google Chrome installed (Playwright's own Chromium has no H.264
 * decoder) and `pnpm install` for the repository's playwright package.
 * Writes screen-bench-<format>-<instance>-<time>.json.
 */

import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";
import path from "node:path";

import {
  api,
  baseUrl,
  env,
  http,
  repoRoot,
  setSessionToken,
  sleep,
  stamp,
} from "./lib/client.mjs";

const argv = process.argv.slice(2);
const option = (name, fallback) => {
  const index = argv.indexOf(`--${name}`);
  return index >= 0 ? argv[index + 1] : fallback;
};
const instanceArg = option("instance");
const runs = Number(option("runs", 20));
const outDir = option("out", process.cwd());
if (!instanceArg) {
  console.error(
    "usage: screen-bench.mjs --instance <serial|id|name> [--runs 20]",
  );
  process.exit(2);
}

const require = createRequire(path.join(repoRoot, "apps/web/package.json"));
const { chromium } = require("@playwright/test");

const percentile = (values, p) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length
    ? sorted[
        Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)
      ]
    : null;
};

const main = async () => {
  const exchanged = await http("POST", "/api/v1/auth/api-token-session", {
    headers: { authorization: `Bearer ${env.RC_PARITY_TOKEN}` },
  });
  if (exchanged.status !== 200 && exchanged.status !== 201)
    throw new Error(`api token exchange HTTP ${exchanged.status}`);
  const sessionToken = JSON.parse(exchanged.body.toString()).data.sessionToken;
  setSessionToken(sessionToken);
  const instance = (await api("GET", "/api/v1/pool/instances")).instances.find(
    (item) =>
      item.id === instanceArg ||
      item.displayName === instanceArg ||
      item.stf?.serial === instanceArg,
  );
  if (!instance) throw new Error(`instance ${instanceArg} not in the pool`);

  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const samples = [];
  const formats = new Set();
  const failures = [];
  try {
    for (let run = 0; run < runs; run += 1) {
      // Quick acquire/release cycles can hit the STF lease's own convergence
      // (owner_reconciled, then 409 for a few seconds); wait it out.
      let session = null;
      for (let attempt = 0; !session; attempt += 1) {
        try {
          session = await api("POST", "/api/v1/control-sessions", {
            instanceId: instance.id,
            mode: "control",
            requestedCapabilities: [],
          });
        } catch (error) {
          if (error.code !== "CONTROL_SESSION_ACTIVE" || attempt >= 10)
            throw error;
          await sleep(3_000);
        }
      }
      const context = await browser.newContext({
        // The LAN console's certificate is self-signed.
        ignoreHTTPSErrors: true,
        viewport: { width: 1440, height: 900 },
      });
      try {
        await context.addCookies([
          {
            name: "__Host-redroid_session",
            value: sessionToken,
            url: baseUrl.origin,
            secure: true,
            httpOnly: true,
            sameSite: "Strict",
          },
        ]);
        const page = await context.newPage();
        await page.goto(`${baseUrl.origin}/workspace/${session.id}`);
        const mark = await page
          .waitForFunction(
            () =>
              performance.getEntriesByName("redroid:first-frame")[0]
                ?.startTime ?? null,
            undefined,
            { timeout: 20_000 },
          )
          .then((handle) => handle.jsonValue());
        const format = await page.evaluate(() => {
          const canvas = document.querySelector("canvas");
          return canvas && !canvas.classList.contains("hidden")
            ? "video/h264"
            : "image/jpeg";
        });
        formats.add(format);
        samples.push(Math.round(mark));
      } catch (error) {
        failures.push(
          error instanceof Error ? error.message.slice(0, 120) : "?",
        );
      } finally {
        await context.close();
        await api("DELETE", `/api/v1/control-sessions/${session.id}`).catch(
          () => undefined,
        );
        // The heartbeat-less release needs a moment before the next acquire.
        await sleep(1_500);
      }
    }
  } finally {
    await browser.close();
  }
  const report = {
    instance: { id: instance.id, displayName: instance.displayName },
    formats: [...formats],
    runs,
    failures,
    firstFrameMs: {
      n: samples.length,
      p50: percentile(samples, 50),
      p95: percentile(samples, 95),
      min: samples.length ? Math.min(...samples) : null,
      max: samples.length ? Math.max(...samples) : null,
      samples,
    },
    note: "redroid:first-frame startTime: ms from navigation start to the first frame shown (page load, auth, ticket and WebSocket included)",
    finishedAt: stamp(),
  };
  const format = [...formats].join("+").replace(/\//g, "-") || "none";
  const file = path.join(
    outDir,
    `screen-bench-${format}-${instance.displayName.replace(/[^A-Za-z0-9._-]/g, "_")}-${report.finishedAt.replace(/[:.]/g, "")}.json`,
  );
  writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);
  console.log(
    JSON.stringify({
      ...report,
      firstFrameMs: { ...report.firstFrameMs, samples: undefined },
    }),
  );
  console.log(`RC_SR_SCREEN_BENCH ${file}`);
};

main().catch((error) => {
  console.error(`screen-bench aborted: ${error.message}`);
  process.exitCode = 2;
});
