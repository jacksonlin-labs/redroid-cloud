import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";

import { PERMISSIONS, apiErrorSchema } from "@redroid/shared";
import { afterEach, describe, expect, it } from "vitest";

import { createPlatformApp } from "../app.js";
import { hashPassword } from "../auth/crypto.js";
import { MemoryAuthRepository } from "../auth/memory-repository.js";
import type { AuthUser } from "../auth/model.js";
import { AuthService } from "../auth/service.js";
import { AutomationContentRegistry, MemoryContentStore } from "./contents.js";
import { AutomationEngine } from "./engine.js";
import { createServiceAdbDevicePort } from "./job-device.js";
import { MemoryAutomationStore, MemoryOccupancy } from "./store.js";

const OWNER = "00000000-0000-4000-8000-0000000000a1";
const OTHER = "00000000-0000-4000-8000-0000000000a2";
const SERVICE_KEY = "k".repeat(48);
const APK = Buffer.concat([
  Buffer.from([0x50, 0x4b, 0x03, 0x04]),
  Buffer.from("rest of a zip archive"),
]);

const roots: string[] = [];
const root = () => {
  const value = mkdtempSync(join(tmpdir(), "redroid-contents-"));
  roots.push(value);
  return value;
};
afterEach(() => {
  for (const value of roots.splice(0))
    rmSync(value, { recursive: true, force: true });
});

const registry = (
  options: { now?: () => Date; maxBytes?: number; dir?: string } = {},
) => {
  const store = new MemoryContentStore();
  const dir = options.dir ?? root();
  return {
    store,
    dir,
    contents: new AutomationContentRegistry(store, dir, options),
  };
};

const files = (dir: string) => {
  try {
    return readdirSync(join(dir, "contents"));
  } catch {
    return [];
  }
};

describe("automation content registry", () => {
  it("stores an APK with its size and sha256, owned by the uploader", async () => {
    const { contents, dir } = registry();
    const created = await contents.upload({
      ownerUserId: OWNER,
      kind: "apk",
      fileName: "../../evil/app.apk",
      source: Readable.from([APK.subarray(0, 3), APK.subarray(3)]),
    });
    expect(created).toMatchObject({
      ownerUserId: OWNER,
      kind: "apk",
      fileName: "app.apk",
      sizeBytes: APK.length,
      sha256: createHash("sha256").update(APK).digest("hex"),
    });
    expect(files(dir)).toEqual([created.id]);
    expect(readFileSync(join(dir, "contents", created.id))).toEqual(APK);
    await expect(contents.require(created.id, OWNER)).resolves.toBeTruthy();
  });

  it("rejects an APK without a ZIP header and keeps nothing", async () => {
    const { contents, dir } = registry();
    await expect(
      contents.upload({
        ownerUserId: OWNER,
        kind: "apk",
        fileName: "app.apk",
        source: Readable.from([Buffer.from("not a zip")]),
      }),
    ).rejects.toMatchObject({ code: "UPLOAD_INVALID" });
    expect(files(dir)).toEqual([]);
  });

  it("accepts any bytes as a plain file", async () => {
    const { contents } = registry();
    const created = await contents.upload({
      ownerUserId: OWNER,
      kind: "file",
      fileName: "config.json",
      source: Readable.from([Buffer.from("{}")]),
    });
    expect(created.sizeBytes).toBe(2);
  });

  it("rejects an upload over the limit while streaming and keeps nothing", async () => {
    const { contents, dir } = registry({ maxBytes: APK.length - 1 });
    await expect(
      contents.upload({
        ownerUserId: OWNER,
        kind: "apk",
        fileName: "app.apk",
        source: Readable.from([APK]),
      }),
    ).rejects.toMatchObject({ code: "CONTENT_TOO_LARGE" });
    expect(files(dir)).toEqual([]);
    await expect(
      contents.upload({
        ownerUserId: OWNER,
        kind: "apk",
        fileName: "app.apk",
        source: Readable.from([APK]),
        declaredBytes: APK.length,
      }),
    ).rejects.toMatchObject({ code: "CONTENT_TOO_LARGE" });
  });

  it("hides another user's content and expired content alike", async () => {
    let now = new Date("2026-09-24T00:00:00.000Z");
    const { contents } = registry({ now: () => now });
    const created = await contents.upload({
      ownerUserId: OWNER,
      kind: "apk",
      fileName: "app.apk",
      source: Readable.from([APK]),
    });
    await expect(contents.require(created.id, OTHER)).rejects.toMatchObject({
      code: "CONTENT_RETENTION_EXPIRED",
    });
    now = new Date(now.getTime() + 8 * 24 * 60 * 60_000);
    await expect(contents.require(created.id, OWNER)).rejects.toMatchObject({
      code: "CONTENT_RETENTION_EXPIRED",
    });
  });

  it("purges expired content from disk and the store", async () => {
    let now = new Date("2026-09-24T00:00:00.000Z");
    const { contents, dir, store } = registry({ now: () => now });
    await contents.upload({
      ownerUserId: OWNER,
      kind: "apk",
      fileName: "app.apk",
      source: Readable.from([APK]),
    });
    now = new Date(now.getTime() + 8 * 24 * 60 * 60_000);
    expect(await contents.purgeExpired()).toBe(1);
    expect(files(dir)).toEqual([]);
    expect(store.records.size).toBe(0);
  });

  it("lets only the owner delete", async () => {
    const { contents, dir } = registry();
    const created = await contents.upload({
      ownerUserId: OWNER,
      kind: "apk",
      fileName: "app.apk",
      source: Readable.from([APK]),
    });
    await expect(contents.delete(created.id, OTHER)).rejects.toMatchObject({
      code: "CONTENT_RETENTION_EXPIRED",
    });
    await contents.delete(created.id, OWNER);
    expect(files(dir)).toEqual([]);
    expect(await contents.list(OWNER)).toEqual([]);
  });
});

describe("job DevicePort with platform content", () => {
  const bridge = () => {
    const calls: Array<{ path: string; body: Buffer | string | null }> = [];
    let next = 0;
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      let body: Buffer | string | null = null;
      if (init?.body instanceof ReadableStream) {
        const chunks: Buffer[] = [];
        for await (const chunk of init.body as unknown as AsyncIterable<Uint8Array>)
          chunks.push(Buffer.from(chunk));
        body = Buffer.concat(chunks);
      } else if (typeof init?.body === "string") body = init.body;
      calls.push({ path: `${url.pathname}${url.search}`, body });
      if (url.pathname.endsWith("/content"))
        return Response.json(
          { data: { id: `11111111-1111-4111-8111-00000000000${next++}` } },
          { status: 201 },
        );
      return Response.json(
        { data: { output: "Success", path: "/sdcard/x" } },
        { status: 201 },
      );
    };
    return { calls, fetchImpl };
  };

  it("streams one upload to the bridge per serial, then installs by the bridge id", async () => {
    const { contents } = registry();
    const created = await contents.upload({
      ownerUserId: OWNER,
      kind: "apk",
      fileName: "app.apk",
      source: Readable.from([APK]),
    });
    const { calls, fetchImpl } = bridge();
    const port = createServiceAdbDevicePort({
      bridgeBaseUrl: "http://bridge.internal:7300",
      serviceKey: SERVICE_KEY,
      fetch: fetchImpl,
      contents,
    });
    for (const serial of ["127.0.0.1:5555", "127.0.0.1:5556", "127.0.0.1:5557"])
      await port.installContent!(serial, created.id, 30_000);

    const uploads = calls.filter((call) => call.path.includes("/content?"));
    expect(uploads).toHaveLength(3);
    expect(
      uploads.map((call) =>
        new URLSearchParams(call.path.split("?")[1]).get("serial"),
      ),
    ).toEqual(["127.0.0.1:5555", "127.0.0.1:5556", "127.0.0.1:5557"]);
    for (const upload of uploads) expect(upload.body).toEqual(APK);
    const installs = calls.filter((call) => call.path.endsWith("/app/install"));
    expect(
      installs.map((call) => JSON.parse(String(call.body)).contentId),
    ).toEqual([
      "11111111-1111-4111-8111-000000000000",
      "11111111-1111-4111-8111-000000000001",
      "11111111-1111-4111-8111-000000000002",
    ]);
  });

  it("passes a bridge content id through unchanged", async () => {
    const { contents } = registry();
    const { calls, fetchImpl } = bridge();
    const port = createServiceAdbDevicePort({
      bridgeBaseUrl: "http://bridge.internal:7300",
      serviceKey: SERVICE_KEY,
      fetch: fetchImpl,
      contents,
    });
    const workspaceContent = "44444444-4444-4444-8444-444444444444";
    await port.installContent!("127.0.0.1:5555", workspaceContent, 30_000);
    expect(calls.map((call) => call.path)).toEqual([
      "/bridge/v1/service/adb/app/install",
    ]);
    expect(JSON.parse(String(calls[0]?.body)).contentId).toBe(workspaceContent);
  });
});

describe("job submission with content", () => {
  const engine = (contents: AutomationContentRegistry) => {
    const occupancy = new MemoryOccupancy();
    const store = new MemoryAutomationStore(occupancy);
    return new AutomationEngine(
      store,
      occupancy,
      { maxConcurrentJobs: 8, maxDevicesPerHost: 2 },
      undefined,
      undefined,
      undefined,
      undefined,
      contents,
    );
  };
  const permissions = [
    PERMISSIONS.AUTOMATION_JOB_RUN,
    PERMISSIONS.CONTROL_APP_INSTALL,
  ];

  it("accepts the owner's platform content for a batch install", async () => {
    const { contents } = registry();
    const created = await contents.upload({
      ownerUserId: OWNER,
      kind: "apk",
      fileName: "app.apk",
      source: Readable.from([APK]),
    });
    const job = await engine(contents).createJob({
      actorUserId: OWNER,
      ownerUserId: OWNER,
      actorPermissions: permissions,
      instanceIds: ["instance-1", "instance-2", "instance-3"],
      action: { type: "app.install", contentId: created.id },
    });
    expect(job.status).toBe("queued");
  });

  it("refuses someone else's platform content", async () => {
    const { contents } = registry();
    const created = await contents.upload({
      ownerUserId: OWNER,
      kind: "apk",
      fileName: "app.apk",
      source: Readable.from([APK]),
    });
    await expect(
      engine(contents).createJob({
        actorUserId: OTHER,
        ownerUserId: OTHER,
        actorPermissions: permissions,
        instanceIds: ["instance-1"],
        action: { type: "app.install", contentId: created.id },
      }),
    ).rejects.toMatchObject({ code: "CONTENT_RETENTION_EXPIRED" });
  });

  it("refuses workspace content for more than one target", async () => {
    const { contents } = registry();
    const workspaceContent = "44444444-4444-4444-8444-444444444444";
    await expect(
      engine(contents).createJob({
        actorUserId: OWNER,
        ownerUserId: OWNER,
        actorPermissions: permissions,
        instanceIds: ["instance-1", "instance-2"],
        action: { type: "app.install", contentId: workspaceContent },
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    const single = await engine(contents).createJob({
      actorUserId: OWNER,
      ownerUserId: OWNER,
      actorPermissions: permissions,
      instanceIds: ["instance-1"],
      action: { type: "app.install", contentId: workspaceContent },
    });
    expect(single.status).toBe("queued");
  });
});

describe("automation content HTTP", () => {
  it("accepts a raw APK body, lists it for the owner, and deletes it", async () => {
    const password = "correct horse battery staple";
    const user: AuthUser = {
      id: OWNER,
      username: "content-uploader",
      email: "content-uploader@example.invalid",
      nickname: "上传者",
      passwordHash: await hashPassword(password),
      status: "active",
      authzVersion: 1,
      passwordChangeRequired: false,
      roles: ["developer"],
      permissions: [PERMISSIONS.AUTOMATION_JOB_RUN],
    };
    const repository = new MemoryAuthRepository([user], []);
    const { contents, dir } = registry();
    const app = createPlatformApp({
      authService: new AuthService(repository, {
        idleTtlMs: 30 * 60_000,
        absoluteTtlMs: 8 * 60 * 60_000,
        loginRateLimitWindowMs: 15 * 60_000,
        loginRateLimitMaxAttempts: 5,
        loginRateLimitBlockMs: 15 * 60_000,
      }),
      operations: repository,
      automationContents: contents,
      allowedOrigins: ["https://platform.test"],
      allowedHosts: ["platform.test"],
    });
    const browser = {
      Host: "platform.test",
      Origin: "https://platform.test",
    };
    const login = await app.request("https://platform.test/api/v1/auth/login", {
      method: "POST",
      headers: { ...browser, "Content-Type": "application/json" },
      body: JSON.stringify({ account: user.username, password }),
    });
    expect(login.status).toBe(200);
    const cookie =
      (login.headers.get("set-cookie") ?? "").split(";", 1)[0] ?? "";
    const csrf = ((await login.json()) as { data: { csrfToken: string } }).data
      .csrfToken;

    const withoutCsrf = await app.request(
      "https://platform.test/api/v1/automation/contents?kind=apk",
      {
        method: "POST",
        headers: { ...browser, Cookie: cookie },
        body: APK,
      },
    );
    expect(withoutCsrf.status).toBe(403);
    expect(files(dir)).toEqual([]);

    const uploaded = await app.request(
      "https://platform.test/api/v1/automation/contents?kind=apk",
      {
        method: "POST",
        headers: {
          ...browser,
          Cookie: cookie,
          "X-CSRF-Token": csrf,
          "Content-Type": "application/octet-stream",
          "X-File-Name": encodeURIComponent("测试 app.apk"),
        },
        body: APK,
      },
    );
    expect(uploaded.status).toBe(201);
    const created = (
      (await uploaded.json()) as {
        data: { id: string; sizeBytes: number; fileName: string };
      }
    ).data;
    expect(created).toMatchObject({
      sizeBytes: APK.length,
      fileName: "测试 app.apk",
    });
    expect(readFileSync(join(dir, "contents", created.id))).toEqual(APK);

    const listed = await app.request(
      "https://platform.test/api/v1/automation/contents",
      { headers: { Host: "platform.test", Cookie: cookie } },
    );
    expect(
      (
        (await listed.json()) as { data: { contents: Array<{ id: string }> } }
      ).data.contents.map((item) => item.id),
    ).toEqual([created.id]);

    const notZip = await app.request(
      "https://platform.test/api/v1/automation/contents?kind=apk",
      {
        method: "POST",
        headers: {
          ...browser,
          Cookie: cookie,
          "X-CSRF-Token": csrf,
          "Content-Type": "application/octet-stream",
        },
        body: Buffer.from("plain text"),
      },
    );
    expect(notZip.status).toBe(400);
    expect(apiErrorSchema.parse(await notZip.json()).error.code).toBe(
      "UPLOAD_INVALID",
    );

    const deleted = await app.request(
      `https://platform.test/api/v1/automation/contents/${created.id}`,
      {
        method: "DELETE",
        headers: { ...browser, Cookie: cookie, "X-CSRF-Token": csrf },
      },
    );
    expect(deleted.status).toBe(200);
    expect(files(dir)).toEqual([]);
  });
});
