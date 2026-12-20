import { createServer } from "node:http";
import { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";
import { PERMISSIONS } from "@redroid/shared";

import { AuthService } from "../auth/service.js";
import {
  createOpaqueSecret,
  hashOpaqueSecret,
  hashPassword,
} from "../auth/crypto.js";
import { MemoryAuthRepository } from "../auth/memory-repository.js";
import type { AuthUser } from "../auth/model.js";
import { createPlatformApp } from "../app.js";
import { AutomationEngine } from "./engine.js";
import { MemoryAutomationStore, MemoryOccupancy } from "./store.js";
import {
  ArtifactRegistry,
  MemoryArtifactBlobStore,
  MemoryArtifactStore,
} from "./artifacts.js";
import {
  MemoryWebhookAuditSink,
  MemoryWebhookStore,
  WebhookDispatcher,
  WebhookRegistry,
  signWebhookBody,
  verifyWebhookSignature,
  webhookBackoffMs,
  type WebhookDeliveryRecord,
} from "./webhooks.js";

const credentialSecret = "t24-webhook-credential-secret-key!!!!";
const ownerId = "00000000-0000-4000-8000-0000000000a1";

describe("webhook HMAC and backoff", () => {
  it("lets the receiver distinguish a matching signature from a mismatch", () => {
    const body = JSON.stringify({ jobId: "job-1", event: "job.succeeded" });
    const secret = createOpaqueSecret();
    const header = `sha256=${"a".repeat(64)}`;
    expect(verifyWebhookSignature(secret, body, null)).toBe(false);
    const signed = signWebhookBody(secret, body);
    expect(verifyWebhookSignature(secret, body, signed)).toBe(true);
    expect(verifyWebhookSignature(secret, body, header)).toBe(false);
    expect(
      verifyWebhookSignature("other-secret-value-not-used!!", body, signed),
    ).toBe(false);
  });

  it("backs off exponentially and caps", () => {
    expect(webhookBackoffMs(0)).toBe(1000);
    expect(webhookBackoffMs(1)).toBe(2000);
    expect(webhookBackoffMs(2)).toBe(4000);
    expect(webhookBackoffMs(20)).toBe(300_000);
  });
});

describe("webhook registry", () => {
  it("refuses a private callback URL at create time", async () => {
    const registry = new WebhookRegistry(
      new MemoryWebhookStore(),
      new MemoryWebhookAuditSink(),
      { credentialSecret },
    );
    await expect(
      registry.create({
        actorUserId: ownerId,
        actorLabel: "admin",
        actorPermissions: [PERMISSIONS.AUTOMATION_WEBHOOK_MANAGE],
        correlationId: "cor_ssrf",
        url: "http://127.0.0.1/hooks",
      }),
    ).rejects.toMatchObject({ code: "ENDPOINT_NOT_ALLOWED" });
  });

  it("returns the signing secret once and never again", async () => {
    const audit = new MemoryWebhookAuditSink();
    const registry = new WebhookRegistry(new MemoryWebhookStore(), audit, {
      credentialSecret,
    });
    const created = await registry.create({
      actorUserId: ownerId,
      actorLabel: "admin",
      actorPermissions: [PERMISSIONS.AUTOMATION_WEBHOOK_MANAGE],
      correlationId: "cor_create",
      url: "https://hooks.example.test/jobs",
    });
    expect(created.secret.length).toBeGreaterThanOrEqual(32);
    expect(created.url).toBe("https://hooks.example.test/jobs");
    const listed = await registry.list([PERMISSIONS.AUTOMATION_WEBHOOK_MANAGE]);
    expect(listed).toHaveLength(1);
    expect(listed[0]).not.toHaveProperty("secret");
    expect(JSON.stringify(listed)).not.toContain(created.secret);
    expect(JSON.stringify(audit.events)).not.toContain(created.secret);
  });

  it("audits a delete with the acting user", async () => {
    const audit = new MemoryWebhookAuditSink();
    const registry = new WebhookRegistry(new MemoryWebhookStore(), audit, {
      credentialSecret,
    });
    const manage = [PERMISSIONS.AUTOMATION_WEBHOOK_MANAGE];
    const created = await registry.create({
      actorUserId: ownerId,
      actorLabel: "admin",
      actorPermissions: manage,
      correlationId: "cor_create",
      url: "https://hooks.example.test/jobs",
    });
    await registry.delete(created.id, manage, {
      actorUserId: ownerId,
      audit: { actorLabel: "admin", correlationId: "cor_delete" },
    });
    expect(audit.events.map((event) => event.action)).toEqual([
      "automation.webhook.created",
      "automation.webhook.deleted",
    ]);
    expect(audit.events[1]).toMatchObject({
      actorId: ownerId,
      actorLabel: "admin",
      targetId: created.id,
      correlationId: "cor_delete",
      metadata: { url: "https://hooks.example.test/jobs" },
    });
    expect(JSON.stringify(audit.events)).not.toContain(created.secret);
  });
});

describe("webhook dispatcher", () => {
  it("retries with backoff until the receiver accepts the signed body", async () => {
    const store = new MemoryWebhookStore();
    const registry = new WebhookRegistry(store, new MemoryWebhookAuditSink(), {
      credentialSecret,
    });
    const created = await registry.create({
      actorUserId: ownerId,
      actorLabel: "admin",
      actorPermissions: [PERMISSIONS.AUTOMATION_WEBHOOK_MANAGE],
      correlationId: "cor_retry",
      url: "https://hooks.example.test/jobs",
    });
    const posts: Array<{
      headers: Record<string, string>;
      body: string;
    }> = [];
    let calls = 0;
    let now = Date.parse("2026-09-20T12:00:00.000Z");
    const dispatcher = new WebhookDispatcher(store, {
      credentialSecret,
      now: () => new Date(now),
      lookup: async () => [{ address: "1.1.1.1", family: 4 }],
      fetch: async (_url, init) => {
        calls += 1;
        posts.push({ headers: init.headers, body: init.body });
        return { status: calls === 1 ? 503 : 200 };
      },
    });
    const enqueued = await dispatcher.enqueueJob({
      id: "00000000-0000-4000-8000-0000000000b1",
      status: "succeeded",
      actorUserId: ownerId,
      ownerUserId: ownerId,
      actionJson: {},
      idempotencyKey: null,
      errorCode: null,
      startedAt: new Date(now).toISOString(),
      finishedAt: new Date(now).toISOString(),
      createdAt: new Date(now).toISOString(),
    });
    expect(enqueued).toBe(1);
    expect(await dispatcher.tick()).toBe(0);
    expect(calls).toBe(1);
    const first = [...store.deliveries.values()][0] as WebhookDeliveryRecord;
    expect(first.status).toBe("pending");
    expect(first.attempt).toBe(1);
    now = Date.parse(first.nextAttemptAt);
    expect(await dispatcher.tick()).toBe(1);
    expect(calls).toBe(2);
    const delivered = [...store.deliveries.values()][0];
    expect(delivered?.status).toBe("delivered");
    const second = posts[1];
    expect(second).toBeTruthy();
    expect(
      verifyWebhookSignature(
        created.secret,
        second!.body,
        second!.headers["x-redroid-signature"] ?? null,
      ),
    ).toBe(true);
    expect(second!.headers["idempotency-key"]).toBe(first.idempotencyKey);
    expect(
      verifyWebhookSignature(
        created.secret,
        `${second!.body} `,
        second!.headers["x-redroid-signature"] ?? null,
      ),
    ).toBe(false);
  });
});

describe("T24 job REST webhook HTTP", () => {
  it("lets a token submit a job, receive a signed callback, and download the artifact", async () => {
    const password = "correct horse battery staple";
    const scopes = [
      PERMISSIONS.AUTOMATION_WEBHOOK_MANAGE,
      PERMISSIONS.AUTOMATION_JOB_RUN,
      PERMISSIONS.AUTOMATION_JOB_VIEW,
      PERMISSIONS.AUTOMATION_ARTIFACT_DOWNLOAD,
      PERMISSIONS.CONTROL_APP_INSTALL,
    ];
    const user: AuthUser = {
      id: randomUUID(),
      username: "ci-bot",
      email: "ci-bot@example.invalid",
      nickname: "CI",
      passwordHash: await hashPassword(password),
      status: "active",
      authzVersion: 1,
      passwordChangeRequired: false,
      roles: ["super_admin"],
      permissions: scopes,
    };
    const occupancy = new MemoryOccupancy();
    const jobStore = new MemoryAutomationStore(occupancy);
    const artifacts = new ArtifactRegistry(
      new MemoryArtifactStore(),
      new MemoryArtifactBlobStore(),
    );
    const webhookStore = new MemoryWebhookStore();
    const received: Array<{
      headers: Record<string, string>;
      body: string;
    }> = [];
    const hookServer = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        const headers: Record<string, string> = {};
        for (const [key, value] of Object.entries(request.headers)) {
          if (typeof value === "string") headers[key] = value;
        }
        received.push({
          headers,
          body: Buffer.concat(chunks).toString("utf8"),
        });
        response.writeHead(200);
        response.end("ok");
      });
    });
    await new Promise<void>((resolve) =>
      hookServer.listen(0, "127.0.0.1", resolve),
    );
    const hookPort = (hookServer.address() as AddressInfo).port;
    const dispatcher = new WebhookDispatcher(webhookStore, {
      credentialSecret,
      lookup: async () => [{ address: "1.1.1.1", family: 4 }],
      artifacts,
      fetch: async (_url, init) => {
        const response = await fetch(`http://127.0.0.1:${hookPort}/jobs`, {
          method: init.method,
          headers: init.headers,
          body: init.body,
        });
        return { status: response.status };
      },
    });
    const engine = new AutomationEngine(
      jobStore,
      occupancy,
      { maxConcurrentJobs: 8, maxDevicesPerHost: 2 },
      {
        async execute(task) {
          await artifacts.put({
            jobId: task.jobId,
            taskRunId: task.id,
            kind: "shell",
            fileName: "pm-path.txt",
            contentType: "text/plain; charset=utf-8",
            bytes: Buffer.from("package:/system/app/Settings/Settings.apk"),
          });
        },
      },
      undefined,
      async (job) => {
        await dispatcher.enqueueJob(job);
        await dispatcher.tick();
      },
    );
    const repository = new MemoryAuthRepository([user], []);
    const apiToken = `rdp_${createOpaqueSecret()}`;
    repository.seedApiToken(user.id, hashOpaqueSecret(apiToken), scopes);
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
      webhookRegistry: new WebhookRegistry(
        webhookStore,
        new MemoryWebhookAuditSink(),
        { credentialSecret },
      ),
      allowedOrigins: ["https://platform.test"],
      allowedHosts: ["platform.test"],
    });

    const exchanged = await app.request(
      "https://platform.test/api/v1/auth/api-token-session",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiToken}`,
          Host: "platform.test",
        },
      },
    );
    expect(exchanged.status).toBe(201);
    const session = (await exchanged.json()) as {
      data: { sessionToken: string };
    };
    const bearer = {
      Authorization: `Bearer ${session.data.sessionToken}`,
      Host: "platform.test",
    };

    const createdHook = await app.request(
      "https://platform.test/api/v1/automation/webhooks",
      {
        method: "POST",
        headers: {
          ...bearer,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ url: "https://hooks.example.test/jobs" }),
      },
    );
    expect(createdHook.status).toBe(201);
    const hookBody = (await createdHook.json()) as {
      data: { secret: string; id: string };
    };
    const webhookSecret = hookBody.data.secret;

    const submitted = await app.request(
      "https://platform.test/api/v1/automation/jobs",
      {
        method: "POST",
        headers: {
          ...bearer,
          "Content-Type": "application/json",
          "Idempotency-Key": "ci-job-1",
        },
        body: JSON.stringify({
          instanceIds: ["instance-1"],
          action: {
            type: "app.install",
            contentId: "11111111-1111-4111-8111-111111111111",
          },
        }),
      },
    );
    expect(submitted.status).toBe(201);
    expect(await engine.tick()).toBe(1);
    expect(received).toHaveLength(1);
    const callback = received[0]!;
    expect(
      verifyWebhookSignature(
        webhookSecret,
        callback.body,
        callback.headers["x-redroid-signature"] ?? null,
      ),
    ).toBe(true);
    const payload = JSON.parse(callback.body) as {
      event: string;
      artifacts: Array<{ id: string }>;
    };
    expect(payload.event).toBe("job.succeeded");
    const artifactId = payload.artifacts[0]?.id;
    expect(artifactId).toBeTruthy();
    const download = await app.request(
      `https://platform.test/api/v1/automation/artifacts/${artifactId}/content`,
      { headers: bearer },
    );
    expect(download.status).toBe(200);
    expect(await download.text()).toContain("Settings.apk");
    hookServer.close();
  });
});
