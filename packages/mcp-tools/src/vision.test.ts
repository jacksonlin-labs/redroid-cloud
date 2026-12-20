import { createServer } from "node:http";
import { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";

import { encodePNG } from "./screenshot.js";
import { createHttpVisionPort } from "./vision.js";

const png = encodePNG({
  width: 4,
  height: 4,
  pixels: Buffer.alloc(4 * 4 * 4, 40),
});

const listen = async (
  handler: (
    url: URL,
    body: Buffer,
  ) => { status: number; json: Record<string, unknown> },
) => {
  const puts: string[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const url = new URL(request.url ?? "/", "http://vision.test");
      if (request.method === "PUT" && url.pathname.startsWith("/content/")) {
        puts.push(url.pathname.slice("/content/".length));
        response.writeHead(201, { "content-type": "application/json" });
        response.end(JSON.stringify({ id: puts.at(-1) }));
        return;
      }
      const result = handler(url, Buffer.concat(chunks));
      response.writeHead(result.status, { "content-type": "application/json" });
      response.end(JSON.stringify(result.json));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  return {
    puts,
    url: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  };
};

describe("HTTP vision port", () => {
  it("seeds content ids then posts /match and keeps the miss score", async () => {
    const screenshotContentId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeee1";
    const templateContentId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeee2";
    const server = await listen((url) => {
      expect(url.pathname).toBe("/match");
      return {
        status: 200,
        json: {
          matched: false,
          score: 0.31,
          x: 12,
          y: 40,
          width: 20,
          height: 24,
          method: "template",
        },
      };
    });
    try {
      const vision = createHttpVisionPort({ baseUrl: server.url });
      const result = await vision.match({
        screenshotContentId,
        screenshotPng: png,
        templateContentId,
        templatePng: png,
        method: "template",
      });
      expect(server.puts).toEqual([screenshotContentId, templateContentId]);
      expect(result).toEqual({
        matched: false,
        score: 0.31,
        x: 12,
        y: 40,
        width: 20,
        height: 24,
        method: "template",
      });
    } finally {
      await server.close();
    }
  });

  it("refuses a worker body that has no score", async () => {
    const server = await listen(() => ({
      status: 200,
      json: { matched: false },
    }));
    try {
      const vision = createHttpVisionPort({ baseUrl: server.url });
      await expect(
        vision.match({
          screenshotContentId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeee1",
          screenshotPng: png,
          templateContentId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeee2",
        }),
      ).rejects.toThrow(/score/);
    } finally {
      await server.close();
    }
  });

  it("omits ocr unless the option is on, then posts /ocr and keeps empty hits", async () => {
    const screenshotContentId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeee1";
    const server = await listen((url) => {
      expect(url.pathname).toBe("/ocr");
      return { status: 200, json: { hits: [] } };
    });
    try {
      const hidden = createHttpVisionPort({ baseUrl: server.url });
      expect(hidden.ocr).toBeUndefined();
      const vision = createHttpVisionPort({ baseUrl: server.url, ocr: true });
      const result = await vision.ocr?.({
        screenshotContentId,
        screenshotPng: png,
        text: "登录",
      });
      expect(server.puts).toEqual([screenshotContentId]);
      expect(result).toEqual({ hits: [] });
    } finally {
      await server.close();
    }
  });
});
