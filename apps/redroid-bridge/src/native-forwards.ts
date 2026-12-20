/**
 * Reverse port forwards for the native commands group (01 §5.10): a device
 * connection to `tcp:<devicePort>` reaches `127.0.0.1:<targetPort>` on this
 * host. The target is probed from the bridge first (2 s) so a forward to
 * nothing is refused up front, the same check STF's `forward.test` made.
 *
 * Each channel owns the forwards it created, at most ten, and removes them
 * when it closes. Only the bridge creates reverse forwards on 5038 (STF
 * retirement invariant 4), which is what lets startup clear them all.
 */

import { randomUUID } from "node:crypto";
import { connect } from "node:net";

import type { Phase4ClientMessage } from "@redroid/redroid-contract";

import { listDevices, type AdbServer } from "./adb-host.js";
import { AdbReverse } from "./adb-reverse.js";
import { isLoopbackAdbSerial } from "./adb-shell.js";
import type { DeviceChannel } from "./device-backend.js";

type Create = Extract<Phase4ClientMessage, { type: "port-forward.create" }>;
type Remove = Extract<Phase4ClientMessage, { type: "port-forward.remove" }>;

const MAX_FORWARDS = 10;
const PROBE_TIMEOUT_MS = 2_000;

const forwardError = (code: string, message: string, reason?: string) =>
  Object.assign(new Error(message), { code, ...(reason ? { reason } : {}) });

/** Resolves when something accepts a TCP connection on 127.0.0.1:`port`. */
export const probeLocalPort = (
  port: number,
  timeoutMs = PROBE_TIMEOUT_MS,
): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = connect({ host: "127.0.0.1", port });
    const done = (open: boolean) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(open);
    };
    const timer = setTimeout(() => done(false), timeoutMs);
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });

export class NativeForwards {
  private readonly forwards = new Map<
    string,
    { id: string; host: string; port: number }
  >();
  private readonly reverse: AdbReverse;

  constructor(
    private readonly channel: DeviceChannel,
    server: AdbServer,
    private readonly probe: (port: number) => Promise<boolean> = probeLocalPort,
  ) {
    this.reverse = new AdbReverse(server);
  }

  private publish() {
    this.channel.emit("port-forward.list", {
      items: [...this.forwards.values()],
    });
  }

  list(): Record<string, unknown> {
    this.publish();
    return {};
  }

  async create(payload: Create["payload"]): Promise<Record<string, unknown>> {
    if (this.forwards.size >= MAX_FORWARDS)
      throw forwardError("BACKPRESSURE_LIMIT", "forward limit");
    if (!(await this.probe(payload.targetPort)))
      throw forwardError(
        "STF_COMMAND_FAILED",
        "forward target closed",
        "目标端口没有服务在监听",
      );
    await this.reverse.create(
      this.channel.grant.serial,
      payload.devicePort,
      payload.targetPort,
    );
    const id = randomUUID();
    this.forwards.set(id, {
      id,
      host: payload.host,
      port: payload.devicePort,
    });
    await this.channel.audit("stf.control.port-forward-create", {
      devicePort: payload.devicePort,
      targetPort: payload.targetPort,
    });
    this.publish();
    return { id };
  }

  async remove(payload: Remove["payload"]): Promise<Record<string, unknown>> {
    const forward = this.forwards.get(payload.id);
    if (forward) {
      await this.reverse.remove(this.channel.grant.serial, forward.port);
      this.forwards.delete(payload.id);
    }
    await this.channel.audit("stf.control.port-forward-remove");
    this.publish();
    return {};
  }

  /** Channel teardown: every forward this channel made goes. */
  async closeAll(): Promise<void> {
    const ports = [...this.forwards.values()].map((forward) => forward.port);
    this.forwards.clear();
    await Promise.all(
      ports.map((port) =>
        this.reverse
          .remove(this.channel.grant.serial, port)
          .catch(() => undefined),
      ),
    );
  }
}

/**
 * Bridge startup: a previous process may have died with forwards in place,
 * and nothing else creates them, so every connected device is cleared.
 */
export const clearReverseForwards = async (
  server: AdbServer,
): Promise<{ cleared: number; failed: number }> => {
  const reverse = new AdbReverse(server);
  const devices = (await listDevices(server)).filter(
    (device) => device.state === "device" && isLoopbackAdbSerial(device.serial),
  );
  const results = await Promise.allSettled(
    devices.map((device) => reverse.removeAll(device.serial)),
  );
  const failed = results.filter(
    (result) => result.status === "rejected",
  ).length;
  return { cleared: devices.length - failed, failed };
};
