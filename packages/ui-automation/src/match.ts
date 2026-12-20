import type { Selector, UiElement, UiNode, UiTree } from "./types.js";

const isZeroArea = (node: UiElement): boolean =>
  node.bounds.x2 <= node.bounds.x1 || node.bounds.y2 <= node.bounds.y1;

const toElement = (node: UiNode): UiElement => {
  const { children: _children, ...element } = node;
  return element;
};

const collectAll = (nodes: readonly UiNode[]): UiNode[] => {
  const result: UiNode[] = [];
  const walk = (node: UiNode) => {
    result.push(node);
    for (const child of node.children) {
      walk(child);
    }
  };
  for (const node of nodes) {
    walk(node);
  }
  return result;
};

const descendantsOf = (node: UiNode): UiNode[] => {
  const result: UiNode[] = [];
  const walk = (current: UiNode) => {
    for (const child of current.children) {
      result.push(child);
      walk(child);
    }
  };
  walk(node);
  return result;
};

const findByPath = (
  nodes: readonly UiNode[],
  path: readonly number[],
): UiNode | undefined => {
  let current: readonly UiNode[] = nodes;
  let node: UiNode | undefined;
  for (const index of path) {
    node = current[index];
    if (!node) {
      return undefined;
    }
    current = node.children;
  }
  return node;
};

const siblingsOf = (node: UiNode, tree: UiTree): UiNode[] => {
  const parentPath = node.path.slice(0, -1);
  const family =
    parentPath.length === 0
      ? tree.children
      : (findByPath(tree.children, parentPath)?.children ?? []);
  return family.filter((sibling) => sibling !== node);
};

const matchesFields = (node: UiNode, selector: Selector): boolean => {
  if (selector.text !== undefined && node.text !== selector.text) {
    return false;
  }
  if (
    selector.textContains !== undefined &&
    !node.text.includes(selector.textContains)
  ) {
    return false;
  }
  if (
    selector.textMatches !== undefined &&
    !new RegExp(selector.textMatches).test(node.text)
  ) {
    return false;
  }
  if (
    selector.resourceId !== undefined &&
    node.resourceId !== selector.resourceId
  ) {
    return false;
  }
  if (
    selector.description !== undefined &&
    node.contentDesc !== selector.description
  ) {
    return false;
  }
  if (
    selector.descriptionContains !== undefined &&
    !node.contentDesc.includes(selector.descriptionContains)
  ) {
    return false;
  }
  if (
    selector.descriptionMatches !== undefined &&
    !new RegExp(selector.descriptionMatches).test(node.contentDesc)
  ) {
    return false;
  }
  if (
    selector.className !== undefined &&
    node.className !== selector.className
  ) {
    return false;
  }
  if (
    selector.packageName !== undefined &&
    node.packageName !== selector.packageName
  ) {
    return false;
  }
  if (
    selector.clickable !== undefined &&
    node.clickable !== selector.clickable
  ) {
    return false;
  }
  if (selector.enabled !== undefined && node.enabled !== selector.enabled) {
    return false;
  }
  if (
    selector.checkable !== undefined &&
    node.checkable !== selector.checkable
  ) {
    return false;
  }
  if (
    selector.scrollable !== undefined &&
    node.scrollable !== selector.scrollable
  ) {
    return false;
  }
  return true;
};

const applyIndex = <T>(items: readonly T[], index: number | undefined): T[] => {
  if (index === undefined) {
    return [...items];
  }
  const resolved = index < 0 ? items.length + index : index;
  const item = items[resolved];
  return item === undefined ? [] : [item];
};

const matchFrom = (
  candidates: readonly UiNode[],
  selector: Selector,
  tree: UiTree,
): UiNode[] => {
  let matched = candidates.filter(
    (node) => !isZeroArea(node) && matchesFields(node, selector),
  );
  matched = applyIndex(matched, selector.index);
  if (selector.child) {
    const next: UiNode[] = [];
    for (const node of matched) {
      next.push(...matchFrom(descendantsOf(node), selector.child, tree));
    }
    matched = next;
  }
  if (selector.sibling) {
    const next: UiNode[] = [];
    for (const node of matched) {
      next.push(...matchFrom(siblingsOf(node, tree), selector.sibling, tree));
    }
    matched = next;
  }
  return matched;
};

const assertNoOcr = (selector: Selector): void => {
  if (selector.ocr)
    throw new Error(
      "ocr:text 不是 UI dump 选择器，请用 ocr.waitFor / ocr.click / find_ocr",
    );
  if (selector.child) assertNoOcr(selector.child);
  if (selector.sibling) assertNoOcr(selector.sibling);
};

export function matchAll(tree: UiTree, selector: Selector): UiElement[] {
  assertNoOcr(selector);
  return matchFrom(collectAll(tree.children), selector, tree).map(toElement);
}

export function matchOne(tree: UiTree, selector: Selector): UiElement | null {
  const [first] = matchAll(tree, { ...selector, index: selector.index ?? 0 });
  return first ?? null;
}
