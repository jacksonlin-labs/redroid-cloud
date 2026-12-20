/**
 * Screenshots and the file browser for the native commands group (01 §5.8).
 *
 * - `screenshot.capture`: `exec:screencap -p` straight into the content
 *   registry; no temporary file on the device, so nothing to remove.
 * - `file.list`: sync `LIS2` when the device negotiated `ls_v2` (64-bit
 *   sizes), else `LIST`; entries in the STF backend's shape.
 * - `file.download`: an lstat first (`LST2` / v1 `STAT`; `STA2` would follow
 *   the link) rejects symlinks, directories and other non-regular files, then
 *   `RECV` streams into the registry, bounded at 512 MiB.
 *
 * Paths are canonicalised (and confined to shared storage) before they reach
 * the device; they never reach a log, an audit record or a metric.
 */

import { posix } from "node:path";
import { Readable } from "node:stream";

import type { Phase4ClientMessage } from "@redroid/redroid-contract";

import type { AdbExecutor } from "./adb-exec.js";
import type { AdbServer } from "./adb-host.js";
import { adbSyncList, adbSyncRecv, adbSyncStat } from "./adb-sync.js";
import type { DeviceChannel } from "./device-backend.js";
import {
  androidFileType,
  assertPngCapture,
  canonicalAndroidPath,
  type Phase5ContentRegistry,
} from "./phase5-content.js";

type FileList = Extract<Phase4ClientMessage, { type: "file.list" }>;
type FileDownload = Extract<Phase4ClientMessage, { type: "file.download" }>;

const SCREENSHOT_MAX_BYTES = 32 * 1024 * 1024;
const FILE_DOWNLOAD_MAX_BYTES = 512 * 1024 * 1024;
const FILE_LIST_MAX_ENTRIES = 10_000;
const SHARED_STORAGE = "/storage/emulated/0";

const fileError = (code: string, message: string) =>
  Object.assign(new Error(message), { code });

export interface FileListEntry {
  name: string;
  path: string;
  type: "file" | "directory" | "other";
  size: number | null;
  modifiedAt: string | null;
  permission: string | null;
}

/** One sync directory entry as the file browser shows it. */
export const fileListEntry = (
  directory: string,
  entry: { name: string; mode: number; size: number; mtime: number },
): FileListEntry | null => {
  const { name } = entry;
  if (!name || name === "." || name === ".." || /[\r\n/]/.test(name))
    return null;
  const detected = androidFileType({ mode: entry.mode });
  return {
    name,
    path: canonicalAndroidPath(posix.join(directory, name)),
    type:
      detected === "directory"
        ? "directory"
        : detected === "file"
          ? "file"
          : "other",
    size:
      Number.isSafeInteger(entry.size) && entry.size >= 0 ? entry.size : null,
    modifiedAt:
      Number.isFinite(entry.mtime) && entry.mtime > 0
        ? new Date(entry.mtime * 1000).toISOString()
        : null,
    permission: `0${(entry.mode & 0o7777).toString(8).padStart(4, "0")}`,
  };
};

export class NativeFiles {
  constructor(
    private readonly channel: DeviceChannel,
    private readonly adb: AdbExecutor,
    private readonly server: AdbServer,
    private readonly contentRegistry: Phase5ContentRegistry,
  ) {}

  private get grant() {
    return this.channel.grant;
  }

  private target() {
    return {
      host: this.server.host,
      port: this.server.port,
      serial: this.grant.serial,
      ...(this.server.createSocket
        ? { createSocket: this.server.createSocket }
        : {}),
    };
  }

  private listScreenshots() {
    this.channel.emit("screenshot.list", {
      items: this.contentRegistry.list(this.grant, "screenshot"),
    });
  }

  async captureScreenshot(): Promise<Record<string, unknown>> {
    const chunks: Buffer[] = [];
    let size = 0;
    const aborter = new AbortController();
    const onAbort = () => aborter.abort();
    this.channel.signal.addEventListener("abort", onAbort, { once: true });
    let tooLarge = false;
    try {
      await this.adb.streamExec(
        this.grant.serial,
        "screencap -p",
        (chunk) => {
          size += chunk.length;
          if (size > SCREENSHOT_MAX_BYTES) {
            tooLarge = true;
            aborter.abort();
            return;
          }
          chunks.push(chunk);
        },
        aborter.signal,
      );
    } finally {
      this.channel.signal.removeEventListener("abort", onAbort);
    }
    if (tooLarge) throw fileError("CONTENT_TOO_LARGE", "screenshot too large");
    const bytes = assertPngCapture(Buffer.concat(chunks));
    const stored = await this.contentRegistry.putBuffer({
      grant: this.grant,
      kind: "screenshot",
      capability: "screenshot.download",
      fileName: `screenshot-${Date.now()}.png`,
      contentType: "image/png",
      bytes,
      maxBytes: SCREENSHOT_MAX_BYTES,
      maxItems: 50,
      // Long enough to outlive reconnects within a working session; the list
      // is still explicitly clearable.
      ttlMs: 4 * 60 * 60_000,
    });
    await this.channel.audit("stf.control.screenshot-capture", {
      bytes: stored.size,
    });
    this.listScreenshots();
    return { id: stored.ref };
  }

  screenshotList(): Record<string, unknown> {
    this.listScreenshots();
    return {};
  }

  async screenshotClear(): Promise<Record<string, unknown>> {
    this.contentRegistry.clear(this.grant, "screenshot");
    await this.channel.audit("stf.control.screenshot-clear");
    this.channel.emit("screenshot.list", { items: [] });
    return {};
  }

  async list(payload: FileList["payload"]): Promise<Record<string, unknown>> {
    const path = canonicalAndroidPath(payload.path);
    const features = await this.adb.featuresOf(this.grant.serial);
    const listing = await adbSyncList({
      ...this.target(),
      remotePath: path,
      v2: features.has("ls_v2"),
      maxEntries: FILE_LIST_MAX_ENTRIES,
    });
    const entries = listing.entries.flatMap((entry) => {
      const value = fileListEntry(path, entry);
      return value ? [value] : [];
    });
    this.channel.emit("file.list", {
      path,
      parent: path === SHARED_STORAGE ? null : posix.dirname(path),
      entries,
    });
    return { count: entries.length };
  }

  async download(
    payload: FileDownload["payload"],
  ): Promise<Record<string, unknown>> {
    const path = canonicalAndroidPath(payload.path);
    const features = await this.adb.featuresOf(this.grant.serial);
    const stat = await adbSyncStat({
      ...this.target(),
      remotePath: path,
      v2: features.has("stat_v2"),
    });
    if (!stat.exists) throw fileError("PATH_INVALID", "file missing");
    const type = androidFileType({ mode: stat.mode });
    if (type === "symlink")
      throw fileError("SYMLINK_REJECTED", "symlink rejected");
    if (type === "directory")
      throw fileError("PATH_INVALID", "directory download rejected");
    if (type !== "file")
      throw fileError("PATH_INVALID", "non-regular file rejected");
    if (stat.size > FILE_DOWNLOAD_MAX_BYTES)
      throw fileError("MESSAGE_TOO_LARGE", "file too large");
    let stored;
    try {
      stored = await this.contentRegistry.putStream({
        grant: this.grant,
        kind: "file",
        capability: "files.download",
        fileName: posix.basename(path),
        contentType: "application/octet-stream",
        source: Readable.from(
          adbSyncRecv({
            ...this.target(),
            remotePath: path,
            signal: this.channel.signal,
          }),
        ),
        maxBytes: FILE_DOWNLOAD_MAX_BYTES,
      });
    } catch (error) {
      // The file grew past the bound while it was being read.
      if ((error as { code?: unknown })?.code === "CONTENT_TOO_LARGE")
        throw fileError("MESSAGE_TOO_LARGE", "file too large");
      throw error;
    }
    await this.channel.audit("stf.control.file-download", {
      bytes: stored.size,
    });
    this.channel.emit("transfer.ready", {
      kind: "file",
      ref: stored.ref,
      size: stored.size,
      expiresAt: stored.expiresAt,
    });
    return { ref: stored.ref, size: stored.size };
  }
}
