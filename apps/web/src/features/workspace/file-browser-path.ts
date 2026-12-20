/**
 * Address-bar behaviour for the device file browser.
 *
 * The browser only ever shows the one canonical root the bridge allows, so the
 * address bar can behave like a Windows Explorer one: crumbs for every ancestor
 * that jump straight to it, and a text box for typing or pasting a whole path.
 * Both halves need the same normalisation, otherwise a pasted path with a
 * trailing slash or a doubled separator would be rejected by the bridge for a
 * reason the operator cannot see.
 */

import i18n from "@/i18n";

export const FILE_BROWSER_ROOT = "/storage/emulated/0";
/** Explorer names the volume rather than repeating its mount point. */
export const fileBrowserRootLabel = () =>
  i18n.t("workspace.files.rootLabel");

export type FilePathSegment = { label: string; path: string };

/**
 * Returns the canonical form of a typed or pasted path, or `null` when it
 * leaves the allowed root — the same boundary `canonicalAndroidPath` enforces
 * on the bridge, applied early so the operator gets a message instead of a
 * failed command.
 */
export const normalizeFilePath = (
  value: string,
  root = FILE_BROWSER_ROOT,
): string | null => {
  const trimmed = value.trim();
  if (!trimmed) return root;
  if (/[\0\r\n]/.test(trimmed)) return null;
  const absolute = trimmed.startsWith("/") ? trimmed : `${root}/${trimmed}`;
  const parts: string[] = [];
  for (const part of absolute.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  const normalized = `/${parts.join("/")}`;
  return normalized === root || normalized.startsWith(`${root}/`)
    ? normalized
    : null;
};

/** Crumbs from the root down to `path`, each carrying the path it jumps to. */
export const filePathSegments = (
  path: string,
  root = FILE_BROWSER_ROOT,
): FilePathSegment[] => {
  const normalized = normalizeFilePath(path, root) ?? root;
  const segments: FilePathSegment[] = [
    { label: fileBrowserRootLabel(), path: root },
  ];
  let current = root;
  for (const name of normalized.slice(root.length).split("/").filter(Boolean)) {
    current = `${current}/${name}`;
    segments.push({ label: name, path: current });
  }
  return segments;
};
