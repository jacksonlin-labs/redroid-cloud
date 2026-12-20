/**
 * MCP over Streamable HTTP.
 *
 * One endpoint, JSON-RPC 2.0 in the body, a JSON reply per request. The spec
 * allows a server to upgrade to SSE when it needs to push, and this one never
 * does: every tool here answers in a single response, so the plain POST form is
 * the whole of what it needs to implement.
 *
 * Mounted outside the OpenAPI router on purpose. JSON-RPC is one path with many
 * request shapes, which an OpenAPI document describes badly, and the platform's
 * schema is a contract other things are generated from.
 *
 * Device tools are served through the STF bridge rather than a local adb: the
 * bridge is the component that owns server-side ADB, and duplicating that here
 * would put a second opinion about device access into the system. Screenshots
 * and file transfers go on the bridge content routes (content id + download
 * URL) rather than the 64 KiB control frame.
 */

import { PERMISSIONS } from "@redroid/shared";
import {
  callTool,
  findTool,
  getMcpPrompt,
  listMcpPrompts,
  listMcpResources,
  MCP_CAPABILITIES,
  readMcpResource,
  visibleTools,
  type DeviceLease,
  type DevicePort,
  type PlatformPort,
  type ToolCallRecord,
  type ToolContext,
  type ToolDefinition,
  type VisionPort,
} from "@redroid/mcp-tools";

import {
  canSeePublishedScriptTools,
  type McpScriptCatalog,
} from "./automation/mcp-script-tools.js";

const SUPPORTED_PROTOCOL_VERSIONS = [
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
] as const;

const JSON_RPC_INVALID_PARAMS = -32602;
const JSON_RPC_METHOD_NOT_FOUND = -32601;
const JSON_RPC_INTERNAL = -32603;

export interface McpJsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export interface McpHttpDeps {
  platform: PlatformPort;
  /** Absent when the bridge is not configured; then only lease tools appear. */
  device?: DevicePort;
  vision?: VisionPort;
  /**
   * Live published-script tools. Absent when scripts/jobs are not wired.
   * Not compiled into `@redroid/mcp-tools` — listed on each tools/list.
   */
  scripts?: McpScriptCatalog;
  scopes: readonly string[];
  audit: (record: ToolCallRecord) => Promise<void>;
  serverVersion?: string;
}

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const sessionContext = (deps: McpHttpDeps): ToolContext => ({
  platform: deps.platform,
  device: deps.device,
  vision: deps.vision,
  scopes: deps.scopes,
  audit: deps.audit,
});

const visibility = (deps: McpHttpDeps) => ({
  scopes: deps.scopes,
  device: deps.device,
  vision: deps.vision,
});

const heldInstanceId = (
  deps: McpHttpDeps,
  args: Record<string, unknown>,
): string | null => {
  if (typeof args.instance === "string" && args.instance.trim() !== "")
    return args.instance.trim();
  return deps.platform.heldLeases()[0]?.instanceId ?? null;
};

const publishedScriptTool = async (
  name: string,
  deps: McpHttpDeps,
): Promise<ToolDefinition | undefined> => {
  const catalog = deps.scripts;
  if (!catalog || !canSeePublishedScriptTools(deps.scopes)) return undefined;
  const listed = await catalog.listPublished();
  const scriptTool = listed.find((tool) => tool.name === name);
  if (!scriptTool) return undefined;
  return {
    name: scriptTool.name,
    description: scriptTool.description,
    inputSchema: scriptTool.inputSchema,
    requires: [PERMISSIONS.AUTOMATION_JOB_RUN],
    needs: null,
    handler: async (_context, input) => {
      const instanceId = heldInstanceId(deps, input);
      if (!instanceId) throw new Error("没有持有设备租约，先 lease_device");
      const { jobId } = await catalog.run(name, input, instanceId);
      return {
        content: [{ type: "text", text: `已提交脚本作业 ${jobId}` }],
      };
    },
  };
};

/**
 * Handles one request. Returns null for a notification, which takes no reply -
 * answering one desynchronises the client, and the failure looks like a hung
 * agent rather than a protocol bug.
 */
export async function handleMcpRequest(
  message: McpJsonRpcRequest,
  deps: McpHttpDeps,
): Promise<Record<string, unknown> | null> {
  const { id, method } = message;
  const params = message.params ?? {};
  if (id === undefined || id === null) return null;

  const respond = (result: unknown) => ({ jsonrpc: "2.0", id, result });
  const fail = (code: number, text: string) => ({
    jsonrpc: "2.0",
    id,
    error: { code, message: text },
  });

  switch (method) {
    case "initialize": {
      const requested = params.protocolVersion;
      const version =
        typeof requested === "string" &&
        (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
          ? requested
          : SUPPORTED_PROTOCOL_VERSIONS[0];
      return respond({
        protocolVersion: version,
        capabilities: MCP_CAPABILITIES,
        serverInfo: {
          name: "redroid-cloud",
          version: deps.serverVersion ?? "0.0.0",
        },
        instructions:
          "云手机工具。先 list_devices 看有哪些实例，再 lease_device 取用一台，" +
          "用完调用 release_device 归还。ui_dump 比 screenshot 省上下文，优先用它。\n" +
          "本入口经 STF bridge 驱动设备。screenshot 返回降采样图和真实像素尺寸；" +
          "push_file / install_app 传事先上传得到的 content id；" +
          "pull_file 返回短期下载 URL，不内联。",
      });
    }
    case "tools/list": {
      const tools = visibleTools(visibility(deps)).map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
      }));
      if (deps.scripts && canSeePublishedScriptTools(deps.scopes))
        tools.push(...(await deps.scripts.listPublished()));
      return respond({ tools });
    }
    case "tools/call": {
      const name = params.name;
      if (typeof name !== "string")
        return fail(JSON_RPC_INVALID_PARAMS, "缺少工具名");
      const args = (params.arguments ?? {}) as Record<string, unknown>;
      const tool =
        findTool(name, visibility(deps)) ??
        (await publishedScriptTool(name, deps));
      if (!tool)
        return fail(
          JSON_RPC_INVALID_PARAMS,
          `未知工具 ${name}，或当前凭据没有它所需的权限，` +
            "或该工具需要本传输的设备适配器做不到的能力（如截图、文件传输）",
        );
      const context = sessionContext(deps);
      try {
        return respond(await callTool(context, tool, args));
      } catch (error) {
        // A failed tool is a result the model should see and react to, not a
        // protocol error that hides the reason from it.
        return respond({
          content: [{ type: "text", text: errorText(error) }],
          isError: true,
        });
      }
    }
    case "resources/list":
      return respond(await listMcpResources(sessionContext(deps)));
    case "resources/read": {
      const uri = params.uri;
      if (typeof uri !== "string" || uri.trim() === "")
        return fail(JSON_RPC_INVALID_PARAMS, "缺少资源 uri");
      try {
        return respond(await readMcpResource(sessionContext(deps), uri.trim()));
      } catch (error) {
        return fail(JSON_RPC_INVALID_PARAMS, errorText(error));
      }
    }
    case "prompts/list":
      return respond(await listMcpPrompts(sessionContext(deps)));
    case "prompts/get": {
      const name = params.name;
      if (typeof name !== "string" || name.trim() === "")
        return fail(JSON_RPC_INVALID_PARAMS, "缺少提示词名");
      const args =
        params.arguments &&
        typeof params.arguments === "object" &&
        !Array.isArray(params.arguments)
          ? (params.arguments as Record<string, unknown>)
          : {};
      try {
        return respond(
          await getMcpPrompt(sessionContext(deps), name.trim(), args),
        );
      } catch (error) {
        return fail(JSON_RPC_INVALID_PARAMS, errorText(error));
      }
    }
    case "ping":
      return respond({});
    default:
      return fail(JSON_RPC_METHOD_NOT_FOUND, `不支持的方法 ${method}`);
  }
}

export { JSON_RPC_INTERNAL, SUPPORTED_PROTOCOL_VERSIONS };

/**
 * Leases held by one HTTP session.
 *
 * The stdio server releases on process exit. This one has no such moment, so it
 * leans on what already exists: the lease is a control session with its own
 * keepalive and idle timeout, and an agent that walks away has its device taken
 * back by that rather than by anything here.
 */
export function createHttpPlatformPort(inner: PlatformPort): PlatformPort {
  return inner;
}

export type { DeviceLease };
