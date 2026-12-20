import { describe, expect, it } from "vitest";

import { parseScriptDefinition } from "@redroid/shared";

import {
  ScriptExecutor,
  ScriptStepError,
  shouldRetryScriptError,
} from "./script-executor.js";
import type { JobDeviceSession } from "./executor.js";
import {
  ArtifactRegistry,
  MemoryArtifactBlobStore,
  MemoryArtifactStore,
} from "./artifacts.js";
import { MemoryAgentRunStore } from "./agent-runs.js";
import type { LlmAssistantTurn, LlmCompleteInput, LlmTurn } from "./llm.js";

const loginXml = `<?xml version='1.0'?><hierarchy rotation="0">
  <node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="com.app" content-desc="" checkable="false" checked="false" clickable="false" enabled="true" scrollable="false" selected="false" bounds="[0,0][1080,2400]">
    <node index="0" text="登录" resource-id="com.app:id/login" class="android.widget.Button" package="com.app" content-desc="" checkable="false" checked="false" clickable="true" enabled="true" scrollable="false" selected="false" bounds="[100,200][300,280]" />
  </node>
</hierarchy>`;

const emptyXml = `<?xml version='1.0'?><hierarchy rotation="0">
  <node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="com.app" content-desc="" checkable="false" checked="false" clickable="false" enabled="true" scrollable="false" selected="false" bounds="[0,0][1080,2400]" />
</hierarchy>`;

const dialogXml = `<?xml version='1.0'?><hierarchy rotation="0">
  <node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="android" content-desc="" checkable="false" checked="false" clickable="false" enabled="true" scrollable="false" selected="false" bounds="[0,0][1080,2400]">
    <node index="0" text="允许" resource-id="android:id/button1" class="android.widget.Button" package="android" content-desc="" checkable="false" checked="false" clickable="true" enabled="true" scrollable="false" selected="false" bounds="[400,800][680,900]" />
  </node>
</hierarchy>`;

const awakeWindow = "mWakefulness=Awake mKeyguardShowing=false\n";

function fakeSession(
  xmls: string[],
  options?: { shellError?: Error; png?: Buffer },
) {
  const commands: string[] = [];
  let dumps = 0;
  const session: JobDeviceSession = {
    endpoint: "127.0.0.1:5555",
    device: {
      async shell(_endpoint, command) {
        commands.push(command);
        if (options?.shellError) throw options.shellError;
        if (command.includes("uiautomator dump")) {
          const xml = xmls[Math.min(dumps, xmls.length - 1)] ?? "";
          dumps += 1;
          return { stdout: xml, exitCode: 0 };
        }
        if (command.includes("dumpsys window")) {
          return { stdout: awakeWindow, exitCode: 0 };
        }
        return { stdout: "Success", exitCode: 0 };
      },
      async captureScreenshot() {
        return {
          png: options?.png ?? Buffer.from("png"),
          downloadUrl: "https://bridge.test/shot",
          width: 1080,
          height: 1920,
        };
      },
    },
  };
  return { session, commands, dumpCount: () => dumps };
}

const waitForLogin = (policy?: {
  onFailure: "abort" | "continue" | "retry";
  retry?: { times: number; backoffMs: number };
}) =>
  parseScriptDefinition({
    name: "wait-login",
    params: [],
    steps: [
      {
        id: "wait-login",
        type: "ui.waitFor",
        selector: { text: "登录" },
        timeoutMs: 40,
        ...(policy ? { policy } : {}),
      },
    ],
  });

describe("script system.open", () => {
  const sessionWith = (answers: Record<string, string>) => {
    const commands: string[] = [];
    const session: JobDeviceSession = {
      endpoint: "127.0.0.1:5555",
      device: {
        async shell(_endpoint, command) {
          commands.push(command);
          const key = Object.keys(answers).find((prefix) =>
            command.startsWith(prefix),
          );
          if (key) return { stdout: answers[key]!, exitCode: 0 };
          if (command.includes("dumpsys window"))
            return { stdout: awakeWindow, exitCode: 0 };
          return { stdout: "", exitCode: 0 };
        },
      },
    };
    return { session, commands };
  };
  const run = (session: JobDeviceSession, target: string) =>
    new ScriptExecutor(session, { sleep: async () => undefined }).run({
      name: "open",
      params: [],
      steps: [{ id: "s1", type: "system.open", target } as never],
    });

  it("opens a settings page by the workspace button's intent, from its root", async () => {
    // LAN recording: the 「系统设置」 button opened Settings but left nothing in
    // the script, so the replay started on the launcher.
    const { session, commands } = sessionWith({ "am start": "Status: ok\n" });
    await run(session, "system-settings");
    expect(commands.filter((c) => c.startsWith("am start"))).toEqual([
      "am start -W --activity-clear-task -a android.settings.SETTINGS 2>&1",
    ]);
  });

  it("launches a package-backed button's app from its root", async () => {
    const { session, commands } = sessionWith({
      "cmd package resolve-activity":
        "priority=0\norg.chromium.webview_shell/.WebViewBrowserActivity\n",
      "am start": "Status: ok\n",
    });
    await run(session, "browser");
    expect(commands.filter((c) => c.startsWith("am start"))).toEqual([
      "am start -W --activity-clear-task -n 'org.chromium.webview_shell/.WebViewBrowserActivity' 2>&1",
    ]);
  });

  it("fails developer options while developer mode is off instead of opening something else", async () => {
    const { session, commands } = sessionWith({ "settings get": "null\n" });
    await expect(run(session, "developer-options")).rejects.toThrow(
      "开发者模式未开启",
    );
    expect(commands.some((c) => c.startsWith("am start"))).toBe(false);
  });

  it("reports the device's reason when the page does not open", async () => {
    const { session } = sessionWith({
      "am start":
        "Starting: Intent { act=android.intent.action.MAIN cat=[android.intent.category.APP_MARKET] }\nError: Activity not started, unable to resolve Intent\n",
    });
    await expect(run(session, "app-store")).rejects.toThrow(
      "该设备未安装应用商店",
    );
  });
});

describe("script app.launch", () => {
  it("clearTask opens the app on its root screen; without it the task resumes", async () => {
    const commands: string[] = [];
    const session: JobDeviceSession = {
      endpoint: "127.0.0.1:5555",
      device: {
        async shell(_endpoint, command) {
          commands.push(command);
          if (command.startsWith("cmd package resolve-activity"))
            return {
              stdout: "priority=0\ncom.android.settings/.Settings\n",
              exitCode: 0,
            };
          if (command.startsWith("am start"))
            return { stdout: "Status: ok\nLaunchState: WARM\n", exitCode: 0 };
          if (command.includes("dumpsys window"))
            return { stdout: awakeWindow, exitCode: 0 };
          return { stdout: "", exitCode: 0 };
        },
      },
    };
    await new ScriptExecutor(session, { sleep: async () => undefined }).run({
      name: "launch",
      params: [],
      steps: [
        {
          id: "s1",
          type: "app.launch",
          packageName: "com.android.settings",
          clearTask: true,
        },
        { id: "s2", type: "app.launch", packageName: "com.android.settings" },
      ],
    });
    expect(
      commands.filter((command) => command.startsWith("am start")),
    ).toEqual([
      "am start -W --activity-clear-task -n 'com.android.settings/.Settings' 2>&1",
      "am start -W -n 'com.android.settings/.Settings' 2>&1",
    ]);
  });
});

describe("script step retry policy", () => {
  it("retries only whitelist errors", () => {
    const timeout = new ScriptStepError("等待超时", "TIMEOUT", true, "s1");
    const busy = new ScriptStepError("设备忙", "DEVICE_BUSY", true, "s1");
    const lease = new ScriptStepError("租约超时", "LEASE_TIMEOUT", true, "s1");
    const forbidden = new ScriptStepError("禁止", "FORBIDDEN", false, "s1");
    const unsupported = new ScriptStepError(
      "不支持",
      "UNSUPPORTED",
      false,
      "s1",
    );
    const param = new ScriptStepError(
      "不是合法的包名",
      "STEP_FAILED",
      false,
      "s1",
    );
    const policy = {
      onFailure: "retry" as const,
      retry: { times: 2, backoffMs: 0 },
    };
    expect(shouldRetryScriptError(timeout, policy, 1)).toBe(true);
    expect(shouldRetryScriptError(busy, policy, 1)).toBe(true);
    expect(shouldRetryScriptError(lease, policy, 1)).toBe(true);
    expect(shouldRetryScriptError(forbidden, policy, 1)).toBe(false);
    expect(shouldRetryScriptError(unsupported, policy, 1)).toBe(false);
    expect(shouldRetryScriptError(param, policy, 1)).toBe(false);
  });

  it("retries a TIMEOUT ui.waitFor up to the configured times", async () => {
    const { session, dumpCount } = fakeSession([emptyXml]);
    const sleeps: number[] = [];
    const executor = new ScriptExecutor(session, {
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    await expect(
      executor.run(
        waitForLogin({
          onFailure: "retry",
          retry: { times: 2, backoffMs: 5 },
        }),
      ),
    ).rejects.toMatchObject({ code: "TIMEOUT", stepId: "wait-login" });
    expect(dumpCount()).toBeGreaterThanOrEqual(3);
    expect(sleeps).toEqual([5, 5]);
  });

  it("does not retry a missing modelConfig agent step even with retry policy", async () => {
    const { session, commands } = fakeSession([emptyXml]);
    const executor = new ScriptExecutor(session);
    await expect(
      executor.run(
        parseScriptDefinition({
          name: "agent",
          params: [],
          steps: [
            {
              id: "agent-1",
              type: "agent",
              goal: "打开设置",
              policy: {
                onFailure: "retry",
                retry: { times: 3, backoffMs: 0 },
              },
            },
          ],
        }),
      ),
    ).rejects.toMatchObject({ code: "STEP_FAILED", retryable: false });
    expect(
      commands.filter((command) => command.includes("uiautomator")),
    ).toHaveLength(0);
  });

  it("does not retry a parameter error", async () => {
    const { session, commands } = fakeSession([emptyXml]);
    const executor = new ScriptExecutor(session);
    await expect(
      executor.run(
        parseScriptDefinition({
          name: "shell",
          params: [],
          steps: [
            {
              id: "shell-1",
              type: "shell.oneshot",
              template: "pm path {{pkg}}",
              args: {},
              policy: {
                onFailure: "retry",
                retry: { times: 3, backoffMs: 0 },
              },
            },
          ],
        }),
      ),
    ).rejects.toMatchObject({ code: "STEP_FAILED", retryable: false });
    expect(commands).toEqual([]);
  });
});

describe("script watchers", () => {
  it("evaluates watchers once before a step and dismisses a matching dialog", async () => {
    const { session, commands } = fakeSession([dialogXml, dialogXml, loginXml]);
    const executor = new ScriptExecutor(session);
    await executor.run(
      parseScriptDefinition({
        name: "login",
        params: [],
        steps: [
          {
            id: "click-login",
            type: "ui.click",
            selector: { text: "登录" },
            timeoutMs: 200,
          },
        ],
        watchers: [
          {
            name: "permission",
            when: { text: "允许" },
            do: { type: "click", selector: { text: "允许" } },
          },
        ],
      }),
    );
    expect(commands).toContain("input tap 540 850");
    expect(commands).toContain("input tap 200 240");
  });

  it("fails the step when a dialog is present and there is no watcher", async () => {
    const { session } = fakeSession([dialogXml]);
    const executor = new ScriptExecutor(session);
    await expect(
      executor.run(
        parseScriptDefinition({
          name: "login",
          params: [],
          steps: [
            {
              id: "click-login",
              type: "ui.click",
              selector: { text: "登录" },
              timeoutMs: 40,
            },
          ],
        }),
      ),
    ).rejects.toMatchObject({ code: "TIMEOUT", stepId: "click-login" });
  });

  it("stores ui-tree, screenshot and shell artifacts", async () => {
    const { session } = fakeSession([loginXml], { png: Buffer.from("png") });
    const artifacts = new ArtifactRegistry(
      new MemoryArtifactStore(),
      new MemoryArtifactBlobStore(),
    );
    const jobId = "00000000-0000-4000-8000-0000000000c1";
    const executor = new ScriptExecutor(session, { artifacts, jobId });
    await executor.run(
      parseScriptDefinition({
        name: "capture",
        params: [],
        steps: [
          {
            id: "wait-login",
            type: "ui.waitFor",
            selector: { text: "登录" },
            timeoutMs: 40,
          },
          { id: "shot", type: "screenshot.capture", label: "login" },
          {
            id: "shell-1",
            type: "shell.oneshot",
            template: "pm path {{pkg}}",
            args: { pkg: "com.android.settings" },
          },
        ],
      }),
    );
    const listed = await artifacts.list(jobId);
    expect(listed.map((item) => item.kind)).toEqual([
      "ui-tree",
      "screenshot",
      "shell",
    ]);
    expect(listed[1]?.fileName).toBe("login.png");
  });

  it("waits for a template match then taps the hit, using coordinates because there is no selector", async () => {
    const { session, commands } = fakeSession([loginXml]);
    let calls = 0;
    const vision = {
      match: async () => {
        calls += 1;
        return {
          matched: calls >= 2,
          score: calls >= 2 ? 0.91 : 0.2,
          x: 120,
          y: 340,
          width: 48,
          height: 48,
          method: "template" as const,
        };
      },
    };
    const executor = new ScriptExecutor(session, {
      sleep: async () => undefined,
      vision,
    });
    await executor.run(
      parseScriptDefinition({
        name: "image-click",
        params: [],
        steps: [
          {
            id: "click-icon",
            type: "image.click",
            templateContentId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
            timeoutMs: 40,
          },
        ],
      }),
    );
    expect(calls).toBeGreaterThanOrEqual(2);
    expect(commands).toContain("input tap 120 340");
  });

  it("times out with the last similarity score when the template never matches", async () => {
    const { session } = fakeSession([loginXml]);
    const executor = new ScriptExecutor(session, {
      sleep: async () => undefined,
      vision: {
        match: async () => ({
          matched: false,
          score: 0.31,
          x: 0,
          y: 0,
          width: 10,
          height: 10,
          method: "template",
        }),
      },
    });
    await expect(
      executor.run(
        parseScriptDefinition({
          name: "image-wait",
          params: [],
          steps: [
            {
              id: "wait-icon",
              type: "image.waitFor",
              templateContentId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
              timeoutMs: 5,
            },
          ],
        }),
      ),
    ).rejects.toThrow(/score=0\.3100/);
  });

  it("refuses image steps when vision-worker is not configured", async () => {
    const { session } = fakeSession([loginXml]);
    const executor = new ScriptExecutor(session);
    await expect(
      executor.run(
        parseScriptDefinition({
          name: "image-wait",
          params: [],
          steps: [
            {
              id: "wait-icon",
              type: "image.waitFor",
              templateContentId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
            },
          ],
        }),
      ),
    ).rejects.toMatchObject({ code: "UNSUPPORTED" });
  });

  it("waits for OCR text then taps the hit centre because dump has no node", async () => {
    const { session, commands } = fakeSession([loginXml]);
    let calls = 0;
    const vision = {
      match: async () => {
        throw new Error("ocr steps must not call match");
      },
      ocr: async () => {
        calls += 1;
        return {
          hits:
            calls >= 2
              ? [
                  {
                    text: "登录",
                    score: 0.97,
                    x: 120,
                    y: 240,
                    width: 80,
                    height: 40,
                  },
                ]
              : [],
        };
      },
    };
    const executor = new ScriptExecutor(session, {
      sleep: async () => undefined,
      vision,
    });
    await executor.run(
      parseScriptDefinition({
        name: "ocr-click",
        params: [],
        steps: [
          {
            id: "click-login",
            type: "ocr.click",
            ocr: { text: "登录" },
            timeoutMs: 40,
          },
        ],
      }),
    );
    expect(calls).toBeGreaterThanOrEqual(2);
    expect(commands).toContain("input tap 120 240");
  });

  it("refuses ocr steps when vision.ocr is missing", async () => {
    const { session } = fakeSession([loginXml]);
    const executor = new ScriptExecutor(session, {
      vision: {
        match: async () => ({
          matched: false,
          score: 0,
          x: 0,
          y: 0,
          width: 1,
          height: 1,
          method: "template",
        }),
      },
    });
    await expect(
      executor.run(
        parseScriptDefinition({
          name: "ocr-wait",
          params: [],
          steps: [
            {
              id: "wait-login",
              type: "ocr.waitFor",
              ocr: { text: "登录" },
            },
          ],
        }),
      ),
    ).rejects.toMatchObject({ code: "UNSUPPORTED" });
  });
});

const actorUserId = "00000000-0000-4000-8000-0000000000a1";
const modelConfigId = "00000000-0000-4000-8000-0000000000a2";
const taskRunId = "00000000-0000-4000-8000-0000000000b1";
const instanceId = "instance-1";

class ScriptedLlm implements LlmTurn {
  readonly calls: LlmCompleteInput[] = [];

  constructor(private readonly replies: readonly LlmAssistantTurn[]) {}

  async complete(input: LlmCompleteInput): Promise<LlmAssistantTurn> {
    this.calls.push(input);
    const reply = this.replies[this.calls.length - 1] ?? this.replies.at(-1);
    if (!reply) throw new Error("scripted LLM has no replies");
    return reply;
  }
}

const endTurn = (text: string): LlmAssistantTurn => ({
  stopReason: "end_turn",
  content: [{ type: "text", text }],
  usage: { inputTokens: 20, outputTokens: 8 },
});

describe("script agent steps", () => {
  it("runs AgentLoop on the job DevicePort and succeeds without acquireControl", async () => {
    const { session } = fakeSession([loginXml]);
    const runs = new MemoryAgentRunStore();
    let acquireControlCalls = 0;
    const executor = new ScriptExecutor(session, {
      jobId: "job-1",
      taskRunId,
      actorUserId,
      instanceId,
      agent: {
        runs,
        resolveModelConfigId: async () => modelConfigId,
        createLlm: async () => new ScriptedLlm([endTurn("done")]),
        acquireControl: async () => {
          acquireControlCalls += 1;
          throw new Error("nested agent must not acquireControl");
        },
      },
    });
    await executor.run(
      parseScriptDefinition({
        name: "agent-open-settings",
        params: [],
        steps: [
          {
            id: "agent-1",
            type: "agent",
            goal: "打开设置",
            maxSteps: 4,
          },
        ],
      }),
    );
    expect(acquireControlCalls).toBe(0);
    const persisted = [...runs.runs.values()];
    expect(persisted).toHaveLength(1);
    expect(persisted[0]).toMatchObject({
      parentTaskRunId: taskRunId,
      jobId: "job-1",
      modelConfigId,
      actorUserId,
      instanceId,
      goal: "打开设置",
      status: "succeeded",
      maxSteps: 4,
      controlSessionId: null,
    });
    const finished = persisted[0];
    if (!finished) throw new Error("nested agent run missing");
    await runs.update({ ...finished, status: "queued" });
    expect(await runs.claimQueued()).toBeNull();
  });

  it("fails with STEP_FAILED rather than UNSUPPORTED when the tenant has no model config", async () => {
    const { session } = fakeSession([emptyXml]);
    const runs = new MemoryAgentRunStore();
    const executor = new ScriptExecutor(session, {
      actorUserId,
      instanceId,
      taskRunId,
      agent: {
        runs,
        resolveModelConfigId: async () => null,
        createLlm: async () => new ScriptedLlm([endTurn("should not run")]),
      },
    });
    await expect(
      executor.run(
        parseScriptDefinition({
          name: "agent-missing-model",
          params: [],
          steps: [{ id: "agent-1", type: "agent", goal: "打开设置" }],
        }),
      ),
    ).rejects.toMatchObject({ code: "STEP_FAILED", retryable: false });
    expect([...runs.runs.values()]).toHaveLength(0);
  });
});
