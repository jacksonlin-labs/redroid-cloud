import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";
import { PERMISSIONS, apiErrorSchema } from "@redroid/shared";

import { AuthService } from "../auth/service.js";
import { hashPassword } from "../auth/crypto.js";
import { MemoryAuthRepository } from "../auth/memory-repository.js";
import type { AuthUser } from "../auth/model.js";
import { createPlatformApp } from "../app.js";
import { PlatformError } from "../auth/errors.js";
import { AutomationEngine } from "./engine.js";
import { MemoryAutomationStore, MemoryOccupancy } from "./store.js";
import {
  ArtifactRegistry,
  MemoryArtifactBlobStore,
  MemoryArtifactStore,
} from "./artifacts.js";

const jobId = "00000000-0000-4000-8000-0000000000b1";
const actorUserId = "00000000-0000-4000-8000-0000000000a1";
const ownerUserId = "00000000-0000-4000-8000-0000000000a2";
const secretName = "secret-capture.png";

const leakHaystack = (error: unknown): string => {
  if (!(error instanceof PlatformError)) throw error;
  return JSON.stringify({
    code: error.code,
    message: error.message,
    details: error.details,
  });
};

describe("T14 artifact registry", () => {
  it("keeps metadata after expiry cleanup so the job detail can show 已过期 instead of 404", async () => {
    const blobs = new MemoryArtifactBlobStore();
    const store = new MemoryArtifactStore();
    let clock = 1_704_067_200_000;
    const artifacts = new ArtifactRegistry(store, blobs, {
      now: () => new Date(clock),
      retentionMs: 1_000,
    });
    const created = await artifacts.put({
      jobId,
      taskRunId: null,
      kind: "screenshot",
      fileName: secretName,
      contentType: "image/png",
      bytes: Buffer.from("png-bytes"),
    });
    expect(created.status).toBe("available");
    expect(created.retentionMs).toBe(1_000);
    expect(blobs.blobs.size).toBe(1);

    clock += 1_001;
    const purged = await artifacts.purgeExpired();
    expect(purged).toBe(1);
    expect(blobs.blobs.size).toBe(0);

    const listed = await artifacts.list(jobId);
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({
      id: created.id,
      status: "expired",
      fileName: secretName,
    });

    await expect(
      artifacts.getContent(created.id, [
        PERMISSIONS.AUTOMATION_ARTIFACT_DOWNLOAD,
      ]),
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      status: 404,
      message: "产物已过期",
    } satisfies Partial<PlatformError>);
  });

  it("refuses download without automation:artifact:download and does not leak the file name", async () => {
    const artifacts = new ArtifactRegistry(
      new MemoryArtifactStore(),
      new MemoryArtifactBlobStore(),
    );
    const created = await artifacts.put({
      jobId,
      taskRunId: null,
      kind: "shell",
      fileName: secretName,
      contentType: "text/plain; charset=utf-8",
      bytes: Buffer.from("pm path com.android.settings"),
    });
    try {
      await artifacts.getContent(created.id, [PERMISSIONS.AUTOMATION_JOB_VIEW]);
      throw new Error("expected permission denial");
    } catch (error) {
      expect(error).toMatchObject({
        code: "PERMISSION_DENIED",
        status: 403,
        message: "没有下载产物的权限",
      } satisfies Partial<PlatformError>);
      expect(leakHaystack(error)).not.toContain(secretName);
    }
  });
});

describe("T14 artifact HTTP", () => {
  it("returns 403 without the file name when the caller cannot download", async () => {
    const password = "correct horse battery staple";
    const user: AuthUser = {
      id: randomUUID(),
      username: "artifact-viewer",
      email: "artifact-viewer@example.invalid",
      nickname: "作业查看",
      passwordHash: await hashPassword(password),
      status: "active",
      authzVersion: 1,
      passwordChangeRequired: false,
      roles: ["developer"],
      permissions: [PERMISSIONS.AUTOMATION_JOB_VIEW],
    };
    const occupancy = new MemoryOccupancy();
    const jobStore = new MemoryAutomationStore(occupancy);
    const engine = new AutomationEngine(jobStore, occupancy);
    const job = await jobStore.enqueue({
      actorUserId,
      ownerUserId,
      action: { type: "device.reboot" },
      targets: [{ instanceId: "instance-1", hostId: "local" }],
    });
    const artifacts = new ArtifactRegistry(
      new MemoryArtifactStore(),
      new MemoryArtifactBlobStore(),
    );
    const created = await artifacts.put({
      jobId: job.id,
      taskRunId: null,
      kind: "screenshot",
      fileName: secretName,
      contentType: "image/png",
      bytes: Buffer.from("png-bytes"),
    });
    const repository = new MemoryAuthRepository([user], []);
    const app = createPlatformApp({
      authService: new AuthService(repository, {
        idleTtlMs: 30 * 60_000,
        absoluteTtlMs: 8 * 60 * 60_000,
        loginRateLimitWindowMs: 15 * 60_000,
        loginRateLimitMaxAttempts: 5,
        loginRateLimitBlockMs: 15 * 60_000,
      }),
      operations: repository,
      automationEngine: engine,
      artifactRegistry: artifacts,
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
      body: JSON.stringify({ account: user.username, password }),
    });
    expect(login.status).toBe(200);
    const cookie =
      (login.headers.get("set-cookie") ?? "").split(";", 1)[0] ?? "";
    const denied = await app.request(
      `https://platform.test/api/v1/automation/artifacts/${created.id}/content`,
      { headers: { Cookie: cookie, Host: "platform.test" } },
    );
    expect(denied.status).toBe(403);
    const body = apiErrorSchema.parse(await denied.json());
    expect(body.error.code).toBe("PERMISSION_DENIED");
    expect(JSON.stringify(body)).not.toContain(secretName);
    expect(JSON.stringify(body)).not.toContain(created.fileName);

    await artifacts.purgeExpired(new Date(Date.now() + 5 * 60 * 60_000));
    const expiredList = await app.request(
      `https://platform.test/api/v1/automation/jobs/${job.id}/artifacts`,
      { headers: { Cookie: cookie, Host: "platform.test" } },
    );
    expect(expiredList.status).toBe(200);
    const expiredPayload = (await expiredList.json()) as {
      data: { artifacts: Array<{ status: string; fileName: string }> };
    };
    expect(expiredPayload.data.artifacts[0]?.status).toBe("expired");
  });
});
