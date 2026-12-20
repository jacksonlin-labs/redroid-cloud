import type { Server } from "node:http";
import type { Socket } from "node:net";

export interface GracefulShutdownOptions {
  exit?: (code: number) => void;
  forceAfterMs?: number;
  registerSignals?: boolean;
}

export const installGracefulShutdown = (
  server: Server,
  options: GracefulShutdownOptions = {},
) => {
  const sockets = new Set<Socket>();
  const exit = options.exit ?? ((code: number) => process.exit(code));
  let shuttingDown = false;

  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });

  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    for (const socket of sockets) socket.destroy();
    const forceTimer = setTimeout(() => exit(1), options.forceAfterMs ?? 5_000);
    forceTimer.unref();
    server.close(() => {
      clearTimeout(forceTimer);
      exit(0);
    });
  };

  if (options.registerSignals !== false) {
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  }

  return { shutdown, sockets };
};
