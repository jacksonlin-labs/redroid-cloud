/**
 * DevicePort for unattended jobs: HTTP to the bridge's service-key ADB door.
 *
 * Jobs do not acquireControl. The occupancy check in AutomationEngine already
 * skipped a device a human is holding; once we get here the only remaining
 * question is whether the Controller published a loopback serial and whether
 * the bridge will speak ADB to it. Tickets stay on the control channel.
 */

import { Readable } from "node:stream";

import type { Sql } from "postgres";

import {
  pngDimensions,
  type CapturedScreenshot,
  type DevicePort,
  type ShellResult,
} from "@redroid/mcp-tools";

import type { AutomationContentRecord } from "./contents.js";
import { ActionExecutionError, type JobDeviceFactory } from "./executor.js";

const LOOPBACK_SERIAL = /^127\.0\.0\.1:(\d{1,5})$/;

export const isPublishedAdbSerial = (serial: string): boolean => {
  const match = LOOPBACK_SERIAL.exec(serial);
  if (!match?.[1]) return false;
  const port = Number(match[1]);
  return port >= 1024 && port <= 65535;
};

/**
 * Platform-side automation content (T11-fix-2). When a job names one, its bytes
 * are streamed to the bridge for that one serial right before use, so the same
 * upload installs on every target instead of only the device it came from.
 */
export interface JobContentSource {
  isPlatformContent(id: string): Promise<boolean>;
  require(id: string): Promise<AutomationContentRecord>;
  openStream(record: AutomationContentRecord): Readable;
}

export interface ServiceAdbDeviceDeps {
  bridgeBaseUrl: string;
  serviceKey: string;
  fetch?: (input: string | URL, init?: RequestInit) => Promise<Response>;
  contents?: JobContentSource;
}

export interface JobDeviceFactoryDeps extends ServiceAdbDeviceDeps {
  lookupSerial: (instanceId: string) => Promise<string | null>;
}

const objectRecord = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("bridge 返回了非对象响应");
  return value as Record<string, unknown>;
};

const stringField = (value: unknown, name: string): string => {
  if (typeof value !== "string" || value.trim() === "")
    throw new Error(`bridge 响应缺少 ${name}`);
  return value;
};

const failHttp = async (
  response: Response,
  fallback: string,
): Promise<never> => {
  const text = await response.text();
  try {
    const parsed = objectRecord(JSON.parse(text) as unknown);
    const error = objectRecord(parsed.error ?? {});
    const code =
      typeof error.code === "string" && error.code.length > 0
        ? error.code
        : "BRIDGE_COMMAND_FAILED";
    const message =
      typeof error.message === "string" && error.message.length > 0
        ? error.message
        : fallback;
    throw new Error(`${code}: ${message}`);
  } catch (error) {
    if (error instanceof Error && error.message.includes(": ")) throw error;
    throw new Error(`${fallback}（HTTP ${response.status}）`);
  }
};

const fetchBridge = (
  deps: ServiceAdbDeviceDeps,
  input: string | URL,
  init: RequestInit,
): Promise<Response> => (deps.fetch ?? globalThis.fetch)(input, init);

const serviceHeaders = (deps: ServiceAdbDeviceDeps): Headers => {
  const headers = new Headers();
  headers.set("x-redroid-bridge-key", deps.serviceKey);
  headers.set("content-type", "application/json");
  return headers;
};

const postJson = async (
  deps: ServiceAdbDeviceDeps,
  path: string,
  body: Record<string, unknown>,
  timeoutMs: number,
): Promise<Record<string, unknown>> => {
  const response = await fetchBridge(deps, new URL(path, deps.bridgeBaseUrl), {
    method: "POST",
    headers: serviceHeaders(deps),
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) await failHttp(response, `bridge ${path} 失败`);
  const payload = objectRecord(JSON.parse(await response.text()) as unknown);
  return objectRecord(payload.data ?? {});
};

const postBytes = async (
  deps: ServiceAdbDeviceDeps,
  path: string,
  body: Record<string, unknown>,
  timeoutMs: number,
): Promise<Buffer> => {
  const response = await fetchBridge(deps, new URL(path, deps.bridgeBaseUrl), {
    method: "POST",
    headers: serviceHeaders(deps),
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) await failHttp(response, `bridge ${path} 失败`);
  return Buffer.from(await response.arrayBuffer());
};

/**
 * Returns the id the bridge knows this content by for this serial: a platform
 * upload is streamed to the bridge first; anything else is passed through
 * unchanged (content a workspace already stored on the bridge).
 */
const stageContent = async (
  deps: ServiceAdbDeviceDeps,
  serial: string,
  contentId: string,
  timeoutMs: number,
): Promise<string> => {
  if (!deps.contents || !(await deps.contents.isPlatformContent(contentId)))
    return contentId;
  const record = await deps.contents.require(contentId);
  const url = new URL("/bridge/v1/service/adb/content", deps.bridgeBaseUrl);
  url.searchParams.set("serial", serial);
  url.searchParams.set("fileName", record.fileName);
  const headers = new Headers();
  headers.set("x-redroid-bridge-key", deps.serviceKey);
  headers.set("content-type", "application/octet-stream");
  const response = await fetchBridge(deps, url, {
    method: "POST",
    headers,
    body: Readable.toWeb(deps.contents.openStream(record)) as ReadableStream,
    // Node's fetch needs this for a streamed request body.
    duplex: "half",
    signal: AbortSignal.timeout(timeoutMs),
  } as RequestInit);
  if (!response.ok) await failHttp(response, "向 bridge 上传自动化内容失败");
  const payload = objectRecord(JSON.parse(await response.text()) as unknown);
  return stringField(objectRecord(payload.data ?? {}).id, "id");
};

export function createServiceAdbDevicePort(
  deps: ServiceAdbDeviceDeps,
): DevicePort {
  return {
    async shell(endpoint, command, timeoutMs): Promise<ShellResult> {
      const data = await postJson(
        deps,
        "/bridge/v1/service/adb/shell",
        { serial: endpoint, command },
        timeoutMs + 5_000,
      );
      return {
        stdout: typeof data.stdout === "string" ? data.stdout : "",
        exitCode:
          typeof data.exitCode === "number" && Number.isFinite(data.exitCode)
            ? data.exitCode
            : 0,
      };
    },
    async execOut(endpoint, args, timeoutMs): Promise<Buffer> {
      return postBytes(
        deps,
        "/bridge/v1/service/adb/exec-out",
        { serial: endpoint, command: args.join(" ") },
        timeoutMs + 5_000,
      );
    },
    async captureScreenshot(endpoint, timeoutMs): Promise<CapturedScreenshot> {
      const data = await postJson(
        deps,
        "/bridge/v1/service/adb/screenshot",
        { serial: endpoint },
        timeoutMs,
      );
      const downloadUrl = new URL(
        stringField(data.downloadUrl, "downloadUrl"),
        deps.bridgeBaseUrl,
      ).toString();
      const downloaded = await fetchBridge(deps, downloadUrl, {
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!downloaded.ok) await failHttp(downloaded, "截图下载失败");
      const png = Buffer.from(await downloaded.arrayBuffer());
      const { width, height } = pngDimensions(png);
      return {
        png,
        downloadUrl,
        width,
        height,
        contentId: stringField(data.id, "id"),
      };
    },
    async pushContent(endpoint, contentId, remotePath, timeoutMs) {
      const staged = await stageContent(deps, endpoint, contentId, timeoutMs);
      const data = await postJson(
        deps,
        "/bridge/v1/service/adb/file/push",
        { serial: endpoint, contentId: staged, path: remotePath },
        timeoutMs,
      );
      return stringField(data.path, "path");
    },
    async installContent(endpoint, contentId, timeoutMs) {
      const staged = await stageContent(deps, endpoint, contentId, timeoutMs);
      const data = await postJson(
        deps,
        "/bridge/v1/service/adb/app/install",
        { serial: endpoint, contentId: staged },
        timeoutMs,
      );
      return stringField(data.output, "output");
    },
  };
}

export function createJobDeviceFactory(
  deps: JobDeviceFactoryDeps,
): JobDeviceFactory {
  const device = createServiceAdbDevicePort(deps);
  return async (task) => {
    if (!deps.bridgeBaseUrl.trim() || deps.serviceKey.length < 32)
      throw new ActionExecutionError(
        "作业 DevicePort 需要 REDROID_CLOUD_BRIDGE_URL 与 REDROID_CLOUD_BRIDGE_KEY",
        "STEP_FAILED",
      );
    const serial = await deps.lookupSerial(task.instanceId);
    if (!serial)
      throw new ActionExecutionError(
        `实例 ${task.instanceId} 没有已发布的 ADB serial`,
        "STEP_FAILED",
      );
    if (!isPublishedAdbSerial(serial))
      throw new ActionExecutionError(
        `实例 ${task.instanceId} 的 serial 不在 loopback 白名单`,
        "STEP_FAILED",
      );
    return { endpoint: serial, device };
  };
}

export async function lookupPublishedAdbSerial(
  sql: Sql,
  instanceId: string,
): Promise<string | null> {
  const [row] = await sql<Array<{ adb_serial: string }>>`
    SELECT adb_serial
    FROM device_bindings
    WHERE controller_instance_id = ${instanceId}
      AND binding_status = 'active'
    LIMIT 1
  `;
  return row?.adb_serial ?? null;
}
