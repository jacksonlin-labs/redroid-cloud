import { serve } from "@hono/node-server";
import { ControllerClient } from "@redroid/controller-client";
import { createHttpVisionPort } from "@redroid/mcp-tools";

import { AuditOutboxPublisher } from "./audit-outbox.js";
import { createPlatformApp } from "./app.js";
import {
  AutomationEngine,
  DEFAULT_AUTOMATION_LIMITS,
} from "./automation/engine.js";
import { PostgresJobAuditSink } from "./automation/job-audit.js";
import {
  createArtifactRegistry,
  DEFAULT_ARTIFACT_DIR,
} from "./automation/artifacts.js";
import { PostgresAutomationCatalog } from "./automation/catalog.js";
import {
  createContentRegistry,
  DEFAULT_CONTENT_MAX_BYTES,
} from "./automation/contents.js";
import {
  PostgresAutomationStore,
  PostgresOccupancy,
} from "./automation/postgres-store.js";
import {
  PostgresAutomationScriptStore,
  ScriptRegistry,
} from "./automation/scripts.js";
import {
  PostgresAutomationScheduleStore,
  PostgresInstanceReadyRunStore,
  PostgresScheduleAuditSink,
  PostgresScheduleOwnerDirectory,
  ScheduleRegistry,
} from "./automation/schedules.js";
import {
  ModelConfigRegistry,
  PostgresAgentModelConfigStore,
  PostgresModelConfigAuditSink,
} from "./automation/model-configs.js";
import {
  AgentRunRegistry,
  PostgresAgentRunAuditSink,
  PostgresAgentRunStore,
} from "./automation/agent-runs.js";
import { assertAgentCredentialSecret } from "./automation/credential-cipher.js";
import {
  PostgresWebhookAuditSink,
  PostgresWebhookStore,
  WebhookDispatcher,
  WebhookRegistry,
} from "./automation/webhooks.js";
import { AuthService } from "./auth/service.js";
import { PostgresAuthRepository } from "./db/postgres-auth-repository.js";
import { BridgeClient } from "./phase3/bridge-client.js";
import { Phase3Repository } from "./phase3/repository.js";
import { Phase3Service } from "./phase3/service.js";
import {
  booleanSetting,
  listSetting,
  mobileRuntimePaths,
  positiveIntegerSetting,
  requiredSetting,
} from "./runtime-config.js";
import { parseAllowedPrivateCidrs } from "./automation/webhook-url.js";
import { lookupPublishedAdbSerial } from "./automation/job-device.js";
import { PostgresConfigAuditSink } from "./automation/config-audit.js";
import { LicenseService } from "./license/license-service.js";
import {
  MobileConfigService,
  PostgresMobileSettingsStore,
} from "./mobile/mobile-config.js";
import { MobileTrustService } from "./mobile/mobile-trust.js";
import { MobileDiagnosticsService } from "./mobile/mobile-diagnostics.js";
import {
  MobilePairingService,
  PostgresPairingStore,
} from "./mobile/mobile-pairing.js";

const environment = process.env;
const controllerReadEnabled = booleanSetting(
  environment,
  "REDROID_CLOUD_CONTROLLER_READ_ENABLED",
  false,
);
const controllerWriteEnabled = booleanSetting(
  environment,
  "REDROID_CLOUD_CONTROLLER_WRITE_ENABLED",
  false,
);
const controllerClient =
  controllerReadEnabled || controllerWriteEnabled
    ? new ControllerClient({
        baseUrl: requiredSetting(environment, "REDROID_CLOUD_CONTROLLER_URL"),
        bearerToken: requiredSetting(
          environment,
          "REDROID_CLOUD_CONTROLLER_TOKEN",
        ),
        timeoutMs: positiveIntegerSetting(
          environment,
          "REDROID_CLOUD_CONTROLLER_READ_TIMEOUT_MS",
          5_000,
        ),
        ...(controllerWriteEnabled
          ? {
              platformSigningKey: requiredSetting(
                environment,
                "REDROID_CLOUD_CONTROLLER_SIGNING_KEY",
              ),
            }
          : {}),
      })
    : undefined;
const port = Number(process.env.PORT ?? "3000");
if (!Number.isInteger(port) || port < 1 || port > 65_535)
  throw new Error("PORT must be an integer from 1 to 65535");

const repository = PostgresAuthRepository.connect(
  requiredSetting(environment, "DATABASE_URL"),
);
const occupancy = new PostgresOccupancy(repository.client);
const automationStore = new PostgresAutomationStore(repository.client);
const artifactRegistry = createArtifactRegistry(
  repository.client,
  environment.REDROID_CLOUD_ARTIFACT_DIR ?? DEFAULT_ARTIFACT_DIR,
);
const automationContents = createContentRegistry(
  repository.client,
  environment.REDROID_CLOUD_ARTIFACT_DIR ?? DEFAULT_ARTIFACT_DIR,
  {
    maxBytes: positiveIntegerSetting(
      environment,
      "REDROID_CLOUD_AUTOMATION_CONTENT_MAX_BYTES",
      DEFAULT_CONTENT_MAX_BYTES,
    ),
  },
);
const webhookCredential =
  environment.REDROID_CLOUD_WEBHOOK_CREDENTIAL_KEY?.trim() ||
  environment.REDROID_CLOUD_AGENT_CREDENTIAL_KEY?.trim() ||
  undefined;
const webhookStore = new PostgresWebhookStore(repository.client);
const webhookAllowedPrivateCidrs = parseAllowedPrivateCidrs(
  environment.REDROID_CLOUD_WEBHOOK_ALLOWED_PRIVATE_CIDRS,
);
const webhookDispatcher = new WebhookDispatcher(webhookStore, {
  credentialSecret: webhookCredential,
  artifacts: artifactRegistry,
  allowedPrivateCidrs: webhookAllowedPrivateCidrs,
});
const webhookRegistry = webhookCredential
  ? new WebhookRegistry(
      webhookStore,
      new PostgresWebhookAuditSink(repository.client),
      {
        credentialSecret: webhookCredential,
        allowedPrivateCidrs: webhookAllowedPrivateCidrs,
      },
    )
  : undefined;
const jobAudit = new PostgresJobAuditSink(repository.client, "api");
const automationEngine = new AutomationEngine(
  automationStore,
  occupancy,
  {
    maxConcurrentJobs: positiveIntegerSetting(
      environment,
      "REDROID_CLOUD_AUTOMATION_MAX_JOBS",
      DEFAULT_AUTOMATION_LIMITS.maxConcurrentJobs,
    ),
    maxDevicesPerHost: positiveIntegerSetting(
      environment,
      "REDROID_CLOUD_AUTOMATION_MAX_DEVICES_PER_HOST",
      DEFAULT_AUTOMATION_LIMITS.maxDevicesPerHost,
    ),
  },
  undefined,
  new PostgresAutomationCatalog(repository.client),
  async (job) => {
    await webhookDispatcher.enqueueJob(job);
  },
  jobAudit,
  automationContents,
);
const scriptRegistry = new ScriptRegistry(
  new PostgresAutomationScriptStore(repository.client),
  new PostgresConfigAuditSink(repository.client),
);
const scheduleRegistry = new ScheduleRegistry(
  new PostgresAutomationScheduleStore(repository.client),
  scriptRegistry,
  automationStore,
  new PostgresScheduleOwnerDirectory(repository.client),
  new PostgresScheduleAuditSink(repository.client, "api"),
  new PostgresInstanceReadyRunStore(repository.client),
  async (jobId) => (await automationStore.getJob(jobId))?.status ?? null,
  undefined,
  jobAudit,
);
const agentCredentialKey = environment.REDROID_CLOUD_AGENT_CREDENTIAL_KEY;
const modelConfigRegistry = agentCredentialKey
  ? new ModelConfigRegistry(
      new PostgresAgentModelConfigStore(repository.client),
      new PostgresModelConfigAuditSink(repository.client),
      assertAgentCredentialSecret(agentCredentialKey),
    )
  : undefined;
const agentRunRegistry = new AgentRunRegistry(
  new PostgresAgentRunStore(repository.client),
  new PostgresAgentModelConfigStore(repository.client),
  new PostgresAgentRunAuditSink(repository.client, "api"),
  occupancy,
  undefined,
  scriptRegistry,
);
const phase3Enabled = booleanSetting(
  environment,
  "REDROID_CLOUD_PHASE3_ENABLED",
  false,
);
const phase3Service =
  phase3Enabled && controllerClient
    ? new Phase3Service({
        repository: new Phase3Repository(repository.client),
        bridge: new BridgeClient({
          baseUrl: requiredSetting(environment, "REDROID_CLOUD_BRIDGE_URL"),
          serviceKey: requiredSetting(environment, "REDROID_CLOUD_BRIDGE_KEY"),
          timeoutMs: positiveIntegerSetting(
            environment,
            "REDROID_CLOUD_BRIDGE_TIMEOUT_MS",
            8_000,
          ),
        }),
        controller: controllerClient,
        automation: automationEngine,
      })
    : undefined;
const controllerControlBarrier = phase3Service
  ? phase3Service
  : environment.REDROID_CLOUD_CONTROLLER_CONTROL_BARRIER_MODE ===
      "phase2-no-bridge"
    ? {
        assertNoActiveControl: async (_instanceId: string) => ({
          mode: "phase2-no-bridge" as const,
          activeSessions: 0 as const,
        }),
      }
    : undefined;
const authService = new AuthService(repository, {
  idleTtlMs: positiveIntegerSetting(
    environment,
    "REDROID_CLOUD_SESSION_IDLE_MS",
    30 * 60_000,
  ),
  absoluteTtlMs: positiveIntegerSetting(
    environment,
    "REDROID_CLOUD_SESSION_ABSOLUTE_MS",
    8 * 60 * 60_000,
  ),
  loginRateLimitWindowMs: positiveIntegerSetting(
    environment,
    "REDROID_CLOUD_LOGIN_RATE_WINDOW_MS",
    15 * 60_000,
  ),
  loginRateLimitMaxAttempts: positiveIntegerSetting(
    environment,
    "REDROID_CLOUD_LOGIN_RATE_MAX_ATTEMPTS",
    5,
  ),
  loginRateLimitBlockMs: positiveIntegerSetting(
    environment,
    "REDROID_CLOUD_LOGIN_RATE_BLOCK_MS",
    15 * 60_000,
  ),
});
const visionWorkerUrl = environment.REDROID_VISION_WORKER_URL?.trim();
const visionOcrEnabled = booleanSetting(
  environment,
  "REDROID_VISION_OCR_ENABLED",
  false,
);
const vision = visionWorkerUrl
  ? createHttpVisionPort({
      baseUrl: visionWorkerUrl,
      ocr: visionOcrEnabled,
    })
  : undefined;
// License usage (web license page, mobile admin overview) counts the same
// instances instance-create enforces against; without this it reported 0.
const licenseService = LicenseService.connect(repository.client, {
  countInstances: controllerClient
    ? async () =>
        (await controllerClient.listInstances()).filter(
          (instance) => instance.observedState !== "deleted",
        ).length
    : undefined,
});
await licenseService.refresh();
const mobilePaths = mobileRuntimePaths(environment);
const mobileConfig = new MobileConfigService({
  store: new PostgresMobileSettingsStore(repository.client),
  license: licenseService,
  releasesDir: mobilePaths.releasesDir,
  diagnosticsDir: mobilePaths.diagnosticsDir,
});
const mobileTrust = new MobileTrustService({
  anchorPath: mobilePaths.tlsAnchorPath,
  serverCertPath: mobilePaths.tlsServerCertPath,
});
const mobileDiagnostics = new MobileDiagnosticsService({
  directory: mobilePaths.diagnosticsDir,
  audit: (record) => authService.recordMobileAudit(record),
});
const mobilePairing = new MobilePairingService({
  store: new PostgresPairingStore(repository.client),
  auth: authService,
  license: licenseService,
  config: mobileConfig,
  trust: mobileTrust,
  releaseControlSessions: (webSessionIds, requestEvidence) =>
    phase3Service
      ? phase3Service.releaseWebSessionControlSessions(
          webSessionIds,
          requestEvidence,
        )
      : Promise.resolve(),
});
const app = createPlatformApp({
  authService,
  operations: repository,
  licenseService,
  mobileConfig,
  mobileTrust,
  mobilePairing,
  mobileDiagnostics,
  controllerClient,
  controllerReadEnabled,
  controllerWriteEnabled,
  controllerControlBarrier,
  phase3Service,
  automationEngine,
  artifactRegistry,
  scriptRegistry,
  jobAudit,
  scheduleRegistry,
  modelConfigRegistry,
  agentRunRegistry,
  webhookRegistry,
  automationContents,
  vision,
  bridgeServiceKey: phase3Enabled
    ? requiredSetting(environment, "REDROID_CLOUD_BRIDGE_KEY")
    : undefined,
  // The same bridge the REST client talks to; the MCP endpoint opens its
  // control channel on it.
  bridgeBaseUrl: phase3Enabled
    ? requiredSetting(environment, "REDROID_CLOUD_BRIDGE_URL")
    : undefined,
  publicBaseUrl: environment.REDROID_CLOUD_PUBLIC_BASE_URL?.trim() || undefined,
  allowedOrigins: listSetting(environment, "REDROID_CLOUD_ALLOWED_ORIGINS"),
  allowedHosts: listSetting(environment, "REDROID_CLOUD_ALLOWED_HOSTS").map(
    (host) => host.toLowerCase(),
  ),
  requestLog: (entry) => {
    process.stdout.write(
      `${JSON.stringify({ event: "platform.http-request", ...entry })}\n`,
    );
  },
});

const cleanupIntervalMs = positiveIntegerSetting(
  environment,
  "REDROID_CLOUD_SESSION_CLEANUP_INTERVAL_MS",
  60 * 60_000,
);
const sessionRetentionMs = positiveIntegerSetting(
  environment,
  "REDROID_CLOUD_SESSION_RETENTION_MS",
  30 * 24 * 60 * 60_000,
);
const inProcessCleanupEnabled = booleanSetting(
  environment,
  "REDROID_CLOUD_IN_PROCESS_CLEANUP_ENABLED",
  true,
);
let cleanupTimer: NodeJS.Timeout | undefined;
let scheduleTimer: NodeJS.Timeout | undefined;
let webhookTimer: NodeJS.Timeout | undefined;
let phase3ReconcileTimer: NodeJS.Timeout | undefined;
let auditOutboxTimer: NodeJS.Timeout | undefined;
let pairingPurgeTimer: NodeJS.Timeout | undefined;
let diagnosticsPurgeTimer: NodeJS.Timeout | undefined;
if (inProcessCleanupEnabled) {
  cleanupTimer = setInterval(() => {
    const startedAt = new Date();
    void authService
      .cleanupSessions(startedAt, sessionRetentionMs)
      .then((deleted) => {
        process.stdout.write(
          `${JSON.stringify({ event: "platform.session-cleanup", status: "succeeded", startedAt: startedAt.toISOString(), durationMs: Date.now() - startedAt.getTime(), deleted })}\n`,
        );
      })
      .catch((error: unknown) => {
        process.stderr.write(
          `${JSON.stringify({ event: "platform.session-cleanup", status: "failed", startedAt: startedAt.toISOString(), durationMs: Date.now() - startedAt.getTime(), errorType: error instanceof Error ? error.name : "UnknownError" })}\n`,
        );
      });
    void automationContents
      .purgeExpired(startedAt)
      .then((deleted) => {
        process.stdout.write(
          `${JSON.stringify({ event: "platform.automation-content-cleanup", status: "succeeded", startedAt: startedAt.toISOString(), durationMs: Date.now() - startedAt.getTime(), deleted })}\n`,
        );
      })
      .catch((error: unknown) => {
        process.stderr.write(
          `${JSON.stringify({ event: "platform.automation-content-cleanup", status: "failed", startedAt: startedAt.toISOString(), durationMs: Date.now() - startedAt.getTime(), errorType: error instanceof Error ? error.name : "UnknownError" })}\n`,
        );
      });
    void artifactRegistry
      .purgeExpired(startedAt)
      .then((deleted) => {
        process.stdout.write(
          `${JSON.stringify({ event: "platform.artifact-cleanup", status: "succeeded", startedAt: startedAt.toISOString(), durationMs: Date.now() - startedAt.getTime(), deleted })}\n`,
        );
      })
      .catch((error: unknown) => {
        process.stderr.write(
          `${JSON.stringify({ event: "platform.artifact-cleanup", status: "failed", startedAt: startedAt.toISOString(), durationMs: Date.now() - startedAt.getTime(), errorType: error instanceof Error ? error.name : "UnknownError" })}\n`,
        );
      });
  }, cleanupIntervalMs);
  cleanupTimer.unref();
}
const tickSchedules = () => {
  const startedAt = new Date();
  void (async () => {
    const cronFired = await scheduleRegistry.tick();
    let readyFired = 0;
    if (controllerClient) {
      const instances = await controllerClient.listInstances();
      await scheduleRegistry.markInstancesSeen(
        instances.map((instance) => instance.id),
      );
      for (const instance of instances) {
        // Ready for automation means usable by it: available in the
        // Controller *and* bound with an ADB serial. The Controller says
        // available well before STF registers the device.
        if (
          instance.observedState === "available" &&
          (await lookupPublishedAdbSerial(repository.client, instance.id))
        )
          readyFired += await scheduleRegistry.handleInstanceReady(instance.id);
      }
    }
    process.stdout.write(
      `${JSON.stringify({ event: "platform.schedule-tick", status: "succeeded", startedAt: startedAt.toISOString(), durationMs: Date.now() - startedAt.getTime(), cronFired, readyFired })}\n`,
    );
  })().catch((error: unknown) => {
    process.stderr.write(
      `${JSON.stringify({ event: "platform.schedule-tick", status: "failed", startedAt: startedAt.toISOString(), durationMs: Date.now() - startedAt.getTime(), errorType: error instanceof Error ? error.name : "UnknownError" })}\n`,
    );
  });
};
scheduleTimer = setInterval(
  tickSchedules,
  positiveIntegerSetting(environment, "REDROID_CLOUD_SCHEDULE_TICK_MS", 30_000),
);
scheduleTimer.unref();
if (webhookCredential) {
  const tickWebhooks = () => {
    const startedAt = new Date();
    void webhookDispatcher
      .tick()
      .then((delivered) => {
        process.stdout.write(
          `${JSON.stringify({ event: "platform.webhook-tick", status: "succeeded", startedAt: startedAt.toISOString(), durationMs: Date.now() - startedAt.getTime(), delivered })}\n`,
        );
      })
      .catch((error: unknown) => {
        process.stderr.write(
          `${JSON.stringify({ event: "platform.webhook-tick", status: "failed", startedAt: startedAt.toISOString(), durationMs: Date.now() - startedAt.getTime(), errorType: error instanceof Error ? error.name : "UnknownError" })}\n`,
        );
      });
  };
  webhookTimer = setInterval(
    tickWebhooks,
    positiveIntegerSetting(environment, "REDROID_CLOUD_WEBHOOK_TICK_MS", 1_000),
  );
  webhookTimer.unref();
}
if (phase3Service) {
  phase3ReconcileTimer = setInterval(() => {
    const id = `reconcile_${Date.now()}`;
    const evidence = {
      requestId: id,
      correlationId: id,
      ipHash: null,
      userAgentSummary: "phase3-reconciler",
    };
    // Bindings too: until one exists a new instance has no ADB serial, so
    // automation on a device nobody has opened yet failed ("没有已发布的 ADB
    // serial") — found when instance.ready fired on a fresh LAN instance.
    const tasks = {
      sessions: phase3Service.reconcileSessions(evidence),
      bindings: phase3Service.reconcileBindings(evidence),
    };
    for (const [name, task] of Object.entries(tasks))
      void task.catch((error: unknown) => {
        process.stderr.write(
          `${JSON.stringify({ event: "platform.phase3-reconcile", task: name, status: "failed", errorType: error instanceof Error ? error.name : "UnknownError", message: error instanceof Error ? error.message : String(error) })}\n`,
        );
      });
  }, 30_000);
  phase3ReconcileTimer.unref();
}

const auditOutboxPublisher = new AuditOutboxPublisher(
  repository,
  (entry) =>
    new Promise<void>((resolve, reject) => {
      const correlationId = entry.payload.correlationId;
      process.stdout.write(
        `${JSON.stringify({
          event: "platform.audit-outbox",
          outboxId: entry.id,
          eventType: entry.eventType,
          aggregateType: entry.aggregateType,
          aggregateId: entry.aggregateId,
          ...(typeof correlationId === "string" ? { correlationId } : {}),
          attempt: entry.attempt,
        })}\n`,
        (error) => (error ? reject(error) : resolve()),
      );
    }),
  positiveIntegerSetting(
    environment,
    "REDROID_CLOUD_AUDIT_OUTBOX_BATCH_SIZE",
    100,
  ),
);
const publishAuditOutbox = () => {
  void auditOutboxPublisher.tick().catch((error: unknown) => {
    process.stderr.write(
      `${JSON.stringify({
        event: "platform.audit-outbox-publisher",
        status: "failed",
        errorType: error instanceof Error ? error.name : "UnknownError",
      })}\n`,
    );
  });
};
publishAuditOutbox();
auditOutboxTimer = setInterval(
  publishAuditOutbox,
  positiveIntegerSetting(
    environment,
    "REDROID_CLOUD_AUDIT_OUTBOX_INTERVAL_MS",
    1_000,
  ),
);
auditOutboxTimer.unref();
pairingPurgeTimer = setInterval(
  () => {
    void mobilePairing.purge().catch((error: unknown) => {
      process.stderr.write(
        `${JSON.stringify({
          event: "platform.mobile-pairing-purge",
          status: "failed",
          errorType: error instanceof Error ? error.name : "UnknownError",
        })}\n`,
      );
    });
  },
  60 * 60 * 1000,
);
pairingPurgeTimer.unref();
const purgeDiagnostics = () => {
  void mobileDiagnostics.purge().catch((error: unknown) => {
    process.stderr.write(
      `${JSON.stringify({
        event: "platform.mobile-diagnostics-purge",
        status: "failed",
        errorType: error instanceof Error ? error.name : "UnknownError",
      })}\n`,
    );
  });
};
purgeDiagnostics();
diagnosticsPurgeTimer = setInterval(purgeDiagnostics, 24 * 60 * 60 * 1000);
diagnosticsPurgeTimer.unref();

const server = serve({
  fetch: app.fetch,
  hostname: process.env.HOST ?? "127.0.0.1",
  port,
});

const shutdown = () => {
  if (cleanupTimer) clearInterval(cleanupTimer);
  if (scheduleTimer) clearInterval(scheduleTimer);
  if (webhookTimer) clearInterval(webhookTimer);
  if (phase3ReconcileTimer) clearInterval(phase3ReconcileTimer);
  if (auditOutboxTimer) clearInterval(auditOutboxTimer);
  if (pairingPurgeTimer) clearInterval(pairingPurgeTimer);
  if (diagnosticsPurgeTimer) clearInterval(diagnosticsPurgeTimer);
  server.close(() => {
    void repository.client.end().finally(() => process.exit(0));
  });
};
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
