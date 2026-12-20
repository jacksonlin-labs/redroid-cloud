import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";

import { describe, expect, it } from "vitest";

import { parsePhase4Upgrade } from "./phase4-gateway.js";
import {
  handlePhase5FileUpload,
  Phase5FileUploadGate,
} from "./phase5-file-upload.js";
import { handlePhase4Upload, Phase4UploadRegistry } from "./phase4-upload.js";
import { PlatformTicketClient } from "./platform-client.js";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ORIGIN = "https://platform.test";
const HOST = "platform.test";
const SESSION = "11111111-1111-4111-8111-111111111111";
const MATCH = "m".repeat(43);
const OTHER = "o".repeat(43);

const grant = {
  protocol: "redroid-control-v1",
  controlSessionId: SESSION,
  webSessionId: "22222222-2222-4222-8222-222222222222",
  userId: "33333333-3333-4333-8333-333333333333",
  authzVersion: 1,
  instanceId: "instance-a",
  serial: "127.0.0.1:56001",
  capabilities: ["files.upload", "apps.install"],
  expiresAt: "2026-08-11T12:00:00.000Z",
  correlationId: "correlation-a",
};

function platform() {
  const seen: Array<{
    status: number;
    ticket: string;
    webSessionToken: string;
  }> = [];
  const consumed = new Set<string>();
  const fetchImpl: typeof fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as {
      ticket?: string;
      webSessionToken?: string;
      grant?: unknown;
    };
    if (body.grant) return Response.json({ data: {} }, { status: 200 });
    const ticket = body.ticket ?? "";
    const webSessionToken = body.webSessionToken ?? "";
    const mismatch = webSessionToken !== MATCH;
    const replay = consumed.has(ticket);
    const status = mismatch || replay || !ticket ? 401 : 200;
    if (status === 200) consumed.add(ticket);
    seen.push({ status, ticket, webSessionToken });
    if (status !== 200) {
      return Response.json(
        { error: { code: "CONTROL_TICKET_INVALID", message: "rejected" } },
        { status },
      );
    }
    return Response.json({ data: grant }, { status: 200 });
  };
  return {
    seen,
    client: new PlatformTicketClient({
      baseUrl: "https://platform.test",
      serviceKey: "service-key",
      fetch: fetchImpl,
    }),
  };
}

function response() {
  const recorded: Array<{
    status: number;
    body: { error?: { code: string } };
  }> = [];
  const sink = {
    writeHead(status: number) {
      recorded.push({ status, body: {} });
      return sink;
    },
    end(payload?: string) {
      const last = recorded.at(-1);
      if (last && payload)
        last.body = JSON.parse(payload) as { error?: { code: string } };
    },
  } as unknown as ServerResponse;
  return { sink, recorded };
}

async function uploadFile(input: {
  origin?: string;
  cookie?: string;
  authorization?: string;
  ticket?: string;
  client: PlatformTicketClient;
}) {
  const body = Buffer.from("hi");
  const query = input.ticket
    ? `?ticket=${encodeURIComponent(input.ticket)}`
    : "";
  const headers: Record<string, string> = {
    host: HOST,
    "content-length": String(body.length),
    "content-type": "application/octet-stream",
    "x-target-dir": "/sdcard/Download",
    "x-file-name": "note.txt",
  };
  if (input.origin) headers.origin = input.origin;
  if (input.cookie) headers.cookie = input.cookie;
  if (input.authorization) headers.authorization = input.authorization;
  if (input.origin && input.ticket)
    headers.authorization = `Redroid-Ticket ${input.ticket}`;
  const request = Object.assign(Readable.from([body]), {
    method: "POST",
    url: `/bridge/v1/control/${SESSION}/file${input.origin ? "" : query}`,
    headers,
  }) as unknown as IncomingMessage;
  const { sink, recorded } = response();
  await handlePhase5FileUpload(request, sink, {
    platform: input.client,
    allowedOrigins: [ORIGIN],
    allowedHosts: [HOST],
    gate: new Phase5FileUploadGate(),
    adbHost: "127.0.0.1",
    adbPort: 1,
    push: async () => ({ bytes: body.length }),
  });
  return recorded[0];
}

describe("bridge bearer admission", () => {
  it("covers the origin, credential, and session matrix on file upload", async () => {
    const door = platform();
    const cookie = `__Host-redroid_session=${MATCH}`;
    const bearer = `Bearer ${MATCH}`;
    const mismatchBearer = `Bearer ${OTHER}`;

    expect(
      (
        await uploadFile({
          origin: ORIGIN,
          cookie,
          ticket: "t1",
          client: door.client,
        })
      )?.status,
    ).toBe(201);
    expect(door.seen.at(-1)).toMatchObject({
      status: 200,
      webSessionToken: MATCH,
    });

    expect(
      (
        await uploadFile({
          origin: ORIGIN,
          cookie: `__Host-redroid_session=${OTHER}`,
          ticket: "t2",
          client: door.client,
        })
      )?.status,
    ).toBe(401);
    expect(door.seen.at(-1)?.status).toBe(401);

    const bearerOnly = await uploadFile({
      origin: ORIGIN,
      authorization: bearer,
      client: door.client,
    });
    expect(bearerOnly?.status).toBe(401);
    expect(bearerOnly?.body.error?.code).toBe("CONTROL_TICKET_INVALID");

    expect(
      (
        await uploadFile({
          origin: ORIGIN,
          cookie,
          authorization: mismatchBearer,
          ticket: "t3",
          client: door.client,
        })
      )?.status,
    ).toBe(201);
    expect(door.seen.at(-1)?.webSessionToken).toBe(MATCH);

    expect(
      (await uploadFile({ origin: ORIGIN, client: door.client }))?.status,
    ).toBe(401);

    const cookieNoOrigin = await uploadFile({
      cookie,
      ticket: "t4",
      client: door.client,
    });
    expect(cookieNoOrigin?.status).toBe(403);
    expect(cookieNoOrigin?.body.error?.code).toBe("ORIGIN_NOT_ALLOWED");

    expect(
      (
        await uploadFile({
          authorization: bearer,
          ticket: "t5",
          client: door.client,
        })
      )?.status,
    ).toBe(201);
    expect(door.seen.at(-1)).toMatchObject({
      status: 200,
      webSessionToken: MATCH,
      ticket: "t5",
    });

    expect(
      (
        await uploadFile({
          authorization: mismatchBearer,
          ticket: "t6",
          client: door.client,
        })
      )?.status,
    ).toBe(401);
    expect(door.seen.at(-1)?.status).toBe(401);

    const neither = await uploadFile({ client: door.client });
    expect(neither?.status).toBe(403);
    expect(neither?.body.error?.code).toBe("ORIGIN_NOT_ALLOWED");
  });

  it("accepts a second ticket after the first one was consumed", async () => {
    const door = platform();
    const bearer = `Bearer ${MATCH}`;
    expect(
      (
        await uploadFile({
          authorization: bearer,
          ticket: "first",
          client: door.client,
        })
      )?.status,
    ).toBe(201);
    expect(
      (
        await uploadFile({
          authorization: bearer,
          ticket: "second",
          client: door.client,
        })
      )?.status,
    ).toBe(201);
    expect(
      (
        await uploadFile({
          authorization: bearer,
          ticket: "first",
          client: door.client,
        })
      )?.status,
    ).toBe(401);
    expect(door.seen.map((call) => call.status)).toEqual([200, 200, 401]);
  });

  it("lets a bearer upgrade without Origin carry the ticket in the query", () => {
    const parsed = parsePhase4Upgrade(
      {
        url: `/ws/v1/control/${SESSION}?ticket=second-ticket`,
        headers: {
          host: HOST,
          authorization: `Bearer ${MATCH}`,
          "sec-websocket-protocol": "redroid-control-v1",
        },
      },
      [ORIGIN],
      [HOST],
    );
    expect(parsed).toMatchObject({
      ok: true,
      ticket: "second-ticket",
      caller: "browser",
    });
  });

  it("still rejects a browser upgrade that puts the ticket in the query", () => {
    expect(
      parsePhase4Upgrade(
        {
          url: `/ws/v1/control/${SESSION}?ticket=leak`,
          headers: {
            origin: ORIGIN,
            host: HOST,
            authorization: `Bearer ${MATCH}`,
            "sec-websocket-protocol":
              "redroid-control-v1, redroid-ticket.opaque-ticket",
          },
        },
        [ORIGIN],
        [HOST],
      ),
    ).toMatchObject({ ok: false, code: "CONTROL_TICKET_INVALID" });
  });

  it("rejects an apk upload that presents only a Bearer token to a browser Origin", async () => {
    const door = platform();
    const body = Buffer.from("PK");
    const request = Object.assign(Readable.from([body]), {
      method: "POST",
      url: `/bridge/v1/control/${SESSION}/apk`,
      headers: {
        origin: ORIGIN,
        host: HOST,
        authorization: `Bearer ${MATCH}`,
        "content-length": String(body.length),
        "content-type": "application/vnd.android.package-archive",
        "x-file-name": "app.apk",
      },
    }) as unknown as IncomingMessage;
    const { sink, recorded } = response();
    await handlePhase4Upload(request, sink, {
      platform: door.client,
      allowedOrigins: [ORIGIN],
      allowedHosts: [HOST],
      registry: new Phase4UploadRegistry(
        mkdtempSync(join(tmpdir(), "apk-bearer-")),
      ),
    });
    expect(recorded[0]?.status).toBe(401);
    expect(door.seen).toHaveLength(0);
  });
});
