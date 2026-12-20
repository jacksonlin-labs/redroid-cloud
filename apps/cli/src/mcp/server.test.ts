import { PassThrough } from "node:stream";
import { PERMISSIONS } from "@redroid/shared";
import type { DeviceLease, ToolContext } from "@redroid/mcp-tools";
import { describe, expect, it } from "vitest";

import { createMcpServer } from "./server.js";

const lease: DeviceLease = {
  instanceId: "ins-one",
  displayName: "Pilot One",
  controlSessionId: "cs-one",
  endpoint: "127.0.0.1:7401",
  expiresAt: "2026-09-01T00:00:00Z",
};

function harness(scopes: string[], overrides: Partial<ToolContext> = {}) {
  const input = new PassThrough();
  const output = new PassThrough();
  const frames: Record<string, unknown>[] = [];
  let buffered = "";
  output.on("data", (chunk: Buffer) => {
    buffered += chunk.toString("utf8");
    for (;;) {
      const newline = buffered.indexOf("\n");
      if (newline < 0) break;
      const line = buffered.slice(0, newline);
      buffered = buffered.slice(newline + 1);
      if (line.trim()) frames.push(JSON.parse(line) as Record<string, unknown>);
    }
  });

  const context: ToolContext = {
    platform: {
      listDevices: async () => [
        {
          id: "ins-one",
          displayName: "Pilot One",
          state: "available",
          leased: true,
        },
      ],
      lease: async () => lease,
      release: async () => undefined,
      heldLeases: () => [lease],
    },
    device: {
      shell: async () => ({ stdout: "ok", exitCode: 0 }),
      execOut: async () => Buffer.alloc(0),
      push: async () => "",
      pull: async () => "",
      install: async () => "Success",
    },
    scopes,
    ...overrides,
  };

  const server = createMcpServer({ context, input, output });
  const send = async (message: Record<string, unknown>) => {
    input.write(`${JSON.stringify(message)}\n`);
    await server.drain();
    await new Promise((resolve) => setImmediate(resolve));
    await server.drain();
  };
  return { send, frames, input, server };
}

const ALL = Object.values(PERMISSIONS) as string[];

describe("MCP stdio protocol", () => {
  it("negotiates a protocol version the client asked for", async () => {
    const { send, frames } = harness(ALL);
    await send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {} },
    });

    expect(frames).toHaveLength(1);
    expect(frames[0]).toMatchObject({
      jsonrpc: "2.0",
      id: 1,
      result: {
        protocolVersion: "2025-06-18",
        capabilities: {
          tools: { listChanged: false },
          resources: { listChanged: false },
          prompts: { listChanged: false },
        },
        serverInfo: { name: "redroid-cloud" },
      },
    });
  });

  it("falls back to its newest version for one it does not know", async () => {
    const { send, frames } = harness(ALL);
    await send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "1999-01-01" },
    });
    expect(
      (frames[0] as { result: { protocolVersion: string } }).result
        .protocolVersion,
    ).toBe("2025-11-25");
  });

  // A reply to a notification desynchronises the client, and the failure looks
  // like a hung agent rather than a protocol bug.
  it("never answers a notification, not even a malformed one", async () => {
    const { send, frames } = harness(ALL);
    await send({ jsonrpc: "2.0", method: "notifications/initialized" });
    await send({ jsonrpc: "2.0", method: "notifications/nonsense" });
    expect(frames).toHaveLength(0);
  });

  it("answers ping and refuses an unknown method", async () => {
    const { send, frames } = harness(ALL);
    await send({ jsonrpc: "2.0", id: 2, method: "ping" });
    await send({ jsonrpc: "2.0", id: 3, method: "widgets/frobnicate" });

    expect(frames[0]).toMatchObject({ id: 2, result: {} });
    expect(frames[1]).toMatchObject({ id: 3, error: { code: -32601 } });
  });

  it("reports unparseable input without dropping the connection", async () => {
    const { input, server, frames } = harness(ALL);
    input.write("{ not json\n");
    await server.drain();
    await new Promise((resolve) => setImmediate(resolve));
    expect(frames[0]).toMatchObject({ id: null, error: { code: -32700 } });
  });
});

describe("tool exposure", () => {
  it("lists every tool for a session holding every permission", async () => {
    const { send, frames } = harness(ALL);
    await send({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    const tools = (
      frames[0] as {
        result: { tools: { name: string; description: string }[] };
      }
    ).result.tools;
    expect(tools.map((tool) => tool.name)).toContain("shell");
    expect(tools.every((tool) => tool.description.length > 10)).toBe(true);
  });

  // Filtering at list time, not call time: an agent that can read a tool's
  // description will try it, and a refusal costs a turn and teaches it nothing.
  it("hides write tools from a read-only session and refuses to call them", async () => {
    const readOnly = [
      PERMISSIONS.CLOUD_INSTANCE_LIST,
      PERMISSIONS.CONTROL_INFO_VIEW,
    ] as string[];
    const { send, frames } = harness(readOnly);

    await send({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    const names = (
      frames[0] as { result: { tools: { name: string }[] } }
    ).result.tools.map((tool) => tool.name);
    expect(names).toEqual([
      "list_devices",
      "device_info",
      "current_app",
      "screen_state",
    ]);
    expect(names).not.toContain("click_element");
    expect(names).not.toContain("grant_permission");

    await send({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "shell", arguments: { command: "id" } },
    });
    expect(frames[1]).toMatchObject({ id: 2, error: { code: -32602 } });
  });
});

describe("resources and prompts", () => {
  const sizedDevice = {
    shell: async (_endpoint: string, command: string) => {
      if (command.includes("wm size"))
        return {
          stdout: "Physical size: 1080x2400\nPhysical density: 420\n",
          exitCode: 0,
        };
      return { stdout: "ok", exitCode: 0 };
    },
    execOut: async () => Buffer.alloc(0),
    push: async () => "",
    pull: async () => "",
    install: async () => "Success",
  };

  it("lists device resources and operate-device", async () => {
    const { send, frames } = harness(ALL, { device: sizedDevice });
    await send({ jsonrpc: "2.0", id: 1, method: "resources/list" });
    await send({ jsonrpc: "2.0", id: 2, method: "prompts/list" });
    const resources = (
      frames[0] as { result: { resources: { uri: string }[] } }
    ).result.resources.map((item) => item.uri);
    expect(resources).toContain("device://info");
    expect(resources).toContain("device://ui-tree");
    expect(
      (
        frames[1] as { result: { prompts: { name: string }[] } }
      ).result.prompts.map((item) => item.name),
    ).toEqual(["operate-device"]);
  });

  it("fills operate-device with the screen size and ADB endpoint", async () => {
    const { send, frames } = harness(ALL, { device: sizedDevice });
    await send({
      jsonrpc: "2.0",
      id: 1,
      method: "prompts/get",
      params: { name: "operate-device" },
    });
    const text = (
      frames[0] as {
        result: {
          messages: { content: { type: string; text: string } }[];
        };
      }
    ).result.messages[0]?.content.text;
    expect(text).toContain("127.0.0.1:7401");
    expect(text).toMatch(/1080x2400/);
  });

  it("writes only JSON-RPC frames to stdout", async () => {
    const { send, frames } = harness(ALL, { device: sizedDevice });
    await send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18" },
    });
    await send({
      jsonrpc: "2.0",
      id: 2,
      method: "prompts/get",
      params: { name: "operate-device" },
    });
    expect(frames).toHaveLength(2);
    for (const frame of frames) {
      expect(frame.jsonrpc).toBe("2.0");
      expect(frame).toHaveProperty("result");
    }
  });
});

describe("tool calls", () => {
  it("returns tool output as content", async () => {
    const { send, frames } = harness(ALL);
    await send({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "adb_endpoint", arguments: {} },
    });
    expect(frames[0]).toMatchObject({
      id: 1,
      result: { content: [{ type: "text", text: "127.0.0.1:7401" }] },
    });
  });

  // A failed tool is a result the model should see and react to, not a protocol
  // error that hides the reason from it.
  it("reports a failing tool as an error result, not a JSON-RPC error", async () => {
    const { send, frames } = harness(ALL, {
      device: {
        shell: async () => {
          throw new Error("device offline");
        },
        execOut: async () => Buffer.alloc(0),
        push: async () => "",
        pull: async () => "",
        install: async () => "Success",
      },
    });
    await send({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "shell", arguments: { command: "id" } },
    });

    const frame = frames[0] as {
      error?: unknown;
      result: { isError: boolean; content: { text: string }[] };
    };
    expect(frame.error).toBeUndefined();
    expect(frame.result.isError).toBe(true);
    expect(frame.result.content[0]?.text).toContain("device offline");
  });

  it("refuses a call with no tool name", async () => {
    const { send, frames } = harness(ALL);
    await send({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { arguments: {} },
    });
    expect(frames[0]).toMatchObject({ id: 1, error: { code: -32602 } });
  });

  // Every tool drives one physical device, so overlapping calls would
  // interleave input on it.
  it("answers concurrent calls in the order they arrived", async () => {
    const seen: string[] = [];
    const { send, frames, input, server } = harness(ALL, {
      device: {
        shell: async (_endpoint, command) => {
          await new Promise((resolve) =>
            setTimeout(resolve, command === "slow" ? 20 : 0),
          );
          seen.push(command);
          return { stdout: command, exitCode: 0 };
        },
        execOut: async () => Buffer.alloc(0),
        push: async () => "",
        pull: async () => "",
        install: async () => "Success",
      },
    });
    void send;
    input.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "shell", arguments: { command: "slow" } } })}\n`,
    );
    input.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "shell", arguments: { command: "fast" } } })}\n`,
    );
    await server.drain();
    await new Promise((resolve) => setTimeout(resolve, 60));
    await server.drain();

    expect(seen).toEqual(["slow", "fast"]);
    expect(frames.map((frame) => frame.id)).toEqual([1, 2]);
  });
});
