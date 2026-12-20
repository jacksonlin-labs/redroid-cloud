import { PERMISSIONS } from "@redroid/shared";
import { describe, expect, it } from "vitest";

import {
  MCP_CAPABILITIES,
  getMcpPrompt,
  listMcpPrompts,
  listMcpResources,
  readMcpResource,
} from "./protocol.js";
import type {
  DeviceLease,
  DevicePort,
  PlatformPort,
  ToolContext,
} from "./ports.js";

const lease: DeviceLease = {
  instanceId: "ins-one",
  displayName: "Pilot One",
  controlSessionId: "cs-one",
  endpoint: "127.0.0.1:7401",
  expiresAt: "2026-09-02T00:00:00Z",
};

const LOGIN_XML = `<?xml version='1.0'?><hierarchy rotation="0">
  <node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="com.app" content-desc="" checkable="false" checked="false" clickable="false" enabled="true" scrollable="false" selected="false" bounds="[0,0][1080,2400]">
    <node index="0" text="设置" resource-id="com.app:id/settings" class="android.widget.TextView" package="com.app" content-desc="" checkable="false" checked="false" clickable="true" enabled="true" scrollable="false" selected="false" bounds="[100,200][300,280]" />
  </node>
</hierarchy>`;

const ALL = Object.values(PERMISSIONS) as string[];

function context(options: {
  held?: DeviceLease[];
  scopes?: string[];
  shell?: DevicePort["shell"];
  device?: DevicePort;
}): ToolContext {
  const held = options.held ?? [lease];
  const platform: PlatformPort = {
    listDevices: async () => [],
    lease: async () => lease,
    release: async () => undefined,
    heldLeases: () => held,
  };
  const device: DevicePort | undefined =
    options.device ??
    (options.shell === undefined && options.device === undefined
      ? {
          shell: async (_endpoint, command) => {
            if (command.includes("wm size"))
              return {
                stdout: "Physical size: 1080x2400\nPhysical density: 420\n",
                exitCode: 0,
              };
            if (command.includes("uiautomator dump"))
              return { stdout: LOGIN_XML, exitCode: 0 };
            return { stdout: "", exitCode: 0 };
          },
        }
      : options.shell
        ? { shell: options.shell }
        : undefined);
  return {
    platform,
    device,
    scopes: options.scopes ?? ALL,
  };
}

describe("MCP capabilities", () => {
  it("advertises resources and prompts next to tools", () => {
    expect(MCP_CAPABILITIES).toMatchObject({
      tools: { listChanged: false },
      resources: { listChanged: false },
      prompts: { listChanged: false },
    });
  });
});

describe("resources", () => {
  it("lists device://info and device://ui-tree when the session can read them", async () => {
    const { resources } = await listMcpResources(context({}));
    const uris = resources.map((item) => item.uri);
    expect(uris).toContain("device://info");
    expect(uris).toContain("device://ui-tree");
  });

  it("hides the UI tree from a session that cannot view the screen", async () => {
    const { resources } = await listMcpResources(
      context({ scopes: [PERMISSIONS.CONTROL_INFO_VIEW] }),
    );
    const uris = resources.map((item) => item.uri);
    expect(uris).toContain("device://info");
    expect(uris).not.toContain("device://ui-tree");
  });

  it("reads device facts including the ADB endpoint and wm size", async () => {
    const { contents } = await readMcpResource(context({}), "device://info");
    expect(contents).toHaveLength(1);
    expect(contents[0]?.uri).toBe("device://info");
    expect(contents[0]?.text).toContain("127.0.0.1:7401");
    expect(contents[0]?.text).toMatch(/1080\s*[x×]\s*2400/);
  });

  it("reads the current UI tree as JSON", async () => {
    const { contents } = await readMcpResource(context({}), "device://ui-tree");
    const tree = JSON.parse(contents[0]?.text ?? "null") as {
      children: { children: { text: string }[] }[];
    };
    expect(tree.children[0]?.children[0]?.text).toBe("设置");
  });

  it("refuses an unknown resource", async () => {
    await expect(
      readMcpResource(context({}), "device://secret"),
    ).rejects.toThrow(/未知资源/);
  });
});

describe("prompts", () => {
  it("lists operate-device", async () => {
    const { prompts } = await listMcpPrompts(context({}));
    expect(prompts.map((item) => item.name)).toEqual(["operate-device"]);
  });

  it("fills operate-device with the real screen size and ADB endpoint", async () => {
    const result = await getMcpPrompt(context({}), "operate-device", {});
    const text = result.messages
      .map((message) =>
        message.content.type === "text" ? message.content.text : "",
      )
      .join("\n");
    expect(text).toContain("127.0.0.1:7401");
    expect(text).toMatch(/1080\s*[x×]\s*2400/);
    expect(text).toContain("click_element");
    expect(text).not.toContain("adb connect");
  });

  it("refuses to invent a screen size when nothing is leased", async () => {
    await expect(
      getMcpPrompt(context({ held: [] }), "operate-device", {}),
    ).rejects.toThrow(/lease_device/);
  });
});
