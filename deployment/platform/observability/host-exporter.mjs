import { X509Certificate } from "node:crypto";
import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { readFile, statfs } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { validSoakSummary } from "./soak-observability.mjs";

const exec = promisify(execFile);
const host = process.env.RC_EXPORTER_HOST ?? "127.0.0.1";
const port = Number(process.env.RC_EXPORTER_PORT ?? "9200");
// The gateway's server name and certificate (INSTALL.md step 12 names both
// after the access address, /etc/redroid-cloud/tls/<host>.crt).
const gatewayHost = process.env.RC_GATEWAY_HOST ?? "localhost";
const certificate =
  process.env.RC_TLS_CERTIFICATE ??
  `/etc/redroid-cloud/tls/${gatewayHost}.crt`;
const synthetic =
  process.env.RC_SYNTHETIC_ALERT_FILE ??
  "/run/redroid-cloud-observability/synthetic-alert";
const evidence = process.env.RC_EVIDENCE_DIR;
const releaseId = process.env.RC_RELEASE_ID;
const artifactSha256 = process.env.RC_ARTIFACT_SHA256;
const opsBundleId = process.env.RC_OPS_BUNDLE_ID;
const opsArtifactSha256 = process.env.RC_OPS_ARTIFACT_SHA256;

/**
 * The ADB server units the `adb` component requires to be active: only the
 * 5038 server the bridge owns. STF and RethinkDB are no longer components
 * (SR-T34, stf-retirement 01 §5.14).
 */
export const ADB_UNITS = Object.freeze(["redroid-cloud-adb.service"]);

/**
 * One entry per `redroid_cloud_component_up` series, in output order. Each
 * check receives the probes, so a test can run it against fakes.
 */
export const componentChecks = (bridgeKey) => [
  [
    "gateway",
    (probe) =>
      probe.http("https://127.0.0.1/health/ready", {
        rejectUnauthorized: false,
        headers: { Host: gatewayHost },
      }),
  ],
  ["api", (probe) => probe.http("http://127.0.0.1:3000/health/ready")],
  [
    "bridge",
    (probe) =>
      probe.http("http://127.0.0.1:3100/health", {
        headers: { Authorization: `Bearer ${bridgeKey}` },
      }),
  ],
  ["controller", (probe) => probe.http("http://127.0.0.1:8088/health/ready")],
  [
    "adb",
    (probe) =>
      Promise.all(ADB_UNITS.map((unit) => probe.unit(unit))).then((values) =>
        values.every((value) => value === 1) ? 1 : 0,
      ),
  ],
];

export const collectComponents = async (bridgeKey, probe) => {
  const checks = componentChecks(bridgeKey);
  const values = await Promise.all(checks.map(([, check]) => check(probe)));
  return checks.map(([component], index) => [component, values[index]]);
};

const assertConfiguration = () => {
  if (host !== "127.0.0.1" || !Number.isInteger(port) || port !== 9200)
    throw new Error("Phase 6 host exporter must bind 127.0.0.1:9200");
  if (
    !/^\/var\/backups\/redroid-cloud-observability\/rc-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{8}\/evidence$/.test(
      evidence ?? "",
    ) ||
    !/^p6-cutover-[a-f0-9]{8}$/.test(releaseId ?? "") ||
    !/^[a-f0-9]{64}$/.test(artifactSha256 ?? "") ||
    !/^p6-ops-[a-f0-9]{8}$/.test(opsBundleId ?? "") ||
    !/^[a-f0-9]{64}$/.test(opsArtifactSha256 ?? "")
  )
    throw new Error("Phase 6 soak evidence identity is invalid");
};

const probeHttp = (url, options = {}) =>
  new Promise((resolve) => {
    const client = url.startsWith("https:") ? https : http;
    const request = client.request(url, options, (response) => {
      response.resume();
      resolve(response.statusCode && response.statusCode < 500 ? 1 : 0);
    });
    request.setTimeout(3_000, () => request.destroy());
    request.on("error", () => resolve(0));
    request.end();
  });

const serviceActive = async (unit) => {
  try {
    await exec("systemctl", ["is-active", "--quiet", unit]);
    return 1;
  } catch {
    return 0;
  }
};

const exists = async (path) => {
  try {
    await readFile(path);
    return 1;
  } catch {
    return 0;
  }
};

const soakSummaryPass = async (durationHours) => {
  try {
    const summary = JSON.parse(
      await readFile(`${evidence}/soak-${durationHours}h.jsonl.summary.json`),
    );
    return validSoakSummary(summary, {
      durationHours,
      releaseId,
      artifactSha256,
      opsBundleId,
      opsArtifactSha256,
    })
      ? 1
      : 0;
  } catch {
    return 0;
  }
};

const collect = async () => {
  const bridgeKey = process.env.REDROID_BRIDGE_SERVICE_KEY;
  if (!bridgeKey) throw new Error("REDROID_BRIDGE_SERVICE_KEY is required");
  const filesystem = await statfs("/");
  const cert = new X509Certificate(await readFile(certificate));
  const [components, soak24, soak72, soak24Summary, soak72Summary] =
    await Promise.all([
      collectComponents(bridgeKey, { http: probeHttp, unit: serviceActive }),
      serviceActive("redroid-cloud-observability-soak-24h.service"),
      serviceActive("redroid-cloud-observability-soak-72h.service"),
      soakSummaryPass(24),
      soakSummaryPass(72),
    ]);
  const syntheticActive = await exists(synthetic);
  const gateway = components.find(([component]) => component === "gateway");
  if (!gateway) throw new Error("gateway component check is missing");
  return [
    "# HELP probe_success Whether the HTTPS Gateway probe succeeded.",
    "# TYPE probe_success gauge",
    `probe_success{job="redroid-gateway"} ${gateway[1]}`,
    "# HELP probe_ssl_earliest_cert_expiry Gateway certificate expiry as a Unix timestamp.",
    "# TYPE probe_ssl_earliest_cert_expiry gauge",
    `probe_ssl_earliest_cert_expiry{job="redroid-gateway"} ${Date.parse(cert.validTo) / 1000}`,
    "# HELP node_filesystem_avail_bytes Host filesystem bytes available.",
    "# TYPE node_filesystem_avail_bytes gauge",
    `node_filesystem_avail_bytes{mountpoint="/"} ${Number(filesystem.bavail) * Number(filesystem.bsize)}`,
    "# HELP node_filesystem_size_bytes Host filesystem size in bytes.",
    "# TYPE node_filesystem_size_bytes gauge",
    `node_filesystem_size_bytes{mountpoint="/"} ${Number(filesystem.blocks) * Number(filesystem.bsize)}`,
    "# HELP node_filesystem_files_free Host filesystem free inodes.",
    "# TYPE node_filesystem_files_free gauge",
    `node_filesystem_files_free{mountpoint="/"} ${Number(filesystem.ffree)}`,
    "# HELP node_filesystem_files Host filesystem inode capacity.",
    "# TYPE node_filesystem_files gauge",
    `node_filesystem_files{mountpoint="/"} ${Number(filesystem.files)}`,
    "# HELP redroid_cloud_component_up Phase 6 component health.",
    "# TYPE redroid_cloud_component_up gauge",
    ...components.map(
      ([component, value]) =>
        `redroid_cloud_component_up{component="${component}"} ${value}`,
    ),
    "# HELP redroid_cloud_soak_unit_active Whether the long soak unit is active.",
    "# TYPE redroid_cloud_soak_unit_active gauge",
    `redroid_cloud_soak_unit_active{duration="24h"} ${soak24}`,
    `redroid_cloud_soak_unit_active{duration="72h"} ${soak72}`,
    "# HELP redroid_cloud_soak_summary_pass Whether the completed soak summary passes its duration and immutable identity contract.",
    "# TYPE redroid_cloud_soak_summary_pass gauge",
    `redroid_cloud_soak_summary_pass{duration="24h"} ${soak24Summary}`,
    `redroid_cloud_soak_summary_pass{duration="72h"} ${soak72Summary}`,
    "# HELP redroid_cloud_synthetic_alert Safe synthetic alert gate.",
    "# TYPE redroid_cloud_synthetic_alert gauge",
    `redroid_cloud_synthetic_alert ${syntheticActive}`,
    "",
  ].join("\n");
};

const serve = () => {
  assertConfiguration();
  const server = http.createServer(async (request, response) => {
    if (request.url === "/health") {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end('{"status":"ok"}\n');
      return;
    }
    if (request.url !== "/metrics") {
      response.writeHead(404).end();
      return;
    }
    try {
      response.writeHead(200, { "Content-Type": "text/plain; version=0.0.4" });
      response.end(await collect());
    } catch (error) {
      response.writeHead(503, { "Content-Type": "text/plain" });
      response.end(
        `collection failed: ${error instanceof Error ? error.name : "UnknownError"}\n`,
      );
    }
  });

  server.listen(port, host);

  const shutdown = () => server.close(() => process.exit(0));
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
};

// Importing the module (the unit test) must neither bind 9200 nor demand the
// soak identity; only `node host-exporter.mjs` serves.
if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
)
  serve();
