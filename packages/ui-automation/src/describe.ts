import type { Selector } from "./types.js";

const FIELDS = [
  "text",
  "textContains",
  "textMatches",
  "resourceId",
  "description",
  "descriptionContains",
  "descriptionMatches",
  "className",
  "packageName",
  "clickable",
  "enabled",
  "checkable",
  "scrollable",
  "index",
] as const;

export function describeSelector(selector: Selector): string {
  const parts: string[] = [];
  for (const key of FIELDS) {
    const value = selector[key];
    if (value === undefined) {
      continue;
    }
    parts.push(`${key}=${JSON.stringify(value)}`);
  }
  if (selector.ocr) {
    const ocr = selector.ocr;
    const ocrParts = [
      ocr.text !== undefined ? `text=${JSON.stringify(ocr.text)}` : "",
      ocr.textContains !== undefined
        ? `textContains=${JSON.stringify(ocr.textContains)}`
        : "",
      ocr.textMatches !== undefined
        ? `textMatches=${JSON.stringify(ocr.textMatches)}`
        : "",
    ].filter(Boolean);
    parts.push(`ocr:text(${ocrParts.join(" ")})`);
  }
  if (selector.child) {
    parts.push(`child(${describeSelector(selector.child)})`);
  }
  if (selector.sibling) {
    parts.push(`sibling(${describeSelector(selector.sibling)})`);
  }
  return parts.join(" ");
}
