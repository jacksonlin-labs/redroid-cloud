import { PERMISSIONS } from "@redroid/shared";
import { launchApp, UiDriver } from "@redroid/ui-automation";

import {
  assertCoordinate,
  assertDevicePath,
  assertPackageName,
  assertPermissionName,
  inputTextCommand,
  KEY_ALIAS_NAMES,
  resolveKeycode,
} from "./input.js";
import { boundText, DEFAULT_MAX_CHARS } from "./truncate.js";
import { parseUiDump } from "./ui-dump.js";
import {
  DEFAULT_MAX_EDGE,
  decodeScreencap,
  encodePNG,
  renderPngScreenshot,
  renderScreenshot,
} from "./screenshot.js";
import type { DeviceCapability, DevicePort, ToolContext } from "./ports.js";
import {
  formatElement,
  formatSelector,
  parseSelector,
  parseWaitOptions,
  selectorDefs,
  selectorProperties,
  waitProperties,
} from "./selector.js";
import { newScreenshotContentId } from "./vision.js";

export type ToolContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

export interface ToolResult {
  content: ToolContent[];
  isError?: boolean;
}

export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /**
   * Permission codes the session must hold. A session without them does not see
   * the tool at all: an agent that can read a tool's description will try it,
   * and discovering the refusal at call time wastes a turn and teaches it
   * nothing it can act on.
   */
  requires: readonly string[];
  /**
   * The DevicePort method the tool needs, or null when it needs none. A
   * transport whose adapter lacks it does not offer the tool at all rather
   * than failing on the call: an agent that can read a tool's description will
   * try it. Several names mean any one of them is enough — the HTTP adapter
   * moves bytes through content ids, stdio through local paths.
   */
  needs: DeviceCapability | readonly DeviceCapability[] | null;
  /**
   * When true the tool is hidden unless ToolContext.vision is present. Image
   * matching lives in vision-worker; offering find_image without it teaches
   * the agent a tool that can only fail.
   */
  needsVision?: boolean;
  /**
   * When true the tool is hidden unless vision.ocr is a function. OCR is off
   * until an admin points the worker at an external backend.
   */
  needsOcr?: boolean;
  handler: (
    context: ToolContext,
    input: Record<string, unknown>,
  ) => Promise<ToolResult>;
}

const text = (value: string): ToolResult => ({
  content: [{ type: "text", text: value }],
});

const object = (
  properties: Record<string, unknown>,
  required: string[] = [],
  defs?: Record<string, unknown>,
): Record<string, unknown> => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
  ...(defs ? { $defs: defs } : {}),
});

const stringField = (description: string) => ({ type: "string", description });

const requireString = (
  input: Record<string, unknown>,
  name: string,
): string => {
  const value = input[name];
  if (typeof value !== "string" || value.trim() === "")
    throw new Error(`缺少参数 ${name}`);
  return value.trim();
};

const adapterHas = (
  device: DevicePort | undefined,
  name: DeviceCapability,
): boolean => typeof device?.[name] === "function";

const adapterMeets = (
  device: DevicePort | undefined,
  needs: DeviceCapability | readonly DeviceCapability[] | null,
): boolean => {
  if (needs === null) return true;
  if (typeof needs === "string") return adapterHas(device, needs);
  return needs.some((name) => adapterHas(device, name));
};

const CONTENT_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const assertContentId = (value: string): string => {
  if (!CONTENT_ID.test(value)) throw new Error("content id 不是有效的 UUID");
  return value.toLowerCase();
};

const requireDevice = <Name extends DeviceCapability>(
  context: ToolContext,
  name: Name,
): NonNullable<DevicePort[Name]> => {
  const method = context.device?.[name];
  if (typeof method !== "function")
    throw new Error(
      `该传输的设备适配器没有 ${name}，这个工具不应被暴露出来——请报告这个问题`,
    );
  return method as NonNullable<DevicePort[Name]>;
};

const requireVision = (context: ToolContext) => {
  if (!context.vision)
    throw new Error(
      "vision-worker 未配置，这个工具不应被暴露出来——请报告这个问题",
    );
  return context.vision;
};

const requireOcr = (context: ToolContext) => {
  const ocr = context.vision?.ocr;
  if (typeof ocr !== "function")
    throw new Error("OCR 后端未配置，这个工具不应被暴露出来——请报告这个问题");
  return ocr;
};

const optionalNonEmptyString = (
  input: Record<string, unknown>,
  key: string,
): string | undefined => {
  if (!(key in input) || input[key] === undefined) return undefined;
  if (typeof input[key] !== "string") throw new Error(`${key} 必须是字符串`);
  if (input[key] === "") throw new Error(`${key} 不能为空`);
  return input[key];
};

const parseOcrQuery = (input: Record<string, unknown>) => {
  const text = optionalNonEmptyString(input, "text");
  const textContains = optionalNonEmptyString(input, "textContains");
  const textMatches = optionalNonEmptyString(input, "textMatches");
  if (
    text === undefined &&
    textContains === undefined &&
    textMatches === undefined
  )
    throw new Error("ocr:text 需要 text / textContains / textMatches 之一");
  if (
    input.threshold !== undefined &&
    (typeof input.threshold !== "number" ||
      input.threshold < 0 ||
      input.threshold > 1)
  )
    throw new Error("threshold 必须在 0 和 1 之间");
  return {
    ...(text !== undefined ? { text } : {}),
    ...(textContains !== undefined ? { textContains } : {}),
    ...(textMatches !== undefined ? { textMatches } : {}),
    ...(typeof input.threshold === "number"
      ? { threshold: input.threshold }
      : {}),
    area: parseMatchArea(input),
  };
};

const parseMatchArea = (input: Record<string, unknown>) => {
  if (input.area === undefined) return undefined;
  if (typeof input.area !== "object" || input.area === null)
    throw new Error("area 必须是对象");
  const area = input.area as Record<string, unknown>;
  const x = assertCoordinate(area.x, "area.x");
  const y = assertCoordinate(area.y, "area.y");
  const width = assertCoordinate(area.width, "area.width");
  const height = assertCoordinate(area.height, "area.height");
  if (width <= 0 || height <= 0) throw new Error("area 宽高必须为正");
  return { x, y, width, height };
};

const captureOriginalPng = async (
  context: ToolContext,
  input: Record<string, unknown>,
): Promise<{
  png: Buffer;
  contentId: string;
  width: number;
  height: number;
}> => {
  const lease = resolveLease(context, input);
  const capture = context.device?.captureScreenshot;
  if (typeof capture === "function") {
    const shot = await capture(lease.endpoint, SHELL_TIMEOUT_MS);
    return {
      png: shot.png,
      contentId: shot.contentId ?? newScreenshotContentId(),
      width: shot.width,
      height: shot.height,
    };
  }
  const raw = await requireDevice(context, "execOut")(
    lease.endpoint,
    ["screencap"],
    SHELL_TIMEOUT_MS,
  );
  const decoded = decodeScreencap(raw);
  return {
    png: encodePNG(decoded),
    contentId: newScreenshotContentId(),
    width: decoded.width,
    height: decoded.height,
  };
};

/**
 * Resolves which leased device a tool acts on. With exactly one lease held the
 * argument is optional, which is the common case and saves an agent from
 * threading an id through every call; with several it must say which, because
 * guessing would send input to the wrong phone.
 */
const resolveLease = (context: ToolContext, input: Record<string, unknown>) => {
  const held = context.platform.heldLeases();
  const requested = input.instance;
  if (typeof requested === "string" && requested.trim() !== "") {
    const match = held.find(
      (lease) =>
        lease.instanceId === requested.trim() ||
        lease.displayName === requested.trim(),
    );
    if (!match)
      throw new Error(
        `没有持有 ${requested} 的租约。先调用 lease_device。当前持有：${
          held.map((lease) => lease.displayName).join("、") || "无"
        }`,
      );
    return match;
  }
  if (held.length === 1) return held[0]!;
  if (held.length === 0)
    throw new Error("当前没有持有任何设备租约。先调用 lease_device。");
  throw new Error(
    `持有多台设备，请用 instance 指明：${held
      .map((lease) => lease.displayName)
      .join("、")}`,
  );
};

const instanceField = {
  instance: stringField("实例 ID 或显示名。只持有一台设备时可省略。"),
};

const SHELL_TIMEOUT_MS = 60_000;
// Installing and transferring move real bytes over the network; a minute is not
// enough for an APK of any size.
const INSTALL_TIMEOUT_MS = 300_000;
const TRANSFER_TIMEOUT_MS = 300_000;

export const TOOLS: readonly ToolDefinition[] = [
  {
    name: "list_devices",
    description:
      "列出可用的云手机实例及其状态，并标出本会话已持有租约的设备。这是每次会话的第一步。",
    inputSchema: object({}),
    requires: [PERMISSIONS.CLOUD_INSTANCE_LIST],
    needs: null,
    handler: async (context) => {
      const devices = await context.platform.listDevices();
      if (devices.length === 0) return text("没有可用实例。");
      return text(
        devices
          .map(
            (device) =>
              `${device.leased ? "* " : "  "}${device.displayName}  [${device.id}]  ${device.state}${device.model ? `  ${device.model}` : ""}`,
          )
          .join("\n") + "\n\n* = 本会话已持有租约",
      );
    },
  },
  {
    name: "lease_device",
    description:
      "取得一台设备的控制权并开启远程 ADB 端口，返回可直接 `adb connect` 的地址。" +
      "租约在本进程退出时自动释放；用完请调用 release_device，不要留着占用设备。",
    inputSchema: object(
      { instance: stringField("要取用的实例 ID 或显示名。") },
      ["instance"],
    ),
    requires: [
      PERMISSIONS.CONTROL_SESSION_OPEN,
      PERMISSIONS.CONTROL_REMOTE_ADB_CREATE,
    ],
    needs: null,
    handler: async (context, input) => {
      const lease = await context.platform.lease(
        requireString(input, "instance"),
      );
      return text(
        `已取得 ${lease.displayName}\nADB 地址：${lease.endpoint}\n有效期至：${lease.expiresAt ?? "未知"}\n\n` +
          "后续工具默认作用于这台设备。也可以在本机直接用这个地址跑 scrcpy、appium 或 adb。",
      );
    },
  },
  {
    name: "release_device",
    description: "释放设备租约并关闭远程 ADB 端口。",
    inputSchema: object(instanceField),
    requires: [PERMISSIONS.CONTROL_SESSION_RELEASE_OWN],
    needs: null,
    handler: async (context, input) => {
      const lease = resolveLease(context, input);
      await context.platform.release(lease.instanceId);
      return text(`已释放 ${lease.displayName}。`);
    },
  },
  {
    name: "adb_endpoint",
    description:
      "只返回已持有设备的 `host:port`，供在本机自行运行 adb、scrcpy、appium 等工具。",
    inputSchema: object(instanceField),
    requires: [PERMISSIONS.CONTROL_REMOTE_ADB_CREATE],
    needs: null,
    handler: async (context, input) =>
      text(resolveLease(context, input).endpoint),
  },
  {
    name: "screenshot",
    description:
      "截取当前屏幕。返回的图片会被缩放以控制体积，同时给出设备的真实像素尺寸——" +
      "计算点击坐标必须用真实尺寸，不是图片尺寸。",
    inputSchema: object({
      ...instanceField,
      maxEdge: {
        type: "integer",
        description: `返回图片最长边像素，默认 ${DEFAULT_MAX_EDGE}。`,
        minimum: 128,
        maximum: 4096,
      },
    }),
    requires: [PERMISSIONS.CONTROL_SCREENSHOT_CAPTURE],
    needs: ["execOut", "captureScreenshot"],
    handler: async (context, input) => {
      const lease = resolveLease(context, input);
      const maxEdge =
        typeof input.maxEdge === "number" ? input.maxEdge : DEFAULT_MAX_EDGE;
      let originalUrl: string | undefined;
      let originalWithheld = false;
      let shot;
      const capture = context.device?.captureScreenshot;
      if (typeof capture === "function") {
        const captured = await capture(lease.endpoint, SHELL_TIMEOUT_MS);
        shot = renderPngScreenshot(captured.png, maxEdge);
        if (captured.downloadUrl) originalUrl = captured.downloadUrl;
        else originalWithheld = true;
      } else {
        const raw = await requireDevice(context, "execOut")(
          lease.endpoint,
          ["screencap"],
          SHELL_TIMEOUT_MS,
        );
        shot = renderScreenshot(raw, maxEdge);
      }
      const summary =
        `设备真实尺寸 ${shot.deviceWidth}×${shot.deviceHeight} 像素；` +
        `返回图片 ${shot.imageWidth}×${shot.imageHeight}（缩放 ${shot.scale.toFixed(3)}）。` +
        "点击坐标请按设备真实尺寸计算。";
      return {
        content: [
          {
            type: "text",
            text: originalUrl
              ? `${summary}\n原图 ${originalUrl}`
              : originalWithheld
                ? `${summary}\n未配置对外基址，不返回原图链接。`
                : summary,
          },
          {
            type: "image",
            data: shot.png.toString("base64"),
            mimeType: "image/png",
          },
        ],
      };
    },
  },
  {
    name: "ui_dump",
    description:
      "读取当前界面的可交互元素，比截图省得多，且直接给出可点击的中心坐标。" +
      "布局节点已被剔除，只保留可点击/可滚动/可勾选的节点和带文字的节点。" +
      "按文字或 resource-id 操作请用 find_element / click_element / set_text_element 等选择器工具，不要从这份列表里抄坐标。",
    inputSchema: object(instanceField),
    requires: [PERMISSIONS.CONTROL_SCREEN_VIEW],
    needs: "shell",
    handler: async (context, input) => {
      const lease = resolveLease(context, input);
      const dumped = await requireDevice(context, "shell")(
        lease.endpoint,
        "uiautomator dump /sdcard/rc-ui.xml >/dev/null 2>&1 && cat /sdcard/rc-ui.xml && rm -f /sdcard/rc-ui.xml",
        SHELL_TIMEOUT_MS,
      );
      const nodes = parseUiDump(dumped.stdout);
      if (nodes.length === 0)
        return text(
          "没有解析到可交互元素。界面可能是游戏或自绘 UI，这种情况用 screenshot。",
        );
      return text(
        nodes
          .map((node) => {
            const label =
              node.text || node.contentDesc || node.resourceId || "";
            const flags = [
              node.clickable ? "可点击" : "",
              node.scrollable ? "可滚动" : "",
              node.checkable ? "可勾选" : "",
            ]
              .filter(Boolean)
              .join("/");
            return `(${node.centerX},${node.centerY}) ${flags || "文本"} ${label}${node.resourceId && label !== node.resourceId ? `  #${node.resourceId}` : ""}`;
          })
          .join("\n"),
      );
    },
  },
  {
    name: "shell",
    description:
      "在设备上执行一条 shell 命令并返回输出。输出过长时会从开头截断，并标明省略了多少行。",
    inputSchema: object(
      {
        ...instanceField,
        command: stringField("要执行的命令，例如 `pm list packages -3`。"),
      },
      ["command"],
    ),
    requires: [PERMISSIONS.CONTROL_SHELL_USE],
    needs: "shell",
    handler: async (context, input) => {
      const lease = resolveLease(context, input);
      const result = await requireDevice(context, "shell")(
        lease.endpoint,
        requireString(input, "command"),
        SHELL_TIMEOUT_MS,
      );
      const bounded = boundText(result.stdout);
      return {
        content: [
          {
            type: "text",
            text: `退出码 ${result.exitCode}\n${bounded.text}`,
          },
        ],
        ...(result.exitCode === 0 ? {} : { isError: true }),
      };
    },
  },
  {
    name: "read_logcat",
    description:
      "读取设备日志的最后若干行。默认只取最近 200 行——不加限制的 logcat 足以撑爆上下文。",
    inputSchema: object({
      ...instanceField,
      lines: {
        type: "integer",
        description: "读取的行数，默认 200。",
        minimum: 1,
        maximum: 5000,
      },
      filter: stringField(
        "可选的 logcat 过滤表达式，例如 `ActivityManager:E *:S`，或缓冲区 `crash`。",
      ),
    }),
    requires: [PERMISSIONS.CONTROL_LOGCAT_VIEW],
    needs: "shell",
    handler: async (context, input) => {
      const lease = resolveLease(context, input);
      const lines =
        typeof input.lines === "number"
          ? Math.min(5000, Math.max(1, Math.trunc(input.lines)))
          : 200;
      const filter =
        typeof input.filter === "string" && input.filter.trim() !== ""
          ? input.filter.trim()
          : "";
      // -d dumps and exits; without it logcat never returns and the call hangs
      // until the timeout.
      const command =
        filter === "crash"
          ? `logcat -d -b crash -t ${lines}`
          : `logcat -d -t ${lines}${filter ? ` ${filter}` : ""}`;
      const result = await requireDevice(context, "shell")(
        lease.endpoint,
        command,
        SHELL_TIMEOUT_MS,
      );
      return text(boundText(result.stdout, DEFAULT_MAX_CHARS).text);
    },
  },
  {
    name: "list_apps",
    description: "列出设备上已安装的第三方应用包名。",
    inputSchema: object({
      ...instanceField,
      includeSystem: {
        type: "boolean",
        description: "是否包含系统应用，默认 false。",
      },
    }),
    requires: [PERMISSIONS.CONTROL_APP_LIST],
    needs: "shell",
    handler: async (context, input) => {
      const lease = resolveLease(context, input);
      const result = await requireDevice(context, "shell")(
        lease.endpoint,
        input.includeSystem === true
          ? "pm list packages"
          : "pm list packages -3",
        SHELL_TIMEOUT_MS,
      );
      const packages = result.stdout
        .split("\n")
        .map((line) => line.replace(/^package:/, "").trim())
        .filter(Boolean);
      return text(
        packages.length === 0
          ? "没有已安装的应用。"
          : packages.sort().join("\n"),
      );
    },
  },
  {
    name: "device_info",
    description:
      "读取设备自报的机身信息：机型、品牌、Android 版本、build 指纹、串号与屏幕尺寸。" +
      "这是确认设备画像是否生效的地方。",
    inputSchema: object(instanceField),
    requires: [PERMISSIONS.CONTROL_INFO_VIEW],
    needs: "shell",
    handler: async (context, input) => {
      const lease = resolveLease(context, input);
      const properties = [
        "ro.product.manufacturer",
        "ro.product.brand",
        "ro.product.model",
        "ro.build.version.release",
        "ro.build.version.security_patch",
        "ro.build.fingerprint",
        "ro.build.type",
        "ro.serialno",
      ];
      const result = await requireDevice(context, "shell")(
        lease.endpoint,
        `${properties.map((name) => `echo "${name}=$(getprop ${name})"`).join("; ")}; wm size; wm density`,
        SHELL_TIMEOUT_MS,
      );
      return text(boundText(result.stdout).text);
    },
  },
];

/**
 * Filters by what the session actually holds. This runs when the tool list is
 * built, not when a tool is called.
 */
const OPERATION_TOOLS: readonly ToolDefinition[] = [
  {
    name: "tap",
    description:
      "点击屏幕坐标。坐标必须按设备真实像素尺寸计算——screenshot 返回的图片是缩放过的，" +
      "直接用图片坐标会点在左上角一带。不确定时先用 ui_dump，它直接给出可用的中心坐标。",
    inputSchema: object(
      {
        ...instanceField,
        x: { type: "integer", description: "设备像素 X 坐标。" },
        y: { type: "integer", description: "设备像素 Y 坐标。" },
      },
      ["x", "y"],
    ),
    requires: [PERMISSIONS.CONTROL_INPUT_SEND],
    needs: "shell",
    handler: async (context, input) => {
      const lease = resolveLease(context, input);
      const x = assertCoordinate(input.x, "x");
      const y = assertCoordinate(input.y, "y");
      await requireDevice(context, "shell")(
        lease.endpoint,
        `input tap ${x} ${y}`,
        SHELL_TIMEOUT_MS,
      );
      return text(`已点击 (${x}, ${y})。`);
    },
  },
  {
    name: "swipe",
    description:
      "从一点滑到另一点，可用于滚动。坐标同样按设备真实像素尺寸计算。",
    inputSchema: object(
      {
        ...instanceField,
        x1: { type: "integer" },
        y1: { type: "integer" },
        x2: { type: "integer" },
        y2: { type: "integer" },
        durationMs: {
          type: "integer",
          description: "滑动时长，默认 300 毫秒。较长的时长更接近真人操作。",
          minimum: 10,
          maximum: 10000,
        },
      },
      ["x1", "y1", "x2", "y2"],
    ),
    requires: [PERMISSIONS.CONTROL_INPUT_SEND],
    needs: "shell",
    handler: async (context, input) => {
      const lease = resolveLease(context, input);
      const coordinates = (["x1", "y1", "x2", "y2"] as const).map((name) =>
        assertCoordinate(input[name], name),
      );
      const duration =
        typeof input.durationMs === "number"
          ? Math.min(10000, Math.max(10, Math.trunc(input.durationMs)))
          : 300;
      await requireDevice(context, "shell")(
        lease.endpoint,
        `input swipe ${coordinates.join(" ")} ${duration}`,
        SHELL_TIMEOUT_MS,
      );
      return text(
        `已滑动 (${coordinates[0]}, ${coordinates[1]}) → (${coordinates[2]}, ${coordinates[3]})，${duration} 毫秒。`,
      );
    },
  },
  {
    name: "input_text",
    description:
      "向当前焦点输入文本。空格和百分号会被正确转义——直接拼命令会让文本在空格处被截断。" +
      "输入前请确认焦点已在目标输入框上。",
    inputSchema: object(
      { ...instanceField, text: stringField("要输入的文本。") },
      ["text"],
    ),
    requires: [PERMISSIONS.CONTROL_INPUT_SEND],
    needs: "shell",
    handler: async (context, input) => {
      const lease = resolveLease(context, input);
      const value = requireString(input, "text");
      await requireDevice(context, "shell")(
        lease.endpoint,
        inputTextCommand(value),
        SHELL_TIMEOUT_MS,
      );
      return text(`已输入 ${value.length} 个字符。`);
    },
  },
  {
    name: "press_key",
    description:
      `按下一个按键。可用别名：${KEY_ALIAS_NAMES.join("、")}；` +
      "也可以直接给 KEYCODE_* 名称或数字。",
    inputSchema: object(
      { ...instanceField, key: stringField("按键别名或 KEYCODE_* 名称。") },
      ["key"],
    ),
    requires: [PERMISSIONS.CONTROL_INPUT_SEND],
    needs: "shell",
    handler: async (context, input) => {
      const lease = resolveLease(context, input);
      const keycode = resolveKeycode(requireString(input, "key"));
      await requireDevice(context, "shell")(
        lease.endpoint,
        `input keyevent ${keycode}`,
        SHELL_TIMEOUT_MS,
      );
      return text(`已按下 ${keycode}。`);
    },
  },
  {
    name: "launch_app",
    description: "启动一个应用的主 Activity。",
    inputSchema: object(
      { ...instanceField, packageName: stringField("应用包名。") },
      ["packageName"],
    ),
    requires: [PERMISSIONS.CONTROL_APP_LAUNCH],
    needs: "shell",
    handler: async (context, input) => {
      const lease = resolveLease(context, input);
      const name = assertPackageName(requireString(input, "packageName"));
      const shell = requireDevice(context, "shell");
      try {
        const { component } = await launchApp(
          (command) => shell(lease.endpoint, command, SHELL_TIMEOUT_MS),
          name,
        );
        return text(`已启动 ${name}（${component}），已在前台。`);
      } catch (error) {
        return {
          content: [
            {
              type: "text",
              text: error instanceof Error ? error.message : String(error),
            },
          ],
          isError: true,
        };
      }
    },
  },
  {
    name: "stop_app",
    description:
      "强制停止一个应用，等同于在设置里「强行停止」。下次启动是冷启动。",
    inputSchema: object(
      { ...instanceField, packageName: stringField("应用包名。") },
      ["packageName"],
    ),
    requires: [PERMISSIONS.CONTROL_APP_STOP],
    needs: "shell",
    handler: async (context, input) => {
      const lease = resolveLease(context, input);
      const name = assertPackageName(requireString(input, "packageName"));
      await requireDevice(context, "shell")(
        lease.endpoint,
        `am force-stop ${name}`,
        SHELL_TIMEOUT_MS,
      );
      return text(`已停止 ${name}。`);
    },
  },
  {
    name: "install_app",
    description:
      "安装一个 APK。stdio 形态传本机路径；HTTP 形态传事先上传得到的 content id。",
    inputSchema: object({
      ...instanceField,
      apkPath: stringField("本机 APK 文件路径（stdio）。"),
      contentId: stringField("事先上传得到的 content id（HTTP）。"),
    }),
    requires: [PERMISSIONS.CONTROL_APP_INSTALL],
    needs: ["install", "installContent"],
    handler: async (context, input) => {
      const lease = resolveLease(context, input);
      if (adapterHas(context.device, "installContent")) {
        const install = context.device?.installContent;
        if (typeof install !== "function")
          throw new Error("installContent 适配器不可用");
        const output = await install(
          lease.endpoint,
          assertContentId(requireString(input, "contentId")),
          INSTALL_TIMEOUT_MS,
        );
        return text(boundText(output).text);
      }
      const output = await requireDevice(context, "install")(
        lease.endpoint,
        requireString(input, "apkPath"),
        INSTALL_TIMEOUT_MS,
      );
      return text(boundText(output).text);
    },
  },
  {
    name: "uninstall_app",
    description: "卸载一个应用，连同它的数据。此操作不可撤销。",
    inputSchema: object(
      { ...instanceField, packageName: stringField("应用包名。") },
      ["packageName"],
    ),
    requires: [PERMISSIONS.CONTROL_APP_UNINSTALL],
    needs: "shell",
    handler: async (context, input) => {
      const lease = resolveLease(context, input);
      const name = assertPackageName(requireString(input, "packageName"));
      const result = await requireDevice(context, "shell")(
        lease.endpoint,
        `pm uninstall ${name}`,
        SHELL_TIMEOUT_MS,
      );
      return text(`${name}: ${result.stdout.trim() || "已卸载"}`);
    },
  },
  {
    name: "push_file",
    description:
      "把文件复制到设备。stdio 形态传本机路径；HTTP 形态传事先上传得到的 content id。" +
      "设备路径必须是绝对路径，且应用能读到的位置通常在 /sdcard 下。",
    inputSchema: object(
      {
        ...instanceField,
        localPath: stringField("本机文件路径（stdio）。"),
        contentId: stringField("事先上传得到的 content id（HTTP）。"),
        remotePath: stringField("设备上的绝对路径，例如 /sdcard/a.txt。"),
      },
      ["remotePath"],
    ),
    requires: [PERMISSIONS.CONTROL_FILE_UPLOAD],
    needs: ["push", "pushContent"],
    handler: async (context, input) => {
      const lease = resolveLease(context, input);
      const remotePath = assertDevicePath(requireString(input, "remotePath"));
      if (adapterHas(context.device, "pushContent")) {
        const push = context.device?.pushContent;
        if (typeof push !== "function")
          throw new Error("pushContent 适配器不可用");
        const output = await push(
          lease.endpoint,
          assertContentId(requireString(input, "contentId")),
          remotePath,
          TRANSFER_TIMEOUT_MS,
        );
        return text(boundText(output).text || "已推送。");
      }
      const output = await requireDevice(context, "push")(
        lease.endpoint,
        requireString(input, "localPath"),
        remotePath,
        TRANSFER_TIMEOUT_MS,
      );
      return text(boundText(output).text || "已推送。");
    },
  },
  {
    name: "pull_file",
    description:
      "把设备上的文件复制出来。stdio 形态写入本机路径；HTTP 形态返回短期下载 URL，不内联。",
    inputSchema: object(
      {
        ...instanceField,
        remotePath: stringField("设备上的绝对路径。"),
        localPath: stringField("本机目标路径（stdio）。"),
      },
      ["remotePath"],
    ),
    requires: [PERMISSIONS.CONTROL_FILE_DOWNLOAD],
    needs: ["pull", "pullContent"],
    handler: async (context, input) => {
      const lease = resolveLease(context, input);
      const remotePath = assertDevicePath(requireString(input, "remotePath"));
      if (adapterHas(context.device, "pullContent")) {
        const pull = context.device?.pullContent;
        if (typeof pull !== "function")
          throw new Error("pullContent 适配器不可用");
        const stored = await pull(
          lease.endpoint,
          remotePath,
          TRANSFER_TIMEOUT_MS,
        );
        return text(
          stored.downloadUrl
            ? `已拉取 ${stored.size} 字节。下载 ${stored.downloadUrl}`
            : `已拉取 ${stored.size} 字节。未配置对外基址，不返回下载链接。`,
        );
      }
      const output = await requireDevice(context, "pull")(
        lease.endpoint,
        remotePath,
        requireString(input, "localPath"),
        TRANSFER_TIMEOUT_MS,
      );
      return text(boundText(output).text || "已拉取。");
    },
  },
  // These were removed once and are back on different terms. Built on
  // `cmd clipboard` they reported success while writing nothing - redroid
  // answers "No shell command implementation" and exits 0 - and a tool that
  // lies about having acted is worse than a missing one. They now sit on the
  // adapter's own clipboard methods, which only the bridge has, so a transport
  // that cannot really do it does not offer them.
  {
    name: "get_clipboard",
    description:
      "读取设备剪贴板的文本内容。只有经 STF bridge 的传输能做到——" +
      "reDroid 上没有可用的 shell 剪贴板命令。",
    inputSchema: object(instanceField),
    requires: [PERMISSIONS.CONTROL_CLIPBOARD_READ],
    needs: "clipboardGet",
    handler: async (context, input) => {
      const lease = resolveLease(context, input);
      const value = await requireDevice(
        context,
        "clipboardGet",
      )(lease.endpoint);
      return text(boundText(value).text || "（剪贴板为空）");
    },
  },
  {
    name: "set_clipboard",
    description:
      "把文本写入设备剪贴板，之后可以在应用里长按粘贴。比逐字符输入长文本可靠得多。",
    inputSchema: object(
      { ...instanceField, text: stringField("要写入的文本。") },
      ["text"],
    ),
    requires: [PERMISSIONS.CONTROL_CLIPBOARD_WRITE],
    needs: "clipboardSet",
    handler: async (context, input) => {
      const lease = resolveLease(context, input);
      const value = requireString(input, "text");
      await requireDevice(context, "clipboardSet")(lease.endpoint, value);
      return text("已写入剪贴板。");
    },
  },
  {
    name: "reboot_device",
    description:
      "重启设备。会中断正在运行的一切，且重启后需要等待重新开机完成。",
    inputSchema: object(instanceField),
    requires: [PERMISSIONS.CONTROL_DEVICE_REBOOT],
    needs: "shell",
    handler: async (context, input) => {
      const lease = resolveLease(context, input);
      await requireDevice(context, "shell")(
        lease.endpoint,
        "reboot",
        SHELL_TIMEOUT_MS,
      ).catch(() => undefined);
      return text(
        "已下发重启。设备需要一段时间才能重新可用；期间其它工具会失败。",
      );
    },
  },
];

const requireUiDriver = (
  context: ToolContext,
  input: Record<string, unknown>,
) => {
  const lease = resolveLease(context, input);
  if (!context.device)
    throw new Error(
      "该传输的设备适配器没有 shell，这个工具不应被暴露出来——请报告这个问题",
    );
  return new UiDriver(context.device, lease.endpoint);
};

const selectorSchema = (
  extra: Record<string, unknown> = {},
  required: string[] = [],
) =>
  object(
    {
      ...instanceField,
      ...selectorProperties,
      ...waitProperties,
      ...extra,
    },
    required,
    selectorDefs,
  );

const SELECTOR_TOOLS: readonly ToolDefinition[] = [
  {
    name: "find_element",
    description:
      "按选择器查找当前界面上的一个节点，立即 dump 一次，不等待。" +
      "命中则返回节点属性与中心坐标；没有命中就说明此刻不在树上。需要等待出现请用 wait_for_element。",
    inputSchema: object(
      { ...instanceField, ...selectorProperties },
      [],
      selectorDefs,
    ),
    requires: [PERMISSIONS.CONTROL_SCREEN_VIEW],
    needs: "shell",
    handler: async (context, input) => {
      const selector = parseSelector(input);
      const found = await requireUiDriver(context, input).find(selector);
      if (!found) return text(`未找到 ${formatSelector(selector)}。`);
      return text(formatElement(found));
    },
  },
  {
    name: "click_element",
    description:
      '等待选择器命中后点击其中心。选择器字段平铺在参数上，例如 {"text":"设置"}。' +
      "不要用截图上的像素坐标；那是 tap 的事。",
    inputSchema: selectorSchema(),
    requires: [PERMISSIONS.CONTROL_INPUT_SEND],
    needs: "shell",
    handler: async (context, input) => {
      const selector = parseSelector(input);
      await requireUiDriver(context, input).click(
        selector,
        parseWaitOptions(input),
      );
      return text(`已点击 ${formatSelector(selector)}。`);
    },
  },
  {
    name: "long_click_element",
    description:
      "等待选择器命中后在其中心长按（同点滑动 1000ms，因为 ADB 没有 long-click）。",
    inputSchema: selectorSchema(),
    requires: [PERMISSIONS.CONTROL_INPUT_SEND],
    needs: "shell",
    handler: async (context, input) => {
      const selector = parseSelector(input);
      await requireUiDriver(context, input).longClick(
        selector,
        parseWaitOptions(input),
      );
      return text(`已长按 ${formatSelector(selector)}。`);
    },
  },
  {
    name: "set_text_element",
    description:
      "点击选择器命中的输入框并输入 value。text 是选择器，要输入的字符串放在 value。" +
      "不会先清空；需要清空请先点选再按删除。",
    inputSchema: selectorSchema(
      { value: stringField("要点进去之后输入的文本。") },
      ["value"],
    ),
    requires: [PERMISSIONS.CONTROL_INPUT_SEND],
    needs: "shell",
    handler: async (context, input) => {
      const selector = parseSelector(input);
      const value = requireString(input, "value");
      await requireUiDriver(context, input).setText(
        selector,
        value,
        parseWaitOptions(input),
      );
      return text(
        `已向 ${formatSelector(selector)} 输入 ${value.length} 个字符。`,
      );
    },
  },
  {
    name: "wait_for_element",
    description:
      "等到选择器命中，返回该节点。超时则失败，错误里带选择器描述和等待毫秒数。",
    inputSchema: selectorSchema(),
    requires: [PERMISSIONS.CONTROL_SCREEN_VIEW],
    needs: "shell",
    handler: async (context, input) => {
      const selector = parseSelector(input);
      const found = await requireUiDriver(context, input).waitFor(
        selector,
        parseWaitOptions(input),
      );
      return text(formatElement(found));
    },
  },
  {
    name: "wait_gone_element",
    description: "等到选择器从界面上消失。超时则失败。",
    inputSchema: selectorSchema(),
    requires: [PERMISSIONS.CONTROL_SCREEN_VIEW],
    needs: "shell",
    handler: async (context, input) => {
      const selector = parseSelector(input);
      await requireUiDriver(context, input).waitGone(
        selector,
        parseWaitOptions(input),
      );
      return text(`已等待 ${formatSelector(selector)} 消失。`);
    },
  },
  {
    name: "scroll_to_element",
    description:
      "在面积最大的可滚动容器里慢速拖动，直到选择器命中：先向下，到底后反向。默认超时 30 秒。",
    inputSchema: selectorSchema(),
    requires: [PERMISSIONS.CONTROL_INPUT_SEND],
    needs: "shell",
    handler: async (context, input) => {
      const selector = parseSelector(input);
      const found = await requireUiDriver(context, input).scrollTo(
        selector,
        parseWaitOptions(input),
      );
      return text(formatElement(found));
    },
  },
  {
    name: "get_element_text",
    description: "等待选择器命中并返回它的 text。",
    inputSchema: selectorSchema(),
    requires: [PERMISSIONS.CONTROL_SCREEN_VIEW],
    needs: "shell",
    handler: async (context, input) => {
      const selector = parseSelector(input);
      const value = await requireUiDriver(context, input).getText(
        selector,
        parseWaitOptions(input),
      );
      return text(value);
    },
  },
  {
    name: "current_app",
    description:
      "当前前台应用的包名与 Activity，来自 dumpsys activity activities。",
    inputSchema: object(instanceField),
    requires: [PERMISSIONS.CONTROL_INFO_VIEW],
    needs: "shell",
    handler: async (context, input) => {
      const app = await requireUiDriver(context, input).foregroundApp();
      if (!app) return text("没有前台应用。");
      return text(JSON.stringify(app));
    },
  },
  {
    name: "screen_state",
    description: "屏幕是否亮着、是否锁屏，来自 dumpsys window。",
    inputSchema: object(instanceField),
    requires: [PERMISSIONS.CONTROL_INFO_VIEW],
    needs: "shell",
    handler: async (context, input) => {
      const state = await requireUiDriver(context, input).uiState();
      return text(JSON.stringify(state));
    },
  },
  {
    name: "grant_permission",
    description:
      "用 pm grant 授予运行时权限。包名和权限名必须是点分标识符，非法值会被拒绝而不会拼进命令。",
    inputSchema: object(
      {
        ...instanceField,
        packageName: stringField("应用包名。"),
        permission: stringField("权限名，例如 android.permission.CAMERA。"),
      },
      ["packageName", "permission"],
    ),
    requires: [PERMISSIONS.CONTROL_INPUT_SEND],
    needs: "shell",
    handler: async (context, input) => {
      const pkg = assertPackageName(requireString(input, "packageName"));
      const perm = assertPermissionName(requireString(input, "permission"));
      await requireUiDriver(context, input).grantPermission(pkg, perm);
      return text(`已授予 ${pkg} ${perm}。`);
    },
  },
  {
    name: "revoke_permission",
    description:
      "用 pm revoke 收回运行时权限。此操作会立刻改变应用行为，所以有独立权限码。",
    inputSchema: object(
      {
        ...instanceField,
        packageName: stringField("应用包名。"),
        permission: stringField("权限名，例如 android.permission.CAMERA。"),
      },
      ["packageName", "permission"],
    ),
    requires: [PERMISSIONS.CONTROL_APP_REVOKE_PERMISSION],
    needs: "shell",
    handler: async (context, input) => {
      const pkg = assertPackageName(requireString(input, "packageName"));
      const perm = assertPermissionName(requireString(input, "permission"));
      await requireUiDriver(context, input).revokePermission(pkg, perm);
      return text(`已撤销 ${pkg} ${perm}。`);
    },
  },
  {
    name: "clear_app_data",
    description:
      "用 pm clear 清除一个应用的数据，应用会回到首次启动。此操作不可撤销，有独立权限码。",
    inputSchema: object(
      { ...instanceField, packageName: stringField("应用包名。") },
      ["packageName"],
    ),
    requires: [PERMISSIONS.CONTROL_APP_CLEAR_DATA],
    needs: "shell",
    handler: async (context, input) => {
      const pkg = assertPackageName(requireString(input, "packageName"));
      await requireUiDriver(context, input).clearAppData(pkg);
      return text(`已清除 ${pkg} 的应用数据。`);
    },
  },
];

const VISION_TOOLS: readonly ToolDefinition[] = [
  {
    name: "find_image",
    description:
      "在当前截图上匹配一张事先上传的模板图，返回相似度分数和命中框中心。" +
      "未命中也会返回 score，不是布尔。界面是游戏或自绘、选择器找不到时才用；能用 click_element 就不要用它。" +
      "templateContentId 是内容仓库里的模板 PNG。",
    inputSchema: object(
      {
        ...instanceField,
        templateContentId: stringField("模板图的 content id（UUID）。"),
        method: {
          type: "string",
          enum: ["template", "feature"],
          description:
            "template 为多尺度模板匹配，feature 为 ORB，遮挡时更稳。",
        },
        threshold: {
          type: "number",
          minimum: 0,
          maximum: 1,
          description: "命中阈值。template 默认 0.8，feature 默认 0.2。",
        },
        area: {
          type: "object",
          additionalProperties: false,
          properties: {
            x: { type: "integer", minimum: 0 },
            y: { type: "integer", minimum: 0 },
            width: { type: "integer", minimum: 1 },
            height: { type: "integer", minimum: 1 },
          },
          required: ["x", "y", "width", "height"],
          description: "只在这个矩形里搜。坐标是设备像素。",
        },
      },
      ["templateContentId"],
    ),
    requires: [PERMISSIONS.CONTROL_SCREENSHOT_CAPTURE],
    needs: ["captureScreenshot", "execOut"],
    needsVision: true,
    handler: async (context, input) => {
      const vision = requireVision(context);
      const templateContentId = assertContentId(
        requireString(input, "templateContentId"),
      );
      const method =
        input.method === undefined
          ? "template"
          : input.method === "template" || input.method === "feature"
            ? input.method
            : (() => {
                throw new Error("method 只能是 template 或 feature");
              })();
      if (
        input.threshold !== undefined &&
        (typeof input.threshold !== "number" ||
          input.threshold < 0 ||
          input.threshold > 1)
      )
        throw new Error("threshold 必须在 0 和 1 之间");
      const shot = await captureOriginalPng(context, input);
      const result = await vision.match({
        screenshotContentId: shot.contentId,
        screenshotPng: shot.png,
        templateContentId,
        method,
        ...(typeof input.threshold === "number"
          ? { threshold: input.threshold }
          : {}),
        area: parseMatchArea(input),
      });
      return text(
        `matched=${result.matched} score=${result.score.toFixed(4)} ` +
          `x=${result.x} y=${result.y} width=${result.width} height=${result.height} ` +
          `method=${result.method} 设备尺寸 ${shot.width}×${shot.height}。` +
          "点击请按这些设备像素坐标，不要用降采样图。",
      );
    },
  },
];

const ocrQueryFields = {
  text: stringField("OCR 文本完全匹配。"),
  textContains: stringField("OCR 文本包含这段。"),
  textMatches: {
    type: "string",
    description: "按 Python 正则匹配 OCR 文本。",
  },
  threshold: {
    type: "number",
    minimum: 0,
    maximum: 1,
    description: "命中置信度下限，默认 0。",
  },
  area: {
    type: "object",
    additionalProperties: false,
    properties: {
      x: { type: "integer", minimum: 0 },
      y: { type: "integer", minimum: 0 },
      width: { type: "integer", minimum: 1 },
      height: { type: "integer", minimum: 1 },
    },
    required: ["x", "y", "width", "height"],
    description: "只在这个矩形里搜。坐标是设备像素。",
  },
};

const OCR_TOOLS: readonly ToolDefinition[] = [
  {
    name: "find_ocr",
    description:
      "对当前截图做 OCR，按 ocr:text 过滤命中框。未命中返回空 hits，不是报错。" +
      "界面是游戏或自绘、dump 的 text 找不到时才用；能用 find_element 就不要用它。" +
      "未配置 OCR 后端时这个工具不会出现。",
    inputSchema: object({ ...instanceField, ...ocrQueryFields }, []),
    requires: [PERMISSIONS.CONTROL_SCREENSHOT_CAPTURE],
    needs: ["captureScreenshot", "execOut"],
    needsVision: true,
    needsOcr: true,
    handler: async (context, input) => {
      const ocr = requireOcr(context);
      const query = parseOcrQuery(input);
      const shot = await captureOriginalPng(context, input);
      const result = await ocr({
        screenshotContentId: shot.contentId,
        screenshotPng: shot.png,
        ...query,
      });
      return text(
        `hits=${result.hits.length} 设备尺寸 ${shot.width}×${shot.height}。` +
          JSON.stringify(result.hits),
      );
    },
  },
  {
    name: "click_ocr",
    description:
      "对当前截图做 OCR，点击第一个 ocr:text 命中框的中心。" +
      "dump 树上没有这段字（自绘/游戏 UI），所以用坐标而不是 click_element。" +
      "未配置 OCR 后端时这个工具不会出现。",
    inputSchema: object({ ...instanceField, ...ocrQueryFields }, []),
    requires: [
      PERMISSIONS.CONTROL_SCREENSHOT_CAPTURE,
      PERMISSIONS.CONTROL_INPUT_SEND,
    ],
    needs: ["captureScreenshot", "execOut"],
    needsVision: true,
    needsOcr: true,
    handler: async (context, input) => {
      const ocr = requireOcr(context);
      const query = parseOcrQuery(input);
      const shot = await captureOriginalPng(context, input);
      const result = await ocr({
        screenshotContentId: shot.contentId,
        screenshotPng: shot.png,
        ...query,
      });
      const hit = result.hits[0];
      if (!hit)
        throw new Error(
          `OCR 未命中 ${JSON.stringify(query)} 设备尺寸 ${shot.width}×${shot.height}`,
        );
      const x = assertCoordinate(hit.x, "x");
      const y = assertCoordinate(hit.y, "y");
      const lease = resolveLease(context, input);
      // OCR text is not on the UI dump tree; the tap target is the box centre.
      await requireDevice(context, "shell")(
        lease.endpoint,
        `input tap ${x} ${y}`,
        SHELL_TIMEOUT_MS,
      );
      return text(
        `clicked text=${JSON.stringify(hit.text)} score=${hit.score.toFixed(4)} ` +
          `x=${x} y=${y} width=${hit.width} height=${hit.height} ` +
          `设备尺寸 ${shot.width}×${shot.height}。`,
      );
    },
  },
];

export const ALL_TOOLS: readonly ToolDefinition[] = [
  ...TOOLS,
  ...OPERATION_TOOLS,
  ...SELECTOR_TOOLS,
  ...VISION_TOOLS,
  ...OCR_TOOLS,
];

export interface ToolVisibility {
  scopes: readonly string[];
  /** The adapter itself. Absent means no device data plane at all. */
  device?: DevicePort;
  vision?: ToolContext["vision"];
}

export function visibleTools(
  visibility: ToolVisibility | readonly string[],
): ToolDefinition[] {
  const resolved: ToolVisibility = Array.isArray(visibility)
    ? { scopes: visibility as readonly string[] }
    : (visibility as ToolVisibility);
  const held = new Set(resolved.scopes);
  return ALL_TOOLS.filter(
    (tool) =>
      (tool.needs === null || adapterMeets(resolved.device, tool.needs)) &&
      (tool.needsVision !== true || resolved.vision != null) &&
      (tool.needsOcr !== true || typeof resolved.vision?.ocr === "function") &&
      tool.requires.every((permission) => held.has(permission)),
  );
}

export function findTool(
  name: string,
  visibility: ToolVisibility | readonly string[],
): ToolDefinition | undefined {
  return visibleTools(visibility).find((tool) => tool.name === name);
}

/**
 * Runs a tool and reports it, whichever way it goes. Both transports call this
 * rather than the handler, so the audit trail cannot depend on which one an
 * agent happened to connect through.
 */
export async function callTool(
  context: ToolContext,
  tool: ToolDefinition,
  input: Record<string, unknown>,
): Promise<ToolResult> {
  const started = Date.now();
  const instanceId =
    typeof input.instance === "string" && input.instance.trim() !== ""
      ? input.instance.trim()
      : (context.platform.heldLeases()[0]?.instanceId ?? null);
  const report = async (
    result: "succeeded" | "failed",
    errorMessage?: string,
  ) => {
    // Audit must never be the reason a tool call fails, but a silent audit
    // failure is how a trail quietly stops existing - so it is reported.
    try {
      await context.audit?.({
        tool: tool.name,
        instanceId,
        result,
        ...(errorMessage ? { errorMessage } : {}),
        durationMs: Date.now() - started,
      });
    } catch {
      /* the transport decides what to do about its own audit sink */
    }
  };
  try {
    const outcome = await tool.handler(context, input);
    await report(
      outcome.isError ? "failed" : "succeeded",
      outcome.isError
        ? outcome.content
            .map((item) => (item.type === "text" ? item.text : ""))
            .join(" ")
            .slice(0, 500)
        : undefined,
    );
    return outcome;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await report("failed", message.slice(0, 500));
    throw error;
  }
}
