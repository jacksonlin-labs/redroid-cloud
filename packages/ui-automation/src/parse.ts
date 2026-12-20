import type { UiNode, UiTree } from "./types.js";

const TAG = /<\/?(?:hierarchy|node)\b[^>]*\/?>/g;

const decodeEntities = (value: string): string =>
  value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");

const parseBounds = (
  value: string,
): { x1: number; y1: number; x2: number; y2: number } => {
  const match = /\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/.exec(value);
  if (!match) {
    return { x1: 0, y1: 0, x2: 0, y2: 0 };
  }
  return {
    x1: Number(match[1]),
    y1: Number(match[2]),
    x2: Number(match[3]),
    y2: Number(match[4]),
  };
};

const attribute = (tag: string, name: string): string => {
  const match = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  return match?.[1] ?? "";
};

const flag = (tag: string, name: string): boolean =>
  attribute(tag, name) === "true";

const createNode = (tag: string, path: readonly number[]): UiNode => {
  const bounds = parseBounds(attribute(tag, "bounds"));
  return {
    text: decodeEntities(attribute(tag, "text")).trim(),
    resourceId: attribute(tag, "resource-id").trim(),
    contentDesc: decodeEntities(attribute(tag, "content-desc")).trim(),
    className: attribute(tag, "class"),
    packageName: attribute(tag, "package"),
    bounds,
    centerX: Math.round((bounds.x1 + bounds.x2) / 2),
    centerY: Math.round((bounds.y1 + bounds.y2) / 2),
    clickable: flag(tag, "clickable"),
    enabled: flag(tag, "enabled"),
    checkable: flag(tag, "checkable"),
    checked: flag(tag, "checked"),
    scrollable: flag(tag, "scrollable"),
    selected: flag(tag, "selected"),
    path,
    children: [],
  };
};

export function parseHierarchy(xml: string): UiTree {
  const tags = xml.match(TAG) ?? [];
  let rotation = 0;
  const roots: UiNode[] = [];
  const stack: UiNode[] = [];

  for (const tag of tags) {
    if (tag.startsWith("<hierarchy")) {
      const raw = attribute(tag, "rotation");
      rotation = raw === "" ? 0 : Number(raw);
      continue;
    }
    if (tag.startsWith("</hierarchy") || tag.startsWith("</node")) {
      if (tag.startsWith("</node")) {
        stack.pop();
      }
      continue;
    }

    const parent = stack.at(-1);
    const siblings = parent ? parent.children : roots;
    const node = createNode(tag, [
      ...(parent ? parent.path : []),
      siblings.length,
    ]);
    (siblings as UiNode[]).push(node);
    if (!tag.endsWith("/>")) {
      stack.push(node);
    }
  }

  return { rotation, children: roots };
}
