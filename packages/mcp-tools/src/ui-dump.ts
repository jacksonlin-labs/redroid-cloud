/**
 * `uiautomator dump` produces a full view tree, most of which is layout
 * scaffolding an agent cannot act on. Handing that back verbatim costs a large
 * fraction of a context window to say very little, so the tree is reduced to
 * the nodes something can actually be done to, with the one attribute set
 * needed to do it.
 */

export interface UiNode {
  text?: string;
  resourceId?: string;
  contentDesc?: string;
  className?: string;
  /** Centre point, ready to pass to tap. */
  centerX: number;
  centerY: number;
  bounds: string;
  clickable: boolean;
  scrollable: boolean;
  checkable: boolean;
}

const attribute = (node: string, name: string): string => {
  const match = new RegExp(`\\s${name}="([^"]*)"`).exec(node);
  return match?.[1] ?? "";
};

const decodeEntities = (value: string): string =>
  value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");

/** `[x1,y1][x2,y2]` */
const parseBounds = (
  value: string,
): { x1: number; y1: number; x2: number; y2: number } | null => {
  const match = /\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/.exec(value);
  if (!match) return null;
  return {
    x1: Number(match[1]),
    y1: Number(match[2]),
    x2: Number(match[3]),
    y2: Number(match[4]),
  };
};

export function parseUiDump(xml: string): UiNode[] {
  const nodes: UiNode[] = [];
  for (const raw of xml.match(/<node\b[^>]*\/?>/g) ?? []) {
    const bounds = parseBounds(attribute(raw, "bounds"));
    if (!bounds) continue;
    // A zero-area node cannot be tapped and cannot be read; it is layout.
    if (bounds.x2 <= bounds.x1 || bounds.y2 <= bounds.y1) continue;

    const text = decodeEntities(attribute(raw, "text")).trim();
    const contentDesc = decodeEntities(attribute(raw, "content-desc")).trim();
    const resourceId = attribute(raw, "resource-id").trim();
    const clickable = attribute(raw, "clickable") === "true";
    const scrollable = attribute(raw, "scrollable") === "true";
    const checkable = attribute(raw, "checkable") === "true";

    // Keep anything actionable, and anything that carries a label - a static
    // price or error message is exactly what an agent came to read.
    if (!clickable && !scrollable && !checkable && !text && !contentDesc)
      continue;

    nodes.push({
      ...(text ? { text } : {}),
      ...(resourceId ? { resourceId } : {}),
      ...(contentDesc ? { contentDesc } : {}),
      ...(attribute(raw, "class")
        ? { className: attribute(raw, "class").split(".").pop() }
        : {}),
      centerX: Math.round((bounds.x1 + bounds.x2) / 2),
      centerY: Math.round((bounds.y1 + bounds.y2) / 2),
      bounds: attribute(raw, "bounds"),
      clickable,
      scrollable,
      checkable,
    });
  }
  return nodes;
}
