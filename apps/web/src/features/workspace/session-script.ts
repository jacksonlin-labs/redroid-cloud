import {
  SYSTEM_OPEN_TARGETS,
  parseScriptDefinition,
  type ScriptDefinition,
  type ScriptSelector,
  type ScriptStep,
} from "@redroid/shared";
import {
  nodesAtPoint,
  parseHierarchy,
  shortestUniqueSelector,
} from "@redroid/ui-automation/selector";

type SystemOpenTarget = (typeof SYSTEM_OPEN_TARGETS)[number];

export const COORDINATE_STEP_COMMENT = "坐标步骤，换机可能失效";

export type SessionGesture =
  | { type: "tap"; x: number; y: number; xml: string | null }
  | {
      type: "swipe";
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      durationMs?: number;
    }
  | { type: "key"; key: string }
  | { type: "app.launch"; packageName: string }
  | { type: "app.stop"; packageName: string }
  | { type: "system.open"; target: SystemOpenTarget };

const stepId = (index: number) => `s${index + 1}`;

const toScriptSelector = (selector: {
  text?: string;
  resourceId?: string;
  description?: string;
  className?: string;
  packageName?: string;
  clickable?: boolean;
  index?: number;
}): ScriptSelector => {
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
  return mapped;
};

type UiTreeNode = ReturnType<typeof nodesAtPoint>[number];
type UiTreeRoot = ReturnType<typeof parseHierarchy>;

const NAVIGATION_BAR = "android:id/navigationBarBackground";
/**
 * Window decoration, not something anyone taps on purpose. Recorded on LAN
 * as ui.click selectors — clicking a background's centre does nothing, so the
 * replay never went back or home.
 */
const DECOR_IDS = new Set([
  NAVIGATION_BAR,
  "android:id/statusBarBackground",
  "android:id/content",
]);

const isTarget = (node: UiTreeNode): boolean =>
  !DECOR_IDS.has(node.resourceId) &&
  (node.text !== "" || node.contentDesc !== "" || node.clickable);

/**
 * The navigation buttons are SystemUI's, outside the app's dump; the app
 * only has the bar's background under them. On a three-button bar the thirds
 * are back / home / recents, so the tap is recorded as that key.
 */
const navigationKey = (
  hits: readonly UiTreeNode[],
  x: number,
): "back" | "home" | "recents" | null => {
  const bar = hits.find((node) => node.resourceId === NAVIGATION_BAR);
  if (!bar) return null;
  const width = bar.bounds.x2 - bar.bounds.x1;
  const offset = x - bar.bounds.x1;
  if (width <= 0) return null;
  if (offset < width / 3) return "back";
  if (offset < (2 * width) / 3) return "home";
  return "recents";
};

/** A clickable row with no identifiers of its own is named by its label. */
const labelled = (tree: UiTreeRoot, node: UiTreeNode) => {
  const queue = [...node.children];
  while (queue.length > 0) {
    const child = queue.shift()!;
    if (child.text !== "" || child.contentDesc !== "") {
      const selector = shortestUniqueSelector(tree, child);
      if (selector) return selector;
    }
    queue.push(...child.children);
  }
  return null;
};

const tapStep = (
  id: string,
  gesture: Extract<SessionGesture, { type: "tap" }>,
): { step: ScriptStep; coordinate: boolean } => {
  if (gesture.xml) {
    const tree = parseHierarchy(gesture.xml);
    const hits = nodesAtPoint(tree, gesture.x, gesture.y);
    const key = navigationKey(hits, gesture.x);
    if (key) return { step: { id, type: "input.key", key }, coordinate: false };
    for (const node of hits) {
      if (!isTarget(node)) continue;
      const selector =
        shortestUniqueSelector(tree, node) ??
        (node.clickable ? labelled(tree, node) : null);
      if (selector)
        return {
          step: { id, type: "ui.click", selector: toScriptSelector(selector) },
          coordinate: false,
        };
      // The innermost clickable owns the tap; do not name an outer one.
      if (node.clickable) break;
    }
  }
  return {
    step: { id, type: "input.tap", x: gesture.x, y: gesture.y },
    coordinate: true,
  };
};

const mapKey = (key: string): string =>
  key === "app_switch" ? "recents" : key;

export const materializeSession = (input: {
  name: string;
  gestures: readonly SessionGesture[];
}): { definition: ScriptDefinition; coordinateStepIds: string[] } => {
  const coordinateStepIds: string[] = [];
  const steps: ScriptStep[] = input.gestures.map((gesture, index) => {
    const id = stepId(index);
    switch (gesture.type) {
      case "tap": {
        const recorded = tapStep(id, gesture);
        if (recorded.coordinate) coordinateStepIds.push(id);
        return recorded.step;
      }
      case "swipe":
        coordinateStepIds.push(id);
        return {
          id,
          type: "input.swipe",
          x1: gesture.x1,
          y1: gesture.y1,
          x2: gesture.x2,
          y2: gesture.y2,
          ...(gesture.durationMs === undefined
            ? {}
            : { durationMs: gesture.durationMs }),
        };
      case "key":
        return { id, type: "input.key", key: mapKey(gesture.key) };
      case "app.launch":
        // From the app's root, so the replay does not depend on the page
        // the app was left on (same rule as materialized Agent runs).
        return {
          id,
          type: "app.launch",
          packageName: gesture.packageName,
          clearTask: true,
        };
      case "system.open":
        return { id, type: "system.open", target: gesture.target };
      case "app.stop":
        return { id, type: "app.stop", packageName: gesture.packageName };
    }
  });
  return {
    definition: parseScriptDefinition({
      name: input.name,
      params: [],
      steps,
    }),
    coordinateStepIds,
  };
};

export const formatScriptDraft = (
  definition: ScriptDefinition,
  coordinateStepIds: readonly string[],
): string => {
  const marked = new Set(coordinateStepIds);
  const header = JSON.stringify(
    {
      name: definition.name,
      ...(definition.description === undefined
        ? {}
        : { description: definition.description }),
      params: definition.params,
    },
    null,
    2,
  );
  const withoutBrace = header.trimEnd().replace(/\n}$/, "");
  const stepLines = definition.steps.map((step) => {
    const body = JSON.stringify(step, null, 2)
      .split("\n")
      .map((line, index) => (index === 0 ? line : `    ${line}`))
      .join("\n");
    const prefix = marked.has(step.id)
      ? `    // ${COORDINATE_STEP_COMMENT}\n    `
      : "    ";
    return `${prefix}${body}`;
  });
  return `${withoutBrace},\n  "steps": [\n${stepLines.join(",\n")}\n  ]\n}\n`;
};

export const parseScriptDraft = (text: string): ScriptDefinition => {
  const stripped = text
    .split("\n")
    .filter((line) => !/^\s*\/\//.test(line))
    .join("\n");
  return parseScriptDefinition(JSON.parse(stripped) as unknown);
};
