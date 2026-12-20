/**
 * Interactive terminals over `shell,v2,pty:` on the local adb server, for the
 * native commands backend (native only has the PTY mode, 00 §4.1). The rules
 * are the ones the STF backend applies to its PTY mode: at most two shells per
 * channel, a 15-minute idle reaper, output withheld until the colour profile
 * has been applied, and output paused while the browser socket is behind.
 * The STF copy goes away with STF (SR-T37).
 */

import { randomUUID } from "node:crypto";

import { AdbPtySession } from "./adb-shell.js";
import type { DeviceChannel } from "./device-backend.js";
import {
  adbStableError,
  shellInitCommand,
  shellInitGate,
} from "./device-shared.js";

const MAX_SHELLS = 2;
const SHELL_OUTPUT_PAUSE_BYTES = 512 * 1024;
const SHELL_OUTPUT_RESUME_BYTES = 128 * 1024;
const SHELL_OUTPUT_PAUSE_LIMIT_MS = 10_000;
const SHELL_OUTPUT_CHUNK = 16_384;
const SHELL_IDLE_TIMEOUT_MS = 15 * 60_000;
const SHELL_INIT_GATE_MS = 2_000;

type PtyShell = {
  pty: AdbPtySession | null;
  expiresAt: number;
  openedAt: number;
  bytesIn: number;
  bytesOut: number;
  resumeTimer: ReturnType<typeof setInterval> | null;
  pausedAt: number | null;
  initTimer: ReturnType<typeof setTimeout> | null;
};

const shellError = (code: string, message: string) =>
  Object.assign(new Error(message), { code });

export interface PtyShellsOptions {
  channel: DeviceChannel;
  adbHost: string;
  adbPort: number;
  /** Injectable so tests can stand in for the adb server. */
  openPty?: typeof AdbPtySession.open;
  now?: () => number;
}

export class PtyShells {
  private readonly shells = new Map<string, PtyShell>();
  private readonly expiryTimer: ReturnType<typeof setInterval>;

  constructor(private readonly options: PtyShellsOptions) {
    this.expiryTimer = setInterval(() => this.reapIdle(), 30_000);
    this.expiryTimer.unref?.();
  }

  private get channel() {
    return this.options.channel;
  }

  private now() {
    return (this.options.now ?? Date.now)();
  }

  get size() {
    return this.shells.size;
  }

  async open(cols: number, rows: number): Promise<Record<string, unknown>> {
    if (this.shells.size >= MAX_SHELLS)
      throw shellError("SHELL_LIMIT_REACHED", "shell limit");
    const shellSessionId = randomUUID();
    const shell: PtyShell = {
      pty: null,
      expiresAt: this.now() + SHELL_IDLE_TIMEOUT_MS,
      openedAt: this.now(),
      bytesIn: 0,
      bytesOut: 0,
      resumeTimer: null,
      pausedAt: null,
      initTimer: null,
    };
    // A failed dial rejects the open; there is no one-shot fallback.
    await this.openPty(shellSessionId, shell, cols, rows);
    this.shells.set(shellSessionId, shell);
    await this.channel.audit("stf.control.shell-open", {
      shellSessionId,
      mode: "pty",
      cols,
      rows,
    });
    return { shellSessionId, mode: "pty" };
  }

  input(shellSessionId: string, data: string): Record<string, unknown> {
    const shell = this.shells.get(shellSessionId);
    if (!shell || shell.expiresAt <= this.now())
      throw shellError("SHELL_TIMEOUT", "shell expired");
    // Any keystroke keeps the shell alive; the idle reaper is for abandoned
    // sessions, not busy ones. The device shell owns echo and line editing.
    shell.expiresAt = this.now() + SHELL_IDLE_TIMEOUT_MS;
    shell.bytesIn += Buffer.byteLength(data);
    shell.pty?.write(data);
    return {};
  }

  resize(
    shellSessionId: string,
    cols: number,
    rows: number,
  ): Record<string, unknown> {
    const shell = this.shells.get(shellSessionId);
    if (!shell) throw shellError("SHELL_TIMEOUT", "shell missing");
    shell.pty?.resize(rows, cols);
    return { cols, rows };
  }

  async close(shellSessionId: string, reason: string): Promise<void> {
    const shell = this.shells.get(shellSessionId);
    if (!shell) return;
    this.release(shell);
    this.shells.delete(shellSessionId);
    await this.channel.audit("stf.control.shell-close", {
      shellSessionId,
      reason,
      mode: "pty",
      durationMs: this.now() - shell.openedAt,
      bytesIn: shell.bytesIn,
      bytesOut: shell.bytesOut,
    });
  }

  /** Channel teardown: every shell goes, and each close is still audited. */
  async closeAll(reason: string): Promise<void> {
    clearInterval(this.expiryTimer);
    const ids = [...this.shells.keys()];
    await Promise.all(
      ids.map((id) => this.close(id, reason).catch(() => undefined)),
    );
  }

  private release(shell: PtyShell) {
    if (shell.resumeTimer) clearInterval(shell.resumeTimer);
    shell.resumeTimer = null;
    shell.pausedAt = null;
    if (shell.initTimer) clearTimeout(shell.initTimer);
    shell.initTimer = null;
    shell.pty?.destroy();
  }

  private reapIdle() {
    const now = this.now();
    for (const [shellSessionId, shell] of this.shells)
      if (shell.expiresAt <= now)
        void this.close(shellSessionId, "timeout").catch(() =>
          this.channel.close(1011, "audit_unavailable"),
        );
  }

  /**
   * Stops reading from the device while the browser socket is behind, so a
   * chatty command throttles itself instead of tripping the slow-consumer
   * close on the whole session.
   */
  private applyBackpressure(shellSessionId: string, shell: PtyShell) {
    const pty = shell.pty;
    if (!pty || shell.resumeTimer) return;
    if (this.channel.bufferedAmount() < SHELL_OUTPUT_PAUSE_BYTES) return;
    pty.pause();
    shell.pausedAt = this.now();
    shell.resumeTimer = setInterval(() => {
      if (this.channel.bufferedAmount() <= SHELL_OUTPUT_RESUME_BYTES) {
        if (shell.resumeTimer) clearInterval(shell.resumeTimer);
        shell.resumeTimer = null;
        shell.pausedAt = null;
        pty.resume();
        return;
      }
      if (this.now() - (shell.pausedAt ?? 0) < SHELL_OUTPUT_PAUSE_LIMIT_MS)
        return;
      // The device out-ran the browser for too long; one runaway command
      // must not hold the whole control session hostage.
      this.channel.emit("shell.error", {
        shellSessionId,
        code: "BACKPRESSURE_LIMIT",
      });
      void this.close(shellSessionId, "backpressure").catch(() =>
        this.channel.close(1011, "audit_unavailable"),
      );
    }, 25);
  }

  private pump(shellSessionId: string, shell: PtyShell, text: string) {
    shell.bytesOut += Buffer.byteLength(text);
    for (let offset = 0; offset < text.length; offset += SHELL_OUTPUT_CHUNK)
      this.channel.emit("shell.output", {
        shellSessionId,
        data: text.slice(offset, offset + SHELL_OUTPUT_CHUNK),
      });
    this.applyBackpressure(shellSessionId, shell);
  }

  private async openPty(
    shellSessionId: string,
    shell: PtyShell,
    cols: number,
    rows: number,
  ) {
    const open = this.options.openPty ?? AdbPtySession.open;
    const session = await open({
      host: this.options.adbHost,
      port: this.options.adbPort,
      serial: this.channel.grant.serial,
      rows,
      cols,
    });
    shell.pty = session;
    let gate = "";
    let gated = true;
    // A shell that never answers the profile still has to become usable.
    const gateTimer = setTimeout(() => {
      if (!gated) return;
      gated = false;
      const pending = gate;
      gate = "";
      if (pending) this.pump(shellSessionId, shell, pending);
    }, SHELL_INIT_GATE_MS);
    shell.initTimer = gateTimer;
    session.listen({
      onData: (text) => {
        if (gated) {
          const result = shellInitGate(gate, text);
          gate = result.buffered;
          if (!result.open) return;
          gated = false;
          clearTimeout(gateTimer);
          if (result.forward) this.pump(shellSessionId, shell, result.forward);
          return;
        }
        this.pump(shellSessionId, shell, text);
      },
      onExit: (exitCode) => {
        this.channel.emit("shell.exit", { shellSessionId, exitCode });
        void this.close(shellSessionId, "exit").catch(() => undefined);
      },
      onError: (code) => {
        this.channel.emit("shell.error", {
          shellSessionId,
          code: adbStableError(code),
        });
        void this.close(shellSessionId, "error").catch(() => undefined);
      },
    });
    session.write(shellInitCommand());
  }
}
