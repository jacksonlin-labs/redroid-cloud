import { PERMISSIONS } from "@redroid/shared";
import { UiDriver } from "@redroid/ui-automation";

import type { DeviceLease, ToolContext } from "./ports.js";
import { boundText } from "./truncate.js";

const SHELL_TIMEOUT_MS = 60_000;

export const MCP_CAPABILITIES = {
  tools: { listChanged: false },
  resources: { listChanged: false },
  prompts: { listChanged: false },
} as const;

export interface McpResource {
  uri: string;
  name: string;
  description: string;
  mimeType: string;
}

export interface McpResourceContents {
  contents: readonly {
    uri: string;
    mimeType: string;
    text: string;
  }[];
}

export interface McpPrompt {
  name: string;
  description: string;
  arguments: readonly {
    name: string;
    description: string;
    required: boolean;
  }[];
}

export interface McpPromptResult {
  description: string;
  messages: readonly {
    role: "user";
    content: { type: "text"; text: string };
  }[];
}

const INFO_URI = "device://info";
const TREE_URI = "device://ui-tree";
const OPERATE_DEVICE = "operate-device";

const resolveLease = (
  context: ToolContext,
  input: Record<string, unknown>,
): DeviceLease => {
  const held = context.platform.heldLeases();
  const requested = input.instance;
  if (typeof requested === "string" && requested.trim() !== "") {
    const match = held.find(
      (item) =>
        item.instanceId === requested.trim() ||
        item.displayName === requested.trim(),
    );
    if (!match)
      throw new Error(
        `没有持有 ${requested} 的租约。先调用 lease_device。当前持有：${
          held.map((item) => item.displayName).join("、") || "无"
        }`,
      );
    return match;
  }
  if (held.length === 1) return held[0]!;
  if (held.length === 0)
    throw new Error("当前没有持有任何设备租约。先调用 lease_device。");
  throw new Error(
    `持有多台设备，请用 instance 指明：${held
      .map((item) => item.displayName)
      .join("、")}`,
  );
};

const hasScope = (context: ToolContext, code: string): boolean =>
  context.scopes.includes(code);

const hasShell = (context: ToolContext): boolean =>
  typeof context.device?.shell === "function";

export function parseWmSize(
  stdout: string,
): { width: number; height: number } | null {
  const match =
    /Physical size:\s*(\d+)x(\d+)/.exec(stdout) ??
    /Override size:\s*(\d+)x(\d+)/.exec(stdout);
  if (!match) return null;
  return { width: Number(match[1]), height: Number(match[2]) };
}

const parseWmDensity = (stdout: string): number | null => {
  const match = /Physical density:\s*(\d+)/.exec(stdout);
  return match ? Number(match[1]) : null;
};

const readWm = async (
  context: ToolContext,
  lease: DeviceLease,
): Promise<{ width: number; height: number; density: number | null }> => {
  const shell = context.device?.shell;
  if (typeof shell !== "function")
    throw new Error(
      "该传输的设备适配器没有 shell，无法读取屏幕尺寸——请报告这个问题",
    );
  const result = await shell(
    lease.endpoint,
    "wm size; wm density",
    SHELL_TIMEOUT_MS,
  );
  const size = parseWmSize(result.stdout);
  if (!size)
    throw new Error(
      `wm size 没有给出分辨率。exitCode=${result.exitCode} stdout=${result.stdout.slice(0, 500)}`,
    );
  return { ...size, density: parseWmDensity(result.stdout) };
};

const formatScreen = (size: {
  width: number;
  height: number;
  density: number | null;
}): string =>
  size.density !== null
    ? `${size.width}x${size.height}，${size.density} dpi`
    : `${size.width}x${size.height}`;

export async function listMcpResources(
  context: ToolContext,
): Promise<{ resources: McpResource[] }> {
  const resources: McpResource[] = [];
  if (hasScope(context, PERMISSIONS.CONTROL_INFO_VIEW)) {
    resources.push({
      uri: INFO_URI,
      name: "设备信息",
      description: "当前租约的实例、ADB 端点与屏幕尺寸。",
      mimeType: "text/plain",
    });
  }
  if (hasScope(context, PERMISSIONS.CONTROL_SCREEN_VIEW) && hasShell(context)) {
    resources.push({
      uri: TREE_URI,
      name: "当前界面树",
      description: "uiautomator dump 解析后的完整界面树，供选择器对照。",
      mimeType: "application/json",
    });
  }
  return { resources };
}

export async function readMcpResource(
  context: ToolContext,
  uri: string,
): Promise<McpResourceContents> {
  if (uri === INFO_URI) {
    if (!hasScope(context, PERMISSIONS.CONTROL_INFO_VIEW))
      throw new Error("当前凭据没有读取设备信息的权限");
    const lease = resolveLease(context, {});
    const size = hasShell(context) ? await readWm(context, lease) : null;
    const lines = [
      `${lease.displayName}  [${lease.instanceId}]`,
      `ADB 地址：${lease.endpoint}`,
      `有效期至：${lease.expiresAt ?? "未知"}`,
      size
        ? `屏幕分辨率：${formatScreen(size)}（竖屏像素）`
        : "屏幕分辨率：未能读取",
    ];
    return {
      contents: [{ uri, mimeType: "text/plain", text: lines.join("\n") }],
    };
  }
  if (uri === TREE_URI) {
    if (!hasScope(context, PERMISSIONS.CONTROL_SCREEN_VIEW))
      throw new Error("当前凭据没有查看屏幕的权限");
    if (!context.device)
      throw new Error(
        "该传输的设备适配器没有 shell，这个资源不应被暴露出来——请报告这个问题",
      );
    const lease = resolveLease(context, {});
    const tree = await new UiDriver(context.device, lease.endpoint).dump();
    return {
      contents: [
        {
          uri,
          mimeType: "application/json",
          text: boundText(JSON.stringify(tree)).text,
        },
      ],
    };
  }
  throw new Error(`未知资源 ${uri}`);
}

export async function listMcpPrompts(
  _context: ToolContext,
): Promise<{ prompts: McpPrompt[] }> {
  return {
    prompts: [
      {
        name: OPERATE_DEVICE,
        description:
          "操作当前租用的云手机：屏幕尺寸、ADB 端点、选择器工具与约束。",
        arguments: [
          {
            name: "instance",
            description: "实例 ID 或显示名。只持有一台设备时可省略。",
            required: false,
          },
        ],
      },
    ],
  };
}

export async function getMcpPrompt(
  context: ToolContext,
  name: string,
  args: Record<string, unknown>,
): Promise<McpPromptResult> {
  if (name !== OPERATE_DEVICE) throw new Error(`未知提示词 ${name}`);
  const lease = resolveLease(context, args);
  const size = await readWm(context, lease);
  const screen = formatScreen(size);
  const text = [
    "你正在通过 MCP 操作一台局域网内的云手机（Android，运行在 redroid 容器里）。",
    "不要自己拼 adb 命令，也不要自行发起 ADB 连接：设备已经由本会话租用，所有动作走工具。",
    "",
    "## 设备",
    `- 设备名称：${lease.displayName}`,
    `- ADB 地址：${lease.endpoint}`,
    `- 屏幕分辨率：${screen}（竖屏像素；如果必须用 tap，坐标按这个尺寸计算，不是截图尺寸）`,
    `- 有效期至：${lease.expiresAt ?? "未知"}`,
    "",
    "## 怎么操作",
    "- 先读 resources/read `device://info` 与 `device://ui-tree`，或用 find_element / current_app。",
    '- 点击、输入、等待用 click_element / long_click_element / set_text_element / wait_for_element / wait_gone_element / scroll_to_element。选择器字段平铺，例如 click_element {"text":"设置"}。',
    "- 不要从截图上抄坐标。ui_dump 仍可用，但选择器工具更稳。",
    "- 应用权限与数据：grant_permission / revoke_permission / clear_app_data。后两项是破坏性的。",
    "",
    "## 约束",
    "- 没有明确要求，不要重启设备、不要卸载不属于当前任务的应用、不要清除其它应用的数据。",
    "- 不要执行 adb kill-server，也不要去断开本机其它设备。",
    "- 用完调用 release_device。端点会随租约关闭。",
  ].join("\n");
  return {
    description: "操作当前租用的云手机",
    messages: [{ role: "user", content: { type: "text", text } }],
  };
}
