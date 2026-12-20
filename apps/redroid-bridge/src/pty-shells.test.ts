import { describe, expect, it } from "vitest";
import type { Phase4TicketGrant } from "@redroid/redroid-contract";

import type { AdbPtyHandlers, AdbPtySession } from "./adb-shell.js";
import type { AuditMetadata, DeviceChannel } from "./device-backend.js";
import { SHELL_INIT_MARKER } from "./device-shared.js";
import { PtyShells } from "./pty-shells.js";

/** Stands in for the device side of one `shell,v2,pty:` session. */
class FakePty {
  handlers: AdbPtyHandlers | null = null;
  readonly written: string[] = [];
  readonly sizes: Array<[number, number]> = [];
  destroyed = false;
  listen(handlers: AdbPtyHandlers) {
    this.handlers = handlers;
  }
  write(data: string) {
    this.written.push(data);
  }
  resize(rows: number, cols: number) {
    this.sizes.push([rows, cols]);
  }
  pause() {}
  resume() {}
  destroy() {
    this.destroyed = true;
  }
}

const setup = () => {
  const ptys: FakePty[] = [];
  const events: Array<{ type: string; payload: unknown }> = [];
  const audits: Array<{ action: string; metadata?: AuditMetadata }> = [];
  const channel = {
    grant: { serial: "127.0.0.1:56000" } as Phase4TicketGrant,
    emit: (type: string, payload: unknown) => events.push({ type, payload }),
    bufferedAmount: () => 0,
    audit: async (action: string, metadata?: AuditMetadata) => {
      audits.push({ action, ...(metadata ? { metadata } : {}) });
    },
    close: () => undefined,
  } as unknown as DeviceChannel;
  const shells = new PtyShells({
    channel,
    adbHost: "127.0.0.1",
    adbPort: 5038,
    openPty: async () => {
      const pty = new FakePty();
      ptys.push(pty);
      return pty as unknown as AdbPtySession;
    },
  });
  return { shells, ptys, events, audits };
};

describe("PtyShells", () => {
  it("opens a PTY, applies the profile and withholds output until its marker", async () => {
    const { shells, ptys, events, audits } = setup();
    const opened = await shells.open(80, 24);
    expect(opened).toMatchObject({ mode: "pty" });
    const pty = ptys[0] as FakePty;
    expect(pty.written[0]).toContain("__REDROID_SHELL_READY_");
    pty.handlers?.onData("alias ls=… echo of the profile");
    expect(events).toEqual([]);
    pty.handlers?.onData(`${SHELL_INIT_MARKER}$ `);
    expect(events).toEqual([
      {
        type: "shell.output",
        payload: { shellSessionId: opened.shellSessionId, data: "$ " },
      },
    ]);
    expect(audits[0]?.action).toBe("stf.control.shell-open");
    await shells.closeAll("session-closed");
  });

  it("passes input and resize through and counts bytes", async () => {
    const { shells, ptys, audits } = setup();
    const { shellSessionId } = (await shells.open(80, 24)) as {
      shellSessionId: string;
    };
    shells.input(shellSessionId, "ls -l\n");
    expect(shells.resize(shellSessionId, 120, 40)).toEqual({
      cols: 120,
      rows: 40,
    });
    expect(ptys[0]?.written.at(-1)).toBe("ls -l\n");
    expect(ptys[0]?.sizes).toEqual([[40, 120]]);
    await shells.close(shellSessionId, "client");
    expect(ptys[0]?.destroyed).toBe(true);
    expect(audits.at(-1)).toMatchObject({
      action: "stf.control.shell-close",
      metadata: { shellSessionId, reason: "client", bytesIn: 6 },
    });
    expect(() => shells.input(shellSessionId, "x")).toThrow(/shell expired/);
  });

  it("allows two shells, then SHELL_LIMIT_REACHED", async () => {
    const { shells } = setup();
    await shells.open(80, 24);
    await shells.open(80, 24);
    await expect(shells.open(80, 24)).rejects.toMatchObject({
      code: "SHELL_LIMIT_REACHED",
    });
    await shells.closeAll("session-closed");
    expect(shells.size).toBe(0);
  });

  it("reports the device's exit and forgets the shell", async () => {
    const { shells, ptys, events } = setup();
    const { shellSessionId } = (await shells.open(80, 24)) as {
      shellSessionId: string;
    };
    ptys[0]?.handlers?.onExit(0);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(events.at(-1)).toEqual({
      type: "shell.exit",
      payload: { shellSessionId, exitCode: 0 },
    });
    expect(shells.size).toBe(0);
  });
});
