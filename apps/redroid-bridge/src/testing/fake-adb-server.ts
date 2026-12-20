/**
 * A real TCP listener that answers the adb host protocol from a script, for
 * tests of code that dials 5038. Each connection reads `xxxx<service>` host
 * messages one at a time and hands them to the handler, which writes whatever
 * bytes the real server would. After the handler calls `raw()`, everything the
 * client writes is delivered to `onRaw` instead (sync protocol, scrcpy control).
 */

import { createServer, type Server, type Socket } from "node:net";

export interface FakeAdbConnection {
  readonly socket: Socket;
  readonly services: string[];
  /** Stop parsing host messages; later client bytes go to `onRaw`. */
  raw(onRaw: (chunk: Buffer) => void): void;
  /** Writes `OKAY`. */
  okay(): void;
  /** Writes `FAIL` + 4-hex length + reason. */
  fail(reason: string): void;
  /** Writes `OKAY` + 4-hex length + payload (host query reply). */
  reply(payload: string | Buffer): void;
}

export type FakeAdbHandler = (
  service: string,
  connection: FakeAdbConnection,
) => void;

export interface FakeAdbServer {
  readonly port: number;
  readonly connections: FakeAdbConnection[];
  /** Number of connections the client has closed. */
  closed(): number;
  close(): Promise<void>;
}

const lengthPrefixed = (payload: Buffer) =>
  Buffer.concat([
    Buffer.from(payload.length.toString(16).padStart(4, "0"), "ascii"),
    payload,
  ]);

export const startFakeAdbServer = async (
  handler: FakeAdbHandler,
): Promise<FakeAdbServer> => {
  const connections: FakeAdbConnection[] = [];
  const sockets = new Set<Socket>();
  let closedCount = 0;
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    let buffered = Buffer.alloc(0);
    let rawHandler: ((chunk: Buffer) => void) | null = null;
    const connection: FakeAdbConnection = {
      socket,
      services: [],
      raw(onRaw) {
        rawHandler = onRaw;
      },
      okay() {
        socket.write("OKAY");
      },
      fail(reason) {
        socket.write(
          Buffer.concat([
            Buffer.from("FAIL", "ascii"),
            lengthPrefixed(Buffer.from(reason, "utf8")),
          ]),
        );
      },
      reply(payload) {
        socket.write(
          Buffer.concat([
            Buffer.from("OKAY", "ascii"),
            lengthPrefixed(
              Buffer.isBuffer(payload) ? payload : Buffer.from(payload, "utf8"),
            ),
          ]),
        );
      },
    };
    connections.push(connection);
    const consume = () => {
      while (!rawHandler && buffered.length >= 4) {
        const length = Number.parseInt(
          buffered.subarray(0, 4).toString("ascii"),
          16,
        );
        if (buffered.length < 4 + length) return;
        const service = buffered.subarray(4, 4 + length).toString("utf8");
        buffered = buffered.subarray(4 + length);
        connection.services.push(service);
        handler(service, connection);
      }
      const handlerNow = rawHandler as ((chunk: Buffer) => void) | null;
      if (handlerNow && buffered.length > 0) {
        const rest = buffered;
        buffered = Buffer.alloc(0);
        handlerNow(rest);
      }
    };
    socket.on("data", (chunk: Buffer) => {
      if (rawHandler) {
        rawHandler(chunk);
        return;
      }
      buffered = Buffer.concat([buffered, chunk]);
      consume();
    });
    socket.on("error", () => undefined);
    socket.on("close", () => {
      closedCount += 1;
      sockets.delete(socket);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("fake adb server has no port");
  return {
    port: address.port,
    connections,
    closed: () => closedCount,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
};

/** `[id:1][length:4 LE][payload]` — a shell protocol v2 frame. */
export const shellFrame = (id: number, payload: Buffer | string): Buffer => {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const header = Buffer.alloc(5);
  header.writeUInt8(id, 0);
  header.writeUInt32LE(body.length, 1);
  return Buffer.concat([header, body]);
};

/** Waits until `predicate` holds, polling the event loop. */
export const until = async (
  predicate: () => boolean,
  timeoutMs = 2_000,
): Promise<void> => {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs)
      throw new Error("condition not reached");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};
