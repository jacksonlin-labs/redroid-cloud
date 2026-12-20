import {
  parseHierarchy,
  nodeAtPoint,
  shortestUniqueSelector,
} from "@redroid/ui-automation";
import {
  parseScriptDefinition,
  type ScriptDefinition,
  type ScriptSelector,
  type ScriptStep,
  type ScriptWatcher,
} from "@redroid/shared";

export const COORDINATE_STEP_COMMENT = "坐标步骤，换机可能失效";

export type MaterializeableStep = {
  toolName: string | null;
  input: unknown;
  output: unknown;
  resultSummary: string | null;
  status: string;
};

export type MaterializeTrajectoryInput = {
  name: string;
  goal?: string;
  steps: readonly MaterializeableStep[];
  watchers?: readonly ScriptWatcher[];
};

export type MaterializeTrajectoryResult = {
  definition: ScriptDefinition;
  coordinateStepIds: string[];
  skippedTools: string[];
};

const SKIP_TOOLS = new Set([
  "ui_dump",
  "screenshot",
  "find_element",
  "get_element_text",
  "current_app",
  "screen_state",
  "list_apps",
  "device_info",
  "read_logcat",
  "get_clipboard",
  "set_clipboard",
]);

const SELECTOR_STRING_KEYS = [
  "text",
  "textContains",
  "textMatches",
  "resourceId",
  "description",
  "descriptionContains",
  "descriptionMatches",
  "className",
  "packageName",
] as const;

const SELECTOR_BOOL_KEYS = [
  "clickable",
  "enabled",
  "checkable",
  "scrollable",
] as const;

const DUMP_LINE = /^\((\d+),(\d+)\) (\S+) (.*)$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const stepId = (index: number) => `s${index + 1}`;

const textOf = (step: MaterializeableStep): string => {
  if (step.resultSummary) return step.resultSummary;
  if (isRecord(step.output) && typeof step.output.text === "string")
    return step.output.text;
  return "";
};

const requireString = (input: Record<string, unknown>, key: string): string => {
  const value = input[key];
  if (typeof value !== "string" || value.length === 0)
    throw new Error(`工具参数 ${key} 必须是非空字符串`);
  return value;
};

const requireInt = (input: Record<string, unknown>, key: string): number => {
  const value = input[key];
  if (typeof value !== "number" || !Number.isInteger(value))
    throw new Error(`工具参数 ${key} 必须是整数`);
  return value;
};

const selectorFromInput = (input: Record<string, unknown>): ScriptSelector => {
  const selector: ScriptSelector = {};
  for (const key of SELECTOR_STRING_KEYS) {
    const value = input[key];
    if (typeof value === "string") selector[key] = value;
  }
  for (const key of SELECTOR_BOOL_KEYS) {
    const value = input[key];
    if (typeof value === "boolean") selector[key] = value;
  }
  if (typeof input.index === "number" && Number.isInteger(input.index))
    selector.index = input.index;
  if (isRecord(input.child)) selector.child = selectorFromInput(input.child);
  if (isRecord(input.sibling))
    selector.sibling = selectorFromInput(input.sibling);
  if (Object.keys(selector).length === 0) throw new Error("选择器不能为空");
  return selector;
};

const timeoutOf = (input: Record<string, unknown>): number | undefined =>
  typeof input.timeoutMs === "number" && Number.isInteger(input.timeoutMs)
    ? input.timeoutMs
    : undefined;

const withTimeout = (
  step: ScriptStep,
  input: Record<string, unknown>,
): ScriptStep => {
  const timeoutMs = timeoutOf(input);
  if (timeoutMs === undefined) return step;
  if (
    step.type === "ui.click" ||
    step.type === "ui.setText" ||
    step.type === "ui.waitFor" ||
    step.type === "ui.waitGone" ||
    step.type === "ui.scrollTo"
  )
    return { ...step, timeoutMs };
  return step;
};

const mapKey = (key: string): string =>
  key === "app_switch" ? "recents" : key;

type LocatedHit = {
  x: number;
  y: number;
  text: string;
  resourceId: string | null;
};

const parseLocatedHits = (text: string): LocatedHit[] => {
  const hits: LocatedHit[] = [];
  for (const line of text.split("\n")) {
    const match = DUMP_LINE.exec(line.trim());
    if (!match) continue;
    const rest = match[4] ?? "";
    const hashed = /^(.*)  #(.+)$/.exec(rest);
    const labelled = hashed?.[1] ?? rest;
    const label = labelled.trim();
    const hashedId = hashed?.[2] ?? null;
    const resourceId = hashedId ?? (label.includes(":id/") ? label : null);
    hits.push({
      x: Number(match[1]),
      y: Number(match[2]),
      text: resourceId && label === resourceId ? "" : label,
      resourceId,
    });
  }
  return hits;
};

const selectorFromDump = (
  dumpText: string | null,
  x: number,
  y: number,
): ScriptSelector | null => {
  if (!dumpText) return null;
  if (dumpText.includes("<hierarchy")) {
    const tree = parseHierarchy(dumpText);
    const node = nodeAtPoint(tree, x, y);
    const selector = node ? shortestUniqueSelector(tree, node) : null;
    if (!selector) return null;
    const mapped: ScriptSelector = {};
    if (selector.text !== undefined) mapped.text = selector.text;
    if (selector.resourceId !== undefined)
      mapped.resourceId = selector.resourceId;
    if (selector.description !== undefined)
      mapped.description = selector.description;
    if (selector.className !== undefined) mapped.className = selector.className;
    if (selector.packageName !== undefined)
      mapped.packageName = selector.packageName;
    if (selector.clickable !== undefined) mapped.clickable = selector.clickable;
    if (selector.index !== undefined) mapped.index = selector.index;
    return Object.keys(mapped).length > 0 ? mapped : null;
  }
  const hit = parseLocatedHits(dumpText).find(
    (node) => node.x === x && node.y === y,
  );
  if (!hit) return null;
  if (hit.resourceId) return { resourceId: hit.resourceId };
  if (hit.text) return { text: hit.text };
  return null;
};

const tapStep = (
  id: string,
  input: Record<string, unknown>,
  dumpText: string | null,
): { step: ScriptStep; coordinate: boolean } => {
  const x = requireInt(input, "x");
  const y = requireInt(input, "y");
  const selector = selectorFromDump(dumpText, x, y);
  if (selector)
    return { step: { id, type: "ui.click", selector }, coordinate: false };
  return { step: { id, type: "input.tap", x, y }, coordinate: true };
};

const convertTool = (
  id: string,
  toolName: string,
  input: Record<string, unknown>,
  dumpText: string | null,
): { step: ScriptStep; coordinate: boolean } | "skip" => {
  switch (toolName) {
    case "click_element":
      return {
        step: withTimeout(
          { id, type: "ui.click", selector: selectorFromInput(input) },
          input,
        ),
        coordinate: false,
      };
    case "set_text_element":
      return {
        step: withTimeout(
          {
            id,
            type: "ui.setText",
            selector: selectorFromInput(input),
            value: requireString(input, "value"),
          },
          input,
        ),
        coordinate: false,
      };
    case "wait_for_element":
      return {
        step: withTimeout(
          { id, type: "ui.waitFor", selector: selectorFromInput(input) },
          input,
        ),
        coordinate: false,
      };
    case "wait_gone_element":
      return {
        step: withTimeout(
          { id, type: "ui.waitGone", selector: selectorFromInput(input) },
          input,
        ),
        coordinate: false,
      };
    case "scroll_to_element":
      return {
        step: withTimeout(
          { id, type: "ui.scrollTo", selector: selectorFromInput(input) },
          input,
        ),
        coordinate: false,
      };
    case "tap":
      return tapStep(id, input, dumpText);
    case "swipe":
      return {
        step: {
          id,
          type: "input.swipe",
          x1: requireInt(input, "x1"),
          y1: requireInt(input, "y1"),
          x2: requireInt(input, "x2"),
          y2: requireInt(input, "y2"),
          ...(typeof input.durationMs === "number"
            ? { durationMs: input.durationMs }
            : {}),
        },
        coordinate: true,
      };
    case "press_key":
      return {
        step: {
          id,
          type: "input.key",
          key: mapKey(requireString(input, "key")),
        },
        coordinate: false,
      };
    case "launch_app":
      return {
        step: {
          id,
          type: "app.launch",
          packageName: requireString(input, "packageName"),
          // Replay from the app's root screen: the Agent saw whatever page it
          // landed on, but a replay must not depend on where the app was left.
          clearTask: true,
        },
        coordinate: false,
      };
    case "stop_app":
      return {
        step: {
          id,
          type: "app.stop",
          packageName: requireString(input, "packageName"),
        },
        coordinate: false,
      };
    case "install_app":
      return {
        step: {
          id,
          type: "app.install",
          contentId: requireString(input, "contentId"),
        },
        coordinate: false,
      };
    case "uninstall_app":
      return {
        step: {
          id,
          type: "app.uninstall",
          packageName: requireString(input, "packageName"),
        },
        coordinate: false,
      };
    case "grant_permission":
      return {
        step: {
          id,
          type: "app.grant",
          packageName: requireString(input, "packageName"),
          permission: requireString(input, "permission"),
        },
        coordinate: false,
      };
    case "clear_app_data":
      return {
        step: {
          id,
          type: "app.clearData",
          packageName: requireString(input, "packageName"),
        },
        coordinate: false,
      };
    case "push_file":
      return {
        step: {
          id,
          type: "file.push",
          contentId: requireString(input, "contentId"),
          remotePath: requireString(input, "remotePath"),
        },
        coordinate: false,
      };
    case "shell":
      return {
        step: {
          id,
          type: "shell.oneshot",
          template: requireString(input, "command"),
          args: {},
        },
        coordinate: false,
      };
    default:
      return "skip";
  }
};

const annotateDescription = (
  goal: string | undefined,
  coordinateStepIds: readonly string[],
  skippedTools: readonly string[],
): string | undefined => {
  const parts: string[] = [];
  if (goal) parts.push(goal);
  if (coordinateStepIds.length > 0)
    parts.push(`${COORDINATE_STEP_COMMENT}：${coordinateStepIds.join(", ")}`);
  if (skippedTools.length > 0)
    parts.push(`未映射工具：${[...new Set(skippedTools)].join(", ")}`);
  if (parts.length === 0) return undefined;
  return parts.join("\n").slice(0, 4000);
};

const SCROLL_TARGETS = new Set(["ui.click", "ui.setText"]);
const SCROLL_TO_TIMEOUT_MS = 30_000;

/**
 * A selector the Agent clicked was on screen where the Agent's list happened
 * to be scrolled; on replay the list may start elsewhere. On LAN a materialized
 * script timed out clicking "Display" (and, from another run, an item the Agent
 * only visited by mistake) because the target was below the fold. So every
 * selector click / setText is preceded by a ui.scrollTo on the same selector:
 * it returns at once when the target is visible and otherwise searches in both
 * directions. The Agent's own swipes right before such a step were its way of
 * doing that search and are dropped; swipes followed by anything else stay as
 * recorded coordinates. Ids are renumbered afterwards.
 */
export const collapseExploratorySwipes = (
  steps: readonly ScriptStep[],
  coordinateIds: ReadonlySet<string>,
): { steps: ScriptStep[]; coordinateStepIds: string[] } => {
  const out: Array<{ step: ScriptStep; coordinate: boolean }> = [];
  let pending: ScriptStep[] = [];
  const flush = () => {
    for (const swipe of pending)
      out.push({ step: swipe, coordinate: coordinateIds.has(swipe.id) });
    pending = [];
  };
  for (const step of steps) {
    if (step.type === "input.swipe") {
      pending.push(step);
      continue;
    }
    if (SCROLL_TARGETS.has(step.type) && "selector" in step) {
      pending = [];
      out.push({
        step: {
          id: step.id,
          type: "ui.scrollTo",
          selector: step.selector,
          timeoutMs: SCROLL_TO_TIMEOUT_MS,
        },
        coordinate: false,
      });
    } else flush();
    out.push({ step, coordinate: coordinateIds.has(step.id) });
  }
  flush();
  const renumbered = out.map((entry, index) => ({
    ...entry,
    step: { ...entry.step, id: stepId(index) } as ScriptStep,
  }));
  return {
    steps: renumbered.map((entry) => entry.step),
    coordinateStepIds: renumbered
      .filter((entry) => entry.coordinate)
      .map((entry) => entry.step.id),
  };
};

export const materializeAgentTrajectory = (
  input: MaterializeTrajectoryInput,
): MaterializeTrajectoryResult => {
  const coordinateStepIds: string[] = [];
  const skippedTools: string[] = [];
  const steps: ScriptStep[] = [];
  let dumpText: string | null = null;
  for (const step of input.steps) {
    if (step.toolName === "ui_dump" && step.status === "succeeded") {
      dumpText = textOf(step) || dumpText;
      continue;
    }
    if (step.status !== "succeeded" || !step.toolName) continue;
    if (SKIP_TOOLS.has(step.toolName)) continue;
    const raw = isRecord(step.input) ? step.input : {};
    const converted = convertTool(
      stepId(steps.length),
      step.toolName,
      raw,
      dumpText,
    );
    if (converted === "skip") {
      skippedTools.push(step.toolName);
      continue;
    }
    if (converted.coordinate) coordinateStepIds.push(converted.step.id);
    steps.push(converted.step);
  }
  if (steps.length === 0) throw new Error("没有可固化为脚本的成功工具调用");
  const collapsed = collapseExploratorySwipes(
    steps,
    new Set(coordinateStepIds),
  );
  steps.splice(0, steps.length, ...collapsed.steps);
  coordinateStepIds.splice(
    0,
    coordinateStepIds.length,
    ...collapsed.coordinateStepIds,
  );
  const name = input.name.trim().slice(0, 128);
  const description = annotateDescription(
    input.goal,
    coordinateStepIds,
    skippedTools,
  );
  return {
    definition: parseScriptDefinition({
      name,
      ...(description === undefined ? {} : { description }),
      params: [],
      steps,
      ...(input.watchers && input.watchers.length > 0
        ? { watchers: input.watchers }
        : {}),
    }),
    coordinateStepIds,
    skippedTools,
  };
};
