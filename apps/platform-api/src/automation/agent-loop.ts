import { PERMISSIONS, type ScriptWatcher } from "@redroid/shared";
import {
  callTool,
  findTool,
  visibleTools,
  type ToolContext,
  type ToolDefinition,
  type ToolResult,
} from "@redroid/mcp-tools";

import type { OccupancyPort } from "./types.js";
import {
  packToolResults,
  readLlmStop,
  type LlmCompleteInput,
  type LlmMessage,
  type LlmTool,
  type LlmToolUseBlock,
  type LlmTurn,
  type LlmUserContent,
  type LlmContentBlock,
} from "./llm.js";

export const DEFAULT_AGENT_MAX_STEPS = 20;
export const DEFAULT_AGENT_MAX_DURATION_MS = 300_000;
export const DEFAULT_AGENT_TOKEN_BUDGET = 200_000;

export const DESTRUCTIVE_PERMISSIONS: readonly string[] = [
  PERMISSIONS.CONTROL_APP_UNINSTALL,
  PERMISSIONS.CONTROL_DEVICE_REBOOT,
  PERMISSIONS.CONTROL_APP_REVOKE_PERMISSION,
  PERMISSIONS.CONTROL_APP_CLEAR_DATA,
];

const LEASE_TOOL_NAMES = new Set([
  "list_devices",
  "lease_device",
  "release_device",
  "adb_endpoint",
]);

const EMPTY_DUMP_HINT = "没有解析到可交互元素";

export const AGENT_SYSTEM_PROMPT =
  "你是云手机操作 Agent。用选择器工具（click_element、set_text_element、wait_for_element）完成用户目标，" +
  "不要用截图上的像素坐标去 tap，除非选择器明确找不到目标。" +
  "每轮观察里的 UI 树是当前界面；树为空时才会附带降采样截图。" +
  "破坏性工具（卸载、重启、清数据、收回权限）默认不在工具集里。";

export type AgentRunStatus =
  | "queued"
  | "running"
  | "partial"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "budget_exhausted"
  | "paused";

export type AgentStepSnapshot = {
  sequence: number;
  toolName: string | null;
  input: Record<string, unknown> | null;
  output: unknown;
  thinkingSummary: string | null;
  resultSummary: string | null;
  screenshotRef: string | null;
  status: "succeeded" | "failed";
  errorMessage: string | null;
  createdAt: string;
};

export type AgentLoopResult = {
  status: AgentRunStatus;
  steps: AgentStepSnapshot[];
  tokenUsed: number;
  startedAt: string;
  finishedAt: string;
};

export type AgentLoopInput = {
  instanceId: string;
  goal: string;
  llm: LlmTurn;
  context: ToolContext;
  occupancy: OccupancyPort;
  excludeControlSessionId?: string;
  allowDestructive?: boolean;
  maxSteps?: number | null;
  maxDurationMs?: number | null;
  tokenBudget?: number | null;
  vision?: boolean;
  watchers?: readonly ScriptWatcher[];
  now?: () => number;
  onStep?: (step: AgentStepSnapshot) => Promise<void>;
  isCancelled?: () => Promise<boolean>;
  /**
   * A human asked to take the device over. The one-live-session-per-device
   * index means the human cannot hold a control session while the run does,
   * so humanHolding never fires for them; this is how the takeover arrives.
   */
  isTakeoverRequested?: () => Promise<boolean>;
};

const iso = (ms: number): string => new Date(ms).toISOString();

const toolText = (result: ToolResult): string =>
  result.content
    .filter(
      (item): item is { type: "text"; text: string } => item.type === "text",
    )
    .map((item) => item.text)
    .join("\n");

const toolImages = (result: ToolResult): LlmUserContent[] =>
  result.content
    .filter(
      (item): item is { type: "image"; data: string; mimeType: string } =>
        item.type === "image",
    )
    .map((item) => ({
      type: "image" as const,
      data: item.data,
      mimeType: item.mimeType,
    }));

const persistable = (result: ToolResult): Record<string, unknown> => ({
  isError: result.isError === true,
  text: toolText(result).slice(0, 8_000),
});

const SECRET_KEY =
  /api[-_]?key|password|secret|token|authorization|ciphertext|credential/i;

export const redactRecord = (
  value: Record<string, unknown> | null,
): Record<string, unknown> | null => {
  if (value === null) return null;
  return redactUnknown(value) as Record<string, unknown>;
};

const redactUnknown = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(redactUnknown);
  if (!value || typeof value !== "object") return value;
  const entries = Object.entries(value as Record<string, unknown>).map(
    ([key, child]) =>
      SECRET_KEY.test(key) ? [key, "[redacted]"] : [key, redactUnknown(child)],
  );
  return Object.fromEntries(entries);
};

export const extractScreenshotRef = (text: string): string | null => {
  const match = /原图\s+(\S+)/.exec(text);
  return match?.[1] ?? null;
};

const thinkingFrom = (blocks: readonly LlmContentBlock[]): string | null => {
  const thinking = blocks
    .filter(
      (
        block,
      ): block is {
        type: "thinking";
        thinking: string;
        signature: string;
      } => block.type === "thinking",
    )
    .map((block) => block.thinking.trim())
    .filter((text) => text.length > 0)
    .join("\n")
    .slice(0, 500);
  return thinking.length > 0 ? thinking : null;
};

const selectorInput = (
  instanceId: string,
  selector: ScriptWatcher["when"],
): Record<string, unknown> => ({
  instance: instanceId,
  ...selector,
});

export const agentVisibleTools = (
  context: ToolContext,
  allowDestructive: boolean,
): ToolDefinition[] => {
  const scopes = allowDestructive
    ? context.scopes
    : context.scopes.filter(
        (scope) => !DESTRUCTIVE_PERMISSIONS.includes(scope),
      );
  return visibleTools({
    scopes,
    device: context.device,
    vision: context.vision,
  }).filter((tool) => !LEASE_TOOL_NAMES.has(tool.name));
};

const toLlmTools = (tools: readonly ToolDefinition[]): LlmTool[] =>
  tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
  }));

const invoke = async (
  context: ToolContext,
  name: string,
  input: Record<string, unknown>,
  tools: readonly ToolDefinition[],
): Promise<ToolResult> => {
  const offered = tools.find((tool) => tool.name === name);
  if (!offered) {
    return {
      content: [{ type: "text", text: `工具 ${name} 不在当前工具集中` }],
      isError: true,
    };
  }
  const visible = findTool(name, {
    scopes: context.scopes,
    device: context.device,
    vision: context.vision,
  });
  if (!visible) {
    return {
      content: [{ type: "text", text: `工具 ${name} 不在当前工具集中` }],
      isError: true,
    };
  }
  try {
    return await callTool(context, visible, input);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      content: [{ type: "text", text: message }],
      isError: true,
    };
  }
};

const foundElement = (result: ToolResult): boolean => {
  if (result.isError) return false;
  const text = toolText(result);
  return text.length > 0 && !text.startsWith("未找到");
};

export const runAgentLoop = async (
  input: AgentLoopInput,
): Promise<AgentLoopResult> => {
  const now = input.now ?? Date.now;
  const startedMs = now();
  const maxSteps = input.maxSteps ?? DEFAULT_AGENT_MAX_STEPS;
  const maxDurationMs = input.maxDurationMs ?? DEFAULT_AGENT_MAX_DURATION_MS;
  const tokenBudget = input.tokenBudget ?? DEFAULT_AGENT_TOKEN_BUDGET;
  const allowDestructive = input.allowDestructive === true;
  const vision = input.vision === true;
  const watchers = input.watchers ?? [];
  const llmTools = agentVisibleTools(input.context, allowDestructive);
  const observeTools = visibleTools({
    scopes: input.context.scopes,
    device: input.context.device,
    vision: input.context.vision,
  });
  const steps: AgentStepSnapshot[] = [];
  let tokenUsed = 0;
  let toolCalls = 0;
  let sequence = 0;

  const record = async (
    toolName: string | null,
    toolInput: Record<string, unknown> | null,
    result: ToolResult | { text: string; isError: boolean },
    thinkingSummary: string | null = null,
  ): Promise<AgentStepSnapshot> => {
    const isToolResult = "content" in result;
    const failed = isToolResult ? result.isError === true : result.isError;
    const text = isToolResult ? toolText(result) : result.text;
    const step: AgentStepSnapshot = {
      sequence,
      toolName,
      input: redactRecord(toolInput),
      output: isToolResult ? persistable(result) : { text: result.text },
      thinkingSummary,
      resultSummary: text.slice(0, 500) || null,
      screenshotRef:
        toolName === "screenshot" ? extractScreenshotRef(text) : null,
      status: failed ? "failed" : "succeeded",
      errorMessage: failed ? text.slice(0, 500) : null,
      createdAt: iso(now()),
    };
    sequence += 1;
    steps.push(step);
    await input.onStep?.(step);
    return step;
  };

  const finish = (status: AgentRunStatus): AgentLoopResult => ({
    status,
    steps,
    tokenUsed,
    startedAt: iso(startedMs),
    finishedAt: iso(now()),
  });

  const budgetHit = (): boolean => {
    if (now() - startedMs >= maxDurationMs) return true;
    if (toolCalls >= maxSteps) return true;
    if (tokenUsed >= tokenBudget) return true;
    return false;
  };

  const humanHolding = async (): Promise<boolean> =>
    input.occupancy.isHumanHolding(input.instanceId, {
      excludeControlSessionId: input.excludeControlSessionId,
    });

  const haltStatus = async (
    includeBudget = true,
  ): Promise<AgentRunStatus | null> => {
    if (await input.isCancelled?.()) return "cancelled";
    if (await input.isTakeoverRequested?.()) return "paused";
    if (await humanHolding()) return "paused";
    if (includeBudget && budgetHit()) return "budget_exhausted";
    return null;
  };

  const runWatchers = async (): Promise<void> => {
    for (const watcher of watchers) {
      const found = await invoke(
        input.context,
        "find_element",
        selectorInput(input.instanceId, watcher.when),
        observeTools,
      );
      await record(
        "find_element",
        selectorInput(input.instanceId, watcher.when),
        found,
      );
      if (!foundElement(found)) continue;
      if (watcher.do.type === "click") {
        const clicked = await invoke(
          input.context,
          "click_element",
          selectorInput(input.instanceId, watcher.do.selector),
          observeTools,
        );
        await record(
          "click_element",
          selectorInput(input.instanceId, watcher.do.selector),
          clicked,
        );
        continue;
      }
      const pressed = await invoke(
        input.context,
        "press_key",
        { instance: input.instanceId, key: watcher.do.key },
        observeTools,
      );
      await record(
        "press_key",
        { instance: input.instanceId, key: watcher.do.key },
        pressed,
      );
    }
  };

  const observe = async (): Promise<LlmUserContent[]> => {
    const dump = await invoke(
      input.context,
      "ui_dump",
      { instance: input.instanceId },
      observeTools,
    );
    await record("ui_dump", { instance: input.instanceId }, dump);
    const dumpText = toolText(dump);
    const empty = dumpText.includes(EMPTY_DUMP_HINT);
    const blocks: LlmUserContent[] = [
      { type: "text", text: `当前界面：\n${dumpText}` },
    ];
    if (!empty && !vision) return blocks;
    const shot = await invoke(
      input.context,
      "screenshot",
      { instance: input.instanceId },
      observeTools,
    );
    await record("screenshot", { instance: input.instanceId }, shot);
    blocks.push({ type: "text", text: toolText(shot) });
    blocks.push(...toolImages(shot));
    return blocks;
  };

  const messages: LlmMessage[] = [];
  let pending: LlmUserContent[] = [{ type: "text", text: input.goal }];

  while (true) {
    const halt = await haltStatus();
    if (halt) return finish(halt);

    await runWatchers();
    const observation = await observe();
    pending.push(...observation);
    messages.push({ role: "user", content: pending });
    pending = [];

    const haltAfterObserve = await haltStatus();
    if (haltAfterObserve) return finish(haltAfterObserve);

    let turn;
    try {
      const completeInput: LlmCompleteInput = {
        system: AGENT_SYSTEM_PROMPT,
        messages,
        tools: toLlmTools(llmTools),
      };
      turn = await input.llm.complete(completeInput);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await record(null, null, { text: message, isError: true });
      return finish("failed");
    }
    tokenUsed += turn.usage.inputTokens + turn.usage.outputTokens;
    messages.push({ role: "assistant", content: turn.content });
    const summary = turn.content
      .filter(
        (block): block is { type: "text"; text: string } =>
          block.type === "text",
      )
      .map((block) => block.text)
      .join("\n")
      .slice(0, 2_000);
    await record(
      null,
      null,
      {
        text: summary.length > 0 ? summary : turn.stopReason,
        isError: turn.stopReason === "refusal",
      },
      thinkingFrom(turn.content),
    );

    const haltAfterTurn = await haltStatus(false);
    if (haltAfterTurn) return finish(haltAfterTurn);

    const inspection = readLlmStop(turn);
    switch (inspection.stopReason) {
      case "refusal":
        return finish("failed");
      case "max_tokens":
        return finish("budget_exhausted");
      case "end_turn":
        return finish("succeeded");
      case "tool_use": {
        const haltBeforeTools = await haltStatus(false);
        if (haltBeforeTools) return finish(haltBeforeTools);
        const uses = inspection.toolUses;
        const results = await Promise.all(
          uses.map(async (use: LlmToolUseBlock) => {
            const result = await invoke(
              input.context,
              use.name,
              { instance: input.instanceId, ...use.input },
              llmTools,
            );
            await record(
              use.name,
              { instance: input.instanceId, ...use.input },
              result,
            );
            toolCalls += 1;
            return {
              toolUseId: use.id,
              content: toolText(result).slice(0, 8_000) || "(ok)",
              isError: result.isError === true,
            };
          }),
        );
        pending = [...packToolResults(results).content];
        break;
      }
    }
  }
};
