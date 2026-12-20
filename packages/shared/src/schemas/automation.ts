import { z } from "zod";

const packageNameSchema = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+$/, "不是合法的包名");
const settingsKeySchema = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_.]*$/, "不是合法的 settings 键名");
const settingsValueSchema = z
  .string()
  .refine(
    (value) => !/[;|&$`\n<>]/.test(value),
    "settings 值含有 shell 元字符",
  );

export const batchActionSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("app.install"),
      contentId: z.uuid(),
    })
    .strict(),
  z
    .object({
      type: z.literal("app.uninstall"),
      packageName: packageNameSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("app.launch"),
      packageName: packageNameSchema,
      /** Start from the app's root screen instead of resuming where it was. */
      clearTask: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("app.stop"),
      packageName: packageNameSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("file.push"),
      contentId: z.uuid(),
      remotePath: z.string().min(1),
    })
    .strict(),
  z
    .object({
      type: z.literal("settings.set"),
      namespace: z.enum(["system", "secure", "global"]),
      key: settingsKeySchema,
      value: settingsValueSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("screenshot.capture"),
      label: z.string().min(1).max(128).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("device.reboot"),
    })
    .strict(),
]);

export const createAutomationJobRequestSchema = z
  .object({
    instanceIds: z.array(z.string().min(1)).min(1).max(200),
    action: batchActionSchema,
    includeUnknown: z.boolean().optional(),
  })
  .strict();

export const automationDryRunRequestSchema = z
  .object({
    instanceIds: z.array(z.string().min(1)).min(1).max(200),
    action: batchActionSchema,
  })
  .strict();

export const automationDryRunClassSchema = z.enum([
  "executable",
  "inapplicable",
  "unknown",
]);

export const automationDryRunTargetSchema = z
  .object({
    instanceId: z.string().min(1),
    reason: z.string().min(1),
  })
  .strict();

export const automationDryRunResultSchema = z
  .object({
    executable: z.array(z.string().min(1)),
    inapplicable: z.array(automationDryRunTargetSchema),
    unknown: z.array(automationDryRunTargetSchema),
  })
  .strict();

export const automationJobStatusSchema = z.enum([
  "queued",
  "running",
  "partial",
  "succeeded",
  "failed",
  "cancelled",
]);

export const automationTaskErrorCodeSchema = z.enum([
  "DEVICE_BUSY",
  "LEASE_TIMEOUT",
  "FORBIDDEN",
  "UNSUPPORTED",
  "TIMEOUT",
  "STEP_FAILED",
]);

export const automationTaskRunSchema = z
  .object({
    id: z.uuid(),
    jobId: z.uuid(),
    instanceId: z.string().min(1),
    hostId: z.string(),
    attempt: z.number().int(),
    status: automationJobStatusSchema,
    errorCode: automationTaskErrorCodeSchema.nullable(),
    /** Why a failed task failed (device output such as pm install's). */
    errorMessage: z.string().nullable().optional(),
    startedAt: z.string().nullable(),
    finishedAt: z.string().nullable(),
    createdAt: z.string(),
  })
  .strict();

export const automationQueueSchema = z
  .object({
    depth: z.number().int().nonnegative(),
    globalRunning: z.number().int().nonnegative(),
    hostRunning: z.record(z.string(), z.number().int().nonnegative()),
  })
  .strict();

/**
 * The script a `script.run` job executes (`action` is null for those). The
 * name is looked up at read time and is null once the script is deleted.
 */
export const automationJobScriptSchema = z
  .object({
    id: z.uuid(),
    version: z.number().int().positive(),
    name: z.string().nullable(),
  })
  .strict();

/** Per-device outcome counts, so a list can say "3 devices · 2 ok 1 failed". */
export const automationJobTaskCountsSchema = z
  .object({
    queued: z.number().int().nonnegative(),
    running: z.number().int().nonnegative(),
    succeeded: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    cancelled: z.number().int().nonnegative(),
  })
  .strict();

export const automationJobViewSchema = z
  .object({
    id: z.uuid(),
    status: automationJobStatusSchema,
    actorUserId: z.uuid(),
    ownerUserId: z.uuid(),
    action: batchActionSchema.nullable(),
    script: automationJobScriptSchema.nullable().optional(),
    createdAt: z.string().optional(),
    finishedAt: z.string().nullable().optional(),
    taskRuns: z.array(automationTaskRunSchema),
    queue: automationQueueSchema,
  })
  .strict();

export const automationJobSummarySchema = z
  .object({
    id: z.uuid(),
    status: automationJobStatusSchema,
    action: batchActionSchema.nullable(),
    script: automationJobScriptSchema.nullable().optional(),
    actorUserId: z.uuid(),
    createdAt: z.string(),
    finishedAt: z.string().nullable(),
    taskCount: z.number().int().nonnegative(),
    taskCounts: automationJobTaskCountsSchema.optional(),
  })
  .strict();

export const automationArtifactKindSchema = z.enum([
  "screenshot",
  "ui-tree",
  "shell",
]);

export const automationArtifactStatusSchema = z.enum(["available", "expired"]);

export const automationArtifactSchema = z
  .object({
    id: z.uuid(),
    jobId: z.uuid(),
    taskRunId: z.uuid().nullable(),
    kind: automationArtifactKindSchema,
    fileName: z.string().min(1).max(255),
    contentType: z.string().min(1).max(128),
    sizeBytes: z.number().int().nonnegative(),
    status: automationArtifactStatusSchema,
    expiresAt: z.string(),
    createdAt: z.string(),
    retentionMs: z.number().int().positive(),
  })
  .strict();

export const automationScheduleTriggerSchema = z.enum([
  "cron",
  "instance.ready",
]);
export const automationScheduleStatusSchema = z.enum(["active", "suspended"]);

export const automationScheduleSchema = z
  .object({
    id: z.uuid(),
    scriptId: z.uuid(),
    scriptVersionId: z.uuid().nullable(),
    trigger: automationScheduleTriggerSchema,
    cron: z.string(),
    timeZone: z.string().min(1),
    instanceIds: z.array(z.string().min(1)),
    status: automationScheduleStatusSchema,
    ownerUserId: z.uuid(),
    nextRunAt: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .strict();

export const createAutomationScheduleRequestSchema = z
  .object({
    scriptId: z.uuid(),
    version: z.number().int().positive().optional(),
    trigger: automationScheduleTriggerSchema,
    cron: z.string().min(1).optional(),
    timeZone: z.string().min(1),
    instanceIds: z.array(z.string().min(1)).optional(),
  })
  .strict();

export const automationInstanceReadyRunSchema = z
  .object({
    instanceId: z.string().min(1),
    scheduleId: z.uuid(),
    jobId: z.uuid(),
    jobStatus: automationJobStatusSchema,
    scriptId: z.uuid(),
    createdAt: z.string(),
  })
  .strict();

export type BatchAction = z.infer<typeof batchActionSchema>;
export type CreateAutomationJobRequest = z.infer<
  typeof createAutomationJobRequestSchema
>;
export type AutomationDryRunRequest = z.infer<
  typeof automationDryRunRequestSchema
>;
export type AutomationJobView = z.infer<typeof automationJobViewSchema>;
export type AutomationJobSummary = z.infer<typeof automationJobSummarySchema>;
export type AutomationArtifact = z.infer<typeof automationArtifactSchema>;
export type AutomationArtifactKind = z.infer<
  typeof automationArtifactKindSchema
>;
export type AutomationSchedule = z.infer<typeof automationScheduleSchema>;
export type CreateAutomationScheduleRequest = z.infer<
  typeof createAutomationScheduleRequestSchema
>;

export const automationWebhookEventSchema = z.enum([
  "job.succeeded",
  "job.failed",
  "job.partial",
  "job.cancelled",
]);

export const automationContentKindSchema = z.enum(["apk", "file"]);

/** A file uploaded to the platform for jobs (not bound to any device). */
export const automationContentSchema = z
  .object({
    id: z.uuid(),
    ownerUserId: z.uuid(),
    kind: automationContentKindSchema,
    fileName: z.string().min(1).max(255),
    sizeBytes: z.number().int().positive(),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    expiresAt: z.string(),
    createdAt: z.string(),
  })
  .strict();

export type AutomationContentView = z.infer<typeof automationContentSchema>;

export const automationWebhookSchema = z
  .object({
    id: z.uuid(),
    url: z.string().min(1).max(2048),
    events: z.array(automationWebhookEventSchema),
    ownerUserId: z.uuid(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .strict();

export const automationWebhookCreatedSchema = automationWebhookSchema
  .extend({
    secret: z.string().min(32),
  })
  .strict();

export const createAutomationWebhookRequestSchema = z
  .object({
    url: z.string().min(1).max(2048),
    events: z.array(automationWebhookEventSchema).min(1).optional(),
  })
  .strict();

export type AutomationWebhookEvent = z.infer<
  typeof automationWebhookEventSchema
>;
export type AutomationWebhook = z.infer<typeof automationWebhookSchema>;
export type AutomationWebhookCreated = z.infer<
  typeof automationWebhookCreatedSchema
>;
export type CreateAutomationWebhookRequest = z.infer<
  typeof createAutomationWebhookRequestSchema
>;
export type AutomationInstanceReadyRun = z.infer<
  typeof automationInstanceReadyRunSchema
>;
export type AutomationDryRunResult = z.infer<
  typeof automationDryRunResultSchema
>;

const SHELL_META = /[;|&$`\n<>]/;
const KEY_ALIASES = new Set([
  "back",
  "home",
  "menu",
  "enter",
  "delete",
  "backspace",
  "tab",
  "space",
  "escape",
  "power",
  "recents",
  "volume_up",
  "volume_down",
  "search",
  "up",
  "down",
  "left",
  "right",
]);

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const devicePathSchema = z
  .string()
  .min(1)
  .refine(
    (value) => value.startsWith("/") && !value.split("/").includes(".."),
    "不是合法的设备路径",
  );
const permissionNameSchema = packageNameSchema;
const coordinateSchema = z.number().int().min(0).max(20_000);
const timeoutMsSchema = z.number().int().positive();
const thresholdSchema = z.number().min(0).max(1);
const matchAreaSchema = z
  .object({
    x: coordinateSchema,
    y: coordinateSchema,
    width: z.number().int().positive().max(20_000),
    height: z.number().int().positive().max(20_000),
  })
  .strict();
const matchMethodSchema = z.enum(["template", "feature"]);
const ocrSourceSchema = z
  .object({
    text: z.string().min(1).optional(),
    textContains: z.string().min(1).optional(),
    textMatches: z.string().min(1).optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.text !== undefined ||
      value.textContains !== undefined ||
      value.textMatches !== undefined,
    "ocr:text 需要 text / textContains / textMatches 之一",
  );
const keySchema = z
  .string()
  .min(1)
  .refine((name) => {
    if (KEY_ALIASES.has(name.trim().toLowerCase())) return true;
    const raw = name.trim().toUpperCase();
    return /^KEYCODE_[A-Z0-9_]+$/.test(raw) || /^[0-9]{1,4}$/.test(raw);
  }, "无法识别的按键");
const shellArgSchema = z
  .string()
  .refine((value) => !SHELL_META.test(value), "shell 参数含有元字符");

export type ScriptSelector = {
  text?: string;
  textContains?: string;
  textMatches?: string;
  resourceId?: string;
  description?: string;
  descriptionContains?: string;
  descriptionMatches?: string;
  className?: string;
  packageName?: string;
  clickable?: boolean;
  enabled?: boolean;
  checkable?: boolean;
  scrollable?: boolean;
  index?: number;
  child?: ScriptSelector;
  sibling?: ScriptSelector;
  ocr?: {
    text?: string;
    textContains?: string;
    textMatches?: string;
  };
};

export const selectorSchema: z.ZodType<ScriptSelector> = z.lazy(() =>
  z
    .object({
      text: z.string().optional(),
      textContains: z.string().optional(),
      textMatches: z.string().optional(),
      resourceId: z.string().optional(),
      description: z.string().optional(),
      descriptionContains: z.string().optional(),
      descriptionMatches: z.string().optional(),
      className: z.string().optional(),
      packageName: z.string().optional(),
      clickable: z.boolean().optional(),
      enabled: z.boolean().optional(),
      checkable: z.boolean().optional(),
      scrollable: z.boolean().optional(),
      index: z.number().int().optional(),
      child: selectorSchema.optional(),
      sibling: selectorSchema.optional(),
      ocr: ocrSourceSchema.optional(),
    })
    .strict()
    .refine((value) => Object.keys(value).length > 0, "选择器不能为空"),
);

const paramNameSchema = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "不是合法的参数名");

export const scriptParamSchema = z.discriminatedUnion("type", [
  z
    .object({
      name: paramNameSchema,
      type: z.literal("string"),
      required: z.boolean().optional(),
      default: z.string().optional(),
      description: z.string().optional(),
    })
    .strict(),
  z
    .object({
      name: paramNameSchema,
      type: z.literal("int"),
      required: z.boolean().optional(),
      default: z.number().int().optional(),
      description: z.string().optional(),
    })
    .strict(),
  z
    .object({
      name: paramNameSchema,
      type: z.literal("enum"),
      values: z.array(z.string().min(1)).min(1),
      required: z.boolean().optional(),
      default: z.string().optional(),
      description: z.string().optional(),
    })
    .strict()
    .superRefine((value, ctx) => {
      if (value.default !== undefined && !value.values.includes(value.default))
        ctx.addIssue({
          code: "custom",
          message: `枚举默认值不在 values 中：${value.default}`,
        });
    }),
  z
    .object({
      name: paramNameSchema,
      type: z.literal("packageName"),
      required: z.boolean().optional(),
      default: packageNameSchema.optional(),
      description: z.string().optional(),
    })
    .strict(),
  z
    .object({
      name: paramNameSchema,
      type: z.literal("devicePath"),
      required: z.boolean().optional(),
      default: devicePathSchema.optional(),
      description: z.string().optional(),
    })
    .strict(),
  z
    .object({
      name: paramNameSchema,
      type: z.literal("content"),
      required: z.boolean().optional(),
      default: z.uuid().optional(),
      description: z.string().optional(),
    })
    .strict(),
]);

export const scriptStepPolicySchema = z
  .object({
    onFailure: z.enum(["abort", "continue", "retry"]),
    retry: z
      .object({
        times: z.number().int().min(1).max(5),
        backoffMs: z.number().int().min(0),
      })
      .strict()
      .optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.onFailure === "retry" && value.retry === undefined)
      ctx.addIssue({
        code: "custom",
        message: "onFailure=retry 时必须提供 retry",
      });
  });

export const scriptWatcherSchema = z
  .object({
    name: z.string().min(1),
    when: selectorSchema,
    do: z.discriminatedUnion("type", [
      z
        .object({
          type: z.literal("click"),
          selector: selectorSchema,
        })
        .strict(),
      z
        .object({
          type: z.literal("key"),
          key: keySchema,
        })
        .strict(),
    ]),
  })
  .strict();

const uiClickSchema = z
  .object({
    id: z.string().min(1),
    type: z.literal("ui.click"),
    selector: selectorSchema,
    timeoutMs: timeoutMsSchema.optional(),
  })
  .strict();
const uiSetTextSchema = z
  .object({
    id: z.string().min(1),
    type: z.literal("ui.setText"),
    selector: selectorSchema,
    value: z.string(),
    timeoutMs: timeoutMsSchema.optional(),
  })
  .strict();
const uiWaitForSchema = z
  .object({
    id: z.string().min(1),
    type: z.literal("ui.waitFor"),
    selector: selectorSchema,
    timeoutMs: timeoutMsSchema.optional(),
  })
  .strict();
const uiWaitGoneSchema = z
  .object({
    id: z.string().min(1),
    type: z.literal("ui.waitGone"),
    selector: selectorSchema,
    timeoutMs: timeoutMsSchema.optional(),
  })
  .strict();
const uiScrollToSchema = z
  .object({
    id: z.string().min(1),
    type: z.literal("ui.scrollTo"),
    selector: selectorSchema,
    timeoutMs: timeoutMsSchema.optional(),
  })
  .strict();
const inputTapSchema = z
  .object({
    id: z.string().min(1),
    type: z.literal("input.tap"),
    x: coordinateSchema,
    y: coordinateSchema,
  })
  .strict();
const inputSwipeSchema = z
  .object({
    id: z.string().min(1),
    type: z.literal("input.swipe"),
    x1: coordinateSchema,
    y1: coordinateSchema,
    x2: coordinateSchema,
    y2: coordinateSchema,
    durationMs: timeoutMsSchema.optional(),
  })
  .strict();
const inputKeySchema = z
  .object({
    id: z.string().min(1),
    type: z.literal("input.key"),
    key: keySchema,
  })
  .strict();
const appLaunchSchema = z
  .object({
    id: z.string().min(1),
    type: z.literal("app.launch"),
    packageName: packageNameSchema,
    /** Start from the app's root screen instead of resuming where it was. */
    clearTask: z.boolean().optional(),
  })
  .strict();
const appStopSchema = z
  .object({
    id: z.string().min(1),
    type: z.literal("app.stop"),
    packageName: packageNameSchema,
  })
  .strict();
const appInstallSchema = z
  .object({
    id: z.string().min(1),
    type: z.literal("app.install"),
    contentId: z.uuid(),
  })
  .strict();
const appUninstallSchema = z
  .object({
    id: z.string().min(1),
    type: z.literal("app.uninstall"),
    packageName: packageNameSchema,
  })
  .strict();
const appGrantSchema = z
  .object({
    id: z.string().min(1),
    type: z.literal("app.grant"),
    packageName: packageNameSchema,
    permission: permissionNameSchema,
  })
  .strict();
const appClearDataSchema = z
  .object({
    id: z.string().min(1),
    type: z.literal("app.clearData"),
    packageName: packageNameSchema,
  })
  .strict();
const filePushSchema = z
  .object({
    id: z.string().min(1),
    type: z.literal("file.push"),
    contentId: z.uuid(),
    remotePath: devicePathSchema,
  })
  .strict();
const shellOneshotSchema = z
  .object({
    id: z.string().min(1),
    type: z.literal("shell.oneshot"),
    template: z.string().min(1),
    args: z.record(z.string(), shellArgSchema),
  })
  .strict();
const settingsSetSchema = z
  .object({
    id: z.string().min(1),
    type: z.literal("settings.set"),
    namespace: z.enum(["system", "secure", "global"]),
    key: settingsKeySchema,
    value: settingsValueSchema,
  })
  .strict();
const screenshotCaptureSchema = z
  .object({
    id: z.string().min(1),
    type: z.literal("screenshot.capture"),
    label: z.string().min(1).max(128).optional(),
  })
  .strict();
const waitDelaySchema = z
  .object({
    id: z.string().min(1),
    type: z.literal("wait.delay"),
    ms: z.number().int().min(0).max(3_600_000),
  })
  .strict();
const waitReadySchema = z
  .object({
    id: z.string().min(1),
    type: z.literal("wait.ready"),
    timeoutMs: timeoutMsSchema.optional(),
  })
  .strict();
const agentStepSchema = z
  .object({
    id: z.string().min(1),
    type: z.literal("agent"),
    goal: z.string().min(1),
    maxSteps: z.number().int().positive().optional(),
    allowDestructive: z.boolean().optional(),
  })
  .strict();
const imageWaitForSchema = z
  .object({
    id: z.string().min(1),
    type: z.literal("image.waitFor"),
    templateContentId: z.uuid(),
    method: matchMethodSchema.optional(),
    threshold: thresholdSchema.optional(),
    timeoutMs: timeoutMsSchema.optional(),
    area: matchAreaSchema.optional(),
  })
  .strict();
const imageClickSchema = z
  .object({
    id: z.string().min(1),
    type: z.literal("image.click"),
    templateContentId: z.uuid(),
    method: matchMethodSchema.optional(),
    threshold: thresholdSchema.optional(),
    timeoutMs: timeoutMsSchema.optional(),
    area: matchAreaSchema.optional(),
  })
  .strict();
const ocrWaitForSchema = z
  .object({
    id: z.string().min(1),
    type: z.literal("ocr.waitFor"),
    ocr: ocrSourceSchema,
    threshold: thresholdSchema.optional(),
    timeoutMs: timeoutMsSchema.optional(),
    area: matchAreaSchema.optional(),
  })
  .strict();
const ocrClickSchema = z
  .object({
    id: z.string().min(1),
    type: z.literal("ocr.click"),
    ocr: ocrSourceSchema,
    threshold: thresholdSchema.optional(),
    timeoutMs: timeoutMsSchema.optional(),
    area: matchAreaSchema.optional(),
  })
  .strict();

/**
 * The workspace quick-launch buttons (system settings, Wi-Fi, app list, ...).
 * Mirrors SETTINGS_SHORTCUT_IDS in @redroid/redroid-contract, which holds what each
 * opens; a platform test keeps the two lists equal.
 */
export const SYSTEM_OPEN_TARGETS = [
  "system-settings",
  "wifi",
  "app-list",
  "permissions",
  "developer-options",
  "app-store",
  "browser",
  "files",
] as const;

const systemOpenSchema = z
  .object({
    id: z.string().min(1),
    type: z.literal("system.open"),
    target: z.enum(SYSTEM_OPEN_TARGETS),
  })
  .strict();

const LEAF_STEP_SCHEMAS = {
  "ui.click": uiClickSchema,
  "ui.setText": uiSetTextSchema,
  "ui.waitFor": uiWaitForSchema,
  "ui.waitGone": uiWaitGoneSchema,
  "ui.scrollTo": uiScrollToSchema,
  "input.tap": inputTapSchema,
  "input.swipe": inputSwipeSchema,
  "input.key": inputKeySchema,
  "app.launch": appLaunchSchema,
  "app.stop": appStopSchema,
  "system.open": systemOpenSchema,
  "app.install": appInstallSchema,
  "app.uninstall": appUninstallSchema,
  "app.grant": appGrantSchema,
  "app.clearData": appClearDataSchema,
  "file.push": filePushSchema,
  "shell.oneshot": shellOneshotSchema,
  "settings.set": settingsSetSchema,
  "screenshot.capture": screenshotCaptureSchema,
  "wait.delay": waitDelaySchema,
  "wait.ready": waitReadySchema,
  agent: agentStepSchema,
  "image.waitFor": imageWaitForSchema,
  "image.click": imageClickSchema,
  "ocr.waitFor": ocrWaitForSchema,
  "ocr.click": ocrClickSchema,
} as const;

export const SCRIPT_STEP_TYPES = [
  ...Object.keys(LEAF_STEP_SCHEMAS),
  "control.ifExists",
  "control.repeat",
] as const;

const SCRIPT_STEP_TYPE_SET = new Set<string>(SCRIPT_STEP_TYPES);

export type ScriptStepPolicy = z.infer<typeof scriptStepPolicySchema>;
export type ScriptParam = z.infer<typeof scriptParamSchema>;
export type ScriptWatcher = z.infer<typeof scriptWatcherSchema>;

type LeafStep = z.infer<
  (typeof LEAF_STEP_SCHEMAS)[keyof typeof LEAF_STEP_SCHEMAS]
>;

export type ScriptStep =
  | LeafStep
  | {
      id: string;
      type: "control.ifExists";
      selector: ScriptSelector;
      then: ScriptStep[];
      else?: ScriptStep[];
    }
  | {
      id: string;
      type: "control.repeat";
      times: number;
      steps: ScriptStep[];
    };

export type ScriptStepWithPolicy = ScriptStep & { policy?: ScriptStepPolicy };

export type ScriptDefinition = {
  name: string;
  description?: string;
  params: ScriptParam[];
  steps: ScriptStepWithPolicy[];
  watchers?: ScriptWatcher[];
};

export class ScriptDefinitionError extends Error {
  constructor(
    message: string,
    readonly stepId?: string,
  ) {
    super(message);
    this.name = "ScriptDefinitionError";
  }
}

const issueMessage = (error: z.ZodError): string =>
  error.issues[0]?.message ?? "脚本定义无效";

const parsePolicy = (
  raw: unknown,
  stepId: string,
): ScriptStepPolicy | undefined => {
  if (raw === undefined) return undefined;
  const parsed = scriptStepPolicySchema.safeParse(raw);
  if (!parsed.success)
    throw new ScriptDefinitionError(
      `${issueMessage(parsed.error)}（step id: ${stepId}）`,
      stepId,
    );
  return parsed.data;
};

const parseStepList = (
  raw: unknown,
  depth: number,
  insideRepeat: boolean,
  parentId: string,
): ScriptStepWithPolicy[] => {
  if (!Array.isArray(raw) || raw.length === 0)
    throw new ScriptDefinitionError(
      `步骤列表不能为空（step id: ${parentId}）`,
      parentId,
    );
  return raw.map((item) => parseScriptStep(item, depth, insideRepeat));
};

export const parseScriptStep = (
  raw: unknown,
  depth = 0,
  insideRepeat = false,
): ScriptStepWithPolicy => {
  if (!isPlainObject(raw)) throw new ScriptDefinitionError("步骤必须是对象");
  const id = raw.id;
  if (typeof id !== "string" || id.trim().length === 0)
    throw new ScriptDefinitionError("步骤缺少 id");
  if (depth > 3)
    throw new ScriptDefinitionError(`嵌套深度超过 3（step id: ${id}）`, id);
  const type = raw.type;
  if (typeof type !== "string" || !SCRIPT_STEP_TYPE_SET.has(type))
    throw new ScriptDefinitionError(
      `未知步骤类型 ${String(type)}（step id: ${id}）`,
      id,
    );
  const policy = parsePolicy(raw.policy, id);
  const withPolicy = <T extends ScriptStep>(
    step: T,
  ): T & { policy?: ScriptStepPolicy } => (policy ? { ...step, policy } : step);

  if (type === "control.ifExists") {
    const selector = selectorSchema.safeParse(raw.selector);
    if (!selector.success)
      throw new ScriptDefinitionError(
        `${issueMessage(selector.error)}（step id: ${id}）`,
        id,
      );
    return withPolicy({
      id,
      type,
      selector: selector.data,
      then: parseStepList(raw.then, depth + 1, insideRepeat, id),
      ...(raw.else === undefined
        ? {}
        : { else: parseStepList(raw.else, depth + 1, insideRepeat, id) }),
    });
  }

  if (type === "control.repeat") {
    if (insideRepeat)
      throw new ScriptDefinitionError(
        `control.repeat 不得嵌套 control.repeat（step id: ${id}）`,
        id,
      );
    if (
      typeof raw.times !== "number" ||
      !Number.isInteger(raw.times) ||
      raw.times < 1
    )
      throw new ScriptDefinitionError(
        `control.repeat times 必须是正整数（step id: ${id}）`,
        id,
      );
    if (raw.times > 50)
      throw new ScriptDefinitionError(
        `control.repeat times 不能超过 50（step id: ${id}）`,
        id,
      );
    return withPolicy({
      id,
      type,
      times: raw.times,
      steps: parseStepList(raw.steps, depth + 1, true, id),
    });
  }

  const { policy: _policy, ...rest } = raw;
  const schema = LEAF_STEP_SCHEMAS[type as keyof typeof LEAF_STEP_SCHEMAS];
  const parsed = schema.safeParse(rest);
  if (!parsed.success)
    throw new ScriptDefinitionError(
      `${issueMessage(parsed.error)}（step id: ${id}）`,
      id,
    );
  return withPolicy(parsed.data);
};

export const parseScriptDefinition = (input: unknown): ScriptDefinition => {
  if (!isPlainObject(input))
    throw new ScriptDefinitionError("脚本定义必须是对象");
  const { steps, watchers, ...header } = input;
  const parsedHeader = z
    .object({
      name: z.string().min(1).max(128),
      description: z.string().max(4000).optional(),
      params: z.array(scriptParamSchema).default([]),
    })
    .strict()
    .safeParse(header);
  if (!parsedHeader.success)
    throw new ScriptDefinitionError(issueMessage(parsedHeader.error));
  const names = new Set<string>();
  for (const param of parsedHeader.data.params) {
    if (names.has(param.name))
      throw new ScriptDefinitionError(`参数名重复：${param.name}`);
    names.add(param.name);
  }
  const parsedWatchers =
    watchers === undefined
      ? undefined
      : (() => {
          const parsed = z.array(scriptWatcherSchema).safeParse(watchers);
          if (!parsed.success)
            throw new ScriptDefinitionError(issueMessage(parsed.error));
          return parsed.data;
        })();
  return {
    ...parsedHeader.data,
    steps: parseStepList(steps, 0, false, "root"),
    ...(parsedWatchers ? { watchers: parsedWatchers } : {}),
  };
};

export const scriptRequiresShellPermission = (
  definition: ScriptDefinition,
): boolean => {
  const walk = (steps: readonly ScriptStepWithPolicy[]): boolean =>
    steps.some((step) => {
      if (step.type === "shell.oneshot") return true;
      if (step.type === "control.ifExists")
        return walk(step.then) || (step.else ? walk(step.else) : false);
      if (step.type === "control.repeat") return walk(step.steps);
      return false;
    });
  return walk(definition.steps);
};

export const scriptDefinitionInputSchema = z
  .object({
    name: z.string().min(1).max(128),
    description: z.string().max(4000).optional(),
    params: z.array(scriptParamSchema).optional(),
    steps: z.array(z.unknown()).min(1),
    watchers: z.array(z.unknown()).optional(),
  })
  .strict();

export const createAutomationScriptRequestSchema = z
  .object({
    definition: scriptDefinitionInputSchema,
  })
  .strict();

export const createAutomationScriptVersionRequestSchema = z
  .object({
    definition: scriptDefinitionInputSchema,
  })
  .strict();

export const publishAutomationScriptRequestSchema = z
  .object({
    version: z.number().int().positive(),
  })
  .strict();

export const runAutomationScriptRequestSchema = z
  .object({
    instanceIds: z.array(z.string().min(1)).min(1).max(200),
  })
  .strict();

export const automationScriptLifecycleSchema = z.enum(["draft", "published"]);

export const automationScriptVersionSchema = z
  .object({
    id: z.uuid(),
    version: z.number().int().positive(),
    status: automationScriptLifecycleSchema,
    definition: scriptDefinitionInputSchema,
    publishedAt: z.string().nullable(),
    createdByUserId: z.uuid(),
    createdAt: z.string(),
  })
  .strict();

export const automationScriptViewSchema = z
  .object({
    id: z.uuid(),
    name: z.string().min(1),
    description: z.string().nullable(),
    status: automationScriptLifecycleSchema,
    ownerUserId: z.uuid(),
    createdByUserId: z.uuid(),
    createdAt: z.string(),
    updatedAt: z.string(),
    versions: z.array(automationScriptVersionSchema),
  })
  .strict();

export const automationScriptSummarySchema = z
  .object({
    id: z.uuid(),
    name: z.string().min(1),
    description: z.string().nullable(),
    status: automationScriptLifecycleSchema,
    ownerUserId: z.uuid(),
    latestVersion: z.number().int().nonnegative(),
    publishedVersion: z.number().int().positive().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .strict();

export type CreateAutomationScriptRequest = z.infer<
  typeof createAutomationScriptRequestSchema
>;
export type RunAutomationScriptRequest = z.infer<
  typeof runAutomationScriptRequestSchema
>;
export type AutomationScriptView = z.infer<typeof automationScriptViewSchema>;
export type AutomationScriptSummary = z.infer<
  typeof automationScriptSummarySchema
>;

export const agentModelProviderSchema = z.enum([
  "anthropic",
  "openai-compatible",
]);

export const agentModelConfigSchema = z
  .object({
    id: z.uuid(),
    name: z.string().min(1).max(128),
    provider: agentModelProviderSchema,
    modelId: z.string().min(1).max(128),
    endpoint: z.string().nullable(),
    apiKeyMask: z.string().min(1),
    ownerUserId: z.uuid(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .strict();

export const createAgentModelConfigRequestSchema = z
  .object({
    name: z.string().min(1).max(128),
    provider: agentModelProviderSchema,
    modelId: z.string().min(1).max(128),
    endpoint: z.string().url().max(2048).optional(),
    apiKey: z.string().min(16).max(4096),
  })
  .strict();

export const updateAgentModelConfigRequestSchema = z
  .object({
    name: z.string().min(1).max(128).optional(),
    provider: agentModelProviderSchema.optional(),
    modelId: z.string().min(1).max(128).optional(),
    endpoint: z.union([z.string().url().max(2048), z.null()]).optional(),
    apiKey: z.string().min(16).max(4096).optional(),
  })
  .strict();

export type AgentModelConfig = z.infer<typeof agentModelConfigSchema>;
export type CreateAgentModelConfigRequest = z.infer<
  typeof createAgentModelConfigRequestSchema
>;
export type UpdateAgentModelConfigRequest = z.infer<
  typeof updateAgentModelConfigRequestSchema
>;

/**
 * What someone starting a run may see of a model config: enough to pick one,
 * none of the endpoint or key material that agent:model:manage guards.
 */
export const agentModelChoiceSchema = z
  .object({
    id: z.uuid(),
    name: z.string().min(1).max(128),
    modelId: z.string().min(1).max(128),
  })
  .strict();

export type AgentModelChoice = z.infer<typeof agentModelChoiceSchema>;

export const agentRunStatusSchema = z.enum([
  "queued",
  "running",
  "partial",
  "succeeded",
  "failed",
  "cancelled",
  "budget_exhausted",
  "paused",
]);

export const agentRunStepViewSchema = z
  .object({
    sequence: z.number().int().nonnegative(),
    toolName: z.string().nullable(),
    input: z.unknown().nullable(),
    output: z.unknown().nullable(),
    thinkingSummary: z.string().nullable(),
    resultSummary: z.string().nullable(),
    screenshotRef: z.string().nullable(),
    status: z.enum(["queued", "running", "succeeded", "failed"]),
    errorMessage: z.string().nullable(),
    createdAt: z.string(),
  })
  .strict();

export const agentRunViewSchema = z
  .object({
    id: z.uuid(),
    instanceId: z.string().min(1).max(128),
    modelConfigId: z.uuid(),
    actorUserId: z.uuid(),
    goal: z.string().min(1),
    status: agentRunStatusSchema,
    allowDestructive: z.boolean(),
    maxSteps: z.number().int().positive().nullable(),
    maxDurationMs: z.number().int().positive().nullable(),
    tokenBudget: z.number().int().positive().nullable(),
    tokenUsed: z.number().int().nonnegative(),
    vision: z.boolean(),
    watchers: z.array(z.unknown()),
    steps: z.array(agentRunStepViewSchema),
    materializedScriptId: z.uuid().nullable(),
    startedAt: z.string().nullable(),
    finishedAt: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .strict();

export const agentRunSummarySchema = z
  .object({
    id: z.uuid(),
    instanceId: z.string().min(1).max(128),
    goal: z.string().min(1),
    status: agentRunStatusSchema,
    actorUserId: z.uuid(),
    tokenUsed: z.number().int().nonnegative(),
    createdAt: z.string(),
    finishedAt: z.string().nullable(),
  })
  .strict();

export const createAgentRunRequestSchema = z
  .object({
    instanceId: z.string().min(1).max(128),
    modelConfigId: z.uuid(),
    goal: z.string().min(1).max(8000),
    maxSteps: z.number().int().positive().max(200).optional(),
    maxDurationMs: z.number().int().positive().max(3_600_000).optional(),
    tokenBudget: z.number().int().positive().max(10_000_000).optional(),
    allowDestructive: z.boolean().optional(),
    vision: z.boolean().optional(),
    watchers: z.array(z.unknown()).max(32).optional(),
  })
  .strict();

export type AgentRunStatus = z.infer<typeof agentRunStatusSchema>;
export type AgentRunStepView = z.infer<typeof agentRunStepViewSchema>;
export type AgentRunView = z.infer<typeof agentRunViewSchema>;
export type AgentRunSummary = z.infer<typeof agentRunSummarySchema>;
export type CreateAgentRunRequest = z.infer<typeof createAgentRunRequestSchema>;

export const materializeAgentRunResultSchema = z
  .object({
    script: automationScriptViewSchema,
    coordinateStepIds: z.array(z.string()),
  })
  .strict();

export type MaterializeAgentRunResult = z.infer<
  typeof materializeAgentRunResultSchema
>;
