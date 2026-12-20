import { ControllerClient } from "@redroid/controller-client";
import { createHttpVisionPort } from "@redroid/mcp-tools";

import { AuthService } from "../auth/service.js";
import { PostgresAuthRepository } from "../db/postgres-auth-repository.js";
import { BridgeClient } from "../phase3/bridge-client.js";
import { Phase3Repository } from "../phase3/repository.js";
import { Phase3Service } from "../phase3/service.js";
import {
  booleanSetting,
  positiveIntegerSetting,
  requiredSetting,
} from "../runtime-config.js";
import {
  AgentRunRegistry,
  PostgresAgentRunAuditSink,
  PostgresAgentRunStore,
} from "./agent-runs.js";
import {
  AgentRunWorker,
  createPhase3AgentDeviceFactory,
} from "./agent-run-worker.js";
import { DispatchingJobExecutor } from "./job-executor.js";
import {
  createJobDeviceFactory,
  lookupPublishedAdbSerial,
} from "./job-device.js";
import { AutomationEngine, DEFAULT_AUTOMATION_LIMITS } from "./engine.js";
import { PostgresJobAuditSink } from "./job-audit.js";
import { createArtifactRegistry, DEFAULT_ARTIFACT_DIR } from "./artifacts.js";
import { createContentRegistry } from "./contents.js";
import {
  PostgresAutomationStore,
  PostgresOccupancy,
} from "./postgres-store.js";
import { assertAgentCredentialSecret } from "./credential-cipher.js";
import {
  PostgresAgentModelConfigStore,
  WorkerModelCredentialVault,
} from "./model-configs.js";
import { PostgresWebhookStore, WebhookDispatcher } from "./webhooks.js";
import { createLlmTurn } from "./llm-create.js";
import { runAutomationTick } from "./worker-tick.js";
import { parseAllowedPrivateCidrs } from "./webhook-url.js";
import { withPlatformTemplates } from "./vision-templates.js";

const environment = process.env;
const repository = PostgresAuthRepository.connect(
  requiredSetting(environment, "DATABASE_URL"),
);
const limits = {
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
};
const tickMs = positiveIntegerSetting(
  environment,
  "REDROID_CLOUD_AUTOMATION_TICK_MS",
  500,
);
const store = new PostgresAutomationStore(repository.client);
const occupancy = new PostgresOccupancy(repository.client);
const artifacts = createArtifactRegistry(
  repository.client,
  process.env.REDROID_CLOUD_ARTIFACT_DIR ?? DEFAULT_ARTIFACT_DIR,
);
// Batch installs stream platform uploads to the bridge per target (T11-fix-2).
const contents = createContentRegistry(
  repository.client,
  process.env.REDROID_CLOUD_ARTIFACT_DIR ?? DEFAULT_ARTIFACT_DIR,
);
const webhookCredential =
  environment.REDROID_CLOUD_WEBHOOK_CREDENTIAL_KEY?.trim() ||
  environment.REDROID_CLOUD_AGENT_CREDENTIAL_KEY?.trim() ||
  undefined;
const webhookDispatcher = new WebhookDispatcher(
  new PostgresWebhookStore(repository.client),
  {
    credentialSecret: webhookCredential,
    artifacts,
    allowedPrivateCidrs: parseAllowedPrivateCidrs(
      environment.REDROID_CLOUD_WEBHOOK_ALLOWED_PRIVATE_CIDRS,
    ),
  },
);
const visionWorkerUrl = environment.REDROID_VISION_WORKER_URL?.trim();
const visionOcrEnabled = booleanSetting(
  environment,
  "REDROID_VISION_OCR_ENABLED",
  false,
);
const agentCredentialKey = environment.REDROID_CLOUD_AGENT_CREDENTIAL_KEY;
const modelStore = new PostgresAgentModelConfigStore(repository.client);
const modelCredentials = agentCredentialKey
  ? new WorkerModelCredentialVault(
      modelStore,
      assertAgentCredentialSecret(agentCredentialKey),
    )
  : null;
const agentRunStore = new PostgresAgentRunStore(repository.client);
const agentRunAudit = new PostgresAgentRunAuditSink(
  repository.client,
  "worker",
);
const agentRunRegistry = new AgentRunRegistry(
  agentRunStore,
  modelStore,
  agentRunAudit,
  occupancy,
);
const executor = new DispatchingJobExecutor(
  store,
  createJobDeviceFactory({
    lookupSerial: (instanceId) =>
      lookupPublishedAdbSerial(repository.client, instanceId),
    bridgeBaseUrl: environment.REDROID_CLOUD_BRIDGE_URL?.trim() ?? "",
    serviceKey: environment.REDROID_CLOUD_BRIDGE_KEY?.trim() ?? "",
    contents,
  }),
  artifacts,
  visionWorkerUrl
    ? withPlatformTemplates(
        createHttpVisionPort({
          baseUrl: visionWorkerUrl,
          ocr: visionOcrEnabled,
        }),
        contents,
      )
    : undefined,
  {
    runs: agentRunStore,
    models: modelStore,
    createLlm: async (modelConfigId) => {
      if (!modelCredentials) throw new Error("缺少模型配置");
      const creds = await modelCredentials.decryptForWorker(modelConfigId);
      return createLlmTurn({
        provider: creds.provider,
        modelId: creds.modelId,
        endpoint: creds.endpoint,
        apiKey: creds.apiKey,
      });
    },
    audit: agentRunAudit,
  },
);
const engine = new AutomationEngine(
  store,
  occupancy,
  limits,
  executor,
  undefined,
  async (job) => {
    await webhookDispatcher.enqueueJob(job);
  },
  new PostgresJobAuditSink(repository.client, "worker"),
);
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
const phase3Enabled = booleanSetting(
  environment,
  "REDROID_CLOUD_PHASE3_ENABLED",
  false,
);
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
const bridgeBaseUrl = environment.REDROID_CLOUD_BRIDGE_URL?.trim() ?? "";
const publicBaseUrl =
  environment.REDROID_CLOUD_PUBLIC_BASE_URL?.trim() || undefined;
const bridgeKey = environment.REDROID_CLOUD_BRIDGE_KEY?.trim() ?? "";
const controllerUrl = environment.REDROID_CLOUD_CONTROLLER_URL?.trim() ?? "";
const controllerToken =
  environment.REDROID_CLOUD_CONTROLLER_TOKEN?.trim() ?? "";
const controllerClient =
  (controllerReadEnabled || controllerWriteEnabled) &&
  controllerUrl &&
  controllerToken
    ? new ControllerClient({
        baseUrl: controllerUrl,
        bearerToken: controllerToken,
        timeoutMs: positiveIntegerSetting(
          environment,
          "REDROID_CLOUD_CONTROLLER_READ_TIMEOUT_MS",
          5_000,
        ),
      })
    : undefined;
const phase3Service =
  phase3Enabled && controllerClient && bridgeBaseUrl && bridgeKey
    ? new Phase3Service({
        repository: new Phase3Repository(repository.client),
        bridge: new BridgeClient({
          baseUrl: bridgeBaseUrl,
          serviceKey: bridgeKey,
          timeoutMs: positiveIntegerSetting(
            environment,
            "REDROID_CLOUD_BRIDGE_TIMEOUT_MS",
            8_000,
          ),
        }),
        controller: controllerClient,
        automation: engine,
      })
    : undefined;
const agentDevices =
  phase3Service && bridgeBaseUrl && bridgeKey
    ? createPhase3AgentDeviceFactory({
        auth: authService,
        control: phase3Service,
        bridgeBaseUrl,
        publicBaseUrl,
        serviceKey: bridgeKey,
      })
    : null;
const agentRunWorker = new AgentRunWorker({
  registry: agentRunRegistry,
  store: agentRunStore,
  vault: modelCredentials,
  devices: agentDevices,
});

let stopping = false;
process.on("SIGTERM", () => {
  stopping = true;
});
process.on("SIGINT", () => {
  stopping = true;
});

process.stdout.write(
  `${JSON.stringify({
    event: "platform.automation-worker",
    status: "started",
    limits,
    tickMs,
    agentModelCredentials: modelCredentials ? "configured" : "absent",
    agentDevicePort: agentDevices ? "configured" : "absent",
  })}\n`,
);

while (!stopping) {
  const { jobClaimed, agentClaimed } = await runAutomationTick({
    jobs: () => engine.tick(),
    agentRuns: () => agentRunWorker.tick(),
    webhooks: webhookCredential ? () => webhookDispatcher.tick() : null,
    onFailure: (failure) => {
      process.stdout.write(`${JSON.stringify(failure)}\n`);
    },
  });
  if (jobClaimed === 0 && agentClaimed === 0)
    await new Promise((resolve) => setTimeout(resolve, tickMs));
}

await repository.client.end();
