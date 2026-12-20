import { PERMISSIONS } from "@redroid/shared";
import {
  ALL_TOOLS,
  encodePNG,
  visibleTools,
  type DeviceLease,
  type DevicePort,
  type PlatformPort,
  type ToolCallRecord,
} from "@redroid/mcp-tools";
import { describe, expect, it } from "vitest";

import {
  createMcpScriptCatalog,
  publishedScriptToolName,
} from "./automation/mcp-script-tools.js";
import {
  MemoryAutomationScriptStore,
  ScriptRegistry,
} from "./automation/scripts.js";
import { MemoryAutomationStore, MemoryOccupancy } from "./automation/store.js";
import { handleMcpRequest } from "./mcp-http.js";

const lease: DeviceLease = {
  instanceId: "ins-one",
  displayName: "Pilot One",
  controlSessionId: "cs-one",
  endpoint: "127.0.0.1:7401",
  expiresAt: "2026-09-02T00:00:00Z",
};

const ALL = Object.values(PERMISSIONS) as string[];

/** What the HTTP adapter can actually do after T8: commands plus the content channel. */
const BRIDGE_LIKE: DevicePort = {
  shell: async () => ({ stdout: "ok", exitCode: 0 }),
  clipboardGet: async () => "",
  clipboardSet: async () => undefined,
  captureScreenshot: async () => ({
    png: encodePNG({
      width: 8,
      height: 8,
      pixels: Buffer.alloc(8 * 8 * 4, 80),
    }),
    downloadUrl:
      "http://bridge.internal:7300/bridge/v1/control/11111111-1111-4111-8111-111111111111/content/44444444-4444-4444-8444-444444444444?token=abc",
    width: 8,
    height: 8,
  }),
  pullContent: async () => ({
    id: "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff",
    downloadUrl: "http://bridge.internal:7300/x?token=t",
    size: 12,
  }),
  pushContent: async () => "/sdcard/a.txt",
  installContent: async () => "Success",
};

/** A control-channel-only adapter, so the hide-on-missing-capability rule stays testable. */
const SHELL_ONLY: DevicePort = {
  shell: async () => ({ stdout: "ok", exitCode: 0 }),
  clipboardGet: async () => "",
  clipboardSet: async () => undefined,
};

function deps(
  overrides: Partial<PlatformPort> = {},
  scopes = ALL,
  // null means "no adapter at all"; passing undefined would just take the
  // default, which is exactly the case this needs to distinguish.
  device: DevicePort | null = BRIDGE_LIKE,
) {
  const audited: ToolCallRecord[] = [];
  const platform: PlatformPort = {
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
    ...overrides,
  };
  return {
    audited,
    deps: {
      platform,
      device: device ?? undefined,
      scopes,
      audit: async (record: ToolCallRecord) => {
        audited.push(record);
      },
    },
  };
}

describe("MCP over HTTP", () => {
  it("negotiates the protocol version the client asked for", async () => {
    const { deps: d } = deps();
    const reply = await handleMcpRequest(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18" },
      },
      d,
    );
    expect(reply).toMatchObject({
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

  // A reply to a notification desynchronises the client, and the failure looks
  // like a hung agent rather than a protocol bug.
  it("returns nothing for a notification", async () => {
    const { deps: d } = deps();
    expect(
      await handleMcpRequest(
        { jsonrpc: "2.0", method: "notifications/initialized" },
        d,
      ),
    ).toBeNull();
  });

  // Everything the bridge can carry is offered, including the content-channel
  // tools that used to be missing because bytes would not fit a control frame.
  it("offers what the bridge can do, including screenshot and transfers", async () => {
    const { deps: d } = deps();
    const listed = (await handleMcpRequest(
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      d,
    )) as { result: { tools: { name: string }[] } };
    const names = listed.result.tools.map((tool) => tool.name);

    expect(names).toContain("lease_device");
    expect(names).toContain("tap");
    expect(names).toContain("ui_dump");
    expect(names).toContain("click_element");
    expect(names).toContain("get_clipboard");
    expect(names).toContain("screenshot");
    expect(names).toContain("push_file");
    expect(names).toContain("pull_file");
    expect(names).toContain("install_app");
    expect(names).not.toContain("find_image");
    expect(names).not.toContain("find_ocr");

    const init = (await handleMcpRequest(
      { jsonrpc: "2.0", id: 2, method: "initialize", params: {} },
      d,
    )) as { result: { instructions: string } };
    expect(init.result.instructions).toContain("content id");
    expect(init.result.instructions).toContain("真实像素尺寸");
    expect(init.result.instructions).not.toContain("没有截图");
  });

  it("offers find_image only when a vision port is configured", async () => {
    const { deps: d } = deps();
    const listed = (await handleMcpRequest(
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      {
        ...d,
        vision: {
          match: async () => ({
            matched: true,
            score: 0.9,
            x: 1,
            y: 1,
            width: 8,
            height: 8,
            method: "template",
          }),
        },
      },
    )) as { result: { tools: { name: string }[] } };
    expect(listed.result.tools.map((tool) => tool.name)).toContain(
      "find_image",
    );
    expect(listed.result.tools.map((tool) => tool.name)).not.toContain(
      "find_ocr",
    );
  });

  it("offers find_ocr only when vision.ocr is present", async () => {
    const { deps: d } = deps();
    const listed = (await handleMcpRequest(
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      {
        ...d,
        vision: {
          match: async () => ({
            matched: true,
            score: 0.9,
            x: 1,
            y: 1,
            width: 8,
            height: 8,
            method: "template",
          }),
          ocr: async () => ({ hits: [] }),
        },
      },
    )) as { result: { tools: { name: string }[] } };
    const names = listed.result.tools.map((tool) => tool.name);
    expect(names).toContain("find_ocr");
    expect(names).toContain("click_ocr");
  });

  it("inlines a downsampled screenshot and names the original URL", async () => {
    const { deps: d } = deps();
    const reply = (await handleMcpRequest(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "screenshot", arguments: {} },
      },
      d,
    )) as {
      result: {
        content: Array<{ type: string; text?: string; data?: string }>;
      };
    };
    const text = reply.result.content[0]?.text ?? "";
    expect(text).toContain("8×8");
    expect(text).toContain("token=abc");
    const image = reply.result.content[1];
    expect(image?.type).toBe("image");
    expect(Buffer.from(image?.data ?? "", "base64").byteLength).toBeLessThan(
      1_500_000,
    );
  });

  it("refuses a tool the adapter cannot serve, naming the cause", async () => {
    const { deps: d } = deps({}, ALL, SHELL_ONLY);
    const reply = (await handleMcpRequest(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "screenshot", arguments: {} },
      },
      d,
    )) as { error: { code: number; message: string } };

    expect(reply.error.code).toBe(-32602);
    expect(reply.error.message).toContain("文件传输");
  });

  // Without a bridge configured the endpoint still works, with less.
  it("falls back to the lease tools when there is no adapter", async () => {
    const { deps: d } = deps({}, ALL, null);
    const listed = (await handleMcpRequest(
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      d,
    )) as { result: { tools: { name: string }[] } };
    expect(listed.result.tools.map((tool) => tool.name)).toEqual([
      "list_devices",
      "lease_device",
      "release_device",
      "adb_endpoint",
    ]);
  });

  it("runs a device tool through the adapter and audits it", async () => {
    const { deps: d, audited } = deps();
    const reply = (await handleMcpRequest(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "tap", arguments: { x: 540, y: 1200 } },
      },
      d,
    )) as { result: { content: { text: string }[] } };

    expect(reply.result.content[0]?.text).toContain("540");
    expect(audited[0]).toMatchObject({ tool: "tap", result: "succeeded" });
  });

  it("hides tools the session has no permission for", async () => {
    const { deps: d } = deps({}, [PERMISSIONS.CLOUD_INSTANCE_LIST]);
    const listed = (await handleMcpRequest(
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      d,
    )) as { result: { tools: { name: string }[] } };
    expect(listed.result.tools.map((tool) => tool.name)).toEqual([
      "list_devices",
    ]);
  });

  it("runs a lease tool and audits the call", async () => {
    const { deps: d, audited } = deps();
    const reply = (await handleMcpRequest(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "adb_endpoint", arguments: {} },
      },
      d,
    )) as { result: { content: { text: string }[] } };

    expect(reply.result.content[0]?.text).toBe("127.0.0.1:7401");
    expect(audited).toHaveLength(1);
    expect(audited[0]).toMatchObject({
      tool: "adb_endpoint",
      instanceId: "ins-one",
      result: "succeeded",
    });
  });

  // A failed tool is a result the model should see and react to, not a protocol
  // error that hides the reason - and it still has to reach the audit trail.
  it("reports a failing tool as an error result and audits the failure", async () => {
    const { deps: d, audited } = deps({
      lease: async () => {
        throw new Error("device is already held by someone else");
      },
    });
    const reply = (await handleMcpRequest(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "lease_device", arguments: { instance: "ins-one" } },
      },
      d,
    )) as {
      error?: unknown;
      result: { isError: boolean; content: { text: string }[] };
    };

    expect(reply.error).toBeUndefined();
    expect(reply.result.isError).toBe(true);
    expect(reply.result.content[0]?.text).toContain("already held");
    expect(audited[0]).toMatchObject({
      tool: "lease_device",
      result: "failed",
    });
  });

  it("answers ping and refuses an unknown method", async () => {
    const { deps: d } = deps();
    expect(
      await handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "ping" }, d),
    ).toMatchObject({ id: 1, result: {} });
    expect(
      await handleMcpRequest(
        { jsonrpc: "2.0", id: 2, method: "widgets/frobnicate" },
        d,
      ),
    ).toMatchObject({ id: 2, error: { code: -32601 } });
  });

  it("fills operate-device with the screen size and ADB endpoint", async () => {
    const { deps: d } = deps({}, ALL, {
      shell: async (_endpoint, command) => {
        if (command.includes("wm size"))
          return {
            stdout: "Physical size: 1080x2400\nPhysical density: 420\n",
            exitCode: 0,
          };
        return { stdout: "ok", exitCode: 0 };
      },
      clipboardGet: async () => "",
      clipboardSet: async () => undefined,
    });
    const reply = (await handleMcpRequest(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "prompts/get",
        params: { name: "operate-device" },
      },
      d,
    )) as {
      result: { messages: { content: { text: string } }[] };
    };
    const text = reply.result.messages[0]?.content.text ?? "";
    expect(text).toContain("127.0.0.1:7401");
    expect(text).toMatch(/1080x2400/);
  });
});

describe("T28 vision-worker deploy regression", () => {
  it("still hides find_image when REDROID_VISION_WORKER_URL is unset", async () => {
    const { deps: d } = deps();
    expect("vision" in d).toBe(false);
    const listed = (await handleMcpRequest(
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      d,
    )) as { result: { tools: { name: string }[] } };
    expect(listed.result.tools.map((tool) => tool.name)).not.toContain(
      "find_image",
    );
  });
});

const actorUserId = "00000000-0000-4000-8000-0000000000b1";
const scriptPermissions = [
  PERMISSIONS.AUTOMATION_SCRIPT_CREATE,
  PERMISSIONS.AUTOMATION_SCRIPT_PUBLISH,
  PERMISSIONS.AUTOMATION_JOB_RUN,
];
const delayDefinition = {
  name: "wait-a-bit",
  params: [{ name: "label", type: "string" as const }],
  steps: [{ id: "s1", type: "wait.delay" as const, ms: 1 }],
};
const readOnlyScopes = [
  PERMISSIONS.CLOUD_INSTANCE_LIST,
  PERMISSIONS.CONTROL_SCREEN_VIEW,
  PERMISSIONS.CONTROL_INFO_VIEW,
];

const publishedScriptHarness = async () => {
  const scriptStore = new MemoryAutomationScriptStore();
  const scripts = new ScriptRegistry(scriptStore);
  const jobs = new MemoryAutomationStore(new MemoryOccupancy());
  const created = await scripts.create({
    actorUserId,
    ownerUserId: actorUserId,
    actorPermissions: scriptPermissions,
    definition: delayDefinition,
  });
  const catalog = createMcpScriptCatalog({
    scripts,
    jobs,
    actorUserId,
    ownerUserId: actorUserId,
    audit: {
      actorLabel: "mcp-actor",
      actorType: "api_token",
      trigger: "api_token",
      correlationId: "mcp_script_test",
    },
  });
  const toolName = publishedScriptToolName(created.id);
  const withCatalog = (scopes = ALL) => {
    const { deps: d } = deps({}, scopes);
    return { ...d, scripts: catalog };
  };
  return {
    scriptStore,
    scripts,
    jobs,
    created,
    catalog,
    toolName,
    withCatalog,
  };
};

describe("T29 published scripts as MCP tools", () => {
  it("lists a published script and drops it once no published version remains", async () => {
    const { scriptStore, scripts, created, toolName, withCatalog } =
      await publishedScriptHarness();

    const beforePublish = (await handleMcpRequest(
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      withCatalog(),
    )) as {
      result: {
        tools: { name: string; inputSchema: Record<string, unknown> }[];
      };
    };
    expect(beforePublish.result.tools.map((tool) => tool.name)).not.toContain(
      toolName,
    );
    expect(ALL_TOOLS.map((tool) => tool.name)).not.toContain(toolName);
    expect(
      visibleTools({ scopes: ALL, device: BRIDGE_LIKE }).map(
        (tool) => tool.name,
      ),
    ).not.toContain(toolName);

    await scripts.publish({
      scriptId: created.id,
      version: 1,
      actorUserId,
      actorPermissions: scriptPermissions,
    });
    const listed = (await handleMcpRequest(
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      withCatalog(),
    )) as {
      result: {
        tools: {
          name: string;
          description: string;
          inputSchema: Record<string, unknown>;
        }[];
      };
    };
    const scriptTool = listed.result.tools.find(
      (tool) => tool.name === toolName,
    );
    expect(scriptTool).toMatchObject({
      name: toolName,
      description: "wait-a-bit",
    });
    expect(scriptTool?.inputSchema).toMatchObject({
      type: "object",
      properties: { label: { type: "string" } },
      required: ["label"],
    });
    expect(ALL_TOOLS.map((tool) => tool.name)).not.toContain(toolName);

    for (const version of scriptStore.versions.get(created.id) ?? [])
      version.publishedAt = null;
    const afterRevoke = (await handleMcpRequest(
      { jsonrpc: "2.0", id: 3, method: "tools/list" },
      withCatalog(),
    )) as { result: { tools: { name: string }[] } };
    expect(afterRevoke.result.tools.map((tool) => tool.name)).not.toContain(
      toolName,
    );
  });

  it("hides published script tools from a read-only token", async () => {
    const { scripts, created, toolName, withCatalog } =
      await publishedScriptHarness();
    await scripts.publish({
      scriptId: created.id,
      version: 1,
      actorUserId,
      actorPermissions: scriptPermissions,
    });
    const listed = (await handleMcpRequest(
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      withCatalog(readOnlyScopes),
    )) as { result: { tools: { name: string }[] } };
    expect(listed.result.tools.map((tool) => tool.name)).not.toContain(
      toolName,
    );
    expect(
      visibleTools({ scopes: readOnlyScopes, device: BRIDGE_LIKE }).map(
        (tool) => tool.name,
      ),
    ).not.toContain(toolName);
  });

  it("calling the script tool enqueues a script.run job and returns the job id", async () => {
    const { scripts, jobs, created, toolName, withCatalog } =
      await publishedScriptHarness();
    await scripts.publish({
      scriptId: created.id,
      version: 1,
      actorUserId,
      actorPermissions: scriptPermissions,
    });
    const { deps: d, audited } = deps();
    const reply = (await handleMcpRequest(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: toolName,
          arguments: { label: "from-mcp" },
        },
      },
      { ...d, scripts: withCatalog().scripts },
    )) as { result: { content: { text: string }[] } };
    const records = await jobs.listJobs();
    expect(records).toHaveLength(1);
    expect(records[0]?.actionJson.action).toMatchObject({
      type: "script.run",
      scriptId: created.id,
      version: 1,
    });
    expect(reply.result.content[0]?.text).toContain(records[0]?.id);
    expect(audited[0]).toMatchObject({
      tool: toolName,
      instanceId: "ins-one",
      result: "succeeded",
    });
  });
});
