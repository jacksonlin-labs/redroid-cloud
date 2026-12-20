import {
  apiErrorSchema,
  authContextSchema,
  auditEventSummarySchema,
  loginEventSummarySchema,
  menuSummarySchema,
  permissionSummarySchema,
  roleSummarySchema,
  temporaryCredentialSchema,
  userSummarySchema,
  type AuthContext,
  type AuditEventSummary,
  type CreateMenuRequest,
  type CreatePermissionRequest,
  type CreateRoleRequest,
  type CreateUserRequest,
  type LoginEventSummary,
  type ChangePasswordRequest,
  type MenuSummary,
  type PermissionSummary,
  type LoginRequest,
  type RoleSummary,
  type UpdateMenuRequest,
  type UpdateRoleRequest,
  type UserSummary,
  controllerAuditSchema,
  controllerCatalogSchema,
  controllerDashboardSchema,
  controllerInstanceSchema,
  controllerImageCandidateSchema,
  controllerImagePullSchema,
  controllerOperationSchema,
  controllerOperationTicketSchema,
  controllerProvisionResultSchema,
  controllerPaginationSchema,
  controllerQuarantineSchema,
  controllerRedroidImageSchema,
  adbPublicKeyCreateSchema,
  adbPublicKeySummarySchema,
  bookingSummarySchema,
  controlSessionSchema,
  controlTicketSchema,
  createControlSessionRequestSchema,
  groupSummarySchema,
  groupWriteRequestSchema,
  poolInstanceSchema,
  type AdbPublicKeyCreate,
  type AdbPublicKeySummary,
  type BookingSummary,
  type ControlSession,
  type ControlTicket,
  type GroupSummary,
  type GroupWriteRequest,
  type PoolInstance,
  workspaceSessionSchema,
  remoteAdbEndpointSchema,
  remoteAdbListSchema,
  remoteAdbStateSchema,
  type RemoteAdbList,
  type RemoteAdbState,
  systemSettingsSchema,
  type AdbLeaseSettings,
  type RemoteAdbEndpoint,
  type SystemSettings,
  type WorkspaceCapability,
  type WorkspaceSession,
  createAutomationJobRequestSchema,
  createAutomationScriptRequestSchema,
  createAutomationScriptVersionRequestSchema,
  publishAutomationScriptRequestSchema,
  runAutomationScriptRequestSchema,
  createAutomationScheduleRequestSchema,
  automationDryRunResultSchema,
  apiTokenCreateSchema,
  agentModelConfigSchema,
  createAgentModelConfigRequestSchema,
  updateAgentModelConfigRequestSchema,
  type AgentModelConfig,
  apiTokenCreatedSchema,
  apiTokenSummarySchema,
  automationContentSchema,
  type AutomationContentView,
  automationJobViewSchema,
  automationJobSummarySchema,
  automationArtifactSchema,
  automationScriptViewSchema,
  automationScriptSummarySchema,
  automationScheduleSchema,
  automationInstanceReadyRunSchema,
  type BatchAction,
  type AutomationDryRunResult,
  type AutomationJobView,
  type AutomationJobSummary,
  type AutomationArtifact,
  type AutomationScriptView,
  type AutomationScriptSummary,
  type AutomationSchedule,
  type CreateAutomationScheduleRequest,
  type AutomationInstanceReadyRun,
  agentRunViewSchema,
  agentRunSummarySchema,
  materializeAgentRunResultSchema,
  type AgentRunView,
  type AgentRunSummary,
  type MaterializeAgentRunResult,
  licenseFileSchema,
  licenseStatusSchema,
  mobileConfigSchema,
  mobileDiagnosticsEntrySchema,
  mobilePairingCreateResponseSchema,
  mobilePairingStatusSchema,
  mobileSettingsUpdateSchema,
  type LicenseFile,
  type LicenseStatus,
  type MobileConfig,
  type MobileDiagnosticsEntry,
  type MobilePairingCreateResponse,
  type MobilePairingStatus,
  type MobileSettingsUpdate,
} from "@redroid/shared";
import { devPreviewResponse } from "./dev-preview.js";
import { withoutRetiredServices } from "./features/controller/ported/lib/dashboard.js";
import i18n from "./i18n.js";

export class PlatformApiError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}

/**
 * The server's message, or local copy for a code the platform only words in
 * Chinese (`platformError.<code>`), so the English console does not show it.
 */
export const platformErrorMessage = (code: string, message: string): string =>
  i18n.exists(`platformError.${code}`)
    ? i18n.t(`platformError.${code}`)
    : message;

let latestCsrfToken: string | null = null;
let sessionRequest: Promise<AuthContext> | null = null;
let csrfRefreshRequest: Promise<string> | null = null;

const parseAuthContext = (value: unknown): AuthContext => {
  const envelope = value as { data?: unknown };
  const context = authContextSchema.parse(envelope.data);
  latestCsrfToken = context.csrfToken;
  return context;
};

const fetchSessionContext = async (): Promise<AuthContext> => {
  const preview = devPreviewResponse("/api/v1/auth/session");
  if (preview !== undefined) return parseAuthContext(preview);
  const response = await fetch("/api/v1/auth/session", {
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
  });
  const body: unknown = await response.json();
  if (!response.ok) {
    const parsed = apiErrorSchema.parse(body);
    throw new PlatformApiError(
      platformErrorMessage(parsed.error.code, parsed.error.message),
      parsed.error.code,
    );
  }
  return parseAuthContext(body);
};

const refreshCsrfToken = async (): Promise<string> => {
  csrfRefreshRequest ??= fetchSessionContext()
    .then((context) => context.csrfToken)
    .finally(() => {
      csrfRefreshRequest = null;
    });
  return csrfRefreshRequest;
};

/**
 * The server rotates the CSRF token on every session read, so the value any
 * component captured at mount goes stale. These two let the ported Controller
 * client recover the same way `request` does instead of failing the mutation.
 */
export const currentCsrfToken = (): string | null => latestCsrfToken;
export const refreshCsrf = (): Promise<string> => refreshCsrfToken();

const request = async (
  path: string,
  init?: RequestInit,
  retryCsrf = true,
): Promise<unknown> => {
  const preview = devPreviewResponse(path, init);
  if (preview !== undefined) return preview;
  const headers = new Headers(init?.headers);
  if (!headers.has("Content-Type"))
    headers.set("Content-Type", "application/json");
  if (headers.has("X-CSRF-Token") && latestCsrfToken)
    headers.set("X-CSRF-Token", latestCsrfToken);
  const response = await fetch(path, {
    ...init,
    credentials: "same-origin",
    headers,
  });
  const body: unknown = await response.json();
  if (!response.ok) {
    const parsed = apiErrorSchema.parse(body);
    if (
      retryCsrf &&
      parsed.error.code === "CSRF_INVALID" &&
      headers.has("X-CSRF-Token")
    ) {
      const retryHeaders = new Headers(headers);
      retryHeaders.set("X-CSRF-Token", await refreshCsrfToken());
      return request(path, { ...init, headers: retryHeaders }, false);
    }
    throw new PlatformApiError(
      platformErrorMessage(parsed.error.code, parsed.error.message),
      parsed.error.code,
    );
  }
  return body;
};

export const getSession = async (): Promise<AuthContext> => {
  sessionRequest ??= fetchSessionContext().finally(() => {
    sessionRequest = null;
  });
  return sessionRequest;
};

export const login = async (credentials: LoginRequest): Promise<AuthContext> =>
  parseAuthContext(
    await request("/api/v1/auth/login", {
      method: "POST",
      body: JSON.stringify(credentials),
    }),
  );

export const logout = async (csrfToken: string): Promise<void> => {
  await request("/api/v1/auth/logout", {
    method: "POST",
    headers: { "X-CSRF-Token": csrfToken },
    body: "{}",
  });
};

const dataFrom = (value: unknown): unknown =>
  (value as { data?: unknown }).data;

const mutationHeaders = (csrfToken: string, idempotencyKey?: string) => ({
  "X-CSRF-Token": csrfToken,
  ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
});

export const listPoolInstances = async (): Promise<PoolInstance[]> =>
  poolInstanceSchema.array().parse(
    (
      dataFrom(await request("/api/v1/pool/instances")) as {
        instances?: unknown;
      }
    ).instances,
  );

export const listGroups = async (): Promise<GroupSummary[]> =>
  groupSummarySchema
    .array()
    .parse(
      (dataFrom(await request("/api/v1/groups")) as { groups?: unknown })
        .groups,
    );

export const getGroup = async (groupId: string): Promise<GroupSummary> =>
  groupSummarySchema.parse(
    dataFrom(await request(`/api/v1/groups/${encodeURIComponent(groupId)}`)),
  );

export const createGroup = async (
  input: GroupWriteRequest,
  csrfToken: string,
  idempotencyKey: string,
): Promise<GroupSummary> =>
  groupSummarySchema.parse(
    dataFrom(
      await request("/api/v1/groups", {
        method: "POST",
        headers: mutationHeaders(csrfToken, idempotencyKey),
        body: JSON.stringify(groupWriteRequestSchema.parse(input)),
      }),
    ),
  );

export const updateGroup = async (
  groupId: string,
  input: GroupWriteRequest,
  version: string,
  csrfToken: string,
  idempotencyKey: string,
): Promise<GroupSummary> =>
  groupSummarySchema.parse(
    dataFrom(
      await request(`/api/v1/groups/${encodeURIComponent(groupId)}`, {
        method: "PATCH",
        headers: {
          ...mutationHeaders(csrfToken, idempotencyKey),
          "If-Match": version,
        },
        body: JSON.stringify(groupWriteRequestSchema.parse(input)),
      }),
    ),
  );

export const deleteGroup = async (
  groupId: string,
  csrfToken: string,
  idempotencyKey: string,
): Promise<void> => {
  await request(`/api/v1/groups/${encodeURIComponent(groupId)}`, {
    method: "DELETE",
    headers: mutationHeaders(csrfToken, idempotencyKey),
    body: JSON.stringify({ confirm: groupId }),
  });
};

export const listBookings = async (): Promise<BookingSummary[]> =>
  bookingSummarySchema
    .array()
    .parse(
      (dataFrom(await request("/api/v1/bookings")) as { bookings?: unknown })
        .bookings,
    );

export const listControlSessions = async (): Promise<ControlSession[]> =>
  controlSessionSchema.array().parse(
    (
      dataFrom(await request("/api/v1/control-sessions")) as {
        sessions?: unknown;
      }
    ).sessions,
  );

export const listAutomationJobs = async (): Promise<AutomationJobSummary[]> =>
  automationJobSummarySchema.array().parse(
    (
      dataFrom(await request("/api/v1/automation/jobs")) as {
        jobs?: unknown;
      }
    ).jobs,
  );

export const getAutomationJob = async (
  jobId: string,
): Promise<AutomationJobView> =>
  automationJobViewSchema.parse(
    dataFrom(
      await request(`/api/v1/automation/jobs/${encodeURIComponent(jobId)}`),
    ),
  );

export const listAutomationJobArtifacts = async (
  jobId: string,
): Promise<AutomationArtifact[]> =>
  automationArtifactSchema
    .array()
    .parse(
      (
        dataFrom(
          await request(
            `/api/v1/automation/jobs/${encodeURIComponent(jobId)}/artifacts`,
          ),
        ) as { artifacts?: unknown }
      ).artifacts,
    );

export const createAutomationJob = async (
  body: {
    instanceIds: string[];
    action: BatchAction;
    includeUnknown?: boolean;
  },
  csrfToken: string,
  idempotencyKey: string,
): Promise<AutomationJobView> =>
  automationJobViewSchema.parse(
    dataFrom(
      await request("/api/v1/automation/jobs", {
        method: "POST",
        headers: mutationHeaders(csrfToken, idempotencyKey),
        body: JSON.stringify(createAutomationJobRequestSchema.parse(body)),
      }),
    ),
  );

export const listAgentModelConfigs = async (): Promise<AgentModelConfig[]> =>
  agentModelConfigSchema.array().parse(
    (
      dataFrom(await request("/api/v1/agent/model-configs")) as {
        configs?: unknown;
      }
    ).configs,
  );

/** The API key goes up once; responses only ever carry its mask. */
export const createAgentModelConfig = async (
  body: {
    name: string;
    provider: "anthropic" | "openai-compatible";
    modelId: string;
    endpoint?: string;
    apiKey: string;
  },
  csrfToken: string,
): Promise<AgentModelConfig> =>
  agentModelConfigSchema.parse(
    dataFrom(
      await request("/api/v1/agent/model-configs", {
        method: "POST",
        headers: mutationHeaders(csrfToken),
        body: JSON.stringify(createAgentModelConfigRequestSchema.parse(body)),
      }),
    ),
  );

export const updateAgentModelConfig = async (
  id: string,
  body: { name?: string; modelId?: string; apiKey?: string },
  csrfToken: string,
): Promise<AgentModelConfig> =>
  agentModelConfigSchema.parse(
    dataFrom(
      await request(`/api/v1/agent/model-configs/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: mutationHeaders(csrfToken),
        body: JSON.stringify(updateAgentModelConfigRequestSchema.parse(body)),
      }),
    ),
  );

export const deleteAgentModelConfig = async (
  id: string,
  csrfToken: string,
): Promise<void> => {
  await request(`/api/v1/agent/model-configs/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: mutationHeaders(csrfToken),
  });
};

export type ApiTokenSummary = ReturnType<typeof apiTokenSummarySchema.parse>;
export type ApiTokenCreated = ReturnType<typeof apiTokenCreatedSchema.parse>;

export const listApiTokens = async (): Promise<ApiTokenSummary[]> =>
  apiTokenSummarySchema
    .array()
    .parse(
      (dataFrom(await request("/api/v1/api-tokens")) as { tokens?: unknown })
        .tokens,
    );

/** The raw token is in the response once; the server keeps only its hash. */
export const createApiToken = async (
  body: { name: string; scopes: string[]; expiresAt: string | null },
  csrfToken: string,
): Promise<ApiTokenCreated> => {
  // A readable message rather than a ZodError dump, which the toast showed as
  // a blob of JSON that read as "nothing happened".
  const parsed = apiTokenCreateSchema.safeParse(body);
  if (!parsed.success)
    throw new Error(
      `令牌参数无效：${parsed.error.issues
        .map((issue) => `${issue.path.join(".")} ${issue.message}`)
        .join("；")}`,
    );
  return apiTokenCreatedSchema.parse(
    dataFrom(
      await request("/api/v1/api-tokens", {
        method: "POST",
        headers: mutationHeaders(csrfToken),
        body: JSON.stringify(parsed.data),
      }),
    ),
  );
};

export const revokeApiToken = async (
  id: string,
  csrfToken: string,
): Promise<void> => {
  await request(`/api/v1/api-tokens/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: mutationHeaders(csrfToken),
  });
};

/**
 * Uploads an APK or file for batch jobs. The bytes are the request body, so a
 * large APK streams instead of being base64-inflated into JSON.
 */
export const uploadAutomationContent = async (
  file: File,
  kind: "apk" | "file",
  csrfToken: string,
): Promise<AutomationContentView> =>
  automationContentSchema.parse(
    dataFrom(
      await request(`/api/v1/automation/contents?kind=${kind}`, {
        method: "POST",
        headers: {
          ...mutationHeaders(csrfToken),
          "Content-Type": "application/octet-stream",
          "X-File-Name": encodeURIComponent(file.name),
        },
        body: file,
      }),
    ),
  );

export const dryRunAutomationJob = async (
  body: { instanceIds: string[]; action: BatchAction },
  csrfToken: string,
): Promise<AutomationDryRunResult> =>
  automationDryRunResultSchema.parse(
    dataFrom(
      await request("/api/v1/automation/dry-run", {
        method: "POST",
        headers: mutationHeaders(csrfToken),
        body: JSON.stringify(body),
      }),
    ),
  );

export const retryFailedAutomationJob = async (
  jobId: string,
  csrfToken: string,
): Promise<AutomationJobView> =>
  automationJobViewSchema.parse(
    dataFrom(
      await request(
        `/api/v1/automation/jobs/${encodeURIComponent(jobId)}/retry-failed`,
        {
          method: "POST",
          headers: mutationHeaders(csrfToken),
          body: "{}",
        },
      ),
    ),
  );

export const cancelAutomationJob = async (
  jobId: string,
  csrfToken: string,
): Promise<void> => {
  await request(`/api/v1/automation/jobs/${encodeURIComponent(jobId)}/cancel`, {
    method: "POST",
    headers: mutationHeaders(csrfToken),
    body: "{}",
  });
};

export const listAgentRuns = async (): Promise<AgentRunSummary[]> =>
  agentRunSummarySchema.array().parse(
    (
      dataFrom(await request("/api/v1/agent/runs")) as {
        runs?: unknown;
      }
    ).runs,
  );

export const getAgentRun = async (runId: string): Promise<AgentRunView> =>
  agentRunViewSchema.parse(
    dataFrom(await request(`/api/v1/agent/runs/${encodeURIComponent(runId)}`)),
  );

export const cancelAgentRun = async (
  runId: string,
  csrfToken: string,
): Promise<AgentRunView> =>
  agentRunViewSchema.parse(
    dataFrom(
      await request(`/api/v1/agent/runs/${encodeURIComponent(runId)}/cancel`, {
        method: "POST",
        headers: mutationHeaders(csrfToken),
        body: "{}",
      }),
    ),
  );

export const takeoverAgentRun = async (
  runId: string,
  csrfToken: string,
): Promise<AgentRunView> =>
  agentRunViewSchema.parse(
    dataFrom(
      await request(
        `/api/v1/agent/runs/${encodeURIComponent(runId)}/takeover`,
        {
          method: "POST",
          headers: mutationHeaders(csrfToken),
          body: "{}",
        },
      ),
    ),
  );

export const materializeAgentRun = async (
  runId: string,
  csrfToken: string,
): Promise<MaterializeAgentRunResult> =>
  materializeAgentRunResultSchema.parse(
    dataFrom(
      await request(
        `/api/v1/agent/runs/${encodeURIComponent(runId)}/materialize`,
        {
          method: "POST",
          headers: mutationHeaders(csrfToken),
          body: "{}",
        },
      ),
    ),
  );

export const listAutomationScripts = async (): Promise<
  AutomationScriptSummary[]
> =>
  automationScriptSummarySchema.array().parse(
    (
      dataFrom(await request("/api/v1/automation/scripts")) as {
        scripts?: unknown;
      }
    ).scripts,
  );

export const getAutomationScript = async (
  scriptId: string,
): Promise<AutomationScriptView> =>
  automationScriptViewSchema.parse(
    dataFrom(
      await request(
        `/api/v1/automation/scripts/${encodeURIComponent(scriptId)}`,
      ),
    ),
  );

export const createAutomationScript = async (
  definition: unknown,
  csrfToken: string,
): Promise<AutomationScriptView> =>
  automationScriptViewSchema.parse(
    dataFrom(
      await request("/api/v1/automation/scripts", {
        method: "POST",
        headers: mutationHeaders(csrfToken),
        body: JSON.stringify(
          createAutomationScriptRequestSchema.parse({ definition }),
        ),
      }),
    ),
  );

export const createAutomationScriptVersion = async (
  scriptId: string,
  definition: unknown,
  csrfToken: string,
): Promise<AutomationScriptView> =>
  automationScriptViewSchema.parse(
    dataFrom(
      await request(
        `/api/v1/automation/scripts/${encodeURIComponent(scriptId)}/versions`,
        {
          method: "POST",
          headers: mutationHeaders(csrfToken),
          body: JSON.stringify(
            createAutomationScriptVersionRequestSchema.parse({ definition }),
          ),
        },
      ),
    ),
  );

export const publishAutomationScript = async (
  scriptId: string,
  version: number,
  csrfToken: string,
): Promise<AutomationScriptView> =>
  automationScriptViewSchema.parse(
    dataFrom(
      await request(
        `/api/v1/automation/scripts/${encodeURIComponent(scriptId)}/publish`,
        {
          method: "POST",
          headers: mutationHeaders(csrfToken),
          body: JSON.stringify(
            publishAutomationScriptRequestSchema.parse({ version }),
          ),
        },
      ),
    ),
  );

/** Soft delete; refused with 409 while an active schedule uses the script. */
export const deleteAutomationScript = async (
  scriptId: string,
  csrfToken: string,
): Promise<void> => {
  await request(`/api/v1/automation/scripts/${encodeURIComponent(scriptId)}`, {
    method: "DELETE",
    headers: mutationHeaders(csrfToken),
  });
};

export const runAutomationScript = async (
  scriptId: string,
  instanceIds: readonly string[],
  csrfToken: string,
  idempotencyKey: string,
): Promise<AutomationJobView> =>
  automationJobViewSchema.parse(
    dataFrom(
      await request(
        `/api/v1/automation/scripts/${encodeURIComponent(scriptId)}/run`,
        {
          method: "POST",
          headers: mutationHeaders(csrfToken, idempotencyKey),
          body: JSON.stringify(
            runAutomationScriptRequestSchema.parse({ instanceIds }),
          ),
        },
      ),
    ),
  );

export const listAutomationSchedules = async (): Promise<
  AutomationSchedule[]
> =>
  automationScheduleSchema.array().parse(
    (
      dataFrom(await request("/api/v1/automation/schedules")) as {
        schedules?: unknown;
      }
    ).schedules,
  );

export const createAutomationSchedule = async (
  body: CreateAutomationScheduleRequest,
  csrfToken: string,
): Promise<AutomationSchedule> =>
  automationScheduleSchema.parse(
    dataFrom(
      await request("/api/v1/automation/schedules", {
        method: "POST",
        headers: mutationHeaders(csrfToken),
        body: JSON.stringify(createAutomationScheduleRequestSchema.parse(body)),
      }),
    ),
  );

export const deleteAutomationSchedule = async (
  scheduleId: string,
  csrfToken: string,
): Promise<void> => {
  await request(
    `/api/v1/automation/schedules/${encodeURIComponent(scheduleId)}`,
    { method: "DELETE", headers: mutationHeaders(csrfToken) },
  );
};

export const getInstanceReadyRun = async (
  instanceId: string,
): Promise<AutomationInstanceReadyRun | null> =>
  automationInstanceReadyRunSchema
    .nullable()
    .parse(
      (
        dataFrom(
          await request(
            `/api/v1/automation/instances/${encodeURIComponent(instanceId)}/ready-run`,
          ),
        ) as { run?: unknown }
      ).run ?? null,
    );

export const acquireControl = async (
  instanceId: string,
  csrfToken: string,
  idempotencyKey: string,
): Promise<ControlSession> =>
  controlSessionSchema.parse(
    dataFrom(
      await request("/api/v1/control-sessions", {
        method: "POST",
        headers: mutationHeaders(csrfToken, idempotencyKey),
        body: JSON.stringify(
          createControlSessionRequestSchema.parse({
            instanceId,
            mode: "control",
            requestedCapabilities: [],
          }),
        ),
      }),
    ),
  );

export const heartbeatControl = async (
  sessionId: string,
  csrfToken: string,
) => {
  await request(
    `/api/v1/control-sessions/${encodeURIComponent(sessionId)}/heartbeat`,
    {
      method: "POST",
      headers: mutationHeaders(csrfToken),
      body: "{}",
    },
  );
};

export const issueControlTicket = async (
  sessionId: string,
  csrfToken: string,
  capabilities: WorkspaceCapability[],
): Promise<ControlTicket> =>
  controlTicketSchema.parse(
    dataFrom(
      await request(
        `/api/v1/control-sessions/${encodeURIComponent(sessionId)}/ticket`,
        {
          method: "POST",
          headers: mutationHeaders(csrfToken),
          body: JSON.stringify({ capabilities }),
        },
      ),
    ),
  );

export const getRemoteWorkspace = async (
  sessionId: string,
): Promise<WorkspaceSession> =>
  workspaceSessionSchema.parse(
    dataFrom(
      await request(
        `/api/v1/control-sessions/${encodeURIComponent(sessionId)}/workspace`,
      ),
    ),
  );

/**
 * The remote ADB endpoint is a property of the control session, so it is a
 * plain REST call rather than a workspace socket command: the CLI reaches the
 * same route, and closing the console does not revoke it.
 */
export const openRemoteAdb = async (
  sessionId: string,
  csrfToken: string,
): Promise<RemoteAdbEndpoint> =>
  remoteAdbEndpointSchema.parse(
    dataFrom(
      await request(
        `/api/v1/control-sessions/${encodeURIComponent(sessionId)}/remote-adb`,
        { method: "POST", headers: mutationHeaders(csrfToken) },
      ),
    ),
  );

export const readRemoteAdb = async (
  sessionId: string,
): Promise<RemoteAdbState> =>
  remoteAdbStateSchema.parse(
    dataFrom(
      await request(
        `/api/v1/control-sessions/${encodeURIComponent(sessionId)}/remote-adb`,
      ),
    ),
  );

export const listRemoteAdb = async (): Promise<RemoteAdbList> =>
  remoteAdbListSchema.parse(dataFrom(await request("/api/v1/remote-adb")));

/** Pins the endpoint open with no deadline, or unpins it with a fresh one. */
export const setRemoteAdbPermanent = async (
  sessionId: string,
  permanent: boolean,
  csrfToken: string,
): Promise<RemoteAdbState> =>
  remoteAdbStateSchema.parse(
    dataFrom(
      await request(
        `/api/v1/control-sessions/${encodeURIComponent(sessionId)}/remote-adb/permanent`,
        {
          method: "PUT",
          headers: mutationHeaders(csrfToken),
          body: JSON.stringify({ permanent }),
        },
      ),
    ),
  );

export const closeRemoteAdb = async (sessionId: string, csrfToken: string) => {
  await request(
    `/api/v1/control-sessions/${encodeURIComponent(sessionId)}/remote-adb`,
    { method: "DELETE", headers: mutationHeaders(csrfToken) },
  );
};

export const readLicense = async (): Promise<LicenseStatus> =>
  licenseStatusSchema.parse(dataFrom(await request("/api/v1/license")));

export const importLicense = async (
  file: LicenseFile,
  csrfToken: string,
): Promise<LicenseStatus> =>
  licenseStatusSchema.parse(
    dataFrom(
      await request("/api/v1/license", {
        method: "PUT",
        headers: mutationHeaders(csrfToken),
        body: JSON.stringify(licenseFileSchema.parse(file)),
      }),
    ),
  );

export const readMobileConfig = async (): Promise<MobileConfig> =>
  mobileConfigSchema.parse(dataFrom(await request("/api/v1/mobile/config")));

export const readMobileSettings = async (): Promise<MobileSettingsUpdate> =>
  mobileSettingsUpdateSchema.parse(
    dataFrom(await request("/api/v1/mobile/settings")),
  );

export const writeMobileSettings = async (
  input: MobileSettingsUpdate,
  csrfToken: string,
): Promise<MobileSettingsUpdate> =>
  mobileSettingsUpdateSchema.parse(
    dataFrom(
      await request("/api/v1/mobile/settings", {
        method: "PUT",
        headers: mutationHeaders(csrfToken),
        body: JSON.stringify(mobileSettingsUpdateSchema.parse(input)),
      }),
    ),
  );

export const createMobilePairing = async (
  csrfToken: string,
): Promise<MobilePairingCreateResponse> =>
  mobilePairingCreateResponseSchema.parse(
    dataFrom(
      await request("/api/v1/mobile/pairings", {
        method: "POST",
        headers: mutationHeaders(csrfToken),
        body: "{}",
      }),
    ),
  );

export const readMobilePairing = async (
  pairingId: string,
): Promise<MobilePairingStatus> =>
  mobilePairingStatusSchema.parse(
    dataFrom(
      await request(`/api/v1/mobile/pairings/${encodeURIComponent(pairingId)}`),
    ),
  );

export const listMobileDiagnostics = async (): Promise<
  MobileDiagnosticsEntry[]
> =>
  mobileDiagnosticsEntrySchema
    .array()
    .parse(dataFrom(await request("/api/v1/mobile/diagnostics")));

export const readSystemSettings = async (): Promise<SystemSettings> =>
  systemSettingsSchema.parse(
    dataFrom(await request("/api/v1/system/settings")),
  );

export const writeSystemSettings = async (
  input: { adbLease: AdbLeaseSettings },
  csrfToken: string,
): Promise<SystemSettings> =>
  systemSettingsSchema.parse(
    dataFrom(
      await request("/api/v1/system/settings", {
        method: "PUT",
        headers: mutationHeaders(csrfToken),
        body: JSON.stringify(input),
      }),
    ),
  );

export const reprobeWorkspaceCapabilities = async (
  sessionId: string,
  csrfToken: string,
): Promise<WorkspaceSession> =>
  workspaceSessionSchema.parse(
    dataFrom(
      await request(
        `/api/v1/control-sessions/${encodeURIComponent(sessionId)}/capabilities:reprobe`,
        { method: "POST", headers: mutationHeaders(csrfToken) },
      ),
    ),
  );

export const uploadWorkspaceApk = (
  sessionId: string,
  ticket: ControlTicket,
  file: File,
  launch: boolean,
  onProgress: (loaded: number, total: number) => void,
  signal: AbortSignal,
): Promise<{ uploadRef: string; size: number; state: "uploaded" }> =>
  new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `/bridge/v1/control/${encodeURIComponent(sessionId)}/apk`);
    xhr.withCredentials = true;
    xhr.setRequestHeader("Authorization", `Redroid-Ticket ${ticket.value}`);
    xhr.setRequestHeader(
      "Content-Type",
      file.type || "application/octet-stream",
    );
    xhr.setRequestHeader("X-File-Name", encodeURIComponent(file.name));
    xhr.setRequestHeader("X-Launch", String(launch));
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded, event.total);
    };
    const abort = () => xhr.abort();
    signal.addEventListener("abort", abort, { once: true });
    xhr.onerror = () =>
      reject(
        new PlatformApiError(
          i18n.t("workspace.apk.uploadFailed"),
          "STF_COMMAND_FAILED",
        ),
      );
    xhr.onabort = () =>
      reject(
        new PlatformApiError(
          i18n.t("workspace.apk.uploadCanceled"),
          "TRANSFER_CANCELED",
        ),
      );
    xhr.onload = () => {
      signal.removeEventListener("abort", abort);
      let payload: unknown;
      try {
        payload = JSON.parse(xhr.responseText);
      } catch {
        reject(
          new PlatformApiError(
            i18n.t("workspace.apk.uploadUnrecognized"),
            "STF_COMMAND_FAILED",
          ),
        );
        return;
      }
      if (xhr.status < 200 || xhr.status >= 300) {
        const parsed = apiErrorSchema.safeParse(payload);
        reject(
          new PlatformApiError(
            parsed.success
              ? parsed.data.error.message
              : i18n.t("workspace.apk.uploadFailed"),
            parsed.success ? parsed.data.error.code : "STF_COMMAND_FAILED",
          ),
        );
        return;
      }
      const data = (payload as { data?: unknown }).data as
        { uploadRef?: unknown; size?: unknown; state?: unknown } | undefined;
      if (
        typeof data?.uploadRef !== "string" ||
        typeof data.size !== "number" ||
        data.state !== "uploaded"
      ) {
        reject(
          new PlatformApiError(
            i18n.t("workspace.apk.uploadContractMismatch"),
            "STF_COMMAND_FAILED",
          ),
        );
        return;
      }
      resolve({
        uploadRef: data.uploadRef,
        size: data.size,
        state: data.state,
      });
    };
    xhr.send(file);
  });

/**
 * Streams one file onto the device. The bridge pushes the body straight into an
 * adb sync transfer, so the browser sends the raw bytes with the destination in
 * headers rather than a multipart envelope, and XHR is used for the upload
 * progress `fetch` still cannot report.
 */
export const uploadWorkspaceFile = (
  sessionId: string,
  ticket: ControlTicket,
  directory: string,
  file: File,
  onProgress: (loaded: number, total: number) => void,
  signal: AbortSignal,
): Promise<{ path: string; size: number; state: "uploaded" }> =>
  new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(
      "POST",
      `/bridge/v1/control/${encodeURIComponent(sessionId)}/file`,
    );
    xhr.withCredentials = true;
    xhr.setRequestHeader("Authorization", `Redroid-Ticket ${ticket.value}`);
    xhr.setRequestHeader(
      "Content-Type",
      file.type || "application/octet-stream",
    );
    xhr.setRequestHeader("X-File-Name", encodeURIComponent(file.name));
    xhr.setRequestHeader("X-Target-Dir", encodeURIComponent(directory));
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded, event.total);
    };
    const abort = () => xhr.abort();
    signal.addEventListener("abort", abort, { once: true });
    xhr.onerror = () =>
      reject(
        new PlatformApiError(
          i18n.t("workspace.files.uploadFailed"),
          "STF_COMMAND_FAILED",
        ),
      );
    xhr.onabort = () =>
      reject(
        new PlatformApiError(
          i18n.t("workspace.files.uploadCanceled"),
          "TRANSFER_CANCELED",
        ),
      );
    xhr.onload = () => {
      signal.removeEventListener("abort", abort);
      let payload: unknown;
      try {
        payload = JSON.parse(xhr.responseText);
      } catch {
        reject(
          new PlatformApiError(
            i18n.t("workspace.files.uploadUnrecognized"),
            "STF_COMMAND_FAILED",
          ),
        );
        return;
      }
      if (xhr.status < 200 || xhr.status >= 300) {
        const parsed = apiErrorSchema.safeParse(payload);
        reject(
          new PlatformApiError(
            parsed.success
              ? parsed.data.error.message
              : i18n.t("workspace.files.uploadFailed"),
            parsed.success ? parsed.data.error.code : "STF_COMMAND_FAILED",
          ),
        );
        return;
      }
      const data = (payload as { data?: unknown }).data as
        { path?: unknown; size?: unknown; state?: unknown } | undefined;
      if (
        typeof data?.path !== "string" ||
        typeof data.size !== "number" ||
        data.state !== "uploaded"
      ) {
        reject(
          new PlatformApiError(
            i18n.t("workspace.files.uploadContractMismatch"),
            "STF_COMMAND_FAILED",
          ),
        );
        return;
      }
      resolve({ path: data.path, size: data.size, state: data.state });
    };
    xhr.send(file);
  });

export const releaseControl = async (sessionId: string, csrfToken: string) => {
  await request(`/api/v1/control-sessions/${encodeURIComponent(sessionId)}`, {
    method: "DELETE",
    headers: mutationHeaders(csrfToken),
    body: "{}",
  });
};

export const forceReleaseControl = async (
  sessionId: string,
  reason: string,
  csrfToken: string,
) => {
  await request(
    `/api/v1/control-sessions/${encodeURIComponent(sessionId)}/actions/force-release`,
    {
      method: "POST",
      headers: mutationHeaders(csrfToken),
      body: JSON.stringify({ confirm: sessionId, reason }),
    },
  );
};

export const listAdbPublicKeys = async (): Promise<AdbPublicKeySummary[]> =>
  adbPublicKeySummarySchema
    .array()
    .parse(
      (dataFrom(await request("/api/v1/adb-public-keys")) as { keys?: unknown })
        .keys,
    );

export const addAdbPublicKey = async (
  input: AdbPublicKeyCreate,
  csrfToken: string,
): Promise<AdbPublicKeySummary> =>
  adbPublicKeySummarySchema.parse(
    dataFrom(
      await request("/api/v1/adb-public-keys", {
        method: "POST",
        headers: mutationHeaders(csrfToken),
        body: JSON.stringify(adbPublicKeyCreateSchema.parse(input)),
      }),
    ),
  );

export const deleteAdbPublicKey = async (id: string, csrfToken: string) => {
  await request(`/api/v1/adb-public-keys/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: mutationHeaders(csrfToken),
  });
};

export const changePassword = async (
  input: ChangePasswordRequest,
  csrfToken: string,
): Promise<void> => {
  await request("/api/v1/auth/change-password", {
    method: "POST",
    headers: { "X-CSRF-Token": csrfToken },
    body: JSON.stringify(input),
  });
};

export const listUsers = async (): Promise<UserSummary[]> =>
  userSummarySchema
    .array()
    .parse(
      (dataFrom(await request("/api/v1/users")) as { users?: unknown }).users,
    );

export const createUser = async (
  input: CreateUserRequest,
  csrfToken: string,
): Promise<UserSummary> =>
  userSummarySchema.parse(
    dataFrom(
      await request("/api/v1/users", {
        method: "POST",
        headers: { "X-CSRF-Token": csrfToken },
        body: JSON.stringify(input),
      }),
    ),
  );

export const resetUserPassword = async (
  userId: string,
  reason: string,
  csrfToken: string,
): Promise<string> =>
  temporaryCredentialSchema.parse(
    dataFrom(
      await request(
        `/api/v1/users/${encodeURIComponent(userId)}/actions/reset-password`,
        {
          method: "POST",
          headers: { "X-CSRF-Token": csrfToken },
          body: JSON.stringify({ reason }),
        },
      ),
    ),
  ).temporaryPassword;

export const disableUser = async (
  userId: string,
  reason: string,
  csrfToken: string,
): Promise<void> => {
  await request(`/api/v1/users/${encodeURIComponent(userId)}/actions/disable`, {
    method: "POST",
    headers: { "X-CSRF-Token": csrfToken },
    body: JSON.stringify({ reason }),
  });
};

export const enableUser = async (
  userId: string,
  reason: string,
  csrfToken: string,
): Promise<void> => {
  await request(`/api/v1/users/${encodeURIComponent(userId)}/actions/enable`, {
    method: "POST",
    headers: { "X-CSRF-Token": csrfToken },
    body: JSON.stringify({ reason }),
  });
};

export const deleteUser = async (
  userId: string,
  reason: string,
  csrfToken: string,
): Promise<void> => {
  await request(`/api/v1/users/${encodeURIComponent(userId)}`, {
    method: "DELETE",
    headers: { "X-CSRF-Token": csrfToken },
    body: JSON.stringify({ reason }),
  });
};

export const assignUserRoles = async (
  userId: string,
  roleIds: string[],
  csrfToken: string,
): Promise<void> => {
  await request(`/api/v1/users/${encodeURIComponent(userId)}/roles`, {
    method: "PUT",
    headers: { "X-CSRF-Token": csrfToken },
    body: JSON.stringify({ roleIds }),
  });
};

export const listRoles = async (): Promise<RoleSummary[]> =>
  roleSummarySchema
    .array()
    .parse(
      (dataFrom(await request("/api/v1/roles")) as { roles?: unknown }).roles,
    );

export const createRole = async (
  input: CreateRoleRequest,
  csrfToken: string,
): Promise<RoleSummary> =>
  roleSummarySchema.parse(
    dataFrom(
      await request("/api/v1/roles", {
        method: "POST",
        headers: { "X-CSRF-Token": csrfToken },
        body: JSON.stringify(input),
      }),
    ),
  );

export const listPermissions = async (): Promise<PermissionSummary[]> =>
  permissionSummarySchema.array().parse(
    (
      dataFrom(await request("/api/v1/permissions")) as {
        permissions?: unknown;
      }
    ).permissions,
  );

export const createPermission = async (
  input: CreatePermissionRequest,
  csrfToken: string,
): Promise<PermissionSummary> =>
  permissionSummarySchema.parse(
    dataFrom(
      await request("/api/v1/permissions", {
        method: "POST",
        headers: { "X-CSRF-Token": csrfToken },
        body: JSON.stringify(input),
      }),
    ),
  );

export const updateRole = async (
  roleId: string,
  input: UpdateRoleRequest,
  csrfToken: string,
): Promise<RoleSummary> =>
  roleSummarySchema.parse(
    dataFrom(
      await request(`/api/v1/roles/${encodeURIComponent(roleId)}`, {
        method: "PATCH",
        headers: { "X-CSRF-Token": csrfToken },
        body: JSON.stringify(input),
      }),
    ),
  );

export const listMenus = async (): Promise<MenuSummary[]> =>
  menuSummarySchema
    .array()
    .parse(
      (dataFrom(await request("/api/v1/menus")) as { menus?: unknown }).menus,
    );

export const createMenu = async (
  input: CreateMenuRequest,
  csrfToken: string,
): Promise<MenuSummary> =>
  menuSummarySchema.parse(
    dataFrom(
      await request("/api/v1/menus", {
        method: "POST",
        headers: { "X-CSRF-Token": csrfToken },
        body: JSON.stringify(input),
      }),
    ),
  );

export const updateMenu = async (
  menuId: string,
  input: UpdateMenuRequest,
  csrfToken: string,
): Promise<MenuSummary> =>
  menuSummarySchema.parse(
    dataFrom(
      await request(`/api/v1/menus/${encodeURIComponent(menuId)}`, {
        method: "PATCH",
        headers: { "X-CSRF-Token": csrfToken },
        body: JSON.stringify(input),
      }),
    ),
  );

export const listAuditEvents = async (): Promise<AuditEventSummary[]> =>
  auditEventSummarySchema
    .array()
    .parse(
      (dataFrom(await request("/api/v1/audit-events")) as { events?: unknown })
        .events,
    );

export const listLoginEvents = async (): Promise<LoginEventSummary[]> =>
  loginEventSummarySchema
    .array()
    .parse(
      (dataFrom(await request("/api/v1/login-events")) as { events?: unknown })
        .events,
    );

export const getControllerDashboard = async () =>
  withoutRetiredServices(
    controllerDashboardSchema.parse(
      dataFrom(await request("/api/v1/controller/dashboard")),
    ),
  );
export const listControllerInstances = async () =>
  controllerInstanceSchema.array().parse(
    (
      dataFrom(await request("/api/v1/controller/instances")) as {
        instances?: unknown;
      }
    ).instances,
  );
export const getControllerInstance = async (id: string) =>
  controllerInstanceSchema.parse(
    dataFrom(
      await request(`/api/v1/controller/instances/${encodeURIComponent(id)}`),
    ),
  );
export const getControllerCatalog = async () =>
  controllerCatalogSchema.parse(
    dataFrom(await request("/api/v1/controller/catalog")),
  );
export const listControllerImageCandidates = async () =>
  controllerImageCandidateSchema
    .array()
    .parse(
      (
        dataFrom(
          await request("/api/v1/controller/catalog/image-candidates"),
        ) as { candidates?: unknown }
      ).candidates,
    );
export const listControllerRedroidImages = async () =>
  controllerRedroidImageSchema
    .array()
    .parse(
      (
        dataFrom(
          await request("/api/v1/controller/catalog/redroid-images"),
        ) as { images?: unknown }
      ).images,
    );
export interface ControllerOperationFilters {
  status?: "queued" | "running" | "retry" | "succeeded" | "failed" | "canceled";
  type?:
    "create" | "start" | "stop" | "reset" | "rebuild" | "delete" | "reclaim";
  instanceId?: string;
}
export const listControllerOperations = async (
  page = 1,
  pageSize = 20,
  filters: ControllerOperationFilters = {},
) => {
  const query = new URLSearchParams({
    page: String(page),
    pageSize: String(pageSize),
  });
  if (filters.status) query.set("status", filters.status);
  if (filters.type) query.set("type", filters.type);
  if (filters.instanceId) query.set("instanceId", filters.instanceId);
  const body = (await request(`/api/v1/controller/operations?${query}`)) as {
    data?: { operations?: unknown };
    pagination?: unknown;
  };
  return {
    operations: controllerOperationSchema.array().parse(body.data?.operations),
    pagination: controllerPaginationSchema.parse(body.pagination),
  };
};
export const getControllerOperation = async (id: string) =>
  controllerOperationSchema.parse(
    dataFrom(
      await request(`/api/v1/controller/operations/${encodeURIComponent(id)}`),
    ),
  );
export type ControllerQuarantineStatus =
  "reserved" | "moved" | "cleaning" | "cleaned" | "failed";
export const listControllerQuarantines = async (
  status?: ControllerQuarantineStatus,
) =>
  controllerQuarantineSchema
    .array()
    .parse(
      (
        dataFrom(
          await request(
            `/api/v1/controller/quarantines${status ? `?status=${encodeURIComponent(status)}` : ""}`,
          ),
        ) as { quarantines?: unknown }
      ).quarantines,
    );
export const listControllerAudit = async () =>
  controllerAuditSchema.array().parse(
    (
      dataFrom(await request("/api/v1/controller/audit")) as {
        events?: unknown;
      }
    ).events,
  );

const controllerMutation = async (
  path: string,
  method: "POST" | "PATCH" | "PUT",
  body: unknown,
  csrfToken: string,
  idempotencyKey: string,
): Promise<unknown> =>
  dataFrom(
    await request(path, {
      method,
      headers: {
        "X-CSRF-Token": csrfToken,
        "Idempotency-Key": idempotencyKey,
      },
      body: JSON.stringify(body),
    }),
  );

export const createControllerInstance = async (
  body: {
    imageId: string;
    resourceProfileId: string;
    proxyProfileId?: string;
    publish: boolean;
    automaticReclaim?: boolean;
    ttlSeconds?: number;
  },
  csrfToken: string,
  idempotencyKey: string,
) =>
  controllerProvisionResultSchema.parse(
    await controllerMutation(
      "/api/v1/controller/instances",
      "POST",
      body,
      csrfToken,
      idempotencyKey,
    ),
  );

export const renameControllerInstance = async (
  id: string,
  displayName: string,
  expectedUpdatedAt: string,
  csrfToken: string,
  idempotencyKey: string,
) =>
  controllerInstanceSchema.parse(
    await controllerMutation(
      `/api/v1/controller/instances/${encodeURIComponent(id)}`,
      "PATCH",
      { displayName, expectedUpdatedAt },
      csrfToken,
      idempotencyKey,
    ),
  );

export type ControllerLifecycleAction =
  "start" | "stop" | "reset" | "rebuild" | "delete";
export const runControllerInstanceAction = async (
  id: string,
  action: ControllerLifecycleAction,
  body: {
    expectedUpdatedAt: string;
    confirm?: string;
    acknowledgeDataLoss?: boolean;
    resetData?: boolean;
  },
  csrfToken: string,
  idempotencyKey: string,
) =>
  controllerOperationTicketSchema.parse(
    await controllerMutation(
      `/api/v1/controller/instances/${encodeURIComponent(id)}/actions/${action}`,
      "POST",
      body,
      csrfToken,
      idempotencyKey,
    ),
  );

export const renewControllerLease = async (
  id: string,
  ttlSeconds: number,
  expectedUpdatedAt: string,
  csrfToken: string,
  idempotencyKey: string,
) =>
  controllerInstanceSchema.parse(
    await controllerMutation(
      `/api/v1/controller/instances/${encodeURIComponent(id)}/lease/renew`,
      "POST",
      { ttlSeconds, expectedUpdatedAt },
      csrfToken,
      idempotencyKey,
    ),
  );

export const cancelControllerOperation = async (
  id: string,
  csrfToken: string,
  idempotencyKey: string,
) =>
  controllerOperationSchema.parse(
    await controllerMutation(
      `/api/v1/controller/operations/${encodeURIComponent(id)}/cancel`,
      "POST",
      {},
      csrfToken,
      idempotencyKey,
    ),
  );

export const requeueControllerQuarantine = async (
  id: string,
  resetFailureBudget: boolean,
  csrfToken: string,
  idempotencyKey: string,
): Promise<void> => {
  await controllerMutation(
    `/api/v1/controller/quarantines/${encodeURIComponent(id)}/requeue`,
    "POST",
    { confirm: id, resetFailureBudget },
    csrfToken,
    idempotencyKey,
  );
};

export const pullControllerImage = async (
  reference: string,
  csrfToken: string,
  idempotencyKey: string,
) =>
  controllerImagePullSchema.parse(
    await controllerMutation(
      "/api/v1/controller/catalog/image-pulls",
      "POST",
      { reference },
      csrfToken,
      idempotencyKey,
    ),
  );

export const upsertControllerCatalogEntry = async (
  section: "images" | "resourceProfiles" | "proxyProfiles",
  id: string,
  body: unknown,
  csrfToken: string,
  idempotencyKey: string,
) => {
  const routes = {
    images: "images",
    resourceProfiles: "resource-profiles",
    proxyProfiles: "proxy-profiles",
  } as const;
  const schemas = {
    images: controllerCatalogSchema.shape.images.element,
    resourceProfiles: controllerCatalogSchema.shape.resourceProfiles.element,
    proxyProfiles: controllerCatalogSchema.shape.proxyProfiles.element,
  } as const;
  return schemas[section].parse(
    await controllerMutation(
      `/api/v1/controller/catalog/${routes[section]}/${encodeURIComponent(id)}`,
      "PUT",
      body,
      csrfToken,
      idempotencyKey,
    ),
  );
};
