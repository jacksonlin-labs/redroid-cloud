import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";
import { encodePNG } from "@redroid/mcp-tools";

import { AutomationEngine } from "./engine.js";
import { DispatchingJobExecutor } from "./job-executor.js";
import {
  createJobDeviceFactory,
  createServiceAdbDevicePort,
} from "./job-device.js";
import { MemoryAutomationStore, MemoryOccupancy } from "./store.js";

const actorUserId = "00000000-0000-4000-8000-0000000000a1";
const ownerUserId = "00000000-0000-4000-8000-0000000000a2";
const SERIAL = "127.0.0.1:5555";
const SERVICE_KEY = "k".repeat(48);
const CONTENT = "44444444-4444-4444-8444-444444444444";
const PNG = encodePNG({
  width: 4,
  height: 6,
  pixels: Buffer.alloc(4 * 6 * 4, 90),
});

const jsonResponse = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

type BridgeCall = { url: string; init?: RequestInit };

const fakeBridge = () => {
  const calls: BridgeCall[] = [];
  const shells: Array<Record<string, unknown>> = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    calls.push({ url, init });
    const headers = new Headers(init?.headers);
    if (url.includes(`/content/${CONTENT}`))
      return new Response(Uint8Array.from(PNG), { status: 200 });
    if (headers.get("x-redroid-bridge-key") !== SERVICE_KEY)
      return jsonResponse(403, {
        error: { code: "CONTROL_TICKET_INVALID", message: "服务认证失败" },
      });
    if (url.endsWith("/shell")) {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<
        string,
        unknown
      >;
      shells.push(body);
      // Answer the way a device does: app.launch resolves the launcher
      // activity, then asks am start -W whether it came up.
      const command = String(body.command ?? "");
      const stdout = command.startsWith("cmd package resolve-activity")
        ? "priority=0 preferredOrder=0\ncom.android.settings/.Settings\n"
        : command.startsWith("am start -W")
          ? "Starting: Intent { cmp=com.android.settings/.Settings }\nStatus: ok\n"
          : "Events injected: 1";
      return jsonResponse(200, { data: { stdout, exitCode: 0 } });
    }
    if (url.endsWith("/exec-out")) {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<
        string,
        unknown
      >;
      shells.push(body);
      return new Response(Buffer.from("<hierarchy/>"), {
        status: 200,
        headers: { "content-type": "application/octet-stream" },
      });
    }
    if (url.endsWith("/screenshot"))
      return jsonResponse(201, {
        data: {
          id: CONTENT,
          downloadUrl: `/bridge/v1/service/content/${CONTENT}?token=t`,
          size: PNG.length,
        },
      });
    if (url.endsWith("/file/push"))
      return jsonResponse(201, {
        data: { path: "/sdcard/a.txt", size: 5, state: "uploaded" },
      });
    if (url.endsWith("/app/install"))
      return jsonResponse(201, {
        data: { state: "installed", output: "Success" },
      });
    return jsonResponse(404, { error: { code: "NOT_FOUND", message: url } });
  };
  return { calls, shells, fetchImpl };
};

const tickJob = async (input: {
  action:
    | { type: "screenshot.capture" }
    | { type: "app.launch"; packageName: string };
  occupy?: boolean;
  serial?: string;
  fetchImpl: typeof fetch;
  calls: BridgeCall[];
}) => {
  const occupancy = new MemoryOccupancy();
  const store = new MemoryAutomationStore(occupancy);
  if (input.occupy) occupancy.occupy("instance-1");
  const devices = createJobDeviceFactory({
    lookupSerial: async () => input.serial ?? SERIAL,
    bridgeBaseUrl: "http://bridge.internal:7300",
    serviceKey: SERVICE_KEY,
    fetch: input.fetchImpl,
  });
  const engine = new AutomationEngine(
    store,
    occupancy,
    { maxConcurrentJobs: 8, maxDevicesPerHost: 2 },
    new DispatchingJobExecutor(store, devices),
  );
  const job = await engine.enqueue({
    actorUserId,
    ownerUserId,
    action: input.action,
    targets: [{ instanceId: "instance-1", hostId: "host-a" }],
  });
  await engine.tick();
  return { view: await engine.getJob(job.id), calls: input.calls };
};

describe("job DevicePort over service-key ADB", () => {
  it("sends shell, exec-out, screenshot and content moves with the service-key door", async () => {
    const { calls, fetchImpl } = fakeBridge();
    const port = createServiceAdbDevicePort({
      bridgeBaseUrl: "http://bridge.internal:7300",
      serviceKey: SERVICE_KEY,
      fetch: fetchImpl,
    });

    const shell = await port.shell!(SERIAL, "id", 5_000);
    expect(shell).toEqual({ stdout: "Events injected: 1", exitCode: 0 });

    const dumped = await port.execOut!(
      SERIAL,
      ["uiautomator", "dump", "/dev/tty"],
      5_000,
    );
    expect(dumped.toString("utf8")).toBe("<hierarchy/>");

    const shot = await port.captureScreenshot!(SERIAL, 5_000);
    expect(shot.width).toBe(4);
    expect(shot.height).toBe(6);
    expect(shot.contentId).toBe(CONTENT);

    expect(
      await port.pushContent!(SERIAL, CONTENT, "/sdcard/a.txt", 5_000),
    ).toBe("/sdcard/a.txt");
    expect(await port.installContent!(SERIAL, CONTENT, 5_000)).toBe("Success");

    expect(calls.map((call) => new URL(call.url).pathname)).toEqual([
      "/bridge/v1/service/adb/shell",
      "/bridge/v1/service/adb/exec-out",
      "/bridge/v1/service/adb/screenshot",
      `/bridge/v1/service/content/${CONTENT}`,
      "/bridge/v1/service/adb/file/push",
      "/bridge/v1/service/adb/app/install",
    ]);
    const shellHeaders = new Headers(calls[0]?.init?.headers);
    expect(shellHeaders.get("x-redroid-bridge-key")).toBe(SERVICE_KEY);
    expect(shellHeaders.get("x-redroid-session")).toBeNull();
    expect(shellHeaders.get("authorization")).toBeNull();
    expect(JSON.parse(String(calls[1]?.init?.body))).toEqual({
      serial: SERIAL,
      command: "uiautomator dump /dev/tty",
    });
    expect(calls.some((call) => call.url.includes("control-sessions"))).toBe(
      false,
    );
  });

  it("runs screenshot.capture through a worker tick without the unattended placeholder", async () => {
    const { calls, fetchImpl } = fakeBridge();
    const { view } = await tickJob({
      action: { type: "screenshot.capture" },
      fetchImpl,
      calls,
    });
    expect(view.status).toBe("succeeded");
    expect(view.taskRuns[0]).toMatchObject({
      status: "succeeded",
      errorCode: null,
    });
    expect(view.taskRuns[0]!.errorCode).not.toBe("UNSUPPORTED");
    expect(JSON.stringify(view)).not.toContain("尚未配置");
    expect(calls.some((call) => call.url.endsWith("/screenshot"))).toBe(true);
  });

  it("runs app.launch through a worker tick over service-key shell", async () => {
    const { calls, shells, fetchImpl } = fakeBridge();
    const { view } = await tickJob({
      action: { type: "app.launch", packageName: "com.android.settings" },
      fetchImpl,
      calls,
    });
    expect(view.status).toBe("succeeded");
    expect(view.taskRuns[0]!.errorCode).not.toBe("UNSUPPORTED");
    expect(JSON.stringify(view)).not.toContain("尚未配置");
    expect(shells.map((shell) => shell.command)).toEqual([
      "cmd package resolve-activity --brief -c android.intent.category.LAUNCHER com.android.settings",
      "am start -W -n 'com.android.settings/.Settings' 2>&1",
    ]);
    expect(shells[0]).toMatchObject({ serial: SERIAL });
  });

  it("records DEVICE_BUSY for a human-occupied device without calling the bridge", async () => {
    const { calls, fetchImpl } = fakeBridge();
    const { view } = await tickJob({
      action: { type: "screenshot.capture" },
      occupy: true,
      fetchImpl,
      calls,
    });
    expect(view.status).toBe("failed");
    expect(view.taskRuns[0]).toMatchObject({
      status: "failed",
      errorCode: "DEVICE_BUSY",
    });
    expect(calls).toEqual([]);
  });

  it("rejects a serial the Controller did not publish before talking to the bridge", async () => {
    const { calls, fetchImpl } = fakeBridge();
    const { view } = await tickJob({
      action: { type: "app.launch", packageName: "com.android.settings" },
      serial: "10.0.0.5:5555",
      fetchImpl,
      calls,
    });
    expect(view.taskRuns[0]!.status).toBe("failed");
    expect(view.taskRuns[0]!.errorCode).not.toBe("UNSUPPORTED");
    expect(calls).toEqual([]);
  });

  it("wires the worker to the service-key factory instead of the placeholder", async () => {
    const source = await readFile(
      new URL("./worker.ts", import.meta.url),
      "utf8",
    );
    expect(source).not.toMatch(/尚未配置无控制会话的 DevicePort/);
    expect(source).toMatch(/createJobDeviceFactory/);
    expect(source).not.toMatch(/acquireControl/);
    expect(source).not.toMatch(/spawn\(|child_process/);
  });
});
