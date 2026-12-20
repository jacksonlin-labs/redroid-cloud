import { EventEmitter } from "node:events";
import type { Server } from "node:http";
import type { Socket } from "node:net";
import { describe, expect, it, vi } from "vitest";

import { installGracefulShutdown } from "./graceful-shutdown.js";

describe("Bridge graceful shutdown", () => {
  it("destroys upgraded or long-lived sockets before closing the server", async () => {
    const serverEvents = new EventEmitter();
    const close = vi.fn((callback: () => void) => callback());
    const server = Object.assign(serverEvents, { close }) as unknown as Server;
    const socketEvents = new EventEmitter();
    const socketRecord = Object.assign(socketEvents, {
      destroyed: false,
    });
    const destroy = vi.fn(() => {
      socketRecord.destroyed = true;
      socketRecord.emit("close");
    });
    const socket = Object.assign(socketRecord, {
      destroy,
    }) as unknown as Socket;
    const exit = vi.fn();
    const controller = installGracefulShutdown(server, {
      exit,
      forceAfterMs: 1_000,
      registerSignals: false,
    });
    server.emit("connection", socket);
    expect(controller.sockets.size).toBe(1);

    controller.shutdown();

    expect(socket.destroyed).toBe(true);
    expect(controller.sockets.size).toBe(0);
    expect(close).toHaveBeenCalledOnce();
    expect(exit).toHaveBeenCalledWith(0);
  });
});
