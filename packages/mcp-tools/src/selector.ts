import {
  describeSelector,
  type Selector,
  type UiDriverOptions,
  type UiElement,
} from "@redroid/ui-automation";

const STRING_KEYS = [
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

const BOOL_KEYS = ["clickable", "enabled", "checkable", "scrollable"] as const;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const selectorProperties: Record<string, unknown> = {
  text: { type: "string", description: "节点 text 完全匹配。" },
  textContains: { type: "string", description: "节点 text 包含这段。" },
  textMatches: { type: "string", description: "按 JS 正则源码匹配 text。" },
  resourceId: { type: "string", description: "完整 resource-id。" },
  description: { type: "string", description: "content-desc 完全匹配。" },
  descriptionContains: {
    type: "string",
    description: "content-desc 包含这段。",
  },
  descriptionMatches: {
    type: "string",
    description: "按 JS 正则源码匹配 content-desc。",
  },
  className: {
    type: "string",
    description: "完整 class，例如 android.widget.TextView。",
  },
  packageName: { type: "string", description: "节点所属应用包名。" },
  clickable: { type: "boolean", description: "是否可点击。" },
  enabled: { type: "boolean", description: "是否启用。" },
  checkable: { type: "boolean", description: "是否可勾选。" },
  scrollable: { type: "boolean", description: "是否可滚动。" },
  index: {
    type: "integer",
    description: "同时命中多个时取第几个，0 基；负数从末尾取。",
  },
  child: {
    $ref: "#/$defs/selector",
    description: "在命中节点的子树里继续匹配。",
  },
  sibling: {
    $ref: "#/$defs/selector",
    description: "在命中节点的同级里继续匹配。",
  },
};

export const selectorDefs = {
  selector: {
    type: "object",
    properties: selectorProperties,
    additionalProperties: false,
  },
};

export const waitProperties: Record<string, unknown> = {
  timeoutMs: {
    type: "integer",
    description: "等待上限，毫秒。默认 10000。",
    minimum: 0,
  },
};

export function parseSelector(
  input: Record<string, unknown>,
  label = "选择器",
): Selector {
  const selector: Selector = {};
  let seen = 0;

  for (const key of STRING_KEYS) {
    if (!(key in input) || input[key] === undefined) continue;
    const value = input[key];
    if (typeof value !== "string")
      throw new Error(`${label}.${key} 必须是字符串`);
    selector[key] = value;
    seen += 1;
  }

  for (const key of BOOL_KEYS) {
    if (!(key in input) || input[key] === undefined) continue;
    const value = input[key];
    if (typeof value !== "boolean")
      throw new Error(`${label}.${key} 必须是布尔值`);
    selector[key] = value;
    seen += 1;
  }

  if ("index" in input && input.index !== undefined) {
    const value = input.index;
    if (typeof value !== "number" || !Number.isInteger(value))
      throw new Error(`${label}.index 必须是整数`);
    selector.index = value;
    seen += 1;
  }

  if ("child" in input && input.child !== undefined) {
    if (!isPlainObject(input.child))
      throw new Error(`${label}.child 必须是对象`);
    selector.child = parseSelector(input.child, `${label}.child`);
    seen += 1;
  }

  if ("sibling" in input && input.sibling !== undefined) {
    if (!isPlainObject(input.sibling))
      throw new Error(`${label}.sibling 必须是对象`);
    selector.sibling = parseSelector(input.sibling, `${label}.sibling`);
    seen += 1;
  }

  if (seen === 0)
    throw new Error(
      `缺少${label}（text / resourceId / description / className 等）`,
    );
  return selector;
}

export function parseWaitOptions(
  input: Record<string, unknown>,
): UiDriverOptions | undefined {
  if (!("timeoutMs" in input) || input.timeoutMs === undefined)
    return undefined;
  const value = input.timeoutMs;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0)
    throw new Error("timeoutMs 必须是非负整数");
  return { timeoutMs: value };
}

export function formatElement(element: UiElement): string {
  return JSON.stringify({
    text: element.text,
    resourceId: element.resourceId,
    contentDesc: element.contentDesc,
    className: element.className,
    packageName: element.packageName,
    bounds: element.bounds,
    centerX: element.centerX,
    centerY: element.centerY,
    clickable: element.clickable,
    enabled: element.enabled,
    checkable: element.checkable,
    checked: element.checked,
    scrollable: element.scrollable,
    selected: element.selected,
    path: element.path,
  });
}

export function formatSelector(selector: Selector): string {
  return describeSelector(selector);
}
