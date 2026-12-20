/**
 * APK install for the native commands group (01 §5.9). The upload is already
 * on this host (phase4-upload.ts, `storage: "local"`); install pushes it with
 * sync to `/data/local/tmp/redroid-apk-<uploadRef>.apk`, reporting push bytes
 * as progress 0–90, runs `pm install -r` (the service-door path: no `-t`, no
 * `-g`), and removes the device copy whatever happened.
 *
 * The install runs beside the command queue (`ACK_DEFERRED`), so a cancel can
 * still be read while the push is in flight: it aborts the push. Once
 * `pm install` has started there is nothing to abort, so a cancel then is
 * CAPABILITY_UNSUPPORTED, the same rule as ADR-011.
 */

import { createReadStream } from "node:fs";

import { shellQuote } from "@redroid/device-port";
import type { Phase4ClientMessage } from "@redroid/redroid-contract";

import type { AdbExecutor } from "./adb-exec.js";
import type { AdbServer } from "./adb-host.js";
import { adbSyncPush } from "./adb-sync.js";
import { ACK_DEFERRED, type DeviceChannel } from "./device-backend.js";
import {
  androidFailureReason,
  parseResolvedLauncherActivity,
  phase4ErrorCode,
  shellComponentArgument,
} from "./device-shared.js";
import type { Phase4UploadRegistry } from "./phase4-upload.js";

type Install = Extract<Phase4ClientMessage, { type: "app.install" }>;
type Cancel = Extract<Phase4ClientMessage, { type: "app.install.cancel" }>;

const PM_INSTALL_TIMEOUT_MS = 5 * 60_000;
/** Progress events are sent every this many percent, not per chunk. */
const PROGRESS_STEP = 5;

const installError = (code: string, message: string, reason?: string) =>
  Object.assign(new Error(message), { code, ...(reason ? { reason } : {}) });

export const deviceApkPath = (uploadRef: string) =>
  `/data/local/tmp/redroid-apk-${uploadRef}.apk`;

type Active = { phase: "push" | "pm"; aborter: AbortController };

export class NativeApkInstaller {
  private readonly active = new Map<string, Active>();

  constructor(
    private readonly channel: DeviceChannel,
    private readonly adb: AdbExecutor,
    private readonly server: AdbServer,
    private readonly registry: Phase4UploadRegistry,
  ) {}

  private progress(uploadRef: string, value: number) {
    this.channel.emit("app.install.progress", {
      uploadRef,
      progress: Math.max(0, Math.min(100, Math.round(value))),
    });
  }

  install(message: Install): typeof ACK_DEFERRED {
    const { uploadRef } = message.payload;
    const record = this.registry.begin(uploadRef, this.channel.grant);
    if (!record.localPath) {
      // Uploaded while the commands group still ran on STF: its bytes live in
      // STF storage, which this backend does not read.
      this.registry.complete(uploadRef, "failed", "STF_COMMAND_FAILED");
      throw installError(
        "STF_COMMAND_FAILED",
        "upload not stored locally",
        "该安装包是切换前上传的，请重新上传",
      );
    }
    const manifest = record.manifest as { package?: unknown } | null;
    const packageName =
      typeof manifest?.package === "string" ? manifest.package : null;
    const aborter = new AbortController();
    const onClose = () => aborter.abort();
    this.channel.signal.addEventListener("abort", onClose, { once: true });
    this.active.set(uploadRef, { phase: "push", aborter });
    void this.run(message, {
      localPath: record.localPath,
      size: record.size,
      launch: record.launch,
      packageName,
      aborter,
    })
      .then(
        (payload) => this.channel.reply(message, payload),
        (error: unknown) => this.channel.fail(message, error),
      )
      .finally(() => {
        this.channel.signal.removeEventListener("abort", onClose);
        this.active.delete(uploadRef);
      })
      .catch(() => undefined);
    return ACK_DEFERRED;
  }

  private async run(
    message: Install,
    upload: {
      localPath: string;
      size: number;
      launch: boolean;
      packageName: string | null;
      aborter: AbortController;
    },
  ): Promise<Record<string, unknown>> {
    const { localPath, size, launch, packageName, aborter } = upload;
    const { uploadRef } = message.payload;
    const serial = this.channel.grant.serial;
    const remote = deviceApkPath(uploadRef);
    let pushed = 0;
    let reported = 0;
    this.progress(uploadRef, 0);
    try {
      const source = async function* (
        report: (bytes: number) => void,
      ): AsyncGenerator<Buffer> {
        for await (const chunk of createReadStream(localPath, {
          highWaterMark: 64 * 1024,
        })) {
          if (aborter.signal.aborted)
            throw installError("TRANSFER_CANCELED", "install canceled");
          report((chunk as Buffer).length);
          yield chunk as Buffer;
        }
      };
      await adbSyncPush({
        host: this.server.host,
        port: this.server.port,
        serial,
        remotePath: remote,
        source: source((bytes) => {
          pushed += bytes;
          const value = (pushed / Math.max(size, 1)) * 90;
          if (value - reported >= PROGRESS_STEP) {
            reported = value;
            this.progress(uploadRef, value);
          }
        }),
        ...(this.server.createSocket
          ? { createSocket: this.server.createSocket }
          : {}),
      });
      if (aborter.signal.aborted)
        throw installError("TRANSFER_CANCELED", "install canceled");
      const active = this.active.get(uploadRef);
      if (active) active.phase = "pm";
      this.progress(uploadRef, 90);
      const result = await this.adb.runShell(
        serial,
        `pm install -r ${remote}`,
        {
          timeoutMs: PM_INSTALL_TIMEOUT_MS,
          maxBytes: 64 * 1024,
        },
      );
      const output =
        result.stdout.toString("utf8") + result.stderr.toString("utf8");
      if (!/^\s*Success\s*$/m.test(output))
        throw installError(
          "STF_COMMAND_FAILED",
          "pm install failed",
          androidFailureReason(output) ?? "设备未确认安装结果",
        );
      this.registry.complete(uploadRef, "installed");
      let launched = false;
      if (launch && packageName) launched = await this.launch(packageName);
      this.progress(uploadRef, 100);
      await this.channel.audit("stf.control.app-install", {
        bytes: size,
        launch,
      });
      return { state: "installed", ...(launch ? { launched } : {}) };
    } catch (error) {
      const code = phase4ErrorCode(error, "STF_COMMAND_FAILED");
      this.registry.complete(
        uploadRef,
        code === "TRANSFER_CANCELED" ? "canceled" : "failed",
        code,
      );
      throw error;
    } finally {
      this.registry.releaseApk(uploadRef);
      await this.adb
        .runShell(serial, `rm -f ${remote}`, {
          timeoutMs: 15_000,
          maxBytes: 1024,
        })
        .catch(() => undefined);
    }
  }

  /** "Install and open": the launcher activity, as app.launch resolves it. */
  private async launch(packageName: string): Promise<boolean> {
    const serial = this.channel.grant.serial;
    const resolve = await this.adb.runShell(
      serial,
      `cmd package resolve-activity --brief ${shellQuote(packageName)}`,
      { timeoutMs: 15_000, maxBytes: 16 * 1024 },
    );
    const activity = parseResolvedLauncherActivity(
      packageName,
      resolve.stdout.toString("utf8"),
    );
    if (!activity) return false;
    const started = await this.adb.runShell(
      serial,
      `am start -n ${shellComponentArgument(packageName, activity)}`,
      { timeoutMs: 15_000, maxBytes: 16 * 1024 },
    );
    return !/^\s*Error/m.test(
      started.stdout.toString("utf8") + started.stderr.toString("utf8"),
    );
  }

  async cancel(message: Cancel): Promise<Record<string, unknown>> {
    const { uploadRef } = message.payload;
    const active = this.active.get(uploadRef);
    if (active) {
      if (active.phase === "pm")
        throw installError(
          "CAPABILITY_UNSUPPORTED",
          "pm install cannot be canceled",
          "安装已开始，无法取消",
        );
      active.aborter.abort();
      await this.channel.audit(
        "stf.control.app-install",
        undefined,
        "canceled",
      );
      return {};
    }
    const canceled = this.registry.cancel(uploadRef, this.channel.grant);
    if (canceled) this.registry.releaseApk(uploadRef);
    await this.channel.audit(
      "stf.control.app-install",
      canceled ? { bytes: canceled.size } : undefined,
      "canceled",
    );
    return {};
  }

  close() {
    for (const active of this.active.values()) active.aborter.abort();
  }
}
