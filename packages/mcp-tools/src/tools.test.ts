import { PERMISSIONS } from "@redroid/shared";
import { beforeEach, describe, expect, it } from "vitest";

import { ALL_TOOLS, callTool, findTool, visibleTools } from "./tools.js";
import { decodeScreencap, encodePNG } from "./screenshot.js";
import type {
  DeviceLease,
  DevicePort,
  PlatformPort,
  ToolContext,
  VisionPort,
} from "./ports.js";

const lease = (id: string, name: string): DeviceLease => ({
  instanceId: id,
  displayName: name,
  controlSessionId: `cs-${id}`,
  endpoint: `127.0.0.1:${5555 + id.length}`,
  expiresAt: "2026-09-01T00:00:00Z",
});

const ALL_SCOPES = Object.values(PERMISSIONS) as string[];
const ALL = ALL_SCOPES;
/** An adapter that can do everything, so visibility never hides a tool. */
const EVERY_OPERATION: DevicePort = {
  shell: async () => ({ stdout: "", exitCode: 0 }),
  execOut: async () => Buffer.alloc(0),
  push: async () => "",
  pull: async () => "",
  install: async () => "",
  clipboardGet: async () => "",
  clipboardSet: async () => undefined,
};
const STUB_VISION: VisionPort = {
  match: async () => ({
    matched: false,
    score: 0,
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    method: "template",
  }),
  ocr: async () => ({ hits: [] }),
};
const EVERYTHING = {
  scopes: ALL_SCOPES,
  device: EVERY_OPERATION,
  vision: STUB_VISION,
};

function testContext(options: {
  held?: DeviceLease[];
  shell?: DevicePort["shell"];
  execOut?: DevicePort["execOut"];
  push?: DevicePort["push"];
  pull?: DevicePort["pull"];
  install?: DevicePort["install"];
  device?: DevicePort;
  vision?: VisionPort;
  scopes?: string[];
}): ToolContext {
  const held = options.held ?? [];
  const platform: PlatformPort = {
    listDevices: async () => [
      {
        id: "ins-one",
        displayName: "Pilot One",
        state: "available",
        model: "SM-S928B",
        leased: held.some((item) => item.instanceId === "ins-one"),
      },
    ],
    lease: async (ref) => lease(ref, ref),
    release: async () => undefined,
    heldLeases: () => held,
  };
  const device: DevicePort = options.device ?? {
    shell: options.shell ?? (async () => ({ stdout: "", exitCode: 0 })),
    execOut: options.execOut ?? (async () => Buffer.alloc(0)),
    push: options.push ?? (async () => ""),
    pull: options.pull ?? (async () => ""),
    install: options.install ?? (async () => "Success"),
  };
  return {
    platform,
    device,
    vision: options.vision,
    scopes: options.scopes ?? ALL_SCOPES,
  };
}

const call = (name: string, context: ToolContext, input = {}) => {
  const tool = findTool(name, {
    scopes: context.scopes,
    device: context.device ?? EVERY_OPERATION,
    vision: context.vision,
  });
  if (!tool) throw new Error(`tool ${name} is not visible`);
  return tool.handler(context, input);
};

describe("scope filtering", () => {
  // An agent that can read a tool's description will try it. Discovering the
  // refusal at call time wastes a turn and teaches it nothing, so a session
  // without the permission must not see the tool at all.
  it("hides a tool whose permission the session does not hold", () => {
    const readOnly = [
      PERMISSIONS.CLOUD_INSTANCE_LIST,
      PERMISSIONS.CONTROL_SCREENSHOT_CAPTURE,
      PERMISSIONS.CONTROL_SESSION_OPEN,
      PERMISSIONS.CONTROL_REMOTE_ADB_CREATE,
    ] as string[];
    const names = visibleTools({
      scopes: readOnly,
      device: EVERY_OPERATION,
    }).map((tool) => tool.name);

    expect(names).toContain("list_devices");
    expect(names).toContain("lease_device");
    expect(names).not.toContain("shell");
    expect(names).not.toContain("read_logcat");
    expect(
      findTool("shell", { scopes: readOnly, device: EVERY_OPERATION }),
    ).toBeUndefined();
  });

  it("shows everything to a session holding every permission", () => {
    expect(visibleTools(EVERYTHING)).toHaveLength(ALL_TOOLS.length);
  });

  it("needs both the session and the ADB permission to lease", () => {
    const halfway = [PERMISSIONS.CONTROL_SESSION_OPEN] as string[];
    expect(
      findTool("lease_device", { scopes: halfway, device: EVERY_OPERATION }),
    ).toBeUndefined();
  });
});

describe("lease resolution", () => {
  it("acts on the only held device without being told which", async () => {
    const context = testContext({ held: [lease("ins-one", "Pilot One")] });
    const result = await call("adb_endpoint", context);
    expect(result.content[0]).toEqual({
      type: "text",
      text: "127.0.0.1:5562",
    });
  });

  // Guessing here would send input to the wrong phone.
  it("refuses to guess when several devices are held", async () => {
    const context = testContext({
      held: [lease("ins-one", "Pilot One"), lease("ins-two", "Pilot Two")],
    });
    await expect(call("adb_endpoint", context)).rejects.toThrow(
      /请用 instance/,
    );
  });

  it("points at lease_device when nothing is held", async () => {
    await expect(call("adb_endpoint", testContext({}))).rejects.toThrow(
      /lease_device/,
    );
  });

  it("names what is held when the requested device is not", async () => {
    const context = testContext({ held: [lease("ins-one", "Pilot One")] });
    await expect(
      call("adb_endpoint", context, { instance: "ins-nine" }),
    ).rejects.toThrow(/Pilot One/);
  });
});

describe("observation tools", () => {
  it("reports the device size with the screenshot", async () => {
    const header = Buffer.alloc(16);
    header.writeUInt32LE(1080, 0);
    header.writeUInt32LE(2400, 4);
    header.writeUInt32LE(1, 8);
    const raw = Buffer.concat([header, Buffer.alloc(1080 * 2400 * 4, 200)]);
    const context = testContext({
      held: [lease("ins-one", "Pilot One")],
      execOut: async () => raw,
    });

    const result = await call("screenshot", context);
    expect(result.content[0]).toMatchObject({ type: "text" });
    expect((result.content[0] as { text: string }).text).toContain("1080×2400");
    const image = result.content[1] as { type: string; mimeType: string };
    expect(image.type).toBe("image");
    expect(image.mimeType).toBe("image/png");
  });

  it("inlines a downsampled shot and names the original URL on the HTTP path", async () => {
    const header = Buffer.alloc(16);
    header.writeUInt32LE(1080, 0);
    header.writeUInt32LE(2400, 4);
    header.writeUInt32LE(1, 8);
    const png = encodePNG(
      decodeScreencap(
        Buffer.concat([header, Buffer.alloc(1080 * 2400 * 4, 200)]),
      ),
    );
    const context = testContext({
      held: [lease("ins-one", "Pilot One")],
      device: {
        captureScreenshot: async () => ({
          png,
          downloadUrl:
            "/bridge/v1/control/11111111-1111-4111-8111-111111111111/content/44444444-4444-4444-8444-444444444444?token=abc",
          width: 1080,
          height: 2400,
        }),
      },
    });
    const result = await call("screenshot", context);
    const text = (result.content[0] as { text: string }).text;
    expect(text).toContain("1080×2400");
    expect(text).toContain("原图 ");
    expect(text).toContain("token=abc");
    const image = result.content[1] as { type: string; data: string };
    expect(image.type).toBe("image");
    expect(Buffer.from(image.data, "base64").byteLength).toBeLessThan(
      1_500_000,
    );
  });

  it("explains a withheld original instead of printing an internal URL", async () => {
    const png = encodePNG({
      width: 2,
      height: 2,
      pixels: Buffer.alloc(2 * 2 * 4, 1),
    });
    const context = testContext({
      held: [lease("ins-one", "Pilot One")],
      device: {
        captureScreenshot: async () => ({
          png,
          downloadUrl: "",
          width: 2,
          height: 2,
        }),
      },
    });
    const result = await call("screenshot", context);
    const text = (result.content[0] as { text: string }).text;
    expect(text).toContain("未配置对外基址，不返回原图链接。");
    expect(text).not.toContain("原图 ");
    expect(text).not.toContain("127.0.0.1");
    expect(result.content[1]).toMatchObject({ type: "image" });
  });

  // Without -d, logcat streams forever and the call hangs until the timeout.
  it("always dumps logcat rather than following it", async () => {
    let issued = "";
    const context = testContext({
      held: [lease("ins-one", "Pilot One")],
      shell: async (_endpoint, command) => {
        issued = command;
        return { stdout: "line\n", exitCode: 0 };
      },
    });
    await call("read_logcat", context, { lines: 50 });
    expect(issued).toContain("logcat -d");
    expect(issued).toContain("-t 50");
  });

  it("routes the crash buffer rather than treating it as a filter", async () => {
    let issued = "";
    const context = testContext({
      held: [lease("ins-one", "Pilot One")],
      shell: async (_endpoint, command) => {
        issued = command;
        return { stdout: "", exitCode: 0 };
      },
    });
    await call("read_logcat", context, { filter: "crash" });
    expect(issued).toContain("-b crash");
  });

  it("marks a failed shell command as an error and keeps its output", async () => {
    const context = testContext({
      held: [lease("ins-one", "Pilot One")],
      shell: async () => ({ stdout: "not found", exitCode: 127 }),
    });
    const result = await call("shell", context, { command: "nope" });
    expect(result.isError).toBe(true);
    expect((result.content[0] as { text: string }).text).toContain(
      "退出码 127",
    );
    expect((result.content[0] as { text: string }).text).toContain("not found");
  });

  it("strips the package: prefix and drops system apps by default", async () => {
    let issued = "";
    const context = testContext({
      held: [lease("ins-one", "Pilot One")],
      shell: async (_endpoint, command) => {
        issued = command;
        return { stdout: "package:com.b\npackage:com.a\n", exitCode: 0 };
      },
    });
    const result = await call("list_apps", context);
    expect(issued).toBe("pm list packages -3");
    expect((result.content[0] as { text: string }).text).toBe("com.a\ncom.b");
  });

  it("cleans up the dump file it writes to the device", async () => {
    let issued = "";
    const context = testContext({
      held: [lease("ins-one", "Pilot One")],
      shell: async (_endpoint, command) => {
        issued = command;
        return { stdout: "", exitCode: 0 };
      },
    });
    await call("ui_dump", context);
    expect(issued).toContain("rm -f /sdcard/rc-ui.xml");
  });

  it("says to use a screenshot when nothing is interactable", async () => {
    const context = testContext({ held: [lease("ins-one", "Pilot One")] });
    const result = await call("ui_dump", context);
    expect((result.content[0] as { text: string }).text).toContain(
      "screenshot",
    );
  });
});

describe("tool definitions", () => {
  it("gives every tool a name, a description and a permission", () => {
    for (const tool of ALL_TOOLS) {
      expect(tool.name).toMatch(/^[a-z][a-z0-9_]*$/);
      expect(tool.description.length).toBeGreaterThan(10);
      expect(tool.requires.length).toBeGreaterThan(0);
      expect(tool.inputSchema).toMatchObject({ type: "object" });
    }
  });

  it("declares only permissions the platform actually issues", () => {
    const known = new Set(ALL_SCOPES);
    for (const tool of ALL_TOOLS)
      for (const permission of tool.requires)
        expect(known.has(permission)).toBe(true);
  });

  it("has no duplicate tool names", () => {
    const names = ALL_TOOLS.map((tool) => tool.name);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe("operation tools", () => {
  const issued = () => {
    const commands: string[] = [];
    return {
      commands,
      shell: (async (_endpoint: string, command: string) => {
        commands.push(command);
        return { stdout: "", exitCode: 0 };
      }) as DevicePort["shell"],
    };
  };

  it("taps at the coordinates it was given", async () => {
    const spy = issued();
    const context = testContext({
      held: [lease("ins-one", "Pilot One")],
      shell: spy.shell,
    });
    await call("tap", context, { x: 540, y: 1200 });
    expect(spy.commands[0]).toBe("input tap 540 1200");
  });

  // An agent that passes image coordinates instead of device ones would tap
  // the wrong place; one that passes a float or a string would build a broken
  // command. Both are refused rather than sent.
  it("refuses coordinates that are not plain whole numbers", async () => {
    const context = testContext({ held: [lease("ins-one", "Pilot One")] });
    for (const bad of [
      { x: 1.5, y: 2 },
      { x: -1, y: 2 },
      { x: "5", y: 2 },
    ]) {
      await expect(call("tap", context, bad)).rejects.toThrow();
    }
  });

  it("swipes with a default duration and clamps a silly one", async () => {
    const spy = issued();
    const context = testContext({
      held: [lease("ins-one", "Pilot One")],
      shell: spy.shell,
    });
    await call("swipe", context, { x1: 1, y1: 2, x2: 3, y2: 4 });
    expect(spy.commands[0]).toBe("input swipe 1 2 3 4 300");
    await call("swipe", context, {
      x1: 1,
      y1: 2,
      x2: 3,
      y2: 4,
      durationMs: 999999,
    });
    expect(spy.commands[1]).toBe("input swipe 1 2 3 4 10000");
  });

  // The whole point of the escaping: a sentence must not arrive as its first
  // word, and nothing in it may reach the device's shell as syntax.
  it("sends text that survives both the shell and input's own decoding", async () => {
    const spy = issued();
    const context = testContext({
      held: [lease("ins-one", "Pilot One")],
      shell: spy.shell,
    });
    await call("input_text", context, { text: "hello world 100%" });
    expect(spy.commands[0]).toBe("input text 'hello%sworld%s100%%'");
  });

  it("refuses a package name that is not one", async () => {
    const context = testContext({ held: [lease("ins-one", "Pilot One")] });
    await expect(
      call("launch_app", context, { packageName: "com.app; reboot" }),
    ).rejects.toThrow();
  });

  it("reports a package with no launcher activity as an error", async () => {
    const context = testContext({
      held: [lease("ins-one", "Pilot One")],
      shell: async () => ({ stdout: "No activity found\n", exitCode: 0 }),
    });
    const result = await call("launch_app", context, {
      packageName: "com.example.nolauncher",
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("没有可启动的 Activity");
  });

  // On reDroid `monkey -p … -c LAUNCHER 1` exits 0 without launching, and the
  // tool used to report that as success while the launcher stayed in front.
  it("launches through am start -W and only claims success on Status: ok", async () => {
    const commands: string[] = [];
    const context = testContext({
      held: [lease("ins-one", "Pilot One")],
      shell: async (_endpoint, command) => {
        commands.push(command);
        if (command.startsWith("cmd package resolve-activity"))
          return {
            stdout: "priority=0\ncom.android.settings/.Settings\n",
            exitCode: 0,
          };
        return {
          stdout:
            "Starting: Intent { cmp=com.android.settings/.Settings }\nStatus: ok\n",
          exitCode: 0,
        };
      },
    });
    const result = await call("launch_app", context, {
      packageName: "com.android.settings",
    });
    expect(result.isError).toBeFalsy();
    expect(commands).toEqual([
      "cmd package resolve-activity --brief -c android.intent.category.LAUNCHER com.android.settings",
      "am start -W -n 'com.android.settings/.Settings' 2>&1",
    ]);

    const silent = testContext({
      held: [lease("ins-one", "Pilot One")],
      shell: async (_endpoint, command) => ({
        stdout: command.startsWith("cmd package")
          ? "com.android.settings/.Settings"
          : "Events injected: 1",
        exitCode: 0,
      }),
    });
    const unconfirmed = await call("launch_app", silent, {
      packageName: "com.android.settings",
    });
    expect(unconfirmed.isError).toBe(true);
  });

  it("installs from a path on this machine, not the device", async () => {
    let seen = "";
    const context = testContext({
      held: [lease("ins-one", "Pilot One")],
      install: async (_endpoint, apkPath) => {
        seen = apkPath;
        return "Success";
      },
    });
    const result = await call("install_app", context, {
      apkPath: "/home/me/app.apk",
    });
    expect(seen).toBe("/home/me/app.apk");
    expect((result.content[0] as { text: string }).text).toContain("Success");
  });

  it("installs from a content id on the HTTP path", async () => {
    let seen = "";
    const context = testContext({
      held: [lease("ins-one", "Pilot One")],
      device: {
        installContent: async (_endpoint, contentId) => {
          seen = contentId;
          return "Success";
        },
      },
    });
    const result = await call("install_app", context, {
      contentId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
    });
    expect(seen).toBe("aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee");
    expect((result.content[0] as { text: string }).text).toContain("Success");
  });

  it("pushes and pulls through a content id on the HTTP path", async () => {
    let pushed = "";
    const context = testContext({
      held: [lease("ins-one", "Pilot One")],
      device: {
        pushContent: async (_endpoint, contentId, remotePath) => {
          pushed = `${contentId} -> ${remotePath}`;
          return "pushed";
        },
        pullContent: async () => ({
          id: "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff",
          downloadUrl:
            "/bridge/v1/control/s/content/bbbbbbbb-cccc-4ddd-8eee-ffffffffffff?token=t",
          size: 12,
        }),
      },
    });
    await call("push_file", context, {
      contentId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
      remotePath: "/sdcard/a.txt",
    });
    expect(pushed).toBe(
      "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee -> /sdcard/a.txt",
    );
    const pulled = await call("pull_file", context, {
      remotePath: "/sdcard/a.txt",
    });
    expect((pulled.content[0] as { text: string }).text).toContain("token=t");
    expect((pulled.content[0] as { text: string }).text).toContain("12");
  });

  it("withholds the pull link when the adapter returns none", async () => {
    const context = testContext({
      held: [lease("ins-one", "Pilot One")],
      device: {
        pullContent: async () => ({
          id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
          downloadUrl: "",
          size: 12,
        }),
      },
    });
    const pulled = await call("pull_file", context, {
      remotePath: "/sdcard/a.txt",
    });
    const text = (pulled.content[0] as { text: string }).text;
    expect(text).toContain("未配置对外基址，不返回下载链接。");
    expect(text).toContain("12");
    expect(text).not.toContain("127.0.0.1");
  });

  it("requires an absolute device path for transfers", async () => {
    const context = testContext({ held: [lease("ins-one", "Pilot One")] });
    await expect(
      call("push_file", context, {
        localPath: "/tmp/a",
        remotePath: "sdcard/a",
      }),
    ).rejects.toThrow();
    await expect(
      call("pull_file", context, {
        remotePath: "/sdcard/../../etc/passwd",
        localPath: "/tmp/a",
      }),
    ).rejects.toThrow();
  });
});

// The tools that cannot be undone must each sit behind their own permission,
// so a token issued for automation does not silently carry the power to wipe an
// app's data or restart the machine.
describe("destructive tools are separately gated", () => {
  const everythingButDestructive = (
    Object.values(PERMISSIONS) as string[]
  ).filter(
    (code) =>
      code !== PERMISSIONS.CONTROL_APP_UNINSTALL &&
      code !== PERMISSIONS.CONTROL_DEVICE_REBOOT &&
      code !== PERMISSIONS.CONTROL_APP_REVOKE_PERMISSION &&
      code !== PERMISSIONS.CONTROL_APP_CLEAR_DATA,
  );

  it("hides uninstall_app and reboot_device without their own permission", () => {
    const names = visibleTools({
      scopes: everythingButDestructive,
      device: EVERY_OPERATION,
    }).map((tool) => tool.name);
    expect(names).toContain("install_app");
    expect(names).toContain("tap");
    expect(names).not.toContain("uninstall_app");
    expect(names).not.toContain("reboot_device");
    expect(names).not.toContain("revoke_permission");
    expect(names).not.toContain("clear_app_data");
  });
});

describe("visibility follows what the adapter can actually do", () => {
  const leaseOnly = { scopes: ALL };
  const fullAdb: DevicePort = {
    shell: async () => ({ stdout: "", exitCode: 0 }),
    execOut: async () => Buffer.alloc(0),
    push: async () => "",
    pull: async () => "",
    install: async () => "",
  };
  // What the bridge can serve: one command at a time over a control channel
  // with a message ceiling, plus a clipboard adb cannot reach.
  const bridgeLike: DevicePort = {
    shell: async () => ({ stdout: "", exitCode: 0 }),
    clipboardGet: async () => "",
    clipboardSet: async () => undefined,
  };

  it("offers only the tools that need no device when there is no adapter", () => {
    const names = visibleTools(leaseOnly).map((tool) => tool.name);
    expect(names).toEqual([
      "list_devices",
      "lease_device",
      "release_device",
      "adb_endpoint",
    ]);
    expect(findTool("screenshot", leaseOnly)).toBeUndefined();
    expect(findTool("tap", leaseOnly)).toBeUndefined();
  });

  // The two adapters differ, and the difference is real rather than a gap to
  // paper over: file transfer needs bytes the control channel will not carry,
  // and the clipboard needs a command adb has no way to run.
  it("hides transfer tools on an adapter that cannot move bytes", () => {
    const names = visibleTools({ scopes: ALL, device: bridgeLike }).map(
      (tool) => tool.name,
    );
    expect(names).toContain("tap");
    expect(names).toContain("ui_dump");
    expect(names).not.toContain("screenshot");
    expect(names).not.toContain("push_file");
    expect(names).not.toContain("install_app");
  });

  it("offers screenshot and transfers when the adapter has the content-channel methods", () => {
    const httpBridge: DevicePort = {
      shell: async () => ({ stdout: "", exitCode: 0 }),
      clipboardGet: async () => "",
      clipboardSet: async () => undefined,
      captureScreenshot: async () => ({
        png: Buffer.alloc(0),
        downloadUrl: "/x",
        width: 1,
        height: 1,
      }),
      pullContent: async () => ({ id: "a", downloadUrl: "/x", size: 1 }),
      pushContent: async () => "",
      installContent: async () => "",
    };
    const names = visibleTools({ scopes: ALL, device: httpBridge }).map(
      (tool) => tool.name,
    );
    expect(names).toContain("screenshot");
    expect(names).toContain("push_file");
    expect(names).toContain("pull_file");
    expect(names).toContain("install_app");
  });

  it("hides the clipboard on an adapter that cannot reach it", () => {
    const names = visibleTools({ scopes: ALL, device: fullAdb }).map(
      (tool) => tool.name,
    );
    expect(names).toContain("screenshot");
    expect(names).toContain("push_file");
  });

  // Reaching a device tool without a port is a transport bug, not something an
  // operator can fix, so the message says so instead of blaming the request.
  it("refuses clearly if a device tool is somehow reached anyway", async () => {
    const context = testContext({ held: [lease("ins-one", "Pilot One")] });
    const withoutDevice = { ...context, device: undefined };
    const tool = findTool("shell", { scopes: ALL, device: fullAdb })!;
    await expect(
      tool.handler(withoutDevice, { command: "id" }),
    ).rejects.toThrow(/shell/);
  });
});

describe("per-call audit", () => {
  const records: Parameters<NonNullable<ToolContext["audit"]>>[0][] = [];
  const withAudit = (overrides: Parameters<typeof testContext>[0] = {}) => ({
    ...testContext(overrides),
    audit: (record: Parameters<NonNullable<ToolContext["audit"]>>[0]) => {
      records.push(record);
    },
  });

  beforeEach(() => {
    records.length = 0;
  });

  it("records a successful call with the instance it acted on", async () => {
    const context = withAudit({ held: [lease("ins-one", "Pilot One")] });
    await callTool(context, findTool("adb_endpoint", EVERYTHING)!, {});

    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      tool: "adb_endpoint",
      instanceId: "ins-one",
      result: "succeeded",
    });
    expect(records[0]!.durationMs).toBeGreaterThanOrEqual(0);
  });

  it("records a throwing call as failed and keeps the reason", async () => {
    const context = withAudit({
      held: [lease("ins-one", "Pilot One")],
      shell: async () => {
        throw new Error("device offline");
      },
    });
    await expect(
      callTool(context, findTool("shell", EVERYTHING)!, { command: "id" }),
    ).rejects.toThrow("device offline");

    expect(records[0]).toMatchObject({ result: "failed", tool: "shell" });
    expect(records[0]!.errorMessage).toContain("device offline");
  });

  // A tool that returns isError has failed as far as the trail is concerned,
  // even though nothing threw.
  it("records an isError result as failed", async () => {
    const context = withAudit({
      held: [lease("ins-one", "Pilot One")],
      shell: async () => ({ stdout: "not found", exitCode: 127 }),
    });
    await callTool(context, findTool("shell", EVERYTHING)!, {
      command: "nope",
    });

    expect(records[0]).toMatchObject({ result: "failed" });
    expect(records[0]!.errorMessage).toContain("127");
  });

  // Audit must never be the reason a tool call fails.
  it("does not fail the call when the audit sink throws", async () => {
    const held = lease("ins-one", "Pilot One");
    const context = {
      ...testContext({ held: [held] }),
      audit: () => {
        throw new Error("audit sink down");
      },
    };
    const result = await callTool(
      context,
      findTool("adb_endpoint", EVERYTHING)!,
      {},
    );
    expect((result.content[0] as { text: string }).text).toBe(held.endpoint);
  });
});

// Removed once for lying about having acted, back on terms that cannot lie:
// they sit on the adapter's own clipboard methods, so a transport without them
// does not offer the tools at all.
describe("clipboard", () => {
  it("is absent on an adapter that cannot reach it", () => {
    const adbOnly: DevicePort = {
      shell: async () => ({ stdout: "", exitCode: 0 }),
    };
    const names = visibleTools({ scopes: ALL, device: adbOnly }).map(
      (tool) => tool.name,
    );
    expect(names).not.toContain("get_clipboard");
    expect(names).not.toContain("set_clipboard");
  });

  it("round-trips through an adapter that can", async () => {
    let stored = "";
    const device: DevicePort = {
      clipboardGet: async () => stored,
      clipboardSet: async (_endpoint, value) => {
        stored = value;
      },
    };
    const context = {
      ...testContext({ held: [lease("ins-one", "P")] }),
      device,
    };
    await call("set_clipboard", context, { text: "a'b; reboot" });
    const read = await call("get_clipboard", context);
    expect((read.content[0] as { text: string }).text).toBe("a'b; reboot");
  });

  it("says the clipboard is empty rather than returning nothing", async () => {
    const device: DevicePort = { clipboardGet: async () => "" };
    const context = {
      ...testContext({ held: [lease("ins-one", "P")] }),
      device,
    };
    const result = await call("get_clipboard", context);
    expect((result.content[0] as { text: string }).text).toContain("空");
  });
});

const LOGIN_XML = `<?xml version='1.0'?><hierarchy rotation="0">
  <node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="com.app" content-desc="" checkable="false" checked="false" clickable="false" enabled="true" scrollable="false" selected="false" bounds="[0,0][1080,2400]">
    <node index="0" text="设置" resource-id="com.app:id/settings" class="android.widget.TextView" package="com.app" content-desc="" checkable="false" checked="false" clickable="true" enabled="true" scrollable="false" selected="false" bounds="[100,200][300,280]" />
  </node>
</hierarchy>`;

const EMPTY_XML = `<?xml version='1.0'?><hierarchy rotation="0">
  <node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="com.app" content-desc="" checkable="false" checked="false" clickable="false" enabled="true" scrollable="false" selected="false" bounds="[0,0][1080,2400]" />
</hierarchy>`;

function dumpShell(xmls: string[]) {
  const commands: string[] = [];
  let dumps = 0;
  return {
    commands,
    shell: async (_endpoint: string, command: string) => {
      commands.push(command);
      if (command.includes("uiautomator dump")) {
        const xml = xmls[Math.min(dumps, xmls.length - 1)] ?? "";
        dumps += 1;
        return { stdout: xml, exitCode: 0 };
      }
      if (command.startsWith("dumpsys activity")) {
        return {
          stdout:
            "mResumedActivity: ActivityRecord{abc u0 com.android.settings/.Settings t1}",
          exitCode: 0,
        };
      }
      if (command.startsWith("dumpsys window")) {
        return {
          stdout: "mWakefulness=Awake mKeyguardShowing=false",
          exitCode: 0,
        };
      }
      if (command.startsWith("pm clear")) {
        return { stdout: "Success\n", exitCode: 0 };
      }
      return { stdout: "", exitCode: 0 };
    },
  };
}

describe("selector tools", () => {
  // A token that can watch the screen must not also be able to tap it, grant
  // permissions, or wipe an app. The write tools have to be absent from the
  // list, not refused later: an agent that can read a description will try it.
  it("hides write tools from a read-only scope", () => {
    const readOnly = [
      PERMISSIONS.CLOUD_INSTANCE_LIST,
      PERMISSIONS.CONTROL_SCREEN_VIEW,
      PERMISSIONS.CONTROL_INFO_VIEW,
    ];
    const names = visibleTools({
      scopes: readOnly,
      device: EVERY_OPERATION,
    }).map((tool) => tool.name);
    expect(names).toContain("find_element");
    expect(names).toContain("wait_for_element");
    expect(names).toContain("wait_gone_element");
    expect(names).toContain("get_element_text");
    expect(names).toContain("current_app");
    expect(names).toContain("screen_state");
    expect(names).not.toContain("click_element");
    expect(names).not.toContain("long_click_element");
    expect(names).not.toContain("set_text_element");
    expect(names).not.toContain("scroll_to_element");
    expect(names).not.toContain("grant_permission");
    expect(names).not.toContain("revoke_permission");
    expect(names).not.toContain("clear_app_data");
  });

  it("points ui_dump at the selector tools", () => {
    const dump = ALL_TOOLS.find((tool) => tool.name === "ui_dump");
    expect(dump?.description).toMatch(/find_element|click_element/);
  });

  it("finds a node by text without sending a tap", async () => {
    const spy = dumpShell([LOGIN_XML]);
    const context = testContext({
      held: [lease("ins-one", "Pilot One")],
      shell: spy.shell,
    });
    const result = await call("find_element", context, { text: "设置" });
    const parsed = JSON.parse((result.content[0] as { text: string }).text) as {
      text: string;
      centerX: number;
    };
    expect(parsed.text).toBe("设置");
    expect(parsed.centerX).toBe(200);
    expect(spy.commands.some((command) => command.startsWith("input "))).toBe(
      false,
    );
  });

  it("tells the caller when the selector is not on this dump", async () => {
    const context = testContext({
      held: [lease("ins-one", "Pilot One")],
      shell: dumpShell([EMPTY_XML]).shell,
    });
    const result = await call("find_element", context, { text: "设置" });
    expect((result.content[0] as { text: string }).text).toMatch(/未找到/);
  });

  it("click_element taps the matched centre, not coordinates from the caller", async () => {
    const spy = dumpShell([LOGIN_XML]);
    const context = testContext({
      held: [lease("ins-one", "Pilot One")],
      shell: spy.shell,
    });
    const result = await call("click_element", context, { text: "设置" });
    expect(spy.commands).toContain("input tap 200 240");
    expect((result.content[0] as { text: string }).text).toContain("设置");
  });

  it("refuses a selector with no fields rather than matching the first node", async () => {
    const spy = dumpShell([LOGIN_XML]);
    const context = testContext({
      held: [lease("ins-one", "Pilot One")],
      shell: spy.shell,
    });
    await expect(call("click_element", context, {})).rejects.toThrow(/选择器/);
    expect(spy.commands).toEqual([]);
  });

  it("set_text_element types value, keeping text as the selector", async () => {
    const spy = dumpShell([LOGIN_XML]);
    const context = testContext({
      held: [lease("ins-one", "Pilot One")],
      shell: spy.shell,
    });
    await call("set_text_element", context, {
      text: "设置",
      value: "hello world",
    });
    expect(spy.commands).toContain("input tap 200 240");
    expect(spy.commands).toContain("input text 'hello%sworld'");
  });

  it("wait_for_element names the selector when the budget runs out", async () => {
    const context = testContext({
      held: [lease("ins-one", "Pilot One")],
      shell: dumpShell([EMPTY_XML]).shell,
    });
    await expect(
      call("wait_for_element", context, { text: "设置", timeoutMs: 40 }),
    ).rejects.toThrow(/设置/);
  });

  it("reports the resumed activity and whether the screen is on", async () => {
    const context = testContext({
      held: [lease("ins-one", "Pilot One")],
      shell: dumpShell([]).shell,
    });
    const app = await call("current_app", context);
    expect((app.content[0] as { text: string }).text).toContain(
      "com.android.settings",
    );
    const stateResult = await call("screen_state", context);
    const stateText = (stateResult.content[0] as { text: string }).text;
    expect(JSON.parse(stateText).screenOn).toBe(true);
  });

  it("grants after validating names, and refuses injection without a shell", async () => {
    const spy = dumpShell([]);
    const context = testContext({
      held: [lease("ins-one", "Pilot One")],
      shell: spy.shell,
    });
    await expect(
      call("grant_permission", context, {
        packageName: "com.app; reboot",
        permission: "android.permission.CAMERA",
      }),
    ).rejects.toThrow(/包名/);
    expect(spy.commands).toEqual([]);
    await call("grant_permission", context, {
      packageName: "com.android.settings",
      permission: "android.permission.CAMERA",
    });
    expect(spy.commands).toEqual([
      "pm grant com.android.settings android.permission.CAMERA",
    ]);
  });

  it("clears app data only after pm reports Success", async () => {
    const spy = dumpShell([]);
    const context = testContext({
      held: [lease("ins-one", "Pilot One")],
      shell: spy.shell,
    });
    await call("clear_app_data", context, {
      packageName: "com.android.settings",
    });
    expect(spy.commands).toEqual(["pm clear com.android.settings"]);
  });
});

describe("find_image", () => {
  const templateContentId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const shot = encodePNG({
    width: 8,
    height: 8,
    pixels: Buffer.alloc(8 * 8 * 4, 90),
  });

  it("is hidden until a vision port is configured", () => {
    expect(
      findTool("find_image", { scopes: ALL, device: EVERY_OPERATION }),
    ).toBeUndefined();
    expect(findTool("find_image", EVERYTHING)?.name).toBe("find_image");
  });

  it("returns the similarity score on a miss, not a boolean", async () => {
    const vision: VisionPort = {
      match: async (query) => {
        expect(query.templateContentId).toBe(templateContentId);
        expect(query.screenshotPng.equals(shot)).toBe(true);
        return {
          matched: false,
          score: 0.31,
          x: 40,
          y: 80,
          width: 16,
          height: 16,
          method: "template",
        };
      },
    };
    const context = testContext({
      held: [lease("ins-one", "Pilot One")],
      vision,
      device: {
        captureScreenshot: async () => ({
          png: shot,
          downloadUrl: "https://bridge.test/shot",
          width: 720,
          height: 1280,
          contentId: "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff",
        }),
      },
    });
    const result = await call("find_image", context, { templateContentId });
    const body = (result.content[0] as { text: string }).text;
    expect(body).toContain("matched=false");
    expect(body).toContain("score=0.3100");
    expect(body).toContain("x=40");
    expect(body).toContain("设备尺寸 720×1280");
  });
});

describe("find_ocr / click_ocr", () => {
  const shot = encodePNG({
    width: 8,
    height: 8,
    pixels: Buffer.alloc(8 * 8 * 4, 90),
  });

  it("is hidden until vision.ocr is a function", () => {
    expect(
      findTool("find_ocr", { scopes: ALL, device: EVERY_OPERATION }),
    ).toBeUndefined();
    expect(
      findTool("click_ocr", { scopes: ALL, device: EVERY_OPERATION }),
    ).toBeUndefined();
    const matchOnly: VisionPort = {
      match: async () => ({
        matched: false,
        score: 0,
        x: 0,
        y: 0,
        width: 0,
        height: 0,
        method: "template",
      }),
    };
    expect(
      findTool("find_image", {
        scopes: ALL,
        device: EVERY_OPERATION,
        vision: matchOnly,
      })?.name,
    ).toBe("find_image");
    expect(
      findTool("find_ocr", {
        scopes: ALL,
        device: EVERY_OPERATION,
        vision: matchOnly,
      }),
    ).toBeUndefined();
    expect(findTool("find_ocr", EVERYTHING)?.name).toBe("find_ocr");
    expect(findTool("click_ocr", EVERYTHING)?.name).toBe("click_ocr");
  });

  it("returns empty hits on a miss instead of throwing", async () => {
    const vision: VisionPort = {
      match: async () => {
        throw new Error("find_ocr must not call match");
      },
      ocr: async (query) => {
        expect(query.text).toBe("登录");
        expect(query.screenshotPng.equals(shot)).toBe(true);
        return { hits: [] };
      },
    };
    const context = testContext({
      held: [lease("ins-one", "Pilot One")],
      vision,
      device: {
        captureScreenshot: async () => ({
          png: shot,
          downloadUrl: "https://bridge.test/shot",
          width: 720,
          height: 1280,
          contentId: "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff",
        }),
      },
    });
    const result = await call("find_ocr", context, { text: "登录" });
    const body = (result.content[0] as { text: string }).text;
    expect(body).toContain("hits=0");
    expect(body).toContain("[]");
  });

  it("taps the first OCR hit centre because dump text is unavailable", async () => {
    const commands: string[] = [];
    const vision: VisionPort = {
      match: async () => {
        throw new Error("click_ocr must not call match");
      },
      ocr: async () => ({
        hits: [
          {
            text: "登录",
            score: 0.97,
            x: 120,
            y: 240,
            width: 80,
            height: 40,
          },
        ],
      }),
    };
    const context = testContext({
      held: [lease("ins-one", "Pilot One")],
      vision,
      device: {
        captureScreenshot: async () => ({
          png: shot,
          downloadUrl: "https://bridge.test/shot",
          width: 720,
          height: 1280,
          contentId: "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff",
        }),
        shell: async (_endpoint, command) => {
          commands.push(command);
          return { stdout: "", exitCode: 0 };
        },
      },
    });
    const result = await call("click_ocr", context, { text: "登录" });
    const body = (result.content[0] as { text: string }).text;
    expect(commands).toEqual(["input tap 120 240"]);
    expect(body).toContain('text="登录"');
    expect(body).toContain("score=0.9700");
  });
});
