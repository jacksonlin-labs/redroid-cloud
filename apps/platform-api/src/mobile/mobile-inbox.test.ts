import { mkdtempSync, rmSync } from "node:fs";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";

import { PERMISSIONS } from "@redroid/shared";
import { describe, expect, it } from "vitest";

import { createPlatformApp } from "../app.js";
import { hashPassword } from "../auth/crypto.js";
import type { AuthUser } from "../auth/model.js";
import { MemoryAuthRepository } from "../auth/memory-repository.js";
import { AuthService } from "../auth/service.js";
import { MobileDiagnosticsService } from "./mobile-diagnostics.js";
import {
  MobileInboxService,
  type InboxJob,
  type InboxRun,
} from "./mobile-inbox.js";

const NOW = new Date("2026-04-02T12:00:00.000Z");
const OWN_JOB = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER_JOB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const OWN_RUN = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const OTHER_RUN = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

async function session(permissions: AuthUser["permissions"]) {
  const admin: AuthUser = {
    id: randomUUID(),
    username: "inbox-user",
    email: "inbox-user@example.invalid",
    nickname: "收件箱",
    passwordHash: await hashPassword("correct horse battery staple"),
    status: "active",
    authzVersion: 1,
    passwordChangeRequired: false,
    roles: ["super_admin"],
    permissions,
  };
  const repository = new MemoryAuthRepository([admin], []);
  return { admin, repository };
}

async function appFor(input: {
  permissions: AuthUser["permissions"];
  jobs?: (ownerId: string) => InboxJob[];
  runs?: (ownerId: string) => InboxRun[];
  onJobs?: () => void;
  directory: string;
}) {
  const { admin, repository } = await session(input.permissions);
  const inbox = new MobileInboxService({
    now: () => NOW,
    licenseState: () => "grace",
    jobs: async () => {
      input.onJobs?.();
      return input.jobs?.(admin.id) ?? [];
    },
    runs: async () => input.runs?.(admin.id) ?? [],
    announcement: async () => ({
      enabled: true,
      severity: "warning",
      title: "停机窗口",
      body: "周六维护。",
      updatedAt: "2026-04-02T01:00:00.000Z",
    }),
  });
  const diagnostics = new MobileDiagnosticsService({
    directory: input.directory,
    now: () => NOW,
    audit: (record) => repository.recordMobileAudit(record),
  });
  const app = createPlatformApp({
    authService: new AuthService(repository, {
      idleTtlMs: 30 * 60_000,
      absoluteTtlMs: 8 * 60 * 60_000,
      loginRateLimitWindowMs: 15 * 60_000,
      loginRateLimitMaxAttempts: 5,
      loginRateLimitBlockMs: 15 * 60_000,
    }),
    operations: repository,
    mobileInbox: inbox,
    mobileDiagnostics: diagnostics,
    allowedOrigins: ["https://platform.test"],
    allowedHosts: ["platform.test"],
  });
  const login = await app.request("https://platform.test/api/v1/auth/login", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Host: "platform.test",
      Origin: "https://platform.test",
    },
    body: JSON.stringify({
      account: admin.username,
      password: "correct horse battery staple",
    }),
  });
  expect(login.status).toBe(200);
  const cookie = (login.headers.get("set-cookie") ?? "").split(";", 1)[0] ?? "";
  return { app, admin, repository, diagnostics, cookie };
}

function jobs(ownerId: string): InboxJob[] {
  return [
    {
      id: OWN_JOB,
      status: "succeeded",
      actorUserId: ownerId,
      finishedAt: "2026-04-02T02:00:00.000Z",
    },
    {
      id: OTHER_JOB,
      status: "failed",
      actorUserId: randomUUID(),
      finishedAt: "2026-04-02T03:00:00.000Z",
    },
  ];
}

function runs(ownerId: string): InboxRun[] {
  return [
    {
      id: OWN_RUN,
      instanceId: "ins-own",
      status: "paused",
      actorUserId: ownerId,
      createdAt: "2026-04-02T04:00:00.000Z",
      finishedAt: null,
    },
    {
      id: OTHER_RUN,
      instanceId: "ins-other",
      status: "succeeded",
      actorUserId: randomUUID(),
      createdAt: "2026-04-01T00:00:00.000Z",
      finishedAt: "2026-04-02T05:00:00.000Z",
    },
  ];
}

describe("mobile inbox and diagnostics", () => {
  const directory = mkdtempSync(path.join(tmpdir(), "mobile-diag-"));

  it("returns only the caller's jobs and runs, and hides kinds they cannot view", async () => {
    let jobReads = 0;
    const denied = await appFor({
      permissions: [],
      directory,
      onJobs: () => {
        jobReads += 1;
      },
      jobs,
      runs,
    });
    const hidden = await denied.app.request(
      "https://platform.test/api/v1/mobile/inbox",
      { headers: { Host: "platform.test", Cookie: denied.cookie } },
    );
    expect(hidden.status).toBe(200);
    const hiddenBody = (await hidden.json()) as {
      data: { items: Array<{ kind: string; title: string }> };
    };
    expect(hiddenBody.data.items.map((item) => item.kind)).toEqual(["announcement"]);
    expect(hiddenBody.data.items[0]?.title).toBe("停机窗口");
    expect(jobReads).toBe(0);

    const allowed = await appFor({
      permissions: [
        PERMISSIONS.AUTOMATION_JOB_VIEW,
        PERMISSIONS.AGENT_RUN_VIEW,
        PERMISSIONS.SYSTEM_LICENSE_VIEW,
      ],
      directory,
      jobs,
      runs,
    });
    const visible = await allowed.app.request(
      "https://platform.test/api/v1/mobile/inbox?since=2026-04-01T00:00:00.000Z",
      { headers: { Host: "platform.test", Cookie: allowed.cookie } },
    );
    expect(visible.status).toBe(200);
    const body = (await visible.json()) as {
      data: { items: Array<{ id: string; kind: string }> };
    };
    expect(body.data.items.map((item) => item.id).sort()).toEqual(
      [
        `agent:${OWN_RUN}:takeover`,
        `announcement:2026-04-02T01:00:00.000Z`,
        `job:${OWN_JOB}`,
        "license:grace:2026-04-02",
      ].sort(),
    );
  });

  it("drops items at or before since", async () => {
    const harness = await appFor({
      permissions: [PERMISSIONS.AUTOMATION_JOB_VIEW],
      directory,
      jobs: (ownerId) => [
        {
          id: OWN_JOB,
          status: "succeeded",
          actorUserId: ownerId,
          finishedAt: "2026-04-01T00:00:00.000Z",
        },
      ],
    });
    const listed = await harness.app.request(
      "https://platform.test/api/v1/mobile/inbox?since=2026-04-01T00:00:00.000Z",
      { headers: { Host: "platform.test", Cookie: harness.cookie } },
    );
    const body = (await listed.json()) as { data: { items: Array<{ kind: string }> } };
    expect(body.data.items.map((item) => item.kind)).not.toContain("job.finished");
  });

  it("rejects a non-zip, rejects a bundle over 5 MB, and deletes files older than 30 days", async () => {
    const harness = await appFor({
      permissions: [PERMISSIONS.SYSTEM_MOBILE_MANAGE],
      directory,
    });
    const headers = { Host: "platform.test", Cookie: harness.cookie };

    const bad = new FormData();
    bad.set("bundle", new File([Buffer.from("not-a-zip")], "diag.zip", { type: "application/zip" }));
    bad.set("note", "坏包");
    bad.set("platform", "android");
    bad.set("appVersion", "2.0.0");
    const rejected = await harness.app.request(
      "https://platform.test/api/v1/mobile/diagnostics",
      { method: "POST", headers, body: bad },
    );
    expect(rejected.status).toBe(400);
    expect(((await rejected.json()) as { error: { code: string } }).error.code).toBe(
      "VALIDATION_FAILED",
    );

    const huge = Buffer.alloc(5 * 1024 * 1024 + 1);
    huge.set(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    const oversized = new FormData();
    oversized.set("bundle", new File([huge], "diag.zip", { type: "application/zip" }));
    oversized.set("note", "太大");
    oversized.set("platform", "ios");
    oversized.set("appVersion", "2.0.0");
    const tooBig = await harness.app.request(
      "https://platform.test/api/v1/mobile/diagnostics",
      { method: "POST", headers, body: oversized },
    );
    expect(tooBig.status).toBe(413);
    expect(((await tooBig.json()) as { error: { code: string } }).error.code).toBe(
      "TRANSFER_TOO_LARGE",
    );

    const zip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00]);
    const form = new FormData();
    form.set("bundle", new File([zip], "diag.zip", { type: "application/zip" }));
    form.set("note", "请看日志");
    form.set("platform", "android");
    form.set("appVersion", "2.0.0");
    const uploaded = await harness.app.request(
      "https://platform.test/api/v1/mobile/diagnostics",
      { method: "POST", headers, body: form },
    );
    expect(uploaded.status).toBe(200);
    const stored = (await uploaded.json()) as { data: { id: string; sizeBytes: number } };
    expect(stored.data.sizeBytes).toBe(zip.length);
    const audit = harness.repository.audits.find(
      (entry) => entry.action === "mobile.diagnostics.upload",
    );
    expect(audit?.metadata).toEqual({ id: stored.data.id, sizeBytes: zip.length });

    const listed = await harness.app.request(
      "https://platform.test/api/v1/mobile/diagnostics",
      { headers },
    );
    expect(listed.status).toBe(200);
    const entries = (await listed.json()) as { data: Array<{ id: string }> };
    expect(entries.data.map((entry) => entry.id)).toContain(stored.data.id);

    const downloaded = await harness.app.request(
      `https://platform.test/api/v1/mobile/diagnostics/${stored.data.id}/content`,
      { headers },
    );
    expect(downloaded.status).toBe(200);
    expect(downloaded.headers.get("Content-Disposition")).toBe(
      `attachment; filename="diag-${stored.data.id}.zip"`,
    );
    expect(Buffer.from(await downloaded.arrayBuffer()).subarray(0, 4)).toEqual(
      Buffer.from([0x50, 0x4b, 0x03, 0x04]),
    );

    const staleId = randomUUID();
    const staleAt = new Date(NOW.getTime() - 31 * 86_400_000).toISOString();
    const staleDir = path.join(directory, staleAt.slice(0, 7));
    await mkdir(staleDir, { recursive: true });
    await writeFile(path.join(staleDir, `${staleId}.zip`), zip);
    await writeFile(
      path.join(staleDir, `${staleId}.json`),
      JSON.stringify({
        id: staleId,
        userId: harness.admin.id,
        username: harness.admin.username,
        platform: "android",
        appVersion: "2.0.0",
        note: "过期",
        sizeBytes: zip.length,
        receivedAt: staleAt,
      }),
    );
    await harness.diagnostics.purge(NOW);
    await expect(access(path.join(staleDir, `${staleId}.zip`))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(access(path.join(staleDir, `${staleId}.json`))).rejects.toMatchObject({
      code: "ENOENT",
    });
    const kept = await readFile(
      path.join(directory, "2026-04", `${stored.data.id}.json`),
      "utf8",
    );
    expect(kept).toContain(stored.data.id);
  });

  it("removes the temp diagnostics directory", () => {
    rmSync(directory, { recursive: true, force: true });
  });
});
