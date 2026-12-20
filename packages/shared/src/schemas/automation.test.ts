import { describe, expect, it } from "vitest";

import {
  agentModelConfigSchema,
  createAgentModelConfigRequestSchema,
  createAgentRunRequestSchema,
  agentRunViewSchema,
  parseScriptDefinition,
  scriptRequiresShellPermission,
  automationWebhookCreatedSchema,
  automationWebhookSchema,
} from "./automation.js";

const click = (id: string) => ({
  id,
  type: "ui.click" as const,
  selector: { text: "OK" },
});

const wrapIf = (id: string, inner: unknown) => ({
  id,
  type: "control.ifExists" as const,
  selector: { text: "dialog" },
  then: [inner],
});

const definition = (steps: unknown[], extra: Record<string, unknown> = {}) => ({
  name: "probe",
  params: [],
  steps,
  ...extra,
});

describe("T12 script schema", () => {
  it("rejects shell metacharacters in shell.oneshot args", () => {
    expect(() =>
      parseScriptDefinition(
        definition([
          {
            id: "shell-1",
            type: "shell.oneshot",
            template: "pm path {{pkg}}",
            args: { pkg: "com.app; reboot" },
          },
        ]),
      ),
    ).toThrow(/元字符|shell/i);
  });

  it("rejects nesting deeper than 3 and names the step id", () => {
    const nested = wrapIf(
      "d1",
      wrapIf("d2", wrapIf("d3", wrapIf("d4", click("leaf")))),
    );
    expect(() => parseScriptDefinition(definition([nested]))).toThrow(
      /d4|leaf/,
    );
    expect(() => parseScriptDefinition(definition([nested]))).toThrow(/3/);
  });

  it("rejects control.repeat times greater than 50", () => {
    expect(() =>
      parseScriptDefinition(
        definition([
          {
            id: "loop",
            type: "control.repeat",
            times: 51,
            steps: [click("inner")],
          },
        ]),
      ),
    ).toThrow(/50|times|loop/);
  });

  it("rejects an unknown step type and points at the step id", () => {
    expect(() =>
      parseScriptDefinition(
        definition([
          { id: "step-9", type: "shell.interactive", template: "ls" },
        ]),
      ),
    ).toThrow(/step-9/);
    expect(() =>
      parseScriptDefinition(
        definition([
          { id: "step-9", type: "shell.interactive", template: "ls" },
        ]),
      ),
    ).toThrow(/未知|unknown|shell\.interactive/i);
  });

  it("accepts a valid oneshot script and flags the shell permission", () => {
    const parsed = parseScriptDefinition(
      definition(
        [
          {
            id: "shell-ok",
            type: "shell.oneshot",
            template: "pm path {{pkg}}",
            args: { pkg: "com.android.settings" },
          },
        ],
        {
          params: [{ name: "pkg", type: "packageName" }],
        },
      ),
    );
    expect(parsed.steps[0]?.type).toBe("shell.oneshot");
    expect(scriptRequiresShellPermission(parsed)).toBe(true);
  });

  it("accepts image.waitFor and image.click with a template content id", () => {
    const parsed = parseScriptDefinition(
      definition([
        {
          id: "wait-icon",
          type: "image.waitFor",
          templateContentId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
          method: "feature",
          threshold: 0.4,
        },
        {
          id: "click-icon",
          type: "image.click",
          templateContentId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
        },
      ]),
    );
    expect(parsed.steps.map((step) => step.type)).toEqual([
      "image.waitFor",
      "image.click",
    ]);
  });

  it("accepts ocr.waitFor and ocr.click with an ocr:text source", () => {
    const parsed = parseScriptDefinition(
      definition([
        {
          id: "wait-login",
          type: "ocr.waitFor",
          ocr: { text: "登录" },
        },
        {
          id: "click-login",
          type: "ocr.click",
          ocr: { textContains: "登录" },
          threshold: 0.5,
        },
      ]),
    );
    expect(parsed.steps.map((step) => step.type)).toEqual([
      "ocr.waitFor",
      "ocr.click",
    ]);
  });

  it("rejects a control.repeat nested inside another control.repeat", () => {
    expect(() =>
      parseScriptDefinition(
        definition([
          {
            id: "outer",
            type: "control.repeat",
            times: 2,
            steps: [
              {
                id: "inner",
                type: "control.repeat",
                times: 2,
                steps: [click("leaf")],
              },
            ],
          },
        ]),
      ),
    ).toThrow(/inner|nested|嵌套/);
  });
});

describe("T17 agent model config schema", () => {
  it("never accepts a plaintext apiKey on the GET view", () => {
    const parsed = agentModelConfigSchema.safeParse({
      id: "00000000-0000-4000-8000-0000000000a1",
      name: "opus",
      provider: "anthropic",
      modelId: "claude-opus-5",
      endpoint: null,
      apiKeyMask: "********9f3c",
      apiKey: "sk-ant-should-not-appear",
      ownerUserId: "00000000-0000-4000-8000-0000000000a1",
      createdAt: "2026-09-20T00:00:00.000Z",
      updatedAt: "2026-09-20T00:00:00.000Z",
    });
    expect(parsed.success).toBe(false);
  });

  it("requires apiKey only on create", () => {
    expect(
      createAgentModelConfigRequestSchema.parse({
        name: "opus",
        provider: "anthropic",
        modelId: "claude-opus-5",
        apiKey: "sk-ant-test-key-16+",
      }).apiKey,
    ).toBe("sk-ant-test-key-16+");
  });
});

describe("T19 agent run schema", () => {
  it("accepts budget fields and pause/exhaust statuses without an apiKey", () => {
    const parsed = agentRunViewSchema.parse({
      id: "00000000-0000-4000-8000-0000000000b1",
      instanceId: "ins-1",
      modelConfigId: "00000000-0000-4000-8000-0000000000a1",
      actorUserId: "00000000-0000-4000-8000-0000000000c1",
      goal: "打开设置",
      status: "budget_exhausted",
      allowDestructive: false,
      maxSteps: 8,
      maxDurationMs: 60_000,
      tokenBudget: 20_000,
      tokenUsed: 20_000,
      vision: false,
      watchers: [],
      steps: [
        {
          sequence: 0,
          toolName: "ui_dump",
          input: { instance: "ins-1" },
          output: { text: "设置" },
          thinkingSummary: null,
          resultSummary: "设置",
          screenshotRef: null,
          status: "succeeded",
          errorMessage: null,
          createdAt: "2026-09-20T00:00:00.000Z",
        },
      ],
      materializedScriptId: null,
      startedAt: "2026-09-20T00:00:00.000Z",
      finishedAt: "2026-09-20T00:01:00.000Z",
      createdAt: "2026-09-20T00:00:00.000Z",
      updatedAt: "2026-09-20T00:01:00.000Z",
    });
    expect(parsed.status).toBe("budget_exhausted");
    expect("apiKey" in parsed).toBe(false);
  });

  it("rejects a create body that carries an apiKey", () => {
    const parsed = createAgentRunRequestSchema.safeParse({
      instanceId: "ins-1",
      modelConfigId: "00000000-0000-4000-8000-0000000000a1",
      goal: "打开设置",
      apiKey: "sk-ant-should-not-appear",
    });
    expect(parsed.success).toBe(false);
  });
});

describe("T24 webhook schema", () => {
  it("keeps the signing secret off the stored view", () => {
    const created = automationWebhookCreatedSchema.parse({
      id: "00000000-0000-4000-8000-0000000000d1",
      url: "https://hooks.example.test/jobs",
      events: ["job.succeeded"],
      ownerUserId: "00000000-0000-4000-8000-0000000000a1",
      createdAt: "2026-09-20T00:00:00.000Z",
      updatedAt: "2026-09-20T00:00:00.000Z",
      secret: "a".repeat(32),
    });
    expect(created.secret).toHaveLength(32);
    const stored = automationWebhookSchema.parse({
      id: created.id,
      url: created.url,
      events: created.events,
      ownerUserId: created.ownerUserId,
      createdAt: created.createdAt,
      updatedAt: created.updatedAt,
    });
    expect("secret" in stored).toBe(false);
  });
});
