import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { phase3En, phase3Zh } from "@/locales/phase3";
import { workspaceEn, workspaceZh } from "@/locales/workspace";

import { buildAgentPrompt } from "./agent-prompt.js";

const device = {
  displayName: "pixel-8-dev",
  androidRelease: "14",
  apiLevel: 34,
  width: 1080,
  height: 2400,
  dpi: 420,
};

describe("buildAgentPrompt", () => {
  it("states the absolute deadline with its zone, not only a duration", () => {
    const prompt = buildAgentPrompt({
      endpoint: "192.168.10.144:7401",
      expiresAt: "2026-09-19T10:30:00.000Z",
      permanent: false,
      device,
      now: new Date("2026-09-19T02:29:30.000Z"),
      timeZone: "Asia/Singapore",
    });
    expect(prompt).toContain("2026-09-19 18:30:00（Asia/Singapore）失效");
    expect(prompt).toContain("剩余约 8 小时 00 分");
    expect(prompt).toContain("1080x2400，420 dpi");
    expect(prompt).toContain("Android 14（API 34）");
    expect(prompt).toContain("adb connect 192.168.10.144:7401");
    expect(prompt).toContain("-s 192.168.10.144:7401");
  });

  it("tries the connection before it ever asks for the public key", () => {
    const prompt = buildAgentPrompt({
      endpoint: "192.168.10.144:7401",
      expiresAt: null,
      permanent: false,
      device,
      now: new Date("2026-09-19T02:30:00.000Z"),
      timeZone: "UTC",
    });
    const probe = prompt.indexOf("shell echo ok");
    const askForKey = prompt.indexOf("adbkey.pub");
    expect(probe).toBeGreaterThan(0);
    expect(askForKey).toBeGreaterThan(probe);
    expect(prompt).toContain("不要一开始就向我要公钥");
  });

  it("says a permanent endpoint has no deadline", () => {
    const prompt = buildAgentPrompt({
      endpoint: "192.168.10.144:7401",
      expiresAt: "2026-09-19T10:30:00.000Z",
      permanent: true,
      device,
      now: new Date("2026-09-19T02:30:00.000Z"),
      timeZone: "Asia/Singapore",
    });
    expect(prompt).toContain("永久");
    expect(prompt).not.toContain("失效");
  });

  it("still gives a usable prompt without device facts or a deadline", () => {
    const prompt = buildAgentPrompt({
      endpoint: "192.168.10.144:7401",
      expiresAt: null,
      permanent: false,
      device: null,
      now: new Date("2026-09-19T02:30:00.000Z"),
      timeZone: "UTC",
    });
    expect(prompt).toContain("到期时间未知");
    expect(prompt).toContain("wm size");
    expect(prompt).not.toContain("undefined");
    expect(prompt).not.toContain("null");
  });
});

describe("T32 retire workspace copy-paste agent prompt", () => {
  it("keeps buildAgentPrompt in-tree without using it as the console copy path", () => {
    const workspace = readFileSync(
      new URL("./phase5-tools.tsx", import.meta.url),
      "utf8",
    );
    const adbPage = readFileSync(
      new URL("../phase3/phase3-pages.tsx", import.meta.url),
      "utf8",
    );
    expect(workspace).not.toContain("buildAgentPrompt");
    expect(adbPage).not.toContain("buildAgentPrompt");
    expect(workspace).not.toContain("agentPromptCopied");
    expect(adbPage).not.toContain("agentPromptCopied");
    expect(workspace).toContain("prompts/get operate-device");
    expect(adbPage).toContain("prompts/get operate-device");
    expect(workspace).toContain('t("workspace.debug.agentPromptHint")');
    expect(adbPage).toContain('t("adb.agentPromptHint")');
    expect(workspace).toContain('t("workspace.tools.automation")');
  });

  it("locks the MCP guide and the accounts-and-settings tab label", () => {
    expect(workspaceZh.workspace.tools.automation).toBe("账号与设置");
    expect(workspaceEn.workspace.tools.automation).toBe("Accounts & settings");
    expect(workspaceZh.workspace.debug.agentPromptHint).toContain(
      "prompts/get operate-device",
    );
    expect(workspaceZh.workspace.debug.agentPromptHint).toContain(
      "redroid mcp",
    );
    expect(workspaceZh.workspace.debug.agentPromptHint).toContain("/mcp");
    expect(workspaceZh.workspace.debug.agentPromptHint).not.toContain(
      "粘贴给 Agent 即可连接",
    );
    expect(workspaceEn.workspace.debug.agentPromptHint).toContain(
      "prompts/get operate-device",
    );
    expect(phase3Zh.adb.agentPromptHint).toContain(
      "prompts/get operate-device",
    );
    expect(phase3En.adb.agentPromptHint).toContain(
      "prompts/get operate-device",
    );
  });
});
