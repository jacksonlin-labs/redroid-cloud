import { describe, expect, it } from "vitest";
import { PERMISSIONS } from "@redroid/shared";
import {
  encodePNG,
  type DeviceLease,
  type DevicePort,
  type ToolContext,
} from "@redroid/mcp-tools";

import { MemoryOccupancy } from "./store.js";
import { runAgentLoop } from "./agent-loop.js";
import { ScriptExecutor } from "./script-executor.js";
import type { JobDeviceSession } from "./executor.js";
import type { LlmAssistantTurn, LlmCompleteInput, LlmTurn } from "./llm.js";
import {
  COORDINATE_STEP_COMMENT,
  materializeAgentTrajectory,
} from "./agent-materialize.js";

const instanceId = "ins-1";

const lease: DeviceLease = {
  instanceId,
  displayName: "Pilot",
  controlSessionId: "cs-1",
  endpoint: "127.0.0.1:5555",
  expiresAt: null,
};

const node = (text: string, bounds = "[100,200][300,280]") =>
  `<node index="0" text="${text}" resource-id="" class="android.widget.Button" package="com.android.settings" content-desc="" checkable="false" checked="false" clickable="true" enabled="true" scrollable="false" selected="false" bounds="${bounds}" />`;

const hierarchy = (inner: string) =>
  `<?xml version='1.0'?><hierarchy rotation="0"><node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="com.android.settings" content-desc="" checkable="false" checked="false" clickable="false" enabled="true" scrollable="false" selected="false" bounds="[0,0][1080,2400]">${inner}</node></hierarchy>`;

const homeXml = hierarchy(node("设置"));
const settingsXml = hierarchy(`${node("系统")} ${node("语言")}`);
const languageXml = hierarchy(`${node("English")} ${node("中文")}`);
const englishXml = hierarchy(node("English"));

const tinyPng = encodePNG({
  width: 8,
  height: 8,
  pixels: Buffer.alloc(8 * 8 * 4, 255),
});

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

const toolUse = (
  name: string,
  args: Record<string, unknown>,
  id = "tu-1",
): LlmAssistantTurn => ({
  stopReason: "tool_use",
  content: [{ type: "tool_use", id, name, input: args }],
  usage: { inputTokens: 40, outputTokens: 10 },
});

const endTurn = (text: string): LlmAssistantTurn => ({
  stopReason: "end_turn",
  content: [{ type: "text", text }],
  usage: { inputTokens: 20, outputTokens: 8 },
});

const fakeDevice = (xmlFor: () => string): DevicePort => ({
  async shell(_endpoint, command) {
    if (command.includes("uiautomator dump")) {
      return { stdout: xmlFor(), exitCode: 0 };
    }
    if (command.includes("dumpsys window")) {
      return {
        stdout: "mWakefulness=Awake mKeyguardShowing=false\n",
        exitCode: 0,
      };
    }
    return { stdout: "Success", exitCode: 0 };
  },
  async captureScreenshot() {
    return {
      png: tinyPng,
      downloadUrl: "https://bridge.test/shot",
      width: 8,
      height: 8,
    };
  },
});

const contextFor = (device: DevicePort): ToolContext => ({
  platform: {
    listDevices: async () => [],
    lease: async () => {
      throw new Error("agent must not lease");
    },
    release: async () => {
      throw new Error("agent must not release");
    },
    heldLeases: () => [lease],
  },
  device,
  scopes: Object.values(PERMISSIONS),
  audit: () => undefined,
});

describe("T21 materialize agent trajectory", () => {
  it("turns selector tool calls into ui.click steps", () => {
    const result = materializeAgentTrajectory({
      name: "打开设置，把语言改成英文",
      goal: "打开设置，把语言改成英文",
      steps: [
        {
          toolName: "ui_dump",
          input: { instance: instanceId },
          output: { text: "(200,240) 可点击 设置" },
          resultSummary: "(200,240) 可点击 设置",
          status: "succeeded",
        },
        {
          toolName: "click_element",
          input: { instance: instanceId, text: "设置" },
          output: { text: "已点击" },
          resultSummary: "已点击",
          status: "succeeded",
        },
        {
          toolName: "click_element",
          input: { instance: instanceId, text: "语言" },
          output: { text: "已点击" },
          resultSummary: "已点击",
          status: "succeeded",
        },
        {
          toolName: "click_element",
          input: { instance: instanceId, text: "English" },
          output: { text: "已点击" },
          resultSummary: "已点击",
          status: "succeeded",
        },
        {
          toolName: null,
          input: null,
          output: { text: "done" },
          resultSummary: "done",
          status: "succeeded",
        },
      ],
    });
    expect(result.coordinateStepIds).toEqual([]);
    // Each click is preceded by a scrollTo on its selector (T21-fix-2).
    const scrollTo = (id: string, text: string) => ({
      id,
      type: "ui.scrollTo",
      selector: { text },
      timeoutMs: 30_000,
    });
    expect(result.definition.steps).toEqual([
      scrollTo("s1", "设置"),
      { id: "s2", type: "ui.click", selector: { text: "设置" } },
      scrollTo("s3", "语言"),
      { id: "s4", type: "ui.click", selector: { text: "语言" } },
      scrollTo("s5", "English"),
      { id: "s6", type: "ui.click", selector: { text: "English" } },
    ]);
  });

  it("backfills tap coordinates from the last dump line and annotates misses", () => {
    const result = materializeAgentTrajectory({
      name: "tap-backfill",
      steps: [
        {
          toolName: "ui_dump",
          input: {},
          output: {
            text: "(540,560) 可点击 语言  #com.settings:id/language",
          },
          resultSummary: "(540,560) 可点击 语言  #com.settings:id/language",
          status: "succeeded",
        },
        {
          toolName: "tap",
          input: { x: 540, y: 560 },
          output: { text: "已点击" },
          resultSummary: "已点击",
          status: "succeeded",
        },
        {
          toolName: "tap",
          input: { x: 12, y: 34 },
          output: { text: "已点击" },
          resultSummary: "已点击",
          status: "succeeded",
        },
      ],
    });
    expect(result.definition.steps[0]).toEqual({
      id: "s1",
      type: "ui.scrollTo",
      selector: { resourceId: "com.settings:id/language" },
      timeoutMs: 30_000,
    });
    expect(result.definition.steps[1]).toEqual({
      id: "s2",
      type: "ui.click",
      selector: { resourceId: "com.settings:id/language" },
    });
    expect(result.definition.steps[2]).toEqual({
      id: "s3",
      type: "input.tap",
      x: 12,
      y: 34,
    });
    expect(result.coordinateStepIds).toEqual(["s3"]);
    expect(result.definition.description).toContain(COORDINATE_STEP_COMMENT);
    expect(result.definition.description).toContain("s3");
  });

  it("replays a T19 language-change run as a script with zero extra LLM calls", async () => {
    let screen: "home" | "settings" | "language" | "english" = "home";
    const xmlFor = () => {
      switch (screen) {
        case "home":
          return homeXml;
        case "settings":
          return settingsXml;
        case "language":
          return languageXml;
        case "english":
          return englishXml;
      }
    };
    const device = fakeDevice(xmlFor);
    const original = device.shell;
    device.shell = async (endpoint, command, timeoutMs) => {
      const result = await original!(endpoint, command, timeoutMs);
      if (command.includes("input tap")) {
        if (screen === "home") screen = "settings";
        else if (screen === "settings") screen = "language";
        else if (screen === "language") screen = "english";
      }
      return result;
    };
    const llm = new ScriptedLlm([
      toolUse("click_element", { text: "设置" }, "t1"),
      toolUse("click_element", { text: "语言" }, "t2"),
      toolUse("click_element", { text: "English" }, "t3"),
      endTurn("已把语言改成英文"),
    ]);
    const agent = await runAgentLoop({
      instanceId,
      goal: "打开设置，把语言改成英文",
      llm,
      context: contextFor(device),
      occupancy: new MemoryOccupancy(),
    });
    expect(agent.status).toBe("succeeded");
    const llmCalls = llm.calls.length;
    expect(llmCalls).toBeGreaterThan(0);

    const materialized = materializeAgentTrajectory({
      name: "打开设置，把语言改成英文",
      goal: "打开设置，把语言改成英文",
      steps: agent.steps,
    });
    expect(
      materialized.definition.steps.filter((step) => step.type === "ui.click"),
    ).toHaveLength(3);

    screen = "home";
    const session: JobDeviceSession = {
      endpoint: lease.endpoint,
      device,
    };
    await new ScriptExecutor(session, { sleep: async () => undefined }).run(
      materialized.definition,
    );
    expect(screen).toBe("english");
    expect(llm.calls).toHaveLength(llmCalls);
  });
});

describe("materializing exploratory swipes", () => {
  // The trajectory the LAN Agent run produced (2026-09-24): two swipes that
  // scrolled Settings back up to reveal Display, then the clicks.
  const done = (toolName: string, input: Record<string, unknown>) => ({
    toolName,
    input,
    output: null,
    resultSummary: "ok",
    status: "succeeded",
  });
  const trajectory = [
    done("launch_app", { packageName: "com.android.settings" }),
    done("swipe", { x1: 540, y1: 600, x2: 540, y2: 900 }),
    done("swipe", { x1: 540, y1: 600, x2: 540, y2: 1000 }),
    { ...done("click_element", { text: "Display" }), status: "failed" },
    done("click_element", { text: "Display" }),
    done("click_element", {
      resourceId: "com.android.settings:id/switchWidget",
    }),
    done("swipe", { x1: 540, y1: 1500, x2: 540, y2: 600 }),
    done("press_key", { key: "home" }),
  ];

  it("scrolls to every clicked selector first and drops the swipes that searched for it", () => {
    const { definition, coordinateStepIds } = materializeAgentTrajectory({
      name: "dark theme",
      steps: trajectory,
    });
    expect(
      definition.steps.map((step) => ({
        id: step.id,
        type: step.type,
        ...("selector" in step ? { selector: step.selector } : {}),
      })),
    ).toEqual([
      { id: "s1", type: "app.launch" },
      { id: "s2", type: "ui.scrollTo", selector: { text: "Display" } },
      { id: "s3", type: "ui.click", selector: { text: "Display" } },
      {
        id: "s4",
        type: "ui.scrollTo",
        selector: { resourceId: "com.android.settings:id/switchWidget" },
      },
      {
        id: "s5",
        type: "ui.click",
        selector: { resourceId: "com.android.settings:id/switchWidget" },
      },
      // Not followed by a selector step: stays a recorded coordinate swipe.
      { id: "s6", type: "input.swipe" },
      { id: "s7", type: "input.key" },
    ]);
    expect(coordinateStepIds).toEqual(["s6"]);
    // The replay opens Settings on its homepage wherever it was left (LAN:
    // a resumed sub-page made scrollTo "Display" time out).
    expect(definition.steps[0]).toEqual({
      id: "s1",
      type: "app.launch",
      packageName: "com.android.settings",
      clearTask: true,
    });
  });
});
