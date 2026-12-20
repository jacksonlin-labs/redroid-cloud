import {
  assertCoordinate,
  assertPackageName,
  assertPermissionName,
  inputTextCommand,
  type DevicePort,
} from "@redroid/device-port";

import { describeSelector } from "./describe.js";
import { UI_DUMP_COMMAND } from "./dump-command.js";
import { matchAll, matchOne } from "./match.js";
import { parseHierarchy } from "./parse.js";
import {
  parseForegroundApp,
  parseLastToast,
  parseNotifications,
  parseScreenState,
} from "./state.js";
import type {
  DeviceUiState,
  ForegroundApp,
  LastToast,
  NotificationSummary,
  Selector,
  UiElement,
  UiNode,
  UiTree,
  UiDriverOptions,
} from "./types.js";

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_INTERVAL_MS = 300;
const MAX_INTERVAL_MS = 2_000;
const INTERVAL_GROWTH = 1.5;
const SHELL_TIMEOUT_MS = 60_000;
const LONG_CLICK_MS = 1_000;
const CLEAR_DEL_REPEAT = 250;
// A slow drag moves the list by the distance dragged; a fast one flings it.
// On the LAN A14 Settings page a 300ms swipe over two thirds of the screen
// flung the list past the target on every pass, while 800px in 1500ms moved
// it 805px. Half a viewport per drag keeps an overlap, so nothing is skipped.
const SCROLL_DRAG_MS = 1_500;
// A drag plus a dump is ~3.5s on LAN, so the generic 10s wait reached only
// about three drags: "System" at the bottom of A14 Settings timed out one
// drag short. scrollTo waits longer unless the caller says otherwise.
export const DEFAULT_SCROLL_TIMEOUT_MS = 30_000;

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const PM_FAILURE = /Exception|not allowed|Unknown permission|Failed|Error:/i;

const permissionGrantedInDump = (dump: string, permission: string): boolean => {
  const escaped = permission.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(
    `(?:^|\\n)\\s*${escaped}: granted=(true|false)`,
    "m",
  ).exec(dump);
  return match?.[1] === "true";
};

export class UiTimeoutError extends Error {
  readonly selector: Selector;
  readonly timeoutMs: number;

  constructor(selector: Selector, timeoutMs: number) {
    super(`等待 ${describeSelector(selector)} 超时（${timeoutMs}ms）`);
    this.name = "UiTimeoutError";
    this.selector = selector;
    this.timeoutMs = timeoutMs;
  }
}

const area = (element: UiElement): number =>
  (element.bounds.x2 - element.bounds.x1) *
  (element.bounds.y2 - element.bounds.y1);

const largestScrollable = (tree: UiTree): UiElement | null => {
  const candidates = matchAll(tree, { scrollable: true });
  let best: UiElement | null = null;
  for (const candidate of candidates) {
    if (!best || area(candidate) > area(best)) {
      best = candidate;
    }
  }
  return best;
};

type ScrollDirection = "forward" | "backward";

/** What is on screen, position included: equal before and after a swipe means the list did not move. */
const contentSignature = (tree: UiTree): string => {
  const parts: string[] = [];
  const walk = (nodes: readonly UiNode[]) => {
    for (const node of nodes) {
      if (node.text || node.contentDesc)
        parts.push(`${node.text}|${node.contentDesc}|${node.bounds.y1}`);
      walk(node.children);
    }
  };
  walk(tree.children);
  return parts.join("\n");
};

export class UiDriver {
  constructor(
    private readonly device: DevicePort,
    private readonly endpoint: string,
  ) {}

  async dump(): Promise<UiTree> {
    return parseHierarchy(await this.dumpXml());
  }

  async find(selector: Selector): Promise<UiElement | null> {
    return matchOne(await this.dump(), selector);
  }

  async exists(selector: Selector): Promise<boolean> {
    return (await this.find(selector)) !== null;
  }

  async waitFor(
    selector: Selector,
    options?: UiDriverOptions,
  ): Promise<UiElement> {
    return this.poll(selector, options, (tree) => matchOne(tree, selector));
  }

  async waitGone(selector: Selector, options?: UiDriverOptions): Promise<void> {
    await this.poll(selector, options, (tree) =>
      matchOne(tree, selector) === null ? true : null,
    );
  }

  async click(selector: Selector, options?: UiDriverOptions): Promise<void> {
    const element = await this.waitFor(selector, options);
    await this.tap(element.centerX, element.centerY);
  }

  async longClick(
    selector: Selector,
    options?: UiDriverOptions,
  ): Promise<void> {
    const element = await this.waitFor(selector, options);
    const x = assertCoordinate(element.centerX, "x");
    const y = assertCoordinate(element.centerY, "y");
    // ADB has no long-click; an in-place swipe is the same path as tools.ts.
    await this.shell(`input swipe ${x} ${y} ${x} ${y} ${LONG_CLICK_MS}`);
  }

  async setText(
    selector: Selector,
    value: string,
    options?: UiDriverOptions,
  ): Promise<void> {
    await this.click(selector, options);
    await this.shell(inputTextCommand(value));
  }

  async clearText(
    selector: Selector,
    options?: UiDriverOptions,
  ): Promise<void> {
    await this.click(selector, options);
    await this.shell("input keyevent KEYCODE_MOVE_END");
    await this.shell(`input keyevent --repeat ${CLEAR_DEL_REPEAT} KEYCODE_DEL`);
  }

  async getText(
    selector: Selector,
    options?: UiDriverOptions,
  ): Promise<string> {
    return (await this.waitFor(selector, options)).text;
  }

  /**
   * Scrolls the largest scrollable until the selector matches, in whichever
   * direction the target lies: forward first, and when a swipe leaves the
   * visible content unchanged (an end of the list), the other way. A script
   * recorded from one scroll position then replays from any other.
   */
  async scrollTo(
    selector: Selector,
    options?: UiDriverOptions,
  ): Promise<UiElement> {
    let direction: ScrollDirection = "forward";
    let before: string | null = null;
    const waitOptions: UiDriverOptions = {
      ...options,
      timeoutMs: options?.timeoutMs ?? DEFAULT_SCROLL_TIMEOUT_MS,
    };
    return this.poll(selector, waitOptions, async (tree) => {
      const element = matchOne(tree, selector);
      if (element) {
        return element;
      }
      const scrollable = largestScrollable(tree);
      if (scrollable) {
        const now = contentSignature(tree);
        if (before !== null && now === before)
          direction = direction === "forward" ? "backward" : "forward";
        before = now;
        await this.swipeScrollable(scrollable, direction);
      }
      return null;
    });
  }

  async foregroundApp(): Promise<ForegroundApp | null> {
    return parseForegroundApp(
      await this.readShell("dumpsys activity activities"),
    );
  }

  async uiState(): Promise<DeviceUiState> {
    return parseScreenState(await this.readShell("dumpsys window"));
  }

  async notifications(): Promise<NotificationSummary[]> {
    return parseNotifications(
      await this.readShell("dumpsys notification --noredact"),
    );
  }

  async lastToast(): Promise<LastToast | null> {
    return parseLastToast(
      await this.readShell("dumpsys notification --noredact"),
    );
  }

  async grantPermission(
    packageName: string,
    permission: string,
  ): Promise<void> {
    const pkg = assertPackageName(packageName);
    const perm = assertPermissionName(permission);
    await this.runPm(`pm grant ${pkg} ${perm}`);
  }

  async revokePermission(
    packageName: string,
    permission: string,
  ): Promise<void> {
    const pkg = assertPackageName(packageName);
    const perm = assertPermissionName(permission);
    await this.runPm(`pm revoke ${pkg} ${perm}`);
  }

  async isPermissionGranted(
    packageName: string,
    permission: string,
  ): Promise<boolean> {
    const pkg = assertPackageName(packageName);
    const perm = assertPermissionName(permission);
    const dump = await this.readShell(`dumpsys package ${pkg}`);
    return permissionGrantedInDump(dump, perm);
  }

  async clearAppData(packageName: string): Promise<void> {
    const pkg = assertPackageName(packageName);
    await this.runPm(`pm clear ${pkg}`, { requireSuccess: true });
  }

  private async poll<T>(
    selector: Selector,
    options: UiDriverOptions | undefined,
    attempt: (tree: UiTree) => Promise<T | null> | T | null,
  ): Promise<T> {
    const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    let intervalMs = options?.intervalMs ?? DEFAULT_INTERVAL_MS;
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const hit = await attempt(await this.dump());
      if (hit !== null) {
        return hit;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new UiTimeoutError(selector, timeoutMs);
      }
      await sleep(Math.min(intervalMs, remaining));
      intervalMs = Math.min(intervalMs * INTERVAL_GROWTH, MAX_INTERVAL_MS);
    }
  }

  private async tap(x: number, y: number): Promise<void> {
    const cx = assertCoordinate(x, "x");
    const cy = assertCoordinate(y, "y");
    // Selector already resolved; ADB input only accepts pixel coordinates.
    await this.shell(`input tap ${cx} ${cy}`);
  }

  private async swipeScrollable(
    element: UiElement,
    direction: ScrollDirection = "forward",
  ): Promise<void> {
    const x = assertCoordinate(element.centerX, "x");
    const top = element.bounds.y1 + 1;
    const bottom = element.bounds.y2 - 1;
    const span = Math.max(0, Math.floor((bottom - top) / 4));
    const low = assertCoordinate(
      Math.min(bottom, element.centerY + span),
      "y1",
    );
    const high = assertCoordinate(Math.max(top, element.centerY - span), "y2");
    // Forward drags content up to reveal what is below; backward the reverse.
    const [y1, y2] = direction === "forward" ? [low, high] : [high, low];
    await this.shell(`input swipe ${x} ${y1} ${x} ${y2} ${SCROLL_DRAG_MS}`);
  }

  private async runPm(
    command: string,
    options?: { requireSuccess?: boolean },
  ): Promise<string> {
    if (!this.device.shell) {
      throw new Error("DevicePort 没有 shell，无法发送命令");
    }
    const result = await this.device.shell(
      this.endpoint,
      command,
      SHELL_TIMEOUT_MS,
    );
    // Bridge adapters always report exitCode 0; pm grant of an undeclared
    // permission still writes SecurityException into stdout.
    const failed = options?.requireSuccess
      ? result.exitCode !== 0 || !/Success/i.test(result.stdout)
      : result.exitCode !== 0 || PM_FAILURE.test(result.stdout);
    if (failed) {
      throw new Error(
        `pm 失败：exitCode=${result.exitCode} stdout=${result.stdout.slice(0, 500)} command=${command}`,
      );
    }
    return result.stdout;
  }

  private async readShell(command: string): Promise<string> {
    if (!this.device.shell) {
      throw new Error("DevicePort 没有 shell，无法发送命令");
    }
    const result = await this.device.shell(
      this.endpoint,
      command,
      SHELL_TIMEOUT_MS,
    );
    if (result.exitCode !== 0) {
      throw new Error(
        `shell 失败：exitCode=${result.exitCode} stdout=${result.stdout.slice(0, 500)} command=${command}`,
      );
    }
    return result.stdout;
  }

  private async dumpXml(): Promise<string> {
    if (this.device.shell) {
      const result = await this.device.shell(
        this.endpoint,
        UI_DUMP_COMMAND,
        SHELL_TIMEOUT_MS,
      );
      if (!result.stdout.includes("<hierarchy")) {
        throw new Error(
          `uiautomator dump 没有返回层级。exitCode=${result.exitCode} stdout=${result.stdout.slice(0, 500)}`,
        );
      }
      return result.stdout;
    }
    if (this.device.execOut) {
      const xml = (
        await this.device.execOut(
          this.endpoint,
          ["uiautomator", "dump", "/dev/tty"],
          SHELL_TIMEOUT_MS,
        )
      ).toString("utf8");
      if (!xml.includes("<hierarchy")) {
        throw new Error(
          `uiautomator dump 没有返回层级。stdout=${xml.slice(0, 500)}`,
        );
      }
      return xml;
    }
    throw new Error("DevicePort 没有 shell 或 execOut，无法读取界面层级");
  }

  private async shell(command: string): Promise<void> {
    await this.readShell(command);
  }
}
