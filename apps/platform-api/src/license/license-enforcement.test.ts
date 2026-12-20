import { randomUUID } from "node:crypto";

import { ControllerClient } from "@redroid/controller-client";
import {
  MOBILE_SCOPES,
  mobileLoginResponseSchema,
  PERMISSIONS,
  type LicenseFeature,
  type LicensePayload,
} from "@redroid/shared";
import { describe, expect, it, vi } from "vitest";

import { createPlatformApp } from "../app.js";
import { hashPassword } from "../auth/crypto.js";
import type { AuthUser } from "../auth/model.js";
import { MemoryAuthRepository } from "../auth/memory-repository.js";
import { AuthService } from "../auth/service.js";
import type { AgentRunRegistry } from "../automation/agent-runs.js";
import type { AutomationEngine } from "../automation/engine.js";
import type { Phase3Service } from "../phase3/service.js";
import { signLicenseFile } from "./license-file.js";
import { generateLicenseTestKeys } from "./license-test-keys.js";
import { LicenseService, MemoryLicenseStore } from "./license-service.js";

const DEPLOYMENT = "11111111-1111-4111-8111-111111111111";
const DAY_MS = 86_400_000;
const SESSION_ID = "55555555-5555-4555-8555-555555555555";

const keys = generateLicenseTestKeys();

function payload(overrides: Partial<LicensePayload> = {}): LicensePayload {
  return {
    schema: 1,
    licenseId: "22222222-2222-4222-8222-222222222222",
    deploymentId: DEPLOYMENT,
    customer: "Acme",
    edition: "professional",
    features: ["mobile", "mobile.tools", "automation", "agent"],
    maxInstances: 5,
    maxMobileDevices: 3,
    issuedAt: "2026-01-01T00:00:00.000Z",
    expiresAt: "2026-06-01T00:00:00.000Z",
    supportUntil: "2027-01-01T00:00:00.000Z",
    ...overrides,
  };
}

async function licensed(options?: {
  features?: LicenseFeature[];
  maxInstances?: number;
  maxMobileDevices?: number;
  mobileDevices?: number;
  expired?: boolean;
}) {
  const now = {
    current: new Date("2026-01-15T00:00:00.000Z"),
  };
  const store = new MemoryLicenseStore(DEPLOYMENT);
  store.mobileDevices = options?.mobileDevices ?? 0;
  const service = new LicenseService(store, {
    publicKey: keys.publicKey,
    now: () => now.current,
  });
  await service.importLicense(
    signLicenseFile(
      payload({
        features: options?.features ?? payload().features,
        maxInstances: options?.maxInstances ?? 5,
        maxMobileDevices: options?.maxMobileDevices ?? 3,
      }),
      keys.privateKey,
    ),
    { userId: randomUUID(), label: "admin" },
    {
      requestId: "req-license",
      correlationId: "cor-license",
      ipHash: null,
      userAgentSummary: null,
    },
  );
  if (options?.expired)
    now.current = new Date(Date.parse("2026-06-01T00:00:00.000Z") + 8 * DAY_MS);
  return Object.assign(service, { memoryStore: store });
}

async function userWith(
  permissions: AuthUser["permissions"],
): Promise<AuthUser> {
  return {
    id: randomUUID(),
    username: "license-user",
    email: "license-user@example.invalid",
    nickname: "执法测试",
    passwordHash: await hashPassword("correct horse battery staple"),
    status: "active",
    authzVersion: 1,
    passwordChangeRequired: false,
    roles: ["super_admin"],
    permissions,
  };
}

function phase3Stub(): Phase3Service {
  return {
    listControlSessions: vi.fn(async () => []),
    acquireControl: vi.fn(async () => ({
      id: SESSION_ID,
      userId: "66666666-6666-4666-8666-666666666666",
      instanceId: "ins-one",
      status: "active",
      startedAt: "2026-01-15T00:00:00.000Z",
      lastHeartbeatAt: null,
      releasedAt: null,
      reason: null,
      capabilities: { control: "supported", dataPlane: "phase4-pending" },
    })),
    releaseControl: vi.fn(async () => undefined),
    issueTicket: vi.fn(async () => ({
      value: "t".repeat(32),
      expiresAt: "2026-01-15T00:01:00.000Z",
      dataPlane: "redroid-control-v1",
      protocol: "redroid-control-v1",
      websocketPath: `/ws/v1/control/${SESSION_ID}`,
      capabilities: ["screen"],
    })),
  } as unknown as Phase3Service;
}

async function appFor(input: {
  license: LicenseService;
  permissions: AuthUser["permissions"];
  controller?: ControllerClient;
  phase3?: Phase3Service;
  automation?: AutomationEngine;
  agent?: AgentRunRegistry;
  bridgeServiceKey?: string;
}) {
  const admin = await userWith(input.permissions);
  const repository = new MemoryAuthRepository([admin], []);
  const app = createPlatformApp({
    authService: new AuthService(repository, {
      idleTtlMs: 30 * 60_000,
      absoluteTtlMs: 8 * 60 * 60_000,
      loginRateLimitWindowMs: 15 * 60_000,
      loginRateLimitMaxAttempts: 5,
      loginRateLimitBlockMs: 15 * 60_000,
    }),
    operations: repository,
    licenseService: input.license,
    controllerClient: input.controller,
    controllerReadEnabled: Boolean(input.controller),
    controllerWriteEnabled: Boolean(input.controller),
    phase3Service: input.phase3,
    automationEngine: input.automation,
    agentRunRegistry: input.agent,
    bridgeServiceKey: input.bridgeServiceKey,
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
  const body = (await login.json()) as { data: { csrfToken: string } };
  const cookie = (login.headers.get("set-cookie") ?? "").split(";", 1)[0] ?? "";
  return {
    app,
    cookie,
    csrf: body.data.csrfToken,
    admin,
  };
}

function browser(cookie: string, csrf: string): Record<string, string> {
  return {
    Host: "platform.test",
    Origin: "https://platform.test",
    Cookie: cookie,
    "x-csrf-token": csrf,
    "Content-Type": "application/json",
  };
}

function listedInstance(id: string, observedState: string) {
  return {
    id,
    displayName: id,
    logicalSerial: `redroid-${id}`,
    desiredState: observedState === "deleted" ? "deleted" : "running",
    observedState,
    healthState: "healthy",
    publicationState: "unpublished",
    publish: false,
    adbPort: 56000,
    dataPath: `/data/${id}`,
    projectId: 20000,
    updatedAt: "2026-08-10T00:00:00.000Z",
  };
}

function controller(instances: ReturnType<typeof listedInstance>[]) {
  const created: string[] = [];
  const client = new ControllerClient({
    baseUrl: "http://controller.invalid",
    bearerToken: "fixture-token",
    platformSigningKey: "platform-signing-key-0123456789abcdef",
    fetch: (input, init) => {
      const method = init?.method ?? "GET";
      if (method === "GET" && String(input).endsWith("/api/v1/instances"))
        return Promise.resolve(Response.json({ instances }, { status: 200 }));
      if (method === "POST") {
        created.push(String(input));
        return Promise.resolve(
          Response.json(
            {
              instanceId: "ins-new",
              operationId: "op-new",
              displayName: "n",
              logicalSerial: "redroid-ins-new",
              adbPort: 56010,
              projectId: 20001,
              dataPath: "/data/ins-new",
            },
            { status: 202 },
          ),
        );
      }
      return Promise.resolve(new Response("missing", { status: 500 }));
    },
  });
  return { client, created };
}

const createBody = JSON.stringify({
  imageId: "android-14",
  resourceProfileId: "standard",
  publish: true,
});

describe("license enforcement", () => {
  it("rejects a new instance at the ceiling and allows one under it", async () => {
    const license = await licensed({ maxInstances: 2 });
    const permissions = [PERMISSIONS.CLOUD_INSTANCE_CREATE];
    const full = controller([
      listedInstance("ins-a", "available"),
      listedInstance("ins-b", "available"),
      listedInstance("ins-old", "deleted"),
    ]);
    const blocked = await appFor({
      license,
      permissions,
      controller: full.client,
    });
    const denied = await blocked.app.request(
      "https://platform.test/api/v1/controller/instances",
      {
        method: "POST",
        headers: {
          ...browser(blocked.cookie, blocked.csrf),
          "idempotency-key": "create-full",
        },
        body: createBody,
      },
    );
    expect(denied.status).toBe(409);
    expect(
      ((await denied.json()) as { error: { code: string } }).error.code,
    ).toBe("LICENSE_INSTANCE_LIMIT");
    expect(full.created).toEqual([]);

    const room = controller([
      listedInstance("ins-a", "available"),
      listedInstance("ins-old", "deleted"),
    ]);
    const allowed = await appFor({
      license,
      permissions,
      controller: room.client,
    });
    const created = await allowed.app.request(
      "https://platform.test/api/v1/controller/instances",
      {
        method: "POST",
        headers: {
          ...browser(allowed.cookie, allowed.csrf),
          "idempotency-key": "create-room",
        },
        body: createBody,
      },
    );
    expect(created.status, await created.clone().text()).toBe(202);
    expect(room.created).toHaveLength(1);
  });

  it("blocks new control sessions and instances after grace, and still serves reads and release", async () => {
    const license = await licensed({ expired: true });
    const phase3 = phase3Stub();
    const session = await appFor({
      license,
      permissions: [
        PERMISSIONS.CONTROL_SESSION_OPEN,
        PERMISSIONS.CONTROL_SESSION_LIST,
        PERMISSIONS.CONTROL_SESSION_RELEASE_OWN,
        PERMISSIONS.SYSTEM_LICENSE_VIEW,
        PERMISSIONS.CLOUD_INSTANCE_CREATE,
      ],
      phase3,
      controller: controller([]).client,
    });
    const open = await session.app.request(
      "https://platform.test/api/v1/control-sessions",
      {
        method: "POST",
        headers: {
          ...browser(session.cookie, session.csrf),
          "idempotency-key": "open-expired",
        },
        body: JSON.stringify({
          instanceId: "ins-one",
          mode: "control",
          requestedCapabilities: ["screen"],
        }),
      },
    );
    expect(open.status).toBe(403);
    expect(
      ((await open.json()) as { error: { code: string } }).error.code,
    ).toBe("LICENSE_EXPIRED");
    expect(phase3.acquireControl).not.toHaveBeenCalled();

    const create = await session.app.request(
      "https://platform.test/api/v1/controller/instances",
      {
        method: "POST",
        headers: {
          ...browser(session.cookie, session.csrf),
          "idempotency-key": "create-expired",
        },
        body: createBody,
      },
    );
    expect(create.status).toBe(403);
    expect(
      ((await create.json()) as { error: { code: string } }).error.code,
    ).toBe("LICENSE_EXPIRED");

    const listed = await session.app.request(
      "https://platform.test/api/v1/control-sessions",
      { headers: { Host: "platform.test", Cookie: session.cookie } },
    );
    expect(listed.status).toBe(200);
    const licenseStatus = await session.app.request(
      "https://platform.test/api/v1/license",
      { headers: { Host: "platform.test", Cookie: session.cookie } },
    );
    expect(licenseStatus.status).toBe(200);
    expect(
      ((await licenseStatus.json()) as { data: { state: string } }).data.state,
    ).toBe("expired");
    const released = await session.app.request(
      `https://platform.test/api/v1/control-sessions/${SESSION_ID}`,
      {
        method: "DELETE",
        headers: browser(session.cookie, session.csrf),
      },
    );
    expect(released.status).toBe(200);
    expect(phase3.releaseControl).toHaveBeenCalled();
  });

  it("allows a control session while the license is inside its window", async () => {
    const license = await licensed();
    const phase3 = phase3Stub();
    const session = await appFor({
      license,
      permissions: [PERMISSIONS.CONTROL_SESSION_OPEN],
      phase3,
    });
    const open = await session.app.request(
      "https://platform.test/api/v1/control-sessions",
      {
        method: "POST",
        headers: {
          ...browser(session.cookie, session.csrf),
          "idempotency-key": "open-ok",
        },
        body: JSON.stringify({
          instanceId: "ins-one",
          mode: "control",
          requestedCapabilities: ["screen"],
        }),
      },
    );
    expect(open.status, await open.clone().text()).toBe(201);
    expect(phase3.acquireControl).toHaveBeenCalled();
  });

  it("rejects mobile login without the feature or at the device ceiling, and allows one under it", async () => {
    const missing = await licensed({ features: ["automation"] });
    const deniedApp = await appFor({
      license: missing,
      permissions: [...MOBILE_SCOPES],
    });
    const denied = await deniedApp.app.request(
      "https://platform.test/api/v1/auth/mobile/login",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Host: "platform.test" },
        body: JSON.stringify({
          username: "license-user",
          password: "correct horse battery staple",
          deviceName: "Pixel",
          platform: "android",
        }),
      },
    );
    expect(denied.status).toBe(403);
    expect(
      ((await denied.json()) as { error: { code: string } }).error.code,
    ).toBe("LICENSE_FEATURE_DISABLED");

    const full = await licensed({ maxMobileDevices: 1, mobileDevices: 1 });
    const fullApp = await appFor({
      license: full,
      permissions: [...MOBILE_SCOPES],
    });
    const limited = await fullApp.app.request(
      "https://platform.test/api/v1/auth/mobile/login",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Host: "platform.test" },
        body: JSON.stringify({
          username: "license-user",
          password: "correct horse battery staple",
          deviceName: "Pixel",
          platform: "android",
        }),
      },
    );
    expect(limited.status).toBe(409);
    expect(
      ((await limited.json()) as { error: { code: string } }).error.code,
    ).toBe("LICENSE_MOBILE_DEVICE_LIMIT");

    const open = await licensed({ maxMobileDevices: 2, mobileDevices: 1 });
    const openApp = await appFor({
      license: open,
      permissions: [...MOBILE_SCOPES],
    });
    const accepted = await openApp.app.request(
      "https://platform.test/api/v1/auth/mobile/login",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Host: "platform.test" },
        body: JSON.stringify({
          username: "license-user",
          password: "correct horse battery staple",
          deviceName: "Pixel",
          platform: "android",
        }),
      },
    );
    expect(accepted.status, await accepted.clone().text()).toBe(200);
  });

  it("a sign-in from the same phone replaces its earlier token instead of taking a slot", async () => {
    const license = await licensed({ maxMobileDevices: 1 });
    const { app } = await appFor({ license, permissions: [...MOBILE_SCOPES] });
    const mobileLogin = (
      deviceName: string,
      password = "correct horse battery staple",
    ) =>
      app.request("https://platform.test/api/v1/auth/mobile/login", {
        method: "POST",
        headers: { "Content-Type": "application/json", Host: "platform.test" },
        body: JSON.stringify({
          username: "license-user",
          password,
          deviceName,
          platform: "android",
        }),
      });

    const first = await mobileLogin("Pixel 5");
    expect(first.status, await first.clone().text()).toBe(200);
    const before = mobileLoginResponseSchema.parse(await first.json());
    // The store counts live mobile tokens; the Pixel now holds the only slot.
    license.memoryStore.mobileDevices = 1;

    const wrongPassword = await mobileLogin("Pixel 5", "not the password");
    expect(wrongPassword.status).toBe(401);

    const otherPhone = await mobileLogin("Galaxy S24");
    expect(otherPhone.status).toBe(409);
    expect(
      ((await otherPhone.json()) as { error: { code: string } }).error.code,
    ).toBe("LICENSE_MOBILE_DEVICE_LIMIT");

    const again = await mobileLogin("Pixel 5");
    expect(again.status, await again.clone().text()).toBe(200);
    const after = mobileLoginResponseSchema.parse(await again.json());
    expect(after.apiToken.id).not.toBe(before.apiToken.id);

    const oldExchange = await app.request(
      "https://platform.test/api/v1/auth/api-token-session",
      {
        method: "POST",
        headers: {
          Host: "platform.test",
          Authorization: `Bearer ${before.apiToken.token}`,
        },
      },
    );
    expect(oldExchange.status).toBe(401);
    const oldSession = await app.request(
      "https://platform.test/api/v1/profile",
      {
        headers: {
          Host: "platform.test",
          Authorization: `Bearer ${before.session.token}`,
        },
      },
    );
    expect(oldSession.status).toBe(401);
    const newSession = await app.request(
      "https://platform.test/api/v1/profile",
      {
        headers: {
          Host: "platform.test",
          Authorization: `Bearer ${after.session.token}`,
        },
      },
    );
    expect(newSession.status).toBe(200);
  });

  it("gates automation, agent, and tool tickets on the licensed features", async () => {
    const narrow = await licensed({ features: ["mobile"] });
    const phase3 = phase3Stub();
    const automation = {
      listJobs: vi.fn(async () => []),
    } as unknown as AutomationEngine;
    const agent = {
      list: vi.fn(async () => []),
    } as unknown as AgentRunRegistry;
    const blocked = await appFor({
      license: narrow,
      permissions: [
        PERMISSIONS.AUTOMATION_JOB_VIEW,
        PERMISSIONS.AGENT_RUN_VIEW,
        PERMISSIONS.CONTROL_SESSION_OPEN,
      ],
      phase3,
      automation,
      agent,
    });
    const jobs = await blocked.app.request(
      "https://platform.test/api/v1/automation/jobs",
      { headers: { Host: "platform.test", Cookie: blocked.cookie } },
    );
    expect(jobs.status).toBe(403);
    expect(
      ((await jobs.json()) as { error: { code: string } }).error.code,
    ).toBe("LICENSE_FEATURE_DISABLED");
    const runs = await blocked.app.request(
      "https://platform.test/api/v1/agent/runs",
      { headers: { Host: "platform.test", Cookie: blocked.cookie } },
    );
    expect(runs.status).toBe(403);
    const tool = await blocked.app.request(
      `https://platform.test/api/v1/control-sessions/${SESSION_ID}/ticket`,
      {
        method: "POST",
        headers: browser(blocked.cookie, blocked.csrf),
        body: JSON.stringify({ capabilities: ["apps.install"] }),
      },
    );
    expect(tool.status).toBe(403);
    expect(
      ((await tool.json()) as { error: { code: string } }).error.code,
    ).toBe("LICENSE_FEATURE_DISABLED");
    const screen = await blocked.app.request(
      `https://platform.test/api/v1/control-sessions/${SESSION_ID}/ticket`,
      {
        method: "POST",
        headers: browser(blocked.cookie, blocked.csrf),
        body: JSON.stringify({ capabilities: ["screen"] }),
      },
    );
    expect(screen.status, await screen.clone().text()).toBe(201);

    const wide = await licensed();
    const allowed = await appFor({
      license: wide,
      permissions: [
        PERMISSIONS.AUTOMATION_JOB_VIEW,
        PERMISSIONS.AGENT_RUN_VIEW,
        PERMISSIONS.CONTROL_SESSION_OPEN,
      ],
      phase3: phase3Stub(),
      automation,
      agent,
    });
    const jobsOk = await allowed.app.request(
      "https://platform.test/api/v1/automation/jobs",
      { headers: { Host: "platform.test", Cookie: allowed.cookie } },
    );
    expect(jobsOk.status).toBe(200);
    const runsOk = await allowed.app.request(
      "https://platform.test/api/v1/agent/runs",
      { headers: { Host: "platform.test", Cookie: allowed.cookie } },
    );
    expect(runsOk.status).toBe(200);
    const toolOk = await allowed.app.request(
      `https://platform.test/api/v1/control-sessions/${SESSION_ID}/ticket`,
      {
        method: "POST",
        headers: browser(allowed.cookie, allowed.csrf),
        body: JSON.stringify({ capabilities: ["apps.install"] }),
      },
    );
    expect(toolOk.status, await toolOk.clone().text()).toBe(201);
    // 2.0.2 Apps posted no body and no content type: that was a 500.
    const { "Content-Type": _omitted, ...noBody } = browser(
      allowed.cookie,
      allowed.csrf,
    );
    const bare = await allowed.app.request(
      `https://platform.test/api/v1/control-sessions/${SESSION_ID}/ticket`,
      { method: "POST", headers: noBody },
    );
    expect(bare.status, await bare.clone().text()).toBe(400);
  });

  it("a ticketless bridge consume is CONTROL_TICKET_INVALID, not a 500", async () => {
    const key = "k".repeat(48);
    const { app } = await appFor({
      license: await licensed(),
      permissions: [PERMISSIONS.CONTROL_SESSION_OPEN],
      phase3: phase3Stub(),
      bridgeServiceKey: key,
    });
    const consumed = await app.request(
      "https://platform.test/internal/v1/control-tickets:consume",
      {
        method: "POST",
        headers: {
          Host: "platform.test",
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          ticket: "",
          sessionId: SESSION_ID,
          webSessionToken: "w".repeat(40),
        }),
      },
    );
    expect(consumed.status, await consumed.clone().text()).toBe(401);
    expect(
      ((await consumed.json()) as { error: { code: string } }).error.code,
    ).toBe("CONTROL_TICKET_INVALID");
  });
});
