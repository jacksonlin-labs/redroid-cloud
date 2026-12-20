import { existsSync, readdirSync, readFileSync } from "node:fs";

const deployment = new URL("../deployment/platform/", import.meta.url);
const read = (name) => readFileSync(new URL(name, deployment), "utf8");
const requireText = (content, expected, source) => {
  if (!content.includes(expected))
    throw new Error(`${source} must contain ${JSON.stringify(expected)}`);
};
const forbidText = (content, forbidden, source) => {
  if (content.includes(forbidden))
    throw new Error(`${source} must not contain ${JSON.stringify(forbidden)}`);
};
const requireLocationSecurityHeaders = (content, location, source) => {
  const start = content.indexOf(location);
  if (start === -1) throw new Error(`${source} must contain ${location}`);
  const next = content.indexOf("\n    location ", start + location.length);
  const block = content.slice(start, next === -1 ? undefined : next);
  for (const header of [
    "Strict-Transport-Security",
    "Content-Security-Policy",
    "X-Content-Type-Options",
    "Referrer-Policy",
    "Permissions-Policy",
  ])
    requireText(block, header, `${source} ${location}`);
};

const environment = read("api.env.example");
for (const setting of [
  "DATABASE_URL=postgresql://",
  "REDROID_CLOUD_ALLOWED_ORIGINS=https://platform.example.invalid",
  "REDROID_CLOUD_ALLOWED_HOSTS=platform.example.invalid",
  "HOST=127.0.0.1",
  "REDROID_CLOUD_IN_PROCESS_CLEANUP_ENABLED=false",
  "REDROID_CLOUD_PHASE3_ENABLED=false",
])
  requireText(environment, setting, "api.env.example");
forbidText(environment, "REDROID_CONTROLLER_", "api.env.example");
// 03 §10: the bridge keys lost their STF infix and the STF-only keys are gone.
forbidText(environment, "REDROID_CLOUD_STF_", "api.env.example");
requireText(environment, "REDROID_CLOUD_BRIDGE_URL", "api.env.example");
requireText(environment, "REDROID_CLOUD_PUBLIC_BASE_URL", "api.env.example");

const apiUnit = read("redroid-cloud-api.service");
for (const setting of [
  "User=redroid-cloud-api",
  "Group=redroid-cloud-api",
  "EnvironmentFile=/etc/redroid-cloud/api.env",
  "Environment=REDROID_CLOUD_IN_PROCESS_CLEANUP_ENABLED=false",
  "ExecStart=/opt/redroid-cloud/runtime/node/bin/node",
  "UMask=0077",
  "NoNewPrivileges=true",
  "CapabilityBoundingSet=",
  "ProtectSystem=strict",
  "ProtectProc=invisible",
  "ReadWritePaths=/var/lib/redroid-cloud/automation-artifacts",
  "IPAddressDeny=any",
  "IPAddressAllow=localhost",
])
  requireText(apiUnit, setting, "redroid-cloud-api.service");
forbidText(apiUnit, "User=root", "redroid-cloud-api.service");

const bridgeEnvironment = read("bridge.env.example");
for (const setting of [
  "REDROID_BRIDGE_PHASE4_ENABLED=false",
  "REDROID_BRIDGE_TRANSFER_DIR=/var/lib/redroid-cloud/bridge/transfers",
  "REDROID_BRIDGE_APK_MAX_BYTES=2147483648",
  "REDROID_BRIDGE_FILE_MAX_BYTES=536870912",
  "REDROID_BRIDGE_WS_MAX_MESSAGE_BYTES=65536",
  "REDROID_BRIDGE_WS_MAX_BUFFERED_BYTES=2097152",
  "REDROID_BRIDGE_WS_COMMAND_RATE_PER_SECOND=120",
  "REDROID_BRIDGE_ADB_HOST=127.0.0.1",
  "REDROID_BRIDGE_ADB_PORT=5038",
  "REDROID_BRIDGE_PLATFORM_URL=http://127.0.0.1:3000",
  "REDROID_BRIDGE_ALLOWED_ORIGINS=https://platform.example.invalid",
  "REDROID_BRIDGE_ALLOWED_HOSTS=platform.example.invalid",
  // 03 §1.1 (ADR-021).
  "REDROID_BRIDGE_SCREEN_MAX_SIZE=1280",
  "REDROID_BRIDGE_SCREEN_BIT_RATE=4000000",
  "REDROID_BRIDGE_SCREEN_MAX_FPS=30",
  "# REDROID_BRIDGE_SCREEN_ENCODER=",
  "# REDROID_BRIDGE_REMOTE_ADB_PUBLIC_HOST=platform.example.invalid",
  "REDROID_BRIDGE_REMOTE_ADB_MAX_CONNECTIONS=4",
])
  requireText(bridgeEnvironment, setting, "bridge.env.example");
forbidText(
  bridgeEnvironment,
  "\nREDROID_BRIDGE_REMOTE_ADB_PUBLIC_HOST=",
  "bridge.env.example",
);
// Every key the example offers, set or commented out, is one the bridge reads
// and carries the REDROID_BRIDGE_ prefix (03 §10; HOST and PORT are the
// listener's own). Keys only the STF backend read (SR-T37) and keys under the
// pre-1.3.0 prefix therefore cannot reappear here.
const bridgeSourceDirectory = new URL(
  "../apps/redroid-bridge/src/",
  import.meta.url,
);
const bridgeReads = new Set(
  readdirSync(bridgeSourceDirectory, { recursive: true })
    .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
    .flatMap(
      (name) =>
        readFileSync(new URL(name, bridgeSourceDirectory), "utf8").match(
          /\bREDROID_BRIDGE_[A-Z0-9_]*[A-Z0-9]\b/g,
        ) ?? [],
    ),
);
for (const line of bridgeEnvironment.split("\n")) {
  const key = line.match(/^(?:# )?([A-Z][A-Z0-9_]*)=/)?.[1];
  if (!key || key === "HOST" || key === "PORT") continue;
  if (!key.startsWith("REDROID_BRIDGE_") || !bridgeReads.has(key))
    throw new Error(
      `bridge.env.example lists ${key}, which the bridge does not read`,
    );
}
// The example, the release check and the bridge agree on the relay defaults,
// so the check reads the range the way the bridge does.
const runtimeLimits = readFileSync(
  new URL("../apps/redroid-bridge/src/runtime-limits.ts", import.meta.url),
  "utf8",
);
const bridgeDefault = (key) => {
  const match = runtimeLimits.match(
    new RegExp(`${key}\\?\\.trim\\(\\)\\s*\\|\\|\\s*"([^"]+)"`),
  );
  if (!match) throw new Error(`runtime-limits.ts has no default for ${key}`);
  return match[1];
};
const remoteAdbPortsDefault = bridgeDefault("REDROID_BRIDGE_REMOTE_ADB_PORTS");
const remoteAdbBindDefault = bridgeDefault("REDROID_BRIDGE_REMOTE_ADB_BIND");
requireText(
  bridgeEnvironment,
  `\nREDROID_BRIDGE_REMOTE_ADB_PORTS=${remoteAdbPortsDefault}\n`,
  "bridge.env.example",
);
requireText(
  bridgeEnvironment,
  `\nREDROID_BRIDGE_REMOTE_ADB_BIND=${remoteAdbBindDefault}\n`,
  "bridge.env.example",
);
// The PTY shell must never ship pointed away from the loopback.
forbidText(
  bridgeEnvironment,
  "REDROID_BRIDGE_ADB_HOST=0.0.0.0",
  "bridge.env.example",
);
const bridgeUnit = read("redroid-cloud-bridge.service");
for (const setting of [
  "User=redroid-cloud-bridge",
  "EnvironmentFile=/etc/redroid-cloud/bridge.env",
  "runtime/node/bin/node",
  "ReadWritePaths=/var/lib/redroid-cloud/bridge/transfers\n",
  "IPAddressAllow=localhost",
  // The remote-ADB relay accepts LAN clients (SR-T25-fix-1); which ones is the
  // host's, in the drop-in host-dropins.sh writes.
  "scripts/install/host-dropins.sh",
])
  requireText(bridgeUnit, setting, "redroid-cloud-bridge.service");
forbidText(bridgeUnit, "User=root", "redroid-cloud-bridge.service");
// SR-T41: purge-stf.sh deletes the STF shadow-identity secrets directory.
forbidText(
  bridgeUnit.replace(/^#.*$/gm, ""),
  "bridge/secrets",
  "redroid-cloud-bridge.service",
);
// 03 §10: the unit keeps its name and runs the renamed app (SR-T38).
requireText(
  bridgeUnit,
  "ExecStart=/opt/redroid-cloud/runtime/node/bin/node /opt/redroid-cloud/current/apps/redroid-bridge/dist/main.js\n",
  "redroid-cloud-bridge.service",
);
requireText(
  bridgeUnit,
  "Description=Redroid Cloud Bridge\n",
  "redroid-cloud-bridge.service",
);

// 03 §10, 01 §5.14: the 5038 adb server unit, without the five `adb connect`
// lines the old unit's drop-in had to clear.
const adbUnit = read("redroid-cloud-adb.service");
for (const setting of [
  // A host running it as another account pins that in a drop-in.
  "User=redroid-cloud-adb\n",
  "Group=redroid-cloud-adb\n",
  "Environment=HOME=/var/lib/redroid-cloud/adb\n",
  "ExecStart=/usr/bin/adb -L tcp:5038 server nodaemon\n",
  "ExecStop=-/usr/bin/adb -P 5038 kill-server\n",
  "Restart=always\n",
  "WantedBy=multi-user.target\n",
])
  requireText(adbUnit, setting, "redroid-cloud-adb.service");
for (const forbidden of ["ExecStartPost", "docker restart", "STF"])
  forbidText(
    adbUnit.replace(/^#.*$/gm, ""),
    forbidden,
    "redroid-cloud-adb.service",
  );

const cleanupUnit = read("redroid-cloud-cleanup.service");
requireText(
  cleanupUnit,
  "dist/db/cleanup-sessions.js",
  "redroid-cloud-cleanup.service",
);
requireText(cleanupUnit, "Type=oneshot", "redroid-cloud-cleanup.service");
for (const setting of [
  "UMask=0077",
  "CapabilityBoundingSet=",
  "ProtectProc=invisible",
  "IPAddressDeny=any",
  "IPAddressAllow=localhost",
  // It purges expired automation artifacts and contents too (T14-fix-1).
  "ReadWritePaths=/var/lib/redroid-cloud/automation-artifacts",
])
  requireText(cleanupUnit, setting, "redroid-cloud-cleanup.service");
const cleanupTimer = read("redroid-cloud-cleanup.timer");
requireText(cleanupTimer, "OnCalendar=hourly", "redroid-cloud-cleanup.timer");
requireText(
  cleanupTimer,
  "Unit=redroid-cloud-cleanup.service",
  "redroid-cloud-cleanup.timer",
);

const gateway = read("redroid-cloud.nginx.conf");
for (const setting of [
  "server_name platform.example.invalid;",
  "proxy_pass http://127.0.0.1:3000;",
  "proxy_set_header X-Real-IP $remote_addr;",
  "proxy_set_header X-Forwarded-For $remote_addr;",
  "location = /health/live",
  "location = /health/ready",
  "location = /metrics",
  "location /ws/v1/control/",
  "location /bridge/v1/control/",
  "client_max_body_size 2g;",
  "proxy_request_buffering off;",
  "Content-Security-Policy",
  "limit_conn_zone $binary_remote_addr zone=redroid_cloud_client:10m;",
  "limit_req_zone $binary_remote_addr zone=redroid_cloud_api:10m rate=30r/s;",
  "limit_req zone=redroid_cloud_ws burst=20 nodelay;",
  "client_max_body_size 64k;",
  "ssl_session_tickets off;",
  "deny all;",
])
  requireText(gateway, setting, "redroid-cloud.nginx.conf");
forbidText(
  gateway,
  "proxy_set_header X-Real-IP $http_",
  "redroid-cloud.nginx.conf",
);
for (const location of [
  "location /bridge/v1/control/",
  "location /api/",
  "location /assets/",
  "location / {",
])
  requireLocationSecurityHeaders(gateway, location, "redroid-cloud.nginx.conf");

// A deployment may keep its own site file next to the template,
// redroid-cloud.<host>.nginx.conf (the maintainer's LAN does; the public tree
// has none). Every such file must keep the template's hardening.
const siteGateways = readdirSync(deployment)
  .filter(
    (name) =>
      /^redroid-cloud\..+\.nginx\.conf$/.test(name) &&
      name !== "redroid-cloud.nginx.conf",
  )
  .map((name) => [
    read(name),
    name,
    name.slice("redroid-cloud.".length, -".nginx.conf".length),
  ]);
for (const [targetGateway, siteName, siteHost] of siteGateways) {
  for (const setting of [
    `server_name ${siteHost};`,
    `ssl_certificate /etc/redroid-cloud/tls/${siteHost}.crt;`,
    "ssl_protocols TLSv1.2 TLSv1.3;",
    "proxy_pass http://127.0.0.1:3000;",
    "proxy_set_header X-Forwarded-For $remote_addr;",
    "location /ws/v1/control/",
    "location /bridge/v1/control/",
    "client_max_body_size 2g;",
    "proxy_request_buffering off;",
    "Content-Security-Policy",
    "limit_conn_zone $binary_remote_addr zone=redroid_cloud_client:10m;",
    "limit_req_zone $binary_remote_addr zone=redroid_cloud_api:10m rate=30r/s;",
    "limit_req zone=redroid_cloud_ws burst=20 nodelay;",
    "client_max_body_size 64k;",
    "ssl_session_tickets off;",
  ])
    requireText(targetGateway, setting, siteName);
  forbidText(targetGateway, "proxy_set_header X-Real-IP $http_", siteName);
  for (const location of [
    "location /bridge/v1/control/",
    "location /api/",
    "location /assets/",
    "location / {",
  ])
    requireLocationSecurityHeaders(targetGateway, location, siteName);
}

for (const [content, source] of [
  [gateway, "redroid-cloud.nginx.conf"],
  ...siteGateways.map(([content, name]) => [content, name]),
]) {
  requireText(content, "location = /mcp {", source);
  requireText(content, "location /bridge/v1/service/content/ {", source);
  requireText(content, "limit_except GET { deny all; }", source);
  requireText(
    content,
    "location /bridge/v1/service/ {\n        return 403;",
    source,
  );
  requireLocationSecurityHeaders(content, "location = /mcp {", source);
  requireLocationSecurityHeaders(
    content,
    "location /bridge/v1/service/content/ {",
    source,
  );
  // Batch-install uploads: /api/ caps bodies at 1m, APKs go up to 2 GiB.
  const contents = "location = /api/v1/automation/contents {";
  requireText(content, contents, source);
  const contentsBlock = content.slice(
    content.indexOf(contents),
    content.indexOf("\n    }\n", content.indexOf(contents)),
  );
  for (const setting of [
    "client_max_body_size 2g;",
    "proxy_request_buffering off;",
    "proxy_pass http://127.0.0.1:3000;",
  ])
    requireText(contentsBlock, setting, `${source} ${contents}`);
  requireLocationSecurityHeaders(content, contents, source);
}

const manifest = JSON.parse(read("release-manifest.example.json"));
if (manifest.status !== "UNAPPROVED_DRY_RUN")
  throw new Error("release manifest example must remain unapproved");
if (Object.values(manifest.approvals).some(Boolean))
  throw new Error("release manifest example approvals must all be false");

const credentialScript = read("configure-postgres-credential.sh");
for (const setting of [
  "openssl rand -hex 32",
  'ALTER ROLE "redroid-cloud-api" PASSWORD',
  "grep -v '^DATABASE_URL='",
  "chmod 0640",
])
  requireText(credentialScript, setting, "configure-postgres-credential.sh");
forbidText(
  credentialScript,
  "echo $password",
  "configure-postgres-credential.sh",
);

const seedScript = read("seed-bootstrap-admin.sh");
for (const setting of [
  "openssl rand -hex 4",
  "refusing bootstrap seed",
  "one development administrator",
  "username = 'admin'",
  "revoke_reason = COALESCE",
  "REDROID_CLOUD_ADMIN_PASSWORD",
  "mktemp /root/redroid-cloud-initial-admin.txt.",
  "chmod 0600",
  "password_change_required=false",
])
  requireText(seedScript, setting, "seed-bootstrap-admin.sh");
forbidText(seedScript, "echo $password", "seed-bootstrap-admin.sh");

const automationWorkerUnit = read("redroid-cloud-automation-worker.service");
requireText(
  automationWorkerUnit,
  "dist/automation/worker.js",
  "redroid-cloud-automation-worker.service",
);
requireText(
  automationWorkerUnit,
  "Type=simple",
  "redroid-cloud-automation-worker.service",
);
for (const setting of [
  "User=redroid-cloud-api",
  "EnvironmentFile=/etc/redroid-cloud/api.env",
  "UMask=0077",
  "CapabilityBoundingSet=",
  "ProtectProc=invisible",
  "StateDirectory=redroid-cloud/automation-artifacts",
  "ReadWritePaths=/var/lib/redroid-cloud/automation-artifacts",
])
  requireText(
    automationWorkerUnit,
    setting,
    "redroid-cloud-automation-worker.service",
  );
forbidText(
  automationWorkerUnit,
  "IPAddressDeny=any",
  "redroid-cloud-automation-worker.service",
);
forbidText(
  automationWorkerUnit,
  "User=root",
  "redroid-cloud-automation-worker.service",
);
const releaseScripts = new URL("../scripts/release/", import.meta.url);
const installScripts = new URL("../scripts/install/", import.meta.url);
for (const script of ["deploy.sh", "switch.sh"]) {
  requireText(
    readFileSync(new URL(script, releaseScripts), "utf8"),
    "redroid-cloud-automation-worker",
    script,
  );
}
for (const setting of [
  "REDROID_CLOUD_AUTOMATION_MAX_JOBS=8",
  "REDROID_CLOUD_AUTOMATION_MAX_DEVICES_PER_HOST=2",
  "REDROID_CLOUD_AUTOMATION_TICK_MS=500",
])
  requireText(environment, setting, "api.env.example");
requireText(environment, "REDROID_VISION_WORKER_URL", "api.env.example");
requireText(environment, "REDROID_VISION_OCR_ENABLED", "api.env.example");
forbidText(environment, "REDROID_VISION_OCR_ENABLED=true", "api.env.example");

const visionWorkerUnit = read("redroid-cloud-vision-worker.service");
requireText(
  visionWorkerUnit,
  "ExecStart=/usr/bin/docker run",
  "redroid-cloud-vision-worker.service",
);
requireText(
  visionWorkerUnit,
  "--name redroid-cloud-vision-worker",
  "redroid-cloud-vision-worker.service",
);
requireText(
  visionWorkerUnit,
  "-v redroid-cloud-vision-content:/var/lib/redroid-cloud/vision",
  "redroid-cloud-vision-worker.service",
);
requireText(
  visionWorkerUnit,
  "VISION_WORKER_HOST=127.0.0.1",
  "redroid-cloud-vision-worker.service",
);
requireText(
  visionWorkerUnit,
  "Requires=docker.service",
  "redroid-cloud-vision-worker.service",
);
forbidText(
  visionWorkerUnit,
  "User=root",
  "redroid-cloud-vision-worker.service",
);
forbidText(
  visionWorkerUnit,
  "BindPaths=",
  "redroid-cloud-vision-worker.service",
);
forbidText(visionWorkerUnit, "-v /", "redroid-cloud-vision-worker.service");
// The unit forwards only named variables into the container; without this
// the OCR backend URL in vision-worker.env never reaches the worker.
requireText(
  visionWorkerUnit,
  "-e OCR_BACKEND_URL",
  "redroid-cloud-vision-worker.service",
);

const ocrBackendUnit = read("redroid-cloud-ocr-backend.service");
for (const setting of [
  "ExecStart=/usr/bin/docker run",
  "--name redroid-cloud-ocr-backend",
  "OCR_BACKEND_HOST=127.0.0.1",
  "Requires=docker.service",
  "EnvironmentFile=/etc/redroid-cloud/ocr-backend.env",
])
  requireText(ocrBackendUnit, setting, "redroid-cloud-ocr-backend.service");
for (const setting of ["User=root", "BindPaths=", "-v /"])
  forbidText(ocrBackendUnit, setting, "redroid-cloud-ocr-backend.service");
forbidText(
  visionWorkerUnit,
  "OCR_BACKEND_URL=",
  "redroid-cloud-vision-worker.service",
);

const visionWorkerEnv = read("vision-worker.env.example");
requireText(
  visionWorkerEnv,
  "VISION_WORKER_IMAGE=redroid/vision-worker:local",
  "vision-worker.env.example",
);
forbidText(
  visionWorkerEnv,
  "OCR_BACKEND_URL=http",
  "vision-worker.env.example",
);

const visionCompose = read("vision-worker.compose.yaml");
requireText(
  visionCompose,
  "context: ../../apps/vision-worker",
  "vision-worker.compose.yaml",
);
requireText(
  visionCompose,
  "name: redroid-cloud-vision-content",
  "vision-worker.compose.yaml",
);
requireText(visionCompose, "healthcheck:", "vision-worker.compose.yaml");
requireText(visionCompose, "/health", "vision-worker.compose.yaml");
forbidText(visionCompose, "bind:", "vision-worker.compose.yaml");
forbidText(visionCompose, "/Volumes/", "vision-worker.compose.yaml");
forbidText(visionCompose, "/Users/", "vision-worker.compose.yaml");
forbidText(visionCompose, "OCR_BACKEND_URL", "vision-worker.compose.yaml");

const repoRoot = new URL("../", import.meta.url);
const workspaceRuntimePackages = (packageJsonUrl, seen = new Set()) => {
  const manifest = JSON.parse(readFileSync(packageJsonUrl, "utf8"));
  for (const [name, spec] of Object.entries(manifest.dependencies ?? {})) {
    if (!name.startsWith("@redroid/") || !String(spec).startsWith("workspace:"))
      continue;
    const short = name.slice("@redroid/".length);
    if (seen.has(short)) continue;
    seen.add(short);
    workspaceRuntimePackages(
      new URL(`packages/${short}/package.json`, repoRoot),
      seen,
    );
  }
  return seen;
};
const deploySource = readFileSync(new URL("deploy.sh", releaseScripts), "utf8");
// The install must pull in the workspace packages platform-api depends on
// ("..."), or mcp-tools and ui-automation resolve to packages/ with no
// node_modules of their own. It runs on every deploy because packages/*/
// node_modules is never copied forward.
const installAt = deploySource.indexOf(
  "pnpm install --prod --frozen-lockfile \\\n    --filter '@redroid/platform-api...'",
);
if (installAt === -1)
  throw new Error(
    "deploy.sh must run pnpm install --filter '@redroid/platform-api...' on every deploy",
  );
if (
  /if ! [^\n]*verify-runtime-deps\.mjs[^\n]*\n?[^\n]*--third-party-only/.test(
    deploySource,
  )
)
  throw new Error("deploy.sh must not make the install conditional");
forbidText(
  deploySource,
  'rsync -a --delete "${release}/packages/',
  "deploy.sh",
);
for (const short of workspaceRuntimePackages(
  new URL("apps/platform-api/package.json", repoRoot),
))
  if (!existsSync(new URL(`packages/${short}/package.json`, repoRoot)))
    throw new Error(
      `platform-api runtime package ${short} has no packages/ entry`,
    );
const runtimeCheckAt = deploySource.indexOf(
  "scripts/release/verify-runtime-deps.mjs",
);
const migrateAt = deploySource.indexOf("dist/db/migrate.js");
const switchAt = deploySource.indexOf('ln -sfn "${release}"');
if (runtimeCheckAt === -1 || runtimeCheckAt < installAt)
  throw new Error("deploy.sh must verify runtime deps after installing them");
if (runtimeCheckAt > migrateAt || runtimeCheckAt > switchAt)
  throw new Error(
    "deploy.sh must verify runtime deps before migrating and before switching current",
  );
const { staticSpecifiers } = await import(
  new URL("static-specifiers.mjs", releaseScripts).href
);
const specifierCases = [
  ['import { a } from "./a.js";', ["./a.js"]],
  ["export * from './b.js';", ["./b.js"]],
  ['import "./side-effect.js";', ["./side-effect.js"]],
  ['const action = "system.license.import", x = { from: "y" };', []],
  // The shape that broke rc-1c658ad3: an audit action ending in ".import".
  ['audit({ action: "system.license.import",\n  metadata: { id: "x" } });', []],
];
for (const [source, expected] of specifierCases) {
  const actual = staticSpecifiers(source);
  if (JSON.stringify(actual) !== JSON.stringify(expected))
    throw new Error(
      `staticSpecifiers(${JSON.stringify(source)}) = ${JSON.stringify(actual)}, want ${JSON.stringify(expected)}`,
    );
}
const packSource = readFileSync(new URL("pack.sh", releaseScripts), "utf8");
for (const dist of [
  "packages/device-port/dist",
  "packages/ui-automation/dist",
  "packages/mcp-tools/dist",
])
  requireText(packSource, dist, "pack.sh");

// The legacy Controller port must stay dropped off-LAN across a reboot: a
// runtime-only `nft add` was lost on 2026-09-16 and left STF's :7100 open.
const legacyUnit = read("redroid-cloud-legacy-ports.service");
for (const setting of [
  "Type=oneshot",
  "RemainAfterExit=yes",
  "After=nftables.service",
  "ExecStart=/usr/sbin/nft -f /etc/redroid-cloud/legacy-ports.nft",
  "WantedBy=multi-user.target",
])
  requireText(legacyUnit, setting, "redroid-cloud-legacy-ports.service");
const legacyRules = read("redroid-cloud-legacy-ports.nft");
for (const rule of [
  "table inet redroid_legacy_ports\ndelete table inet redroid_legacy_ports",
  'iifname != "lo" tcp dport 8088 drop\n',
])
  requireText(legacyRules, rule, "redroid-cloud-legacy-ports.nft");
// SR-T41 (01 §5.14 M5): only the 8088 rule stays; the relay range stays open.
const legacyRuleLines = legacyRules
  .split("\n")
  .filter((line) => /\bdport\b/.test(line) && !/^\s*#/.test(line));
if (legacyRuleLines.length !== 1)
  throw new Error("redroid-cloud-legacy-ports.nft must have exactly one rule");
forbidText(
  legacyRules.replace(/^\s*#.*$/gm, ""),
  "7100",
  "redroid-cloud-legacy-ports.nft",
);
const closeLegacy = readFileSync(
  new URL("close-legacy-exposure.sh", releaseScripts),
  "utf8",
);
forbidText(closeLegacy, 'nft "add rule', "close-legacy-exposure.sh");
forbidText(
  closeLegacy.replace(/^#.*$/gm, ""),
  "7100",
  "close-legacy-exposure.sh",
);
requireText(
  closeLegacy,
  'systemctl enable "${unit}"',
  "close-legacy-exposure.sh",
);

// SR-T33: the release path passes with STF running and with it stopped, so
// none of it may assert on STF; the relay range check replaces the 7100 probe.
const releaseScript = (name) =>
  readFileSync(new URL(name, releaseScripts), "utf8");
for (const script of ["preflight.sh", "deploy.sh", "backup.sh", "switch.sh"]) {
  const source = releaseScript(script);
  requireText(source, "set -euo pipefail", script);
  for (const forbidden of [
    "RC_EXPECTED_STF_IMAGE",
    "docker inspect",
    "docker image inspect",
    "docker exec",
    "docker compose",
    "127.0.0.1:7100",
    "28015",
    "/opt/stf",
  ])
    forbidText(source, forbidden, script);
  if (/rethinkdb/i.test(source.replace(/^#.*$/gm, "")))
    throw new Error(`${script} must not touch RethinkDB`);
}
for (const script of ["preflight.sh", "deploy.sh", "switch.sh"])
  requireText(
    releaseScript(script),
    '"$(dirname "$0")/check-remote-adb-ports.sh"',
    script,
  );
// SR-T38: units are installed by hand, so both scripts that restart the bridge
// first check that its loaded unit names a file the target release has.
for (const [script, call, before] of [
  [
    "deploy.sh",
    '"$(dirname "$0")/check-bridge-unit.sh" --artifact "${artifact}"',
    'install -d -m 0755 "${release}"',
  ],
  [
    "switch.sh",
    '"$(dirname "$0")/check-bridge-unit.sh" --release "${target}"',
    "ln -sfn",
  ],
]) {
  const source = releaseScript(script);
  const at = source.indexOf(call);
  if (at === -1 || at > source.indexOf(before))
    throw new Error(`${script} must run check-bridge-unit.sh before ${before}`);
}
requireText(
  releaseScript("check-bridge-unit.sh"),
  "systemctl show -p ExecStart --value redroid-cloud-bridge.service",
  "check-bridge-unit.sh",
);
const deployScript = releaseScript("deploy.sh");
const renameAt = deployScript.indexOf('"$(dirname "$0")/rename-env-keys.sh"\n');
if (
  renameAt === -1 ||
  renameAt < deployScript.indexOf("dist/db/migrate.js") ||
  renameAt > deployScript.indexOf("/opt/redroid-cloud/current.next")
)
  throw new Error(
    "deploy.sh must run rename-env-keys.sh after the migrations and before current moves",
  );
for (const script of ["preflight.sh", "backup.sh"])
  requireText(releaseScript(script), "redroid-cloud-adb", script);
const portCheck = releaseScript("check-remote-adb-ports.sh");
for (const setting of [
  "set -euo pipefail",
  "env_file=/etc/redroid-cloud/bridge.env",
  `default_ports=${remoteAdbPortsDefault}\n`,
  `default_bind=${remoteAdbBindDefault}\n`,
  "REDROID_BRIDGE_REMOTE_ADB_PUBLIC_HOST",
  'runuser -u "${bridge_user}"',
])
  requireText(portCheck, setting, "check-remote-adb-ports.sh");
forbidText(portCheck, "source ", "check-remote-adb-ports.sh");

// SR-T41: the purge verifies the SR-T33 archive and the pre-M5 backup before
// it deletes anything, never reads the platform database (SR-T39 drops
// stf_identities), and hands the bridge key to curl on stdin only.
// scripts/stf-retirement/purge-stf.test.mjs runs it against stubs.
const purgeStf = readFileSync(
  new URL("../scripts/stf-retirement/purge-stf.sh", import.meta.url),
  "utf8",
);
for (const setting of [
  "set -euo pipefail",
  'archive_root="${backups_root}/stf-final"',
  "sha256sum --quiet -c BACKUPS.sha256",
  "(.tables.users.rows | length) > 0",
  'gzip -t "${backup}/${file}"',
  "--dry-run) dry_run=true ;;",
  "-H @-",
  'echo "RC_SR_$1=$2"',
])
  requireText(purgeStf, setting, "purge-stf.sh");
for (const forbidden of ["docker exec", "psql", "stf_identities", "rm -rf /"])
  forbidText(purgeStf.replace(/^#.*$/gm, ""), forbidden, "purge-stf.sh");
if (
  purgeStf.indexOf('if [[ -n "${failed}" ]]; then') === -1 ||
  purgeStf.indexOf('if [[ -n "${failed}" ]]; then') >
    purgeStf.indexOf("docker rm ")
)
  throw new Error(
    "purge-stf.sh must refuse on a failed check before it deletes",
  );

// The templates carry no maintainer host values: the LAN keeps its own in the
// drop-ins scripts/install/host-dropins.sh writes (DECISIONS.md, first install).
for (const name of [
  "redroid-cloud-adb.service",
  "redroid-cloud-bridge.service",
  "redroid-cloud-stream-gateway.service",
  "stream-gateway.env.example",
  "seed-bootstrap-admin.sh",
]) {
  const content = read(name);
  for (const forbidden of ["192.168.31.", "jackson"])
    forbidText(content, forbidden, name);
}
forbidText(
  readFileSync(new URL("backup.sh", releaseScripts), "utf8"),
  "192.168.31.",
  "backup.sh",
);
const hostDropins = readFileSync(
  new URL("host-dropins.sh", installScripts),
  "utf8",
);
for (const setting of [
  "set -Eeuo pipefail",
  "write_dropin redroid-cloud-adb.service",
  "write_dropin redroid-cloud-bridge.service",
  "write_dropin redroid-cloud-stream-gateway.service",
  "IPAddressAllow=${cidr_list[*]}",
  "systemctl daemon-reload",
])
  requireText(hostDropins, setting, "host-dropins.sh");
// It restarts nothing: restarting 5038 drops every device session.
forbidText(hostDropins, "systemctl restart redroid", "host-dropins.sh");
const firstInstall = readFileSync(
  new URL("first-install.sh", installScripts),
  "utf8",
);
for (const setting of [
  "set -Eeuo pipefail",
  // Never on a host it did not set up (the LAN upgrades through deploy.sh).
  "that first-install.sh did not create",
  "instance-adb-keys",
  "dist/db/migrate.js",
  "dist/db/sync-permissions.js",
  "seed-bootstrap-admin.sh",
  "UPDATE feature_flags SET enabled = true",
  "feature-flags.done",
  "host-dropins.sh",
])
  requireText(firstInstall, setting, "first-install.sh");
// The seed is the only writer of the initial password; the script never prints one.
for (const forbidden of ["cat /root/redroid-cloud-secrets.env", "set -x"])
  forbidText(firstInstall, forbidden, "first-install.sh");
// Hosts installed without the mobile stream have no gateway unit.
requireText(
  releaseScript("deploy.sh"),
  "if systemctl cat redroid-cloud-stream-gateway.service >/dev/null 2>&1; then",
  "deploy.sh",
);

process.stdout.write("Platform deployment dry-run invariants verified.\n");
