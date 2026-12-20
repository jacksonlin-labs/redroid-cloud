import { matchAll } from "./match.js";
import type { Selector, UiNode, UiTree } from "./types.js";

const area = (node: UiNode): number =>
  Math.max(0, node.bounds.x2 - node.bounds.x1) *
  Math.max(0, node.bounds.y2 - node.bounds.y1);

const containsPoint = (node: UiNode, x: number, y: number): boolean =>
  x >= node.bounds.x1 &&
  x < node.bounds.x2 &&
  y >= node.bounds.y1 &&
  y < node.bounds.y2;

const walk = (
  nodes: readonly UiNode[],
  visit: (node: UiNode) => void,
): void => {
  for (const node of nodes) {
    visit(node);
    walk(node.children, visit);
  }
};

const pathKey = (path: readonly number[]): string => path.join(".");

/** Every node under the point, innermost (smallest) first. */
export function nodesAtPoint(tree: UiTree, x: number, y: number): UiNode[] {
  const hits: UiNode[] = [];
  walk(tree.children, (node) => {
    if (node.bounds.x2 <= node.bounds.x1 || node.bounds.y2 <= node.bounds.y1)
      return;
    if (containsPoint(node, x, y)) hits.push(node);
  });
  hits.sort((left, right) => {
    const byArea = area(left) - area(right);
    if (byArea !== 0) return byArea;
    if (left.clickable !== right.clickable) return left.clickable ? -1 : 1;
    return right.path.length - left.path.length;
  });
  return hits;
}

export function nodeAtPoint(tree: UiTree, x: number, y: number): UiNode | null {
  return nodesAtPoint(tree, x, y)[0] ?? null;
}

const identifies = (
  tree: UiTree,
  selector: Selector,
  node: UiNode,
): boolean => {
  const hits = matchAll(tree, selector);
  const first = hits[0];
  return (
    hits.length === 1 &&
    first !== undefined &&
    pathKey(first.path) === pathKey(node.path)
  );
};

const candidatesFor = (node: UiNode): Selector[] => {
  const candidates: Selector[] = [];
  if (node.resourceId) candidates.push({ resourceId: node.resourceId });
  if (node.text) candidates.push({ text: node.text });
  if (node.contentDesc) candidates.push({ description: node.contentDesc });
  if (node.resourceId && node.text)
    candidates.push({ resourceId: node.resourceId, text: node.text });
  if (node.text && node.className)
    candidates.push({ text: node.text, className: node.className });
  if (node.contentDesc && node.className)
    candidates.push({
      description: node.contentDesc,
      className: node.className,
    });
  if (node.packageName && node.text)
    candidates.push({ packageName: node.packageName, text: node.text });
  return candidates;
};

export function shortestUniqueSelector(
  tree: UiTree,
  node: UiNode,
): Selector | null {
  const candidates = candidatesFor(node);
  for (const selector of candidates) {
    if (identifies(tree, selector, node)) return selector;
  }
  for (const selector of candidates) {
    const hits = matchAll(tree, selector);
    const index = hits.findIndex(
      (hit) => pathKey(hit.path) === pathKey(node.path),
    );
    if (index < 0) continue;
    const withIndex = { ...selector, index };
    if (identifies(tree, withIndex, node)) return withIndex;
  }
  return null;
}
