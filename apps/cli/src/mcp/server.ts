import { createInterface } from "node:readline";

import {
  callTool,
  findTool,
  getMcpPrompt,
  listMcpPrompts,
  listMcpResources,
  MCP_CAPABILITIES,
  readMcpResource,
  visibleTools,
  type ToolContext,
  type ToolResult,
} from "@redroid/mcp-tools";

/**
 * MCP over stdio, hand-rolled.
 *
 * The wire format is newline-delimited JSON-RPC 2.0 and the server side of it
 * is four methods; pulling in an SDK to write them would add a dependency whose
 * release cadence we would then have to track, for less code than this file.
 *
 * One rule governs everything here: stdout carries protocol frames and nothing
 * else. Every diagnostic goes to stderr, because a stray line on stdout
 * desynchronises the client and the failure looks like a hung agent.
 */

/** Newest first. The client's choice wins when we know it. */
const SUPPORTED_PROTOCOL_VERSIONS = [
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
] as const;

const JSON_RPC_INVALID_PARAMS = -32602;
const JSON_RPC_METHOD_NOT_FOUND = -32601;
const JSON_RPC_INTERNAL = -32603;
const JSON_RPC_PARSE_ERROR = -32700;

interface Request {
  jsonrpc: "2.0";
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export interface McpServerOptions {
  context: ToolContext;
  input: NodeJS.ReadableStream;
  output: NodeJS.WritableStream;
  log?: (message: string) => void;
  serverVersion?: string;
}

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export function createMcpServer(options: McpServerOptions) {
  const { context, input, output } = options;
  const log = options.log ?? (() => undefined);

  const send = (message: Record<string, unknown>) => {
    output.write(`${JSON.stringify(message)}\n`);
  };

  const respond = (id: string | number, result: unknown) =>
    send({ jsonrpc: "2.0", id, result });

  const fail = (id: string | number, code: number, message: string) =>
    send({ jsonrpc: "2.0", id, error: { code, message } });

  const handleInitialize = (
    id: string | number,
    params: Record<string, unknown>,
  ) => {
    const requested = params.protocolVersion;
    const version =
      typeof requested === "string" &&
      (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
        ? requested
        : SUPPORTED_PROTOCOL_VERSIONS[0];
    respond(id, {
      protocolVersion: version,
      capabilities: MCP_CAPABILITIES,
      serverInfo: {
        name: "redroid-cloud",
        version: options.serverVersion ?? "0.0.0",
      },
      instructions:
        "云手机工具。先 list_devices 看有哪些实例，再 lease_device 取用一台，" +
        "用完调用 release_device 归还。ui_dump 比 screenshot 省上下文，优先用它；" +
        "点击坐标要按 screenshot 报告的设备真实尺寸计算，不是图片尺寸。",
    });
  };

  const handleToolsList = (id: string | number) => {
    respond(id, {
      tools: visibleTools({
        scopes: context.scopes,
        device: context.device,
        vision: context.vision,
      }).map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
      })),
    });
  };

  const handleToolsCall = async (
    id: string | number,
    params: Record<string, unknown>,
  ) => {
    const name = params.name;
    if (typeof name !== "string")
      return fail(id, JSON_RPC_INVALID_PARAMS, "缺少工具名");
    const tool = findTool(name, {
      scopes: context.scopes,
      device: context.device,
      vision: context.vision,
    });
    if (!tool)
      return fail(
        id,
        JSON_RPC_INVALID_PARAMS,
        `未知工具 ${name}，或当前凭据没有它所需的权限`,
      );
    const input = (params.arguments ?? {}) as Record<string, unknown>;
    try {
      const result: ToolResult = await callTool(context, tool, input);
      respond(id, result);
    } catch (error) {
      // A tool that failed is a result the model should see and react to, not a
      // protocol error that hides the reason from it.
      log(`tool ${name} failed: ${errorText(error)}`);
      respond(id, {
        content: [{ type: "text", text: errorText(error) }],
        isError: true,
      });
    }
  };

  const handleResourcesList = async (id: string | number) => {
    respond(id, await listMcpResources(context));
  };

  const handleResourcesRead = async (
    id: string | number,
    params: Record<string, unknown>,
  ) => {
    const uri = params.uri;
    if (typeof uri !== "string" || uri.trim() === "")
      return fail(id, JSON_RPC_INVALID_PARAMS, "缺少资源 uri");
    try {
      respond(id, await readMcpResource(context, uri.trim()));
    } catch (error) {
      fail(id, JSON_RPC_INVALID_PARAMS, errorText(error));
    }
  };

  const handlePromptsList = async (id: string | number) => {
    respond(id, await listMcpPrompts(context));
  };

  const handlePromptsGet = async (
    id: string | number,
    params: Record<string, unknown>,
  ) => {
    const name = params.name;
    if (typeof name !== "string" || name.trim() === "")
      return fail(id, JSON_RPC_INVALID_PARAMS, "缺少提示词名");
    const args =
      params.arguments &&
      typeof params.arguments === "object" &&
      !Array.isArray(params.arguments)
        ? (params.arguments as Record<string, unknown>)
        : {};
    try {
      respond(id, await getMcpPrompt(context, name.trim(), args));
    } catch (error) {
      fail(id, JSON_RPC_INVALID_PARAMS, errorText(error));
    }
  };

  const dispatch = async (message: Request) => {
    const { id, method } = message;
    const params = message.params ?? {};
    // A notification has no id and takes no reply, ever - including for errors.
    if (id === undefined || id === null) {
      if (method !== "notifications/initialized")
        log(`ignoring notification ${method ?? "(none)"}`);
      return;
    }
    switch (method) {
      case "initialize":
        return handleInitialize(id, params);
      case "tools/list":
        return handleToolsList(id);
      case "tools/call":
        return handleToolsCall(id, params);
      case "resources/list":
        return handleResourcesList(id);
      case "resources/read":
        return handleResourcesRead(id, params);
      case "prompts/list":
        return handlePromptsList(id);
      case "prompts/get":
        return handlePromptsGet(id, params);
      case "ping":
        return respond(id, {});
      default:
        return fail(id, JSON_RPC_METHOD_NOT_FOUND, `不支持的方法 ${method}`);
    }
  };

  const lines = createInterface({ input, crlfDelay: Infinity });
  // Requests are handled one at a time. Every tool here drives a single
  // physical device, so overlapping calls would interleave input on it.
  let queue: Promise<void> = Promise.resolve();

  lines.on("line", (line) => {
    const trimmed = line.trim();
    if (trimmed === "") return;
    let message: Request;
    try {
      message = JSON.parse(trimmed) as Request;
    } catch {
      send({
        jsonrpc: "2.0",
        id: null,
        error: { code: JSON_RPC_PARSE_ERROR, message: "无法解析的 JSON" },
      });
      return;
    }
    queue = queue.then(() =>
      dispatch(message).catch((error: unknown) => {
        log(`dispatch failed: ${errorText(error)}`);
        if (message.id !== undefined && message.id !== null)
          fail(message.id, JSON_RPC_INTERNAL, errorText(error));
      }),
    );
  });

  return {
    /** Resolves when stdin closes, i.e. when the client goes away. */
    closed: new Promise<void>((resolve) => lines.on("close", () => resolve())),
    /** Settles once every queued request has been answered. */
    drain: () => queue,
  };
}
