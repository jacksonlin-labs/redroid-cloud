/**
 * The LAN client shared by the STF retirement scripts (parity.mjs,
 * baseline.mjs): credentials from ~/.config/redroid-cloud/parity.env, the
 * platform API as the token's user, `redroid-control-v1` channels through the
 * Bearer door, content downloads the way the console makes them, and device
 * checks over `ssh <host> adb -P 5038 -s <serial> exec-out` as the shell user.
 * Module state (session token, serial, control session) is set by the caller.
 */

import { execFile } from "node:child_process";
import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { request as httpsRequest } from "node:https";
import { request as httpRequest } from "node:http";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);
// No new dependency: the bridge's own websocket client.
const WebSocket = createRequire(
  path.join(repoRoot, "apps/redroid-bridge/package.json"),
)("ws");

export const setSessionToken = (value) => {
  sessionToken = value;
};
export const setSerial = (value) => {
  serial = value;
};
export const setControlSessionId = (value) => {
  controlSessionId = value;
};

// ---------------------------------------------------------------- credentials

export const envPath = path.join(homedir(), ".config/redroid-cloud/parity.env");
export const loadEnv = () => {
  let stat;
  try {
    stat = statSync(envPath);
  } catch {
    console.error(
      `${envPath} is missing (RC_PARITY_BASE_URL, RC_PARITY_TOKEN)`,
    );
    process.exit(2);
  }
  if ((stat.mode & 0o077) !== 0) {
    console.error(`${envPath} must be mode 600 (chmod 600 ${envPath})`);
    process.exit(2);
  }
  const values = {};
  for (const line of readFileSync(envPath, "utf8").split("\n")) {
    const match = /^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (match) values[match[1]] = match[2].replace(/^(['"])(.*)\1$/, "$2");
  }
  if (!values.RC_PARITY_BASE_URL || !values.RC_PARITY_TOKEN) {
    console.error(`${envPath} needs RC_PARITY_BASE_URL and RC_PARITY_TOKEN`);
    process.exit(2);
  }
  return values;
};
export const env = loadEnv();
export const baseUrl = new URL(env.RC_PARITY_BASE_URL);
export const sshHost = env.RC_PARITY_SSH_HOST ?? "redroid-host";
export const caFile =
  env.RC_PARITY_CA_FILE ??
  path.join(repoRoot, "mobile/assets/tls/platform-ca.pem");
export const ca =
  baseUrl.protocol === "https:" ? readFileSync(caFile) : undefined;

// ---------------------------------------------------------------- helpers

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const marker = (label) =>
  `SRPARITY-${label}-${randomBytes(4).toString("hex")}`;
export const stamp = () => new Date().toISOString();

/** One HTTP(S) request; resolves { status, headers, body: Buffer }. */
export const http = (
  method,
  pathname,
  { headers = {}, body, timeoutMs = 60_000 } = {},
) =>
  new Promise((resolve, reject) => {
    const url = new URL(pathname, baseUrl);
    const send = url.protocol === "https:" ? httpsRequest : httpRequest;
    const request = send(
      url,
      { method, headers, ca, timeout: timeoutMs },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () =>
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body: Buffer.concat(chunks),
          }),
        );
        response.on("error", reject);
      },
    );
    request.on("timeout", () =>
      request.destroy(new Error(`${method} ${url.pathname} timed out`)),
    );
    request.on("error", reject);
    if (body) request.end(body);
    else request.end();
  });

export class ApiError extends Error {
  constructor(status, code, message) {
    super(`${status} ${code}: ${message}`);
    this.status = status;
    this.code = code;
  }
}

export let sessionToken = "";
export const api = async (method, pathname, body) => {
  const headers = {
    authorization: `Bearer ${sessionToken}`,
    "x-correlation-id": `parity-${randomUUID()}`,
  };
  if (method !== "GET") headers["idempotency-key"] = randomUUID();
  let payload;
  if (body !== undefined) {
    payload = Buffer.from(JSON.stringify(body));
    headers["content-type"] = "application/json";
  }
  const response = await http(method, pathname, { headers, body: payload });
  const text = response.body.toString("utf8");
  const parsed = text ? JSON.parse(text) : {};
  if (response.status >= 400)
    throw new ApiError(
      response.status,
      parsed?.error?.code ?? "REQUEST_FAILED",
      parsed?.error?.message ?? text.slice(0, 200),
    );
  return parsed.data;
};

export let serial = "";
/**
 * Runs a fixed command on the device through the host's adb server, as the
 * shell user. Commands are literals in this file; none carries user input.
 */
export const device = (command, timeoutMs = 30_000) =>
  new Promise((resolve, reject) => {
    if (command.includes("'"))
      throw new Error("device command must not contain single quotes");
    execFile(
      "ssh",
      [
        "-o",
        "BatchMode=yes",
        sshHost,
        `adb -P 5038 -s ${serial} exec-out '${command}'`,
      ],
      { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, encoding: "buffer" },
      (error, stdout, stderr) => {
        if (error)
          reject(
            new Error(
              `device command failed: ${stderr.toString().trim() || error.message}`,
            ),
          );
        else resolve(stdout);
      },
    );
  });
export const deviceText = async (command, timeoutMs) =>
  (await device(command, timeoutMs)).toString("utf8");
/** Copies a local file to the device through the host. */
export const devicePush = (local, remote) =>
  new Promise((resolve, reject) => {
    const hostTmp = `/tmp/srparity-${randomBytes(4).toString("hex")}`;
    execFile("scp", ["-q", local, `${sshHost}:${hostTmp}`], (copyError) => {
      if (copyError) return reject(copyError);
      execFile(
        "ssh",
        [
          "-o",
          "BatchMode=yes",
          sshHost,
          `adb -P 5038 -s ${serial} push ${hostTmp} ${remote} >/dev/null; rc=$?; rm -f ${hostTmp}; exit $rc`,
        ],
        (error) => (error ? reject(error) : resolve()),
      );
    });
  });

export const resumedPackage = async () => {
  const text = await deviceText("dumpsys activity activities");
  const line =
    text.split("\n").find((value) => /ResumedActivity:|Resumed:/.test(value)) ??
    "";
  return /u0 ([A-Za-z0-9_.]+)\//.exec(line)?.[1] ?? null;
};
export const wmSize = async () => {
  const text = await deviceText("wm size");
  const override = /Override size: (\d+)x(\d+)/.exec(text);
  const physical = /Physical size: (\d+)x(\d+)/.exec(text);
  const match = override ?? physical;
  return match ? { width: Number(match[1]), height: Number(match[2]) } : null;
};
export const imageSize = (bytes) => {
  if (bytes.length > 24 && bytes.readUInt32BE(0) === 0x89504e47)
    return {
      type: "png",
      width: bytes.readUInt32BE(16),
      height: bytes.readUInt32BE(20),
    };
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) return null;
      const markerByte = bytes[offset + 1];
      const length = bytes.readUInt16BE(offset + 2);
      if (markerByte >= 0xc0 && markerByte <= 0xc3)
        return {
          type: "jpeg",
          height: bytes.readUInt16BE(offset + 5),
          width: bytes.readUInt16BE(offset + 7),
        };
      offset += 2 + length;
    }
  }
  return null;
};

/** An Android adb public key ("<base64(524 bytes)> <comment>") and its MD5 fingerprint. */
export const androidAdbKey = (comment) => {
  const { publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicExponent: 65537,
  });
  const jwk = publicKey.export({ format: "jwk" });
  const n = BigInt(`0x${Buffer.from(jwk.n, "base64url").toString("hex")}`);
  const word = 2n ** 32n;
  const modInverse = (a, m) => {
    let [oldR, r, oldS, s] = [a % m, m, 1n, 0n];
    while (r !== 0n) {
      const q = oldR / r;
      [oldR, r] = [r, oldR - q * r];
      [oldS, s] = [s, oldS - q * s];
    }
    return ((oldS % m) + m) % m;
  };
  const n0inv = (word - modInverse(n % word, word)) % word;
  const rr = 2n ** 4096n % n;
  const out = Buffer.alloc(524);
  out.writeUInt32LE(64, 0);
  out.writeUInt32LE(Number(n0inv), 4);
  for (let i = 0; i < 64; i += 1) {
    out.writeUInt32LE(Number((n >> BigInt(32 * i)) & (word - 1n)), 8 + 4 * i);
    out.writeUInt32LE(
      Number((rr >> BigInt(32 * i)) & (word - 1n)),
      264 + 4 * i,
    );
  }
  out.writeUInt32LE(65537, 520);
  const fingerprint = createHash("md5")
    .update(out)
    .digest("hex")
    .match(/../g)
    .join(":");
  const sha256 = `SHA256:${createHash("sha256").update(out).digest("base64").replace(/=+$/, "")}`;
  return { text: `${out.toString("base64")} ${comment}`, fingerprint, sha256 };
};

// ---------------------------------------------------------------- control channel

export class Channel {
  constructor(socket) {
    this.socket = socket;
    this.sequence = 0;
    this.pending = new Map();
    this.events = [];
    this.waiters = [];
    this.binaryFrames = 0;
    this.firstBinary = null;
    this.closed = null;
    socket.on("message", (data, isBinary) => {
      if (isBinary) {
        this.binaryFrames += 1;
        this.firstBinary ??= Buffer.from(data);
        return;
      }
      const message = JSON.parse(data.toString("utf8"));
      if (message.type === "command.ack" || message.type === "command.error") {
        const waiter = this.pending.get(message.replyTo);
        if (waiter) {
          this.pending.delete(message.replyTo);
          if (message.type === "command.ack")
            waiter.resolve(message.payload ?? {});
          else
            waiter.reject(
              Object.assign(new Error(message.error.message), {
                code: message.error.code,
              }),
            );
        }
        return;
      }
      this.events.push(message);
      for (const waiter of [...this.waiters]) {
        if (waiter.match(message)) {
          this.waiters.splice(this.waiters.indexOf(waiter), 1);
          waiter.resolve(message);
        }
      }
    });
    socket.on("close", (code, reason) => {
      this.closed = { code, reason: reason.toString() };
      for (const waiter of this.pending.values())
        waiter.reject(
          Object.assign(new Error(`channel closed ${code}`), {
            code: "CHANNEL_CLOSED",
          }),
        );
      this.pending.clear();
    });
  }

  send(type, payload = {}, timeoutMs = 30_000) {
    if (this.closed)
      return Promise.reject(
        Object.assign(new Error("channel closed"), { code: "CHANNEL_CLOSED" }),
      );
    const id = `msg_${randomBytes(12).toString("hex")}`;
    this.sequence += 1;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          Object.assign(new Error(`${type} timed out`), { code: "TIMEOUT" }),
        );
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (value) => (clearTimeout(timer), resolve(value)),
        reject: (error) => (clearTimeout(timer), reject(error)),
      });
      this.socket.send(
        JSON.stringify({
          version: 1,
          id,
          sequence: this.sequence,
          type,
          payload,
        }),
      );
    });
  }

  /** Resolves with the first event (already received or future) that matches. */
  waitEvent(type, predicate = () => true, timeoutMs = 10_000, since = 0) {
    const seen = this.events
      .slice(since)
      .find((event) => event.type === type && predicate(event.payload));
    if (seen) return Promise.resolve(seen);
    return new Promise((resolve, reject) => {
      const waiter = {
        match: (event) => event.type === type && predicate(event.payload),
        resolve: (event) => (clearTimeout(timer), resolve(event)),
      };
      const timer = setTimeout(() => {
        this.waiters.splice(this.waiters.indexOf(waiter), 1);
        reject(
          Object.assign(new Error(`no ${type} event within ${timeoutMs} ms`), {
            code: "TIMEOUT",
          }),
        );
      }, timeoutMs);
      this.waiters.push(waiter);
    });
  }

  close() {
    this.socket.close(1000, "parity done");
  }
}

export let controlSessionId = "";
export const ticket = (capabilities) =>
  api("POST", `/api/v1/control-sessions/${controlSessionId}/ticket`, {
    capabilities,
  });

export const openChannel = async (capabilities) => {
  const issued = await ticket(capabilities);
  const url = new URL(issued.websocketPath, baseUrl);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(
    url,
    ["redroid-control-v1", `redroid-ticket.${issued.value}`],
    {
      headers: { authorization: `Bearer ${sessionToken}` },
      ca,
      maxPayload: 16 * 1024 * 1024,
    },
  );
  const channel = new Channel(socket);
  await new Promise((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
    socket.once("unexpected-response", (_request, response) =>
      reject(
        new Error(`websocket upgrade refused: HTTP ${response.statusCode}`),
      ),
    );
  });
  const ready = await channel.waitEvent("session.ready", () => true, 20_000);
  // The gateway closes a channel after 40 s without a heartbeat (4008); the
  // console pings every 10 s and so does this.
  const heartbeat = setInterval(() => {
    channel.send("session.ping", {}, 10_000).catch(() => undefined);
  }, 10_000);
  socket.once("close", () => clearInterval(heartbeat));
  channel.ready = ready.payload;
  channel.granted = issued.capabilities;
  return channel;
};

/** GET a content ref the way the console does: ticket + session cookie + same-origin. */
export const downloadContent = async (ref, capability) => {
  const issued = await ticket([capability]);
  const response = await http(
    "GET",
    `/bridge/v1/control/${controlSessionId}/content/${ref}`,
    {
      headers: {
        authorization: `Redroid-Ticket ${issued.value}`,
        cookie: `__Host-redroid_session=${sessionToken}`,
        origin: baseUrl.origin,
        "sec-fetch-site": "same-origin",
      },
      timeoutMs: 300_000,
    },
  );
  if (response.status !== 200)
    throw new Error(
      `content download HTTP ${response.status}: ${response.body.toString().slice(0, 200)}`,
    );
  return response.body;
};
