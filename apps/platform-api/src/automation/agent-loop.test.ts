import { describe, expect, it } from "vitest";
import { PERMISSIONS, type ScriptWatcher } from "@redroid/shared";
import {
  encodePNG,
  type DeviceLease,
  type DevicePort,
  type ToolContext,
} from "@redroid/mcp-tools";

import { MemoryOccupancy } from "./store.js";
import type { LlmAssistantTurn, LlmCompleteInput, LlmTurn } from "./llm.js";
import {
  AGENT_SYSTEM_PROMPT,
  agentVisibleTools,
  runAgentLoop,
} from "./agent-loop.js";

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
const dialogXml = hierarchy(node("允许", "[400,800][680,900]"));
const emptyXml = hierarchy("");

const tinyPng = encodePNG({
  width: 8,
  height: 8,
  pixels: Buffer.alloc(8 * 8 * 4, 255),
});

const ALL_SCOPES = Object.values(PERMISSIONS);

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

const contextFor = (device: DevicePort, scopes = ALL_SCOPES): ToolContext => ({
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
  scopes,
  audit: () => undefined,
});

describe("T19 agent toolset", () => {
  it("hides destructive tools unless allowDestructive is set", () => {
    const context = contextFor(fakeDevice(() => homeXml));
    const blocked = agentVisibleTools(context, false).map((tool) => tool.name);
    expect(blocked).not.toContain("uninstall_app");
    expect(blocked).not.toContain("reboot_device");
    expect(blocked).not.toContain("revoke_permission");
    expect(blocked).not.toContain("clear_app_data");
    expect(blocked).not.toContain("lease_device");
    expect(blocked).toContain("click_element");
    expect(blocked).toContain("ui_dump");

    const allowed = agentVisibleTools(context, true).map((tool) => tool.name);
    expect(allowed).toContain("uninstall_app");
    expect(allowed).toContain("reboot_device");
  });
});

describe("T19 agent loop guardrails", () => {
  it("sets budget_exhausted and keeps completed steps when maxSteps is hit", async () => {
    const occupancy = new MemoryOccupancy();
    const llm = new ScriptedLlm([
      toolUse("click_element", { text: "设置" }),
      endTurn("should not run"),
    ]);
    const result = await runAgentLoop({
      instanceId,
      goal: "打开设置",
      llm,
      context: contextFor(fakeDevice(() => homeXml)),
      occupancy,
      maxSteps: 1,
      maxDurationMs: 60_000,
      tokenBudget: 100_000,
    });
    expect(result.status).toBe("budget_exhausted");
    expect(
      result.steps.filter((step) => step.toolName === "click_element"),
    ).toHaveLength(1);
    expect(
      result.steps.filter((step) => step.status === "succeeded").length,
    ).toBeGreaterThan(0);
    expect(llm.calls).toHaveLength(1);
    expect(llm.calls[0]?.system).toBe(AGENT_SYSTEM_PROMPT);
  });

  it("sets budget_exhausted when the token budget is spent", async () => {
    const llm = new ScriptedLlm([
      toolUse("click_element", { text: "设置" }),
      endTurn("should not run"),
    ]);
    const result = await runAgentLoop({
      instanceId,
      goal: "打开设置",
      llm,
      context: contextFor(fakeDevice(() => homeXml)),
      occupancy: new MemoryOccupancy(),
      tokenBudget: 50,
      maxSteps: 8,
    });
    expect(result.status).toBe("budget_exhausted");
    expect(result.tokenUsed).toBeGreaterThanOrEqual(50);
    expect(
      result.steps.filter((step) => step.toolName === "click_element"),
    ).toHaveLength(1);
    expect(llm.calls).toHaveLength(1);
  });

  it("pauses before the next step when a human takes control", async () => {
    const occupancy = new MemoryOccupancy();
    let occupiedAt = "";
    const inner = new ScriptedLlm([
      toolUse("click_element", { text: "设置" }),
      endTurn("should not run"),
    ]);
    const llm: LlmTurn = {
      async complete(request) {
        const turn = await inner.complete(request);
        occupancy.occupy(instanceId);
        occupiedAt = new Date().toISOString();
        return turn;
      },
    };
    const result = await runAgentLoop({
      instanceId,
      goal: "打开设置",
      llm,
      context: contextFor(fakeDevice(() => homeXml)),
      occupancy,
      maxSteps: 8,
    });
    expect(result.status).toBe("paused");
    expect(result.steps.map((step) => step.toolName)).not.toContain(
      "click_element",
    );
    expect(result.steps.some((step) => step.toolName === "ui_dump")).toBe(true);
    expect(inner.calls).toHaveLength(1);
    expect(result.finishedAt >= occupiedAt).toBe(true);
    const last = result.steps.at(-1);
    expect(last).toBeDefined();
    if (last) expect(last.createdAt <= result.finishedAt).toBe(true);
  });

  it("fires watchers through callTool before the model acts", async () => {
    let screen = "dialog";
    const xmlFor = () => (screen === "dialog" ? dialogXml : homeXml);
    const device = fakeDevice(xmlFor);
    const original = device.shell;
    device.shell = async (endpoint, command, timeoutMs) => {
      const result = await original!(endpoint, command, timeoutMs);
      if (command.includes("input tap") && screen === "dialog") screen = "home";
      return result;
    };
    const watchers: ScriptWatcher[] = [
      {
        name: "permission",
        when: { text: "允许" },
        do: { type: "click", selector: { text: "允许" } },
      },
    ];
    const llm = new ScriptedLlm([endTurn("ok")]);
    const result = await runAgentLoop({
      instanceId,
      goal: "打开设置",
      llm,
      context: contextFor(device),
      occupancy: new MemoryOccupancy(),
      watchers,
    });
    expect(result.status).toBe("succeeded");
    expect(screen).toBe("home");
    expect(result.steps.map((step) => step.toolName)).toContain(
      "click_element",
    );
    const observation = llm.calls[0]?.messages[0];
    const text =
      observation && typeof observation.content !== "string"
        ? observation.content
            .filter(
              (block): block is { type: "text"; text: string } =>
                block.type === "text",
            )
            .map((block) => block.text)
            .join("\n")
        : "";
    expect(text).toContain("设置");
    expect(text).not.toContain("允许");
  });

  it("attaches a downsampled screenshot when the UI tree is empty", async () => {
    const llm = new ScriptedLlm([endTurn("empty ui")]);
    const result = await runAgentLoop({
      instanceId,
      goal: "看看屏幕",
      llm,
      context: contextFor(fakeDevice(() => emptyXml)),
      occupancy: new MemoryOccupancy(),
    });
    expect(result.status).toBe("succeeded");
    expect(result.steps.map((step) => step.toolName)).toContain("screenshot");
    const first = llm.calls[0]?.messages[0];
    const images =
      first && typeof first.content !== "string"
        ? first.content.filter((block) => block.type === "image")
        : [];
    expect(images.length).toBeGreaterThan(0);
    const shot = result.steps.find((step) => step.toolName === "screenshot");
    const output = shot?.output;
    expect(output && typeof output === "object" && "text" in output).toBe(true);
    if (output && typeof output === "object" && "text" in output) {
      expect(JSON.stringify(output)).not.toMatch(/[A-Za-z0-9+/]{80,}/);
    }
  });

  it("rejects destructive tool_use when allowDestructive is false", async () => {
    const llm = new ScriptedLlm([
      toolUse("uninstall_app", { packageName: "com.example.app" }),
      endTurn("stopped"),
    ]);
    const result = await runAgentLoop({
      instanceId,
      goal: "卸载应用",
      llm,
      context: contextFor(fakeDevice(() => homeXml)),
      occupancy: new MemoryOccupancy(),
      allowDestructive: false,
      maxSteps: 4,
    });
    const uninstall = result.steps.find(
      (step) => step.toolName === "uninstall_app",
    );
    expect(uninstall?.status).toBe("failed");
    expect(uninstall?.errorMessage).toMatch(/不在当前工具集/);
  });
});

describe("T19 language change trajectory", () => {
  it("opens Settings and switches the language to English with a stepwise trace", async () => {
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
    const result = await runAgentLoop({
      instanceId,
      goal: "打开设置，把语言改成英文",
      llm,
      context: contextFor(device),
      occupancy: new MemoryOccupancy(),
    });
    expect(result.status).toBe("succeeded");
    expect(screen).toBe("english");
    const clicks = result.steps
      .filter((step) => step.toolName === "click_element")
      .map((step) => step.input);
    expect(clicks).toEqual([
      { instance: instanceId, text: "设置" },
      { instance: instanceId, text: "语言" },
      { instance: instanceId, text: "English" },
    ]);
    const dumps = result.steps.filter((step) => step.toolName === "ui_dump");
    expect(dumps.length).toBeGreaterThanOrEqual(4);
    expect(result.steps.every((step) => step.status === "succeeded")).toBe(
      true,
    );
  });
});

describe("T20 agent step observability", () => {
  it("redacts secret keys, stores thinking and screenshot refs, and never keeps image bytes", async () => {
    const llm = new ScriptedLlm([
      {
        stopReason: "end_turn",
        content: [
          {
            type: "thinking",
            thinking: "界面是空的，先看截图",
            signature: "sig",
          },
          { type: "text", text: "看到了桌面" },
        ],
        usage: { inputTokens: 12, outputTokens: 4 },
      },
    ]);
    const persisted: string[] = [];
    const result = await runAgentLoop({
      instanceId,
      goal: "看看屏幕",
      llm,
      context: contextFor(fakeDevice(() => emptyXml)),
      occupancy: new MemoryOccupancy(),
      vision: true,
      onStep: async (step) => {
        persisted.push(step.toolName ?? "");
      },
    });
    expect(result.status).toBe("succeeded");
    const shot = result.steps.find((step) => step.toolName === "screenshot");
    expect(shot?.screenshotRef).toBe("https://bridge.test/shot");
    expect(JSON.stringify(shot?.output)).not.toMatch(/[A-Za-z0-9+/]{80,}/);
    const thought = result.steps.find(
      (step) => step.thinkingSummary === "界面是空的，先看截图",
    );
    expect(thought?.resultSummary).toContain("看到了桌面");
    expect(persisted.length).toBe(result.steps.length);
  });

  it("redacts apiKey in persisted tool input", async () => {
    const result = await runAgentLoop({
      instanceId,
      goal: "打开设置",
      llm: new ScriptedLlm([
        toolUse("click_element", { text: "设置", apiKey: "sk-secret" }),
        endTurn("done"),
      ]),
      context: contextFor(fakeDevice(() => homeXml)),
      occupancy: new MemoryOccupancy(),
    });
    const click = result.steps.find(
      (step) => step.toolName === "click_element",
    );
    expect(click?.input).toMatchObject({
      instance: instanceId,
      text: "设置",
      apiKey: "[redacted]",
    });
    expect(JSON.stringify(result.steps)).not.toMatch(/sk-secret/);
  });

  it("halts as cancelled when isCancelled becomes true mid-turn", async () => {
    let cancel = false;
    const inner = new ScriptedLlm([
      toolUse("click_element", { text: "设置" }),
      endTurn("should not run"),
    ]);
    const result = await runAgentLoop({
      instanceId,
      goal: "打开设置",
      llm: {
        async complete(request) {
          cancel = true;
          return inner.complete(request);
        },
      },
      context: contextFor(fakeDevice(() => homeXml)),
      occupancy: new MemoryOccupancy(),
      isCancelled: async () => cancel,
    });
    expect(result.status).toBe("cancelled");
    expect(result.steps.map((step) => step.toolName)).not.toContain(
      "click_element",
    );
  });

  it("does not pause when the only control session belongs to the agent", async () => {
    const occupancy = new MemoryOccupancy();
    occupancy.occupy(instanceId, "agent-cs");
    const result = await runAgentLoop({
      instanceId,
      goal: "打开设置",
      llm: new ScriptedLlm([endTurn("done")]),
      context: contextFor(fakeDevice(() => homeXml)),
      occupancy,
      excludeControlSessionId: "agent-cs",
    });
    expect(result.status).toBe("succeeded");
  });

  it("pauses when another control session is holding the instance", async () => {
    const occupancy = new MemoryOccupancy();
    occupancy.occupy(instanceId, "agent-cs");
    occupancy.occupy(instanceId, "human-cs");
    const result = await runAgentLoop({
      instanceId,
      goal: "打开设置",
      llm: new ScriptedLlm([endTurn("should not run")]),
      context: contextFor(fakeDevice(() => homeXml)),
      occupancy,
      excludeControlSessionId: "agent-cs",
    });
    expect(result.status).toBe("paused");
  });
});
