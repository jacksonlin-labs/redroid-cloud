import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import {
  PERMISSIONS,
  apiErrorSchema,
  authContextSchema,
} from "@redroid/shared";
import { ControllerClient } from "@redroid/controller-client";
import { beforeAll, describe, expect, it, vi } from "vitest";

import {
  controlAuditActionSchema,
  createOpenApiDocument,
  createPlatformApp,
} from "./app.js";
import { hashPassword } from "./auth/crypto.js";
import { MemoryAuthRepository } from "./auth/memory-repository.js";
import type { AuthUser } from "./auth/model.js";
import { AuthService } from "./auth/service.js";
import type { PlatformOperations } from "./operations.js";
import { BridgeClient } from "./phase3/bridge-client.js";
import { Phase3Service } from "./phase3/service.js";

const user: AuthUser = {
  id: randomUUID(),
  username: "phase1-admin",
  email: "phase1-admin@example.invalid",
  nickname: "平台管理员",
  passwordHash: "",
  status: "active",
  authzVersion: 1,
  passwordChangeRequired: false,
  roles: ["super_admin"],
  permissions: [PERMISSIONS.DASHBOARD_VIEW, PERMISSIONS.SYSTEM_ROLE_LIST],
};
const targetUser: AuthUser = {
  id: randomUUID(),
  username: "phase1-user",
  email: "phase1-user@example.invalid",
  nickname: "普通用户",
  passwordHash: "",
  status: "active",
  authzVersion: 1,
  passwordChangeRequired: false,
  roles: ["developer"],
  permissions: [PERMISSIONS.DASHBOARD_VIEW],
};

beforeAll(async () => {
  user.passwordHash = await hashPassword("correct horse battery staple");
  targetUser.passwordHash = await hashPassword("target horse battery staple");
});

describe("Phase 5 control audit action contract", () => {
  it("accepts every Phase 5 success and fail-closed action without content fields", () => {
    for (const action of [
      "stf.control.logcat-start",
      "stf.control.logcat-stop",
      "stf.control.logcat-clear-view",
      "stf.control.logcat-export",
      "stf.control.screenshot-capture",
      "stf.control.screenshot-list",
      "stf.control.screenshot-clear",
      "stf.control.file-list",
      "stf.control.file-download",
      "stf.control.file-upload",
      "stf.control.file-store",
      "stf.control.android-power-off",
      "stf.control.settings-shortcut",
      "stf.control.advanced-input",
      "stf.control.port-forward-list",
      "stf.control.port-forward-create",
      "stf.control.port-forward-remove",
      "stf.control.android-reboot",
      "stf.control.device-setting",
      "stf.control.store-account-list",
      "stf.control.store-account-remove",
      "stf.control.store-account-add",
      "stf.control.stream-open",
      "stf.control.stream-close",
    ])
      expect(controlAuditActionSchema.parse(action)).toBe(action);
  });
});

const createTestApp = (
  controllerClient?: ControllerClient,
  adminPermissions?: AuthUser["permissions"],
  controllerWriteEnabled = false,
  controllerControlBarrierEnabled = controllerWriteEnabled,
  phase3Service?: Phase3Service,
) => {
  const localAdmin = {
    ...user,
    roles: [...user.roles],
    permissions: adminPermissions ?? [
      PERMISSIONS.DASHBOARD_VIEW,
      PERMISSIONS.SYSTEM_ROLE_LIST,
      PERMISSIONS.SYSTEM_ROLE_CREATE,
      PERMISSIONS.SYSTEM_ROLE_UPDATE,
      PERMISSIONS.SYSTEM_ROLE_ASSIGN_PERMISSION,
      PERMISSIONS.SYSTEM_USER_LIST,
      PERMISSIONS.SYSTEM_USER_CREATE,
      PERMISSIONS.SYSTEM_USER_DISABLE,
      PERMISSIONS.SYSTEM_USER_UPDATE,
      PERMISSIONS.SYSTEM_USER_DELETE,
      PERMISSIONS.SYSTEM_USER_ASSIGN_ROLE,
      PERMISSIONS.SYSTEM_USER_RESET_PASSWORD,
      PERMISSIONS.SYSTEM_MENU_LIST,
      PERMISSIONS.SYSTEM_MENU_CREATE,
      PERMISSIONS.SYSTEM_MENU_UPDATE,
      PERMISSIONS.SYSTEM_AUDIT_LIST,
      PERMISSIONS.SYSTEM_LOGIN_LOG_LIST,
      PERMISSIONS.CLOUD_INSTANCE_LIST,
      PERMISSIONS.CLOUD_INSTANCE_VIEW,
      PERMISSIONS.CLOUD_INSTANCE_CREATE,
      PERMISSIONS.CLOUD_INSTANCE_RENAME,
      PERMISSIONS.CLOUD_INSTANCE_RECONFIGURE,
      PERMISSIONS.CLOUD_INSTANCE_START,
      PERMISSIONS.CLOUD_INSTANCE_STOP,
      PERMISSIONS.CLOUD_INSTANCE_RESET,
      PERMISSIONS.CLOUD_INSTANCE_REBUILD,
      PERMISSIONS.CLOUD_INSTANCE_DELETE,
      PERMISSIONS.CLOUD_INSTANCE_RENEW,
      PERMISSIONS.CATALOG_IMAGE_LIST,
      PERMISSIONS.CATALOG_SPEC_LIST,
      PERMISSIONS.CATALOG_NETWORK_LIST,
      PERMISSIONS.OPS_OPERATION_LIST,
      PERMISSIONS.OPS_OPERATION_CANCEL,
      PERMISSIONS.OPS_CLEANUP_LIST,
      PERMISSIONS.OPS_CLEANUP_REQUEUE,
      PERMISSIONS.CLOUD_GROUP_LIST,
      PERMISSIONS.CLOUD_GROUP_VIEW,
      PERMISSIONS.CLOUD_GROUP_CREATE,
      PERMISSIONS.CLOUD_GROUP_UPDATE,
      PERMISSIONS.CLOUD_GROUP_DELETE,
      PERMISSIONS.CLOUD_BOOKING_LIST,
      PERMISSIONS.CONTROL_SESSION_LIST,
      PERMISSIONS.CONTROL_SESSION_OPEN,
      PERMISSIONS.CONTROL_SESSION_RELEASE_OWN,
      PERMISSIONS.CONTROL_SESSION_RELEASE_ANY,
      PERMISSIONS.SYSTEM_ADB_KEY_LIST,
      PERMISSIONS.SYSTEM_ADB_KEY_CREATE,
    ],
  };
  const localTarget = {
    ...targetUser,
    roles: [...targetUser.roles],
    permissions: [...targetUser.permissions],
  };
  const repository = new MemoryAuthRepository(
    [localAdmin, localTarget],
    [
      {
        id: randomUUID(),
        type: "page",
        nameKey: "nav.dashboard",
        path: "/",
        icon: null,
        permissionCode: PERMISSIONS.DASHBOARD_VIEW,
        activeMatch: null,
        children: [],
      },
    ],
  );
  repository.roles.push({
    id: randomUUID(),
    code: "developer",
    name: "测试/研发",
    description: null,
    status: "active",
    protected: false,
    permissionCodes: [PERMISSIONS.DASHBOARD_VIEW],
  });
  repository.menus.push({
    id: repository.navigation[0]!.id,
    parentId: null,
    type: "page",
    nameKey: "nav.dashboard",
    path: "/",
    permissionCode: PERMISSIONS.DASHBOARD_VIEW,
    sort: 10,
    visible: true,
  });
  const authService = new AuthService(repository, {
    idleTtlMs: 30 * 60_000,
    absoluteTtlMs: 8 * 60 * 60_000,
    loginRateLimitWindowMs: 15 * 60_000,
    loginRateLimitMaxAttempts: 5,
    loginRateLimitBlockMs: 15 * 60_000,
  });
  return {
    repository,
    localAdmin,
    localTarget,
    app: createPlatformApp({
      authService,
      operations: repository,
      controllerClient,
      controllerReadEnabled: Boolean(controllerClient),
      controllerWriteEnabled,
      controllerControlBarrier: controllerControlBarrierEnabled
        ? {
            assertNoActiveControl: async () => ({
              mode: "phase2-no-bridge" as const,
              activeSessions: 0 as const,
            }),
          }
        : undefined,
      phase3Service,
      allowedOrigins: ["https://platform.test"],
      allowedHosts: ["platform.test"],
    }),
  };
};

const cookiePair = (setCookie: string): string =>
  setCookie.split(";", 1)[0] ?? "";

describe("Phase 1 auth/session/RBAC integration", () => {
  it("enforces signed, CSRF-protected, idempotent Controller lifecycle writes with two-layer audit correlation", async () => {
    const calls: Array<{ method: string; path: string; headers: Headers }> = [];
    const controllerFetch = vi.fn((input: string, init: RequestInit) => {
      const url = new URL(input);
      const headers = new Headers(init.headers);
      calls.push({ method: init.method ?? "", path: url.pathname, headers });
      if (init.method === "GET")
        return Promise.resolve(
          new Response(
            JSON.stringify({
              id: "ins-one",
              displayName: "Android 14",
              logicalSerial: "redroid-ins-one",
              desiredState: "running",
              observedState: "available",
              healthState: "healthy",
              publicationState: "published",
              publish: true,
              adbPort: 56000,
              dataPath: "/srv/redroid/instances/ins-one/data",
              projectId: 20000,
              updatedAt: "2026-08-10T00:00:00Z",
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
      if (headers.get("Idempotency-Key") === "stop-ins-one-failed")
        return Promise.resolve(
          new Response(JSON.stringify({ error: { code: "INSTANCE_BUSY" } }), {
            status: 409,
            headers: { "Content-Type": "application/json" },
          }),
        );
      return Promise.resolve(
        new Response(
          JSON.stringify({
            operationId: "op-stop",
            instanceId: "ins-one",
            type: "stop",
            status: "queued",
          }),
          { status: 202, headers: { "Content-Type": "application/json" } },
        ),
      );
    });
    const { app, repository } = createTestApp(
      new ControllerClient({
        baseUrl: "http://controller.invalid",
        bearerToken: "fixture-token",
        platformSigningKey: "platform-signing-key-0123456789abcdef",
        now: () => new Date("2026-08-10T00:00:00Z"),
        fetch: controllerFetch,
      }),
      undefined,
      true,
    );
    const login = await app.request("https://platform.test/api/v1/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Host: "platform.test",
        Origin: "https://platform.test",
      },
      body: JSON.stringify({
        account: user.username,
        password: "correct horse battery staple",
      }),
    });
    const context = authContextSchema.parse(
      ((await login.json()) as { data: unknown }).data,
    );
    const mutation = () =>
      app.request(
        "https://platform.test/api/v1/controller/instances/ins-one/actions/stop",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Cookie: cookiePair(login.headers.get("set-cookie") ?? ""),
            Host: "platform.test",
            Origin: "https://platform.test",
            "X-CSRF-Token": context.csrfToken,
            "Idempotency-Key": "stop-ins-one-1",
            "X-Correlation-ID": "cor-lifecycle-1",
          },
          body: JSON.stringify({
            expectedUpdatedAt: "2026-08-10T00:00:00Z",
            confirm: "ins-one",
          }),
        },
      );
    expect((await mutation()).status).toBe(202);
    expect((await mutation()).status).toBe(202);
    const failedMutation = () =>
      app.request(
        "https://platform.test/api/v1/controller/instances/ins-one/actions/stop",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Cookie: cookiePair(login.headers.get("set-cookie") ?? ""),
            Host: "platform.test",
            Origin: "https://platform.test",
            "X-CSRF-Token": context.csrfToken,
            "Idempotency-Key": "stop-ins-one-failed",
            "X-Correlation-ID": "cor-lifecycle-failed",
          },
          body: JSON.stringify({
            expectedUpdatedAt: "2026-08-10T00:00:00Z",
            confirm: "ins-one",
          }),
        },
      );
    expect((await failedMutation()).status).toBe(409);
    const replayedFailure = await failedMutation();
    expect(replayedFailure.status).toBe(409);
    expect(apiErrorSchema.parse(await replayedFailure.json())).toMatchObject({
      error: {
        code: "CONTROLLER_OPERATION_FAILED",
        details: { controllerCode: "INSTANCE_BUSY" },
      },
    });
    expect(calls.filter(({ method }) => method === "POST")).toHaveLength(2);
    const signed = calls.find(({ method }) => method === "POST")!.headers;
    expect(signed.get("X-Redroid-Actor")).toBe(user.id);
    expect(signed.get("X-Redroid-Source")).toBe("platform");
    expect(signed.get("X-Redroid-Correlation-Id")).toBe("cor-lifecycle-1");
    expect(signed.get("X-Redroid-Signature")).toMatch(/^[0-9a-f]{64}$/);
    expect(repository.audits.map(({ action }) => action)).toEqual(
      expect.arrayContaining([
        "controller.instance.stop.requested",
        "controller.instance.stop",
      ]),
    );
  });

  it("fails Controller lifecycle writes closed across flag, browser boundary, permission, state, confirmation, and control barrier", async () => {
    const controllerFetch = vi.fn((input: string, init: RequestInit) => {
      if (init.method === "GET")
        return Promise.resolve(
          new Response(
            JSON.stringify({
              id: "ins-one",
              displayName: "Android 14",
              logicalSerial: "redroid-ins-one",
              desiredState: "running",
              observedState: "available",
              healthState: "healthy",
              publicationState: "published",
              publish: true,
              adbPort: 56000,
              dataPath: "/srv/redroid/instances/ins-one/data",
              projectId: 20000,
              updatedAt: "2026-08-10T00:00:00Z",
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
      return Promise.resolve(
        new Response(
          JSON.stringify({
            operationId: "op-stop",
            instanceId: "ins-one",
            type: "stop",
            status: "queued",
          }),
          { status: 202, headers: { "Content-Type": "application/json" } },
        ),
      );
    });
    const client = new ControllerClient({
      baseUrl: "http://controller.invalid",
      bearerToken: "fixture-token",
      platformSigningKey: "platform-signing-key-0123456789abcdef",
      fetch: controllerFetch,
    });
    const exercise = async (
      app: ReturnType<typeof createPlatformApp>,
      overrides: Record<string, string> = {},
      body: Record<string, unknown> = {
        expectedUpdatedAt: "2026-08-10T00:00:00Z",
        confirm: "ins-one",
      },
    ) => {
      const login = await app.request(
        "https://platform.test/api/v1/auth/login",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Host: "platform.test",
            Origin: "https://platform.test",
          },
          body: JSON.stringify({
            account: user.username,
            password: "correct horse battery staple",
          }),
        },
      );
      const context = authContextSchema.parse(
        ((await login.json()) as { data: unknown }).data,
      );
      return app.request(
        "https://platform.test/api/v1/controller/instances/ins-one/actions/stop",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Cookie: cookiePair(login.headers.get("set-cookie") ?? ""),
            Host: "platform.test",
            Origin: "https://platform.test",
            "X-CSRF-Token": context.csrfToken,
            "Idempotency-Key": `negative-${randomUUID()}`,
            ...overrides,
          },
          body: JSON.stringify(body),
        },
      );
    };

    expect((await exercise(createTestApp(client).app)).status).toBe(503);
    expect(
      (
        await exercise(createTestApp(client, undefined, true).app, {
          "X-CSRF-Token": "invalid-csrf-token-with-valid-schema-length-0000",
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await exercise(createTestApp(client, undefined, true).app, {
          Origin: "https://attacker.invalid",
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await exercise(createTestApp(client, undefined, true).app, {
          Host: "attacker.invalid",
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await exercise(
          createTestApp(client, [PERMISSIONS.DASHBOARD_VIEW], true).app,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await exercise(
          createTestApp(client, undefined, true).app,
          {},
          {
            expectedUpdatedAt: "2026-08-10T00:00:00Z",
            confirm: "wrong-instance",
          },
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await exercise(
          createTestApp(client, undefined, true).app,
          {},
          {
            expectedUpdatedAt: "2026-08-09T00:00:00Z",
            confirm: "ins-one",
          },
        )
      ).status,
    ).toBe(409);
    expect(
      (await exercise(createTestApp(client, undefined, true, false).app))
        .status,
    ).toBe(409);
    expect(
      controllerFetch.mock.calls.filter(([, init]) => init.method === "POST"),
    ).toHaveLength(0);
  });

  it("keeps Controller read integration fail-closed until explicitly enabled", async () => {
    const { app } = createTestApp();
    const login = await app.request("https://platform.test/api/v1/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Host: "platform.test",
        Origin: "https://platform.test",
      },
      body: JSON.stringify({
        account: user.username,
        password: "correct horse battery staple",
      }),
    });
    const response = await app.request(
      "https://platform.test/api/v1/controller/dashboard",
      {
        headers: { Cookie: cookiePair(login.headers.get("set-cookie") ?? "") },
      },
    );
    expect(response.status).toBe(503);
    expect(apiErrorSchema.parse(await response.json()).error.code).toBe(
      "FEATURE_DISABLED",
    );
  });

  it("adapts typed Controller filters and exposes operation detail through GET-only BFF routes", async () => {
    const operation = {
      id: "op-one",
      instanceId: "ins-one",
      type: "create",
      status: "running",
      currentStep: "docker_create",
      stepIndex: 2,
      attempt: 1,
      maxAttempts: 3,
      createdAt: "2026-08-10T00:00:00Z",
      updatedAt: "2026-08-10T00:01:00Z",
    };
    const controllerFetch = vi.fn((input: string, init: RequestInit) => {
      expect(init.method).toBe("GET");
      const url = new URL(input);
      const body =
        url.pathname === "/api/v1/operations/op-one"
          ? operation
          : url.pathname === "/api/v1/quarantines"
            ? { quarantines: [] }
            : { operations: [operation], total: 21, limit: 20, offset: 20 };
      return Promise.resolve(
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    });
    const { app } = createTestApp(
      new ControllerClient({
        baseUrl: "http://controller.invalid",
        bearerToken: "fixture-token",
        fetch: controllerFetch,
      }),
    );
    const login = await app.request("https://platform.test/api/v1/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Host: "platform.test",
        Origin: "https://platform.test",
      },
      body: JSON.stringify({
        account: user.username,
        password: "correct horse battery staple",
      }),
    });
    const headers = {
      Cookie: cookiePair(login.headers.get("set-cookie") ?? ""),
    };

    const list = await app.request(
      "https://platform.test/api/v1/controller/operations?page=2&pageSize=20&status=running&instanceId=ins-one",
      { headers },
    );
    expect(list.status).toBe(200);
    expect(await list.json()).toMatchObject({
      data: { operations: [{ id: "op-one" }] },
      pagination: { page: 2, pageSize: 20, total: 21 },
    });
    const detail = await app.request(
      "https://platform.test/api/v1/controller/operations/op-one",
      { headers },
    );
    expect(detail.status).toBe(200);
    expect(await detail.json()).toMatchObject({ data: { id: "op-one" } });
    const quarantines = await app.request(
      "https://platform.test/api/v1/controller/quarantines?status=failed",
      { headers },
    );
    expect(quarantines.status).toBe(200);

    expect(controllerFetch.mock.calls.map(([input]) => String(input))).toEqual([
      "http://controller.invalid/api/v1/operations?instanceId=ins-one&status=running&limit=20&offset=20",
      "http://controller.invalid/api/v1/operations/op-one",
      "http://controller.invalid/api/v1/quarantines?status=failed&limit=200",
    ]);
  });

  it("returns 502 when a Controller success response violates the typed contract", async () => {
    const { app } = createTestApp(
      new ControllerClient({
        baseUrl: "http://controller.invalid",
        bearerToken: "fixture-token",
        fetch: () =>
          Promise.resolve(
            new Response(JSON.stringify({ instances: [{ id: "bad id" }] }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            }),
          ),
      }),
    );
    const login = await app.request("https://platform.test/api/v1/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Host: "platform.test",
        Origin: "https://platform.test",
      },
      body: JSON.stringify({
        account: user.username,
        password: "correct horse battery staple",
      }),
    });
    const response = await app.request(
      "https://platform.test/api/v1/controller/instances",
      {
        headers: {
          Cookie: cookiePair(login.headers.get("set-cookie") ?? ""),
        },
      },
    );
    expect(response.status).toBe(502);
    expect(apiErrorSchema.parse(await response.json()).error).toMatchObject({
      code: "CONTROLLER_UNAVAILABLE",
      retryable: false,
      details: { controllerCode: "MALFORMED_RESPONSE" },
    });
  });

  it("filters the combined Controller catalog by each shared read permission", async () => {
    const catalog = {
      images: [
        {
          id: "android-14",
          name: "Android 14 Pilot",
          androidRelease: "14",
          apiLevel: 34,
          imageDigest: "redroid/redroid@sha256:" + "a".repeat(64),
          architecture: "amd64",
          status: "approved",
        },
      ],
      resourceProfiles: [
        {
          id: "standard",
          name: "Medium Phone",
          cpuMillicores: 2000,
          memoryBytes: 4_294_967_296,
          memorySwapBytes: 4_294_967_296,
          pidsLimit: 4096,
          diskBytes: 10_737_418_240,
          inodeLimit: 100_000,
          bootProfile: {
            width: 1080,
            height: 2400,
            dpi: 420,
            fps: 60,
            gpuMode: "guest",
          },
          status: "approved",
        },
      ],
      proxyProfiles: [
        { id: "direct", mode: "none", config: {}, status: "enabled" },
      ],
      deviceProfiles: [
        {
          id: "galaxy-s24-ultra-a14",
          name: "Galaxy S24 Ultra",
          status: "blocked",
          spec: {
            brand: "samsung",
            manufacturer: "samsung",
            model: "SM-S928B",
            device: "e3q",
            productName: "e3qxxx",
            androidRelease: "14",
            buildId: "UP1A.231005.007",
            incremental: "S928BXXU1AXBA",
            securityPatch: "2025-09-01",
            serialCharset: "alnum-upper",
            serialLength: 11,
            macPrefix: "a4:50:46",
          },
        },
      ],
    };
    const { app } = createTestApp(
      new ControllerClient({
        baseUrl: "http://controller.invalid",
        bearerToken: "fixture-token",
        fetch: (input) => {
          const path = new URL(input).pathname;
          const body = path.endsWith("/image-candidates")
            ? {
                candidates: [
                  {
                    reference: "redroid/redroid:14.0.0-latest",
                    digest: `sha256:${"a".repeat(64)}`,
                    repository: "redroid/redroid",
                    tag: "14.0.0-latest",
                    architecture: "amd64",
                    os: "linux",
                    sizeBytes: 1,
                  },
                ],
              }
            : path.endsWith("/redroid-images")
              ? {
                  images: [
                    {
                      reference: "redroid/redroid:14.0.0-latest",
                      digest: `sha256:${"a".repeat(64)}`,
                      repository: "redroid/redroid",
                      tag: "14.0.0-latest",
                      architecture: "amd64",
                      os: "linux",
                      sizeBytes: 1,
                      lastUpdatedAt: "2026-08-10T00:00:00Z",
                      inferredAndroidRelease: "14",
                      inferredApiLevel: 34,
                      downloadStatus: "downloaded",
                      alreadyCataloged: true,
                      importable: false,
                    },
                  ],
                }
              : catalog;
          return Promise.resolve(
            new Response(JSON.stringify(body), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            }),
          );
        },
      }),
      [PERMISSIONS.CATALOG_IMAGE_LIST],
    );
    const login = await app.request("https://platform.test/api/v1/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Host: "platform.test",
        Origin: "https://platform.test",
      },
      body: JSON.stringify({
        account: user.username,
        password: "correct horse battery staple",
      }),
    });
    const response = await app.request(
      "https://platform.test/api/v1/controller/catalog",
      {
        headers: {
          Cookie: cookiePair(login.headers.get("set-cookie") ?? ""),
        },
      },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      data: {
        images: [{ id: "android-14" }],
        resourceProfiles: [],
        proxyProfiles: [],
        deviceProfiles: [],
      },
    });
    const cookie = cookiePair(login.headers.get("set-cookie") ?? "");
    const candidates = await app.request(
      "https://platform.test/api/v1/controller/catalog/image-candidates",
      { headers: { Cookie: cookie } },
    );
    expect(candidates.status).toBe(200);
    expect(await candidates.json()).toMatchObject({
      data: { candidates: [{ reference: "redroid/redroid:14.0.0-latest" }] },
    });
    const images = await app.request(
      "https://platform.test/api/v1/controller/catalog/redroid-images",
      { headers: { Cookie: cookie } },
    );
    expect(images.status).toBe(200);
    expect(await images.json()).toMatchObject({
      data: { images: [{ downloadStatus: "downloaded" }] },
    });
  });

  it("creates an opaque Secure HttpOnly session, rotates CSRF, authorizes, and revokes logout", async () => {
    const { app, repository, localAdmin } = createTestApp();
    const login = await app.request("https://platform.test/api/v1/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Host: "platform.test",
        Origin: "https://platform.test",
      },
      body: JSON.stringify({
        account: localAdmin.username,
        password: "correct horse battery staple",
      }),
    });
    expect(login.status).toBe(200);
    const setCookie = login.headers.get("set-cookie") ?? "";
    expect(setCookie).toMatch(/^__Host-redroid_session=/);
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("Secure");
    expect(setCookie).toContain("SameSite=Lax");
    const loginBody = (await login.json()) as { data: unknown };
    const loginContext = authContextSchema.parse(loginBody.data);
    expect(JSON.stringify(loginBody)).not.toMatch(
      /accessToken|refreshToken|controllerToken|stfToken/i,
    );
    expect([...repository.sessions.values()][0]?.tokenHash).toMatch(
      /^[a-f0-9]{64}$/,
    );
    expect([...repository.sessions.values()][0]?.tokenHash).not.toContain(
      cookiePair(setCookie).split("=")[1] ?? "",
    );

    const session = await app.request(
      "https://platform.test/api/v1/auth/session",
      { headers: { Cookie: cookiePair(setCookie) } },
    );
    expect(session.status).toBe(200);
    const sessionBody = (await session.json()) as { data: unknown };
    const sessionContext = authContextSchema.parse(sessionBody.data);
    expect(sessionContext.csrfToken).not.toBe(loginContext.csrfToken);

    const permissions = await app.request(
      "https://platform.test/api/v1/permissions",
      { headers: { Cookie: cookiePair(setCookie) } },
    );
    expect(permissions.status).toBe(200);

    const logout = await app.request(
      "https://platform.test/api/v1/auth/logout",
      {
        method: "POST",
        headers: {
          Cookie: cookiePair(setCookie),
          Host: "platform.test",
          Origin: "https://platform.test",
          "X-CSRF-Token": sessionContext.csrfToken,
        },
        body: "{}",
      },
    );
    expect(logout.status).toBe(200);
    const afterLogout = await app.request(
      "https://platform.test/api/v1/auth/session",
      { headers: { Cookie: cookiePair(setCookie) } },
    );
    expect(afterLogout.status).toBe(401);
    expect(repository.audits.map(({ action }) => action)).toEqual([
      "auth.login",
      "auth.logout",
    ]);
  });

  it("returns stable errors for untrusted origin, invalid credentials, and revoked authz version", async () => {
    const { app } = createTestApp();
    const noOrigin = await app.request(
      "https://platform.test/api/v1/auth/login",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          account: user.username,
          password: "correct horse battery staple",
        }),
      },
    );
    expect(apiErrorSchema.parse(await noOrigin.json()).error.code).toBe(
      "ORIGIN_NOT_ALLOWED",
    );

    const invalid = await app.request(
      "https://platform.test/api/v1/auth/login",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Host: "platform.test",
          Origin: "https://platform.test",
        },
        body: JSON.stringify({
          account: user.username,
          password: "incorrect password value",
        }),
      },
    );
    expect(apiErrorSchema.parse(await invalid.json()).error.code).toBe(
      "INVALID_CREDENTIALS",
    );
  });

  it("changes a password, revokes every session, and accepts only the new password", async () => {
    const { app, localAdmin } = createTestApp();
    const login = await app.request("https://platform.test/api/v1/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Host: "platform.test",
        Origin: "https://platform.test",
      },
      body: JSON.stringify({
        account: localAdmin.username,
        password: "correct horse battery staple",
      }),
    });
    const cookie = cookiePair(login.headers.get("set-cookie") ?? "");
    const context = authContextSchema.parse(
      ((await login.json()) as { data: unknown }).data,
    );
    const changed = await app.request(
      "https://platform.test/api/v1/auth/change-password",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: cookie,
          Host: "platform.test",
          Origin: "https://platform.test",
          "X-CSRF-Token": context.csrfToken,
        },
        body: JSON.stringify({
          currentPassword: "correct horse battery staple",
          newPassword: "devpass8",
        }),
      },
    );
    expect(changed.status).toBe(200);
    expect(
      (
        await app.request("https://platform.test/api/v1/auth/session", {
          headers: { Cookie: cookie },
        })
      ).status,
    ).toBe(401);
    const oldPassword = await app.request(
      "https://platform.test/api/v1/auth/login",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Host: "platform.test",
          Origin: "https://platform.test",
          "X-Real-IP": "192.0.2.20",
        },
        body: JSON.stringify({
          account: localAdmin.username,
          password: "correct horse battery staple",
        }),
      },
    );
    expect(oldPassword.status).toBe(401);
    const newPassword = await app.request(
      "https://platform.test/api/v1/auth/login",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Host: "platform.test",
          Origin: "https://platform.test",
          "X-Real-IP": "192.0.2.21",
        },
        body: JSON.stringify({
          account: localAdmin.username,
          password: "devpass8",
        }),
      },
    );
    expect(newPassword.status).toBe(200);
  });

  it("resets and disables a user with session convergence and reliable mutation audit", async () => {
    const { app, repository, localAdmin, localTarget } = createTestApp();
    const adminLogin = await app.request(
      "https://platform.test/api/v1/auth/login",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Host: "platform.test",
          Origin: "https://platform.test",
        },
        body: JSON.stringify({
          account: localAdmin.username,
          password: "correct horse battery staple",
        }),
      },
    );
    const adminCookie = cookiePair(adminLogin.headers.get("set-cookie") ?? "");
    const adminContext = authContextSchema.parse(
      ((await adminLogin.json()) as { data: unknown }).data,
    );
    const reset = await app.request(
      `https://platform.test/api/v1/users/${localTarget.id}/actions/reset-password`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: adminCookie,
          Host: "platform.test",
          Origin: "https://platform.test",
          "X-CSRF-Token": adminContext.csrfToken,
        },
        body: JSON.stringify({ reason: "账号交接" }),
      },
    );
    expect(reset.status).toBe(200);
    const temporaryPassword = (
      (await reset.json()) as { data: { temporaryPassword: string } }
    ).data.temporaryPassword;
    expect(temporaryPassword).toMatch(/^[a-f0-9]{8}$/);
    const targetLogin = await app.request(
      "https://platform.test/api/v1/auth/login",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Host: "platform.test",
          Origin: "https://platform.test",
          "X-Real-IP": "192.0.2.30",
        },
        body: JSON.stringify({
          account: localTarget.username,
          password: temporaryPassword,
        }),
      },
    );
    expect(targetLogin.status).toBe(200);
    const targetCookie = cookiePair(
      targetLogin.headers.get("set-cookie") ?? "",
    );
    const targetContext = authContextSchema.parse(
      ((await targetLogin.json()) as { data: unknown }).data,
    );
    expect(targetContext.session.passwordChangeRequired).toBe(true);
    const blockedDirectRoute = await app.request(
      "https://platform.test/api/v1/users",
      { headers: { Cookie: targetCookie } },
    );
    expect(
      apiErrorSchema.parse(await blockedDirectRoute.json()).error.code,
    ).toBe("STEP_UP_REQUIRED");
    const refreshedAdmin = await app.request(
      "https://platform.test/api/v1/auth/session",
      { headers: { Cookie: adminCookie } },
    );
    const refreshedAdminContext = authContextSchema.parse(
      ((await refreshedAdmin.json()) as { data: unknown }).data,
    );
    const disabled = await app.request(
      `https://platform.test/api/v1/users/${localTarget.id}/actions/disable`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: adminCookie,
          Host: "platform.test",
          Origin: "https://platform.test",
          "X-CSRF-Token": refreshedAdminContext.csrfToken,
        },
        body: JSON.stringify({ reason: "离职停用" }),
      },
    );
    expect(disabled.status).toBe(200);
    expect(
      (
        await app.request("https://platform.test/api/v1/auth/session", {
          headers: { Cookie: targetCookie },
        })
      ).status,
    ).toBe(401);
    expect(repository.audits.map(({ action }) => action)).toContain(
      "system.user.password-reset",
    );
    expect(repository.audits.map(({ action }) => action)).toContain(
      "system.user.disabled",
    );
  });

  it("assigns roles, re-enables and soft-deletes users with audit convergence", async () => {
    const { app, repository, localAdmin, localTarget } = createTestApp();
    const login = await app.request("https://platform.test/api/v1/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Host: "platform.test",
        Origin: "https://platform.test",
      },
      body: JSON.stringify({
        account: localAdmin.username,
        password: "correct horse battery staple",
      }),
    });
    const cookie = cookiePair(login.headers.get("set-cookie") ?? "");
    const context = authContextSchema.parse(
      ((await login.json()) as { data: unknown }).data,
    );
    const mutation = (path: string, method: string, body: unknown) =>
      app.request(`https://platform.test${path}`, {
        method,
        headers: {
          "Content-Type": "application/json",
          Cookie: cookie,
          Host: "platform.test",
          Origin: "https://platform.test",
          "X-CSRF-Token": context.csrfToken,
        },
        body: JSON.stringify(body),
      });
    const developerRole = repository.roles.find(
      (role) => role.code === "developer",
    )!;
    expect(
      (
        await mutation(`/api/v1/users/${localTarget.id}/roles`, "PUT", {
          roleIds: [developerRole.id],
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await mutation(
          `/api/v1/users/${localTarget.id}/actions/disable`,
          "POST",
          { reason: "暂时停用" },
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await mutation(
          `/api/v1/users/${localTarget.id}/actions/enable`,
          "POST",
          { reason: "恢复使用" },
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await mutation(`/api/v1/users/${localTarget.id}`, "DELETE", {
          reason: "账号清理",
        })
      ).status,
    ).toBe(200);
    expect(localTarget.status).toBe("deleted");
    expect(localTarget.roles).toEqual([]);
    expect(repository.audits.map(({ action }) => action)).toEqual(
      expect.arrayContaining([
        "system.user.roles-assigned",
        "system.user.enabled",
        "system.user.deleted",
      ]),
    );
    expect(
      (
        await app.request("https://platform.test/api/v1/audit-events", {
          headers: { Cookie: cookie },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request("https://platform.test/api/v1/login-events", {
          headers: { Cookie: cookie },
        })
      ).status,
    ).toBe(200);
  });

  it("creates users, roles, permissions, and menus with stable conflict errors and audit", async () => {
    const { app, repository, localAdmin } = createTestApp();
    const login = await app.request("https://platform.test/api/v1/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Host: "platform.test",
        Origin: "https://platform.test",
      },
      body: JSON.stringify({
        account: localAdmin.username,
        password: "correct horse battery staple",
      }),
    });
    const cookie = cookiePair(login.headers.get("set-cookie") ?? "");
    const context = authContextSchema.parse(
      ((await login.json()) as { data: unknown }).data,
    );
    const mutation = (path: string, body: unknown) =>
      app.request(`https://platform.test${path}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: cookie,
          Host: "platform.test",
          Origin: "https://platform.test",
          "X-CSRF-Token": context.csrfToken,
        },
        body: JSON.stringify(body),
      });
    const roleResponse = await mutation("/api/v1/roles", {
      code: "ops_manager",
      name: "运维管理员",
      permissionCodes: [PERMISSIONS.DASHBOARD_VIEW],
    });
    expect(roleResponse.status).toBe(201);
    const role = (await roleResponse.json()) as { data: { id: string } };
    const userResponse = await mutation("/api/v1/users", {
      username: "created-user",
      email: "created-user@example.invalid",
      nickname: "新建用户",
      password: "12345678",
      roleIds: [role.data.id],
    });
    expect(userResponse.status).toBe(201);
    const menuResponse = await mutation("/api/v1/menus", {
      type: "group",
      nameKey: "nav.created",
      sort: 90,
      visible: true,
    });
    expect(menuResponse.status).toBe(201);
    const permissionResponse = await mutation("/api/v1/permissions", {
      code: "system:report:export",
      name: "导出报表",
      description: "允许导出平台报表",
    });
    expect(permissionResponse.status).toBe(201);
    expect((await permissionResponse.json()) as unknown).toMatchObject({
      data: {
        code: "system:report:export",
        name: "导出报表",
        protected: false,
      },
    });
    const duplicatePermission = await mutation("/api/v1/permissions", {
      code: "system:report:export",
      name: "重复权限",
    });
    expect(duplicatePermission.status).toBe(409);
    expect(
      apiErrorSchema.parse(await duplicatePermission.json()).error.code,
    ).toBe("PERMISSION_ALREADY_EXISTS");
    const duplicateRole = await mutation("/api/v1/roles", {
      code: "ops_manager",
      name: "重复角色",
    });
    expect(duplicateRole.status).toBe(409);
    expect(apiErrorSchema.parse(await duplicateRole.json()).error.code).toBe(
      "ROLE_ALREADY_EXISTS",
    );
    const duplicateUser = await mutation("/api/v1/users", {
      username: "CREATED-USER",
      email: "another@example.invalid",
      password: "12345678",
    });
    expect(duplicateUser.status).toBe(409);
    expect(apiErrorSchema.parse(await duplicateUser.json()).error.code).toBe(
      "USER_ALREADY_EXISTS",
    );
    expect(repository.audits.map(({ action }) => action)).toEqual(
      expect.arrayContaining([
        "system.user.created",
        "system.role.created",
        "system.permission.created",
        "system.menu.created",
      ]),
    );
  });

  it("publishes login events without leaking repository-only username fields", async () => {
    const { app, localAdmin } = createTestApp();
    const login = await app.request("https://platform.test/api/v1/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Host: "platform.test",
        Origin: "https://platform.test",
      },
      body: JSON.stringify({
        account: localAdmin.username,
        password: "correct horse battery staple",
      }),
    });
    const response = await app.request(
      "https://platform.test/api/v1/login-events",
      {
        headers: { Cookie: cookiePair(login.headers.get("set-cookie") ?? "") },
      },
    );
    const body = (await response.json()) as {
      data: { events: Array<Record<string, unknown>> };
    };
    expect(response.status).toBe(200);
    expect(body.data.events.length).toBeGreaterThan(0);
    expect(body.data.events[0]).toHaveProperty(
      "userLabel",
      localAdmin.username,
    );
    expect(body.data.events[0]).not.toHaveProperty("username");
  });

  it("updates roles and menus while converging affected authorization versions", async () => {
    const { app, repository, localAdmin, localTarget } = createTestApp();
    const loginAs = async (account: string, password: string, ip: string) => {
      const response = await app.request(
        "https://platform.test/api/v1/auth/login",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Host: "platform.test",
            Origin: "https://platform.test",
            "X-Real-IP": ip,
          },
          body: JSON.stringify({ account, password }),
        },
      );
      return {
        cookie: cookiePair(response.headers.get("set-cookie") ?? ""),
        context: authContextSchema.parse(
          ((await response.json()) as { data: unknown }).data,
        ),
      };
    };
    const admin = await loginAs(
      localAdmin.username,
      "correct horse battery staple",
      "192.0.2.40",
    );
    const target = await loginAs(
      localTarget.username,
      "target horse battery staple",
      "192.0.2.41",
    );
    const role = repository.roles[0]!;
    const roleUpdate = await app.request(
      `https://platform.test/api/v1/roles/${role.id}`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Cookie: admin.cookie,
          Host: "platform.test",
          Origin: "https://platform.test",
          "X-CSRF-Token": admin.context.csrfToken,
        },
        body: JSON.stringify({
          permissionCodes: [
            PERMISSIONS.DASHBOARD_VIEW,
            PERMISSIONS.CLOUD_INSTANCE_LIST,
          ],
        }),
      },
    );
    expect(roleUpdate.status).toBe(200);
    expect(
      (
        await app.request("https://platform.test/api/v1/auth/session", {
          headers: { Cookie: target.cookie },
        })
      ).status,
    ).toBe(401);
    const refreshedAdmin = await app.request(
      "https://platform.test/api/v1/auth/session",
      { headers: { Cookie: admin.cookie } },
    );
    const csrf = authContextSchema.parse(
      ((await refreshedAdmin.json()) as { data: unknown }).data,
    ).csrfToken;
    const menuUpdate = await app.request(
      `https://platform.test/api/v1/menus/${repository.menus[0]!.id}`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Cookie: admin.cookie,
          Host: "platform.test",
          Origin: "https://platform.test",
          "X-CSRF-Token": csrf,
        },
        body: JSON.stringify({
          parentId: null,
          type: "page",
          nameKey: "nav.overview",
          path: "/overview",
          permissionCode: PERMISSIONS.DASHBOARD_VIEW,
          sort: 20,
          visible: false,
        }),
      },
    );
    expect(menuUpdate.status).toBe(200);
    expect(repository.menus[0]).toMatchObject({
      nameKey: "nav.overview",
      path: "/overview",
      sort: 20,
      visible: false,
    });
    const invalidPath = await app.request(
      `https://platform.test/api/v1/menus/${repository.menus[0]!.id}`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Cookie: admin.cookie,
          Host: "platform.test",
          Origin: "https://platform.test",
          "X-CSRF-Token": csrf,
        },
        body: JSON.stringify({ type: "group", path: "/invalid" }),
      },
    );
    expect(invalidPath.status).toBe(400);
    expect(apiErrorSchema.parse(await invalidPath.json()).error.code).toBe(
      "MENU_PATH_INVALID",
    );
  });

  it("requires the dedicated permission before changing a role permission set", async () => {
    const { app, repository, localAdmin } = createTestApp();
    localAdmin.permissions = localAdmin.permissions.filter(
      (permission) => permission !== PERMISSIONS.SYSTEM_ROLE_ASSIGN_PERMISSION,
    );
    const login = await app.request("https://platform.test/api/v1/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Host: "platform.test",
        Origin: "https://platform.test",
        "X-Real-IP": "192.0.2.42",
      },
      body: JSON.stringify({
        account: localAdmin.username,
        password: "correct horse battery staple",
      }),
    });
    const cookie = cookiePair(login.headers.get("set-cookie") ?? "");
    const context = authContextSchema.parse(
      ((await login.json()) as { data: unknown }).data,
    );
    const response = await app.request(
      `https://platform.test/api/v1/roles/${repository.roles[0]!.id}`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Cookie: cookie,
          Host: "platform.test",
          Origin: "https://platform.test",
          "X-CSRF-Token": context.csrfToken,
        },
        body: JSON.stringify({
          permissionCodes: [
            PERMISSIONS.DASHBOARD_VIEW,
            PERMISSIONS.CLOUD_INSTANCE_LIST,
          ],
        }),
      },
    );
    expect(response.status).toBe(403);
    expect(apiErrorSchema.parse(await response.json()).error.code).toBe(
      "PERMISSION_DENIED",
    );
  });

  it("shares login rate limits across requests without storing raw accounts or IPs", async () => {
    const { app, repository, localAdmin } = createTestApp();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await app.request(
        "https://platform.test/api/v1/auth/login",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Host: "platform.test",
            Origin: "https://platform.test",
            "X-Real-IP": "192.0.2.50",
          },
          body: JSON.stringify({
            account: localAdmin.username,
            password: "incorrect password value",
          }),
        },
      );
      expect(response.status).toBe(401);
    }
    const blocked = await app.request(
      "https://platform.test/api/v1/auth/login",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Host: "platform.test",
          Origin: "https://platform.test",
          "X-Real-IP": "192.0.2.51",
        },
        body: JSON.stringify({
          account: localAdmin.username,
          password: "correct horse battery staple",
        }),
      },
    );
    expect(blocked.status).toBe(429);
    expect(apiErrorSchema.parse(await blocked.json()).error.code).toBe(
      "RATE_LIMITED",
    );
    expect([...repository.rateLimits.keys()].join(" ")).not.toContain(
      localAdmin.username,
    );
    expect([...repository.rateLimits.keys()].join(" ")).not.toContain(
      "192.0.2.50",
    );
  });

  it("keeps prior IP failures without counting successful logins", async () => {
    const { app, localAdmin } = createTestApp();
    const ip = "192.0.2.52";
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const response = await app.request(
        "https://platform.test/api/v1/auth/login",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Host: "platform.test",
            Origin: "https://platform.test",
            "X-Real-IP": ip,
          },
          body: JSON.stringify({
            account: `missing-user-${attempt}`,
            password: "incorrect password value",
          }),
        },
      );
      expect(response.status).toBe(401);
    }
    const successful = await app.request(
      "https://platform.test/api/v1/auth/login",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Host: "platform.test",
          Origin: "https://platform.test",
          "X-Real-IP": ip,
        },
        body: JSON.stringify({
          account: localAdmin.username,
          password: "correct horse battery staple",
        }),
      },
    );
    expect(successful.status).toBe(200);
    const finalAllowedFailure = await app.request(
      "https://platform.test/api/v1/auth/login",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Host: "platform.test",
          Origin: "https://platform.test",
          "X-Real-IP": ip,
        },
        body: JSON.stringify({
          account: "another-missing-user",
          password: "incorrect password value",
        }),
      },
    );
    expect(finalAllowedFailure.status).toBe(401);
    const blocked = await app.request(
      "https://platform.test/api/v1/auth/login",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Host: "platform.test",
          Origin: "https://platform.test",
          "X-Real-IP": ip,
        },
        body: JSON.stringify({
          account: "last-missing-user",
          password: "incorrect password value",
        }),
      },
    );
    expect(blocked.status).toBe(429);
    expect(apiErrorSchema.parse(await blocked.json()).error.code).toBe(
      "RATE_LIMITED",
    );
  });

  it("does not exhaust a shared IP bucket with successful logins", async () => {
    const { app, localAdmin } = createTestApp();
    for (let attempt = 0; attempt < 7; attempt += 1) {
      const response = await app.request(
        "https://platform.test/api/v1/auth/login",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Host: "platform.test",
            Origin: "https://platform.test",
            "X-Real-IP": "192.0.2.53",
          },
          body: JSON.stringify({
            account: localAdmin.username,
            password: "correct horse battery staple",
          }),
        },
      );
      expect(response.status, `successful login ${attempt + 1}`).toBe(200);
    }
  });

  it("refuses to disable the last active super administrator", async () => {
    const { app, localAdmin, localTarget } = createTestApp();
    localTarget.permissions = [PERMISSIONS.SYSTEM_USER_DISABLE];
    const login = await app.request("https://platform.test/api/v1/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Host: "platform.test",
        Origin: "https://platform.test",
        "X-Real-IP": "192.0.2.54",
      },
      body: JSON.stringify({
        account: localTarget.username,
        password: "target horse battery staple",
      }),
    });
    const cookie = cookiePair(login.headers.get("set-cookie") ?? "");
    const context = authContextSchema.parse(
      ((await login.json()) as { data: unknown }).data,
    );
    const response = await app.request(
      `https://platform.test/api/v1/users/${localAdmin.id}/actions/disable`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: cookie,
          Host: "platform.test",
          Origin: "https://platform.test",
          "X-CSRF-Token": context.csrfToken,
        },
        body: JSON.stringify({ reason: "验证最后管理员保护" }),
      },
    );
    expect(response.status).toBe(409);
    expect(apiErrorSchema.parse(await response.json()).error.code).toBe(
      "LAST_SUPER_ADMIN_REQUIRED",
    );
  });

  it("exposes liveness, readiness, and identity-free operational metrics", async () => {
    const { app, localAdmin } = createTestApp();
    const live = await app.request("https://platform.test/health/live");
    expect(live.status).toBe(200);
    expect(await live.json()).toEqual({ status: "ok" });

    const ready = await app.request("https://platform.test/health/ready");
    expect(ready.status).toBe(200);
    expect(await ready.json()).toMatchObject({
      status: "ready",
      migrationCount: 4,
      activeSuperAdminCount: 1,
    });

    const metrics = await app.request("https://platform.test/metrics");
    expect(metrics.status).toBe(200);
    expect(metrics.headers.get("content-type")).toContain("text/plain");
    const body = await metrics.text();
    expect(body).toContain("redroid_cloud_database_metrics_available 1");
    expect(body).toContain("redroid_cloud_process_uptime_seconds");
    expect(body).toContain(
      'redroid_cloud_control_sessions{state="orphaned"} 0',
    );
    expect(body).toContain('redroid_cloud_operations{state="failed"} 0');
    expect(body).toContain(
      'redroid_cloud_http_requests_total{method="GET",route="/health/live",status="200"} 1',
    );
    expect(body).not.toContain(localAdmin.username);
    expect(body).not.toMatch(/token|password|csrf/i);
  });

  it("keeps liveness and metrics available while readiness is degraded", async () => {
    const { repository } = createTestApp();
    const unavailable: PlatformOperations = {
      readiness: async () => {
        throw new Error("database unavailable");
      },
      operationalMetrics: async () => {
        throw new Error("database unavailable");
      },
    };
    const app = createPlatformApp({
      authService: new AuthService(repository, {
        idleTtlMs: 30 * 60_000,
        absoluteTtlMs: 8 * 60 * 60_000,
        loginRateLimitWindowMs: 15 * 60_000,
        loginRateLimitMaxAttempts: 5,
        loginRateLimitBlockMs: 15 * 60_000,
      }),
      operations: unavailable,
      allowedOrigins: ["https://platform.test"],
      allowedHosts: ["platform.test"],
    });
    expect(
      (await app.request("https://platform.test/health/live")).status,
    ).toBe(200);
    const ready = await app.request("https://platform.test/health/ready");
    expect(ready.status).toBe(503);
    expect(apiErrorSchema.parse(await ready.json()).error.code).toBe(
      "PLATFORM_NOT_READY",
    );
    const metrics = await app.request("https://platform.test/metrics");
    expect(metrics.status).toBe(200);
    expect(await metrics.text()).toContain(
      "redroid_cloud_database_metrics_available 0",
    );
    const metricsAfterError = await app.request(
      "https://platform.test/metrics",
    );
    expect(await metricsAfterError.text()).toContain(
      'redroid_cloud_api_errors_total{code="PLATFORM_NOT_READY"} 1',
    );
  });

  it("writes only bounded request metadata to the optional request log", async () => {
    const { repository } = createTestApp();
    const entries: unknown[] = [];
    const app = createPlatformApp({
      authService: new AuthService(repository, {
        idleTtlMs: 30 * 60_000,
        absoluteTtlMs: 8 * 60 * 60_000,
        loginRateLimitWindowMs: 15 * 60_000,
        loginRateLimitMaxAttempts: 5,
        loginRateLimitBlockMs: 15 * 60_000,
      }),
      operations: repository,
      allowedOrigins: ["https://platform.test"],
      allowedHosts: ["platform.test"],
      requestLog: (entry) => entries.push(entry),
    });
    await app.request("https://platform.test/api/v1/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Host: "platform.test",
        Origin: "https://platform.test",
      },
      body: JSON.stringify({
        account: user.username,
        password: "incorrect password value",
      }),
    });
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      method: "POST",
      route: "/api/v1/auth/login",
      status: 401,
    });
    expect(JSON.stringify(entries)).not.toContain(user.username);
    expect(JSON.stringify(entries)).not.toContain("incorrect password value");
  });

  it("accepts a session token as a bearer credential and drops the browser-only checks for it", async () => {
    const { app, localAdmin } = createTestApp(undefined, [
      PERMISSIONS.CONTROL_REMOTE_ADB_CREATE,
    ]);
    const login = await app.request("https://platform.test/api/v1/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Host: "platform.test",
        Origin: "https://platform.test",
      },
      body: JSON.stringify({
        account: user.username,
        password: "correct horse battery staple",
      }),
    });
    expect(login.status).toBe(200);
    const cookie = cookiePair(login.headers.get("set-cookie") ?? "");
    const sessionToken = cookie.slice(cookie.indexOf("=") + 1);
    const mutation = (headers: Record<string, string>) =>
      app.request(
        `https://platform.test/api/v1/control-sessions/${"11111111-1111-4111-8111-111111111111"}/remote-adb`,
        { method: "POST", headers: { Host: "platform.test", ...headers } },
      );

    // A CLI has no Origin to send and no CSRF token to quote. Reaching
    // FEATURE_DISABLED means it authenticated and cleared both gates; the
    // Phase 3 service is simply not wired up in this fixture.
    const bearer = await mutation({ Authorization: `Bearer ${sessionToken}` });
    expect(bearer.status).toBe(503);

    // The same request as a cookie is still held to the browser rules, so
    // the bearer path cannot be used to launder an ambient credential.
    const cookied = await mutation({ Cookie: cookie });
    expect(cookied.status).toBe(403);
    expect(
      ((await cookied.json()) as { error: { code: string } }).error.code,
    ).toBe("ORIGIN_NOT_ALLOWED");

    // A bearer token that is not a live session is simply unauthenticated.
    const bogus = await mutation({ Authorization: "Bearer not-a-session" });
    expect(bogus.status).toBe(401);
  });

  it("publishes the Platform OpenAPI paths without token response fields", () => {
    const { app } = createTestApp();
    const document = createOpenApiDocument(app) as {
      paths: Record<string, unknown>;
    };
    expect(Object.keys(document.paths).sort()).toEqual([
      "/api/v1/adb-public-keys",
      "/api/v1/adb-public-keys/{id}",
      "/api/v1/agent/model-configs",
      "/api/v1/agent/model-configs/{id}",
      "/api/v1/agent/models",
      "/api/v1/agent/runs",
      "/api/v1/agent/runs/{id}",
      "/api/v1/agent/runs/{id}/cancel",
      "/api/v1/agent/runs/{id}/materialize",
      "/api/v1/agent/runs/{id}/takeover",
      "/api/v1/announcement",
      "/api/v1/api-tokens",
      "/api/v1/api-tokens/{id}",
      "/api/v1/audit-events",
      "/api/v1/auth/api-token-session",
      "/api/v1/auth/change-password",
      "/api/v1/auth/login",
      "/api/v1/auth/logout",
      "/api/v1/auth/mobile/devices",
      "/api/v1/auth/mobile/devices/{tokenId}",
      "/api/v1/auth/mobile/login",
      "/api/v1/auth/mobile/logout",
      "/api/v1/auth/mobile/pair",
      "/api/v1/auth/session",
      "/api/v1/automation/artifacts/{id}/content",
      "/api/v1/automation/contents",
      "/api/v1/automation/contents/{id}",
      "/api/v1/automation/dry-run",
      "/api/v1/automation/instances/{instanceId}/ready-run",
      "/api/v1/automation/jobs",
      "/api/v1/automation/jobs/{id}",
      "/api/v1/automation/jobs/{id}/artifacts",
      "/api/v1/automation/jobs/{id}/cancel",
      "/api/v1/automation/jobs/{id}/retry-failed",
      "/api/v1/automation/schedules",
      "/api/v1/automation/schedules/{id}",
      "/api/v1/automation/scripts",
      "/api/v1/automation/scripts/{id}",
      "/api/v1/automation/scripts/{id}/publish",
      "/api/v1/automation/scripts/{id}/run",
      "/api/v1/automation/scripts/{id}/versions",
      "/api/v1/automation/webhooks",
      "/api/v1/automation/webhooks/{id}",
      "/api/v1/bookings",
      "/api/v1/bookings/{id}",
      "/api/v1/control-sessions",
      "/api/v1/control-sessions/{id}",
      "/api/v1/control-sessions/{id}/actions/force-release",
      "/api/v1/control-sessions/{id}/capabilities:reprobe",
      "/api/v1/control-sessions/{id}/heartbeat",
      "/api/v1/control-sessions/{id}/remote-adb",
      "/api/v1/control-sessions/{id}/remote-adb/permanent",
      "/api/v1/control-sessions/{id}/ticket",
      "/api/v1/control-sessions/{id}/workspace",
      "/api/v1/controller/audit",
      "/api/v1/controller/catalog",
      "/api/v1/controller/catalog/device-profiles/{id}",
      "/api/v1/controller/catalog/gms-payloads",
      "/api/v1/controller/catalog/image-builds",
      "/api/v1/controller/catalog/image-builds/cancel",
      "/api/v1/controller/catalog/image-candidates",
      "/api/v1/controller/catalog/image-pulls",
      "/api/v1/controller/catalog/image-pulls/cancel",
      "/api/v1/controller/catalog/images/{id}",
      "/api/v1/controller/catalog/proxy-checks",
      "/api/v1/controller/catalog/proxy-profiles/{id}",
      "/api/v1/controller/catalog/redroid-images",
      "/api/v1/controller/catalog/redroid-images/remove",
      "/api/v1/controller/catalog/resource-profiles/{id}",
      "/api/v1/controller/dashboard",
      "/api/v1/controller/instances",
      "/api/v1/controller/instances/{id}",
      "/api/v1/controller/instances/{id}/actions/{action}",
      "/api/v1/controller/instances/{id}/configuration",
      "/api/v1/controller/instances/{id}/lease/renew",
      "/api/v1/controller/instances/{id}/purge",
      "/api/v1/controller/operations",
      "/api/v1/controller/operations/{id}",
      "/api/v1/controller/operations/{id}/cancel",
      "/api/v1/controller/quarantines",
      "/api/v1/controller/quarantines/{id}/requeue",
      "/api/v1/groups",
      "/api/v1/groups/{id}",
      "/api/v1/license",
      "/api/v1/login-events",
      "/api/v1/menus",
      "/api/v1/menus/{id}",
      "/api/v1/mobile/config",
      "/api/v1/mobile/diagnostics",
      "/api/v1/mobile/diagnostics/{id}/content",
      "/api/v1/mobile/inbox",
      "/api/v1/mobile/pairings",
      "/api/v1/mobile/pairings/{id}",
      "/api/v1/mobile/settings",
      "/api/v1/mobile/trust",
      "/api/v1/navigation",
      "/api/v1/permissions",
      "/api/v1/pool/instances",
      "/api/v1/preferences",
      "/api/v1/profile",
      "/api/v1/remote-adb",
      "/api/v1/roles",
      "/api/v1/roles/{id}",
      "/api/v1/system/settings",
      "/api/v1/users",
      "/api/v1/users/{id}",
      "/api/v1/users/{id}/actions/disable",
      "/api/v1/users/{id}/actions/enable",
      "/api/v1/users/{id}/actions/reset-password",
      "/api/v1/users/{id}/roles",
      "/health/live",
      "/health/ready",
      "/metrics",
    ]);
    expect(JSON.stringify(document)).not.toMatch(
      /accessToken|refreshToken|Controller token|STF token/i,
    );
    expect(document).toEqual(
      JSON.parse(
        readFileSync(new URL("../openapi.json", import.meta.url), "utf8"),
      ),
    );
  });
});

describe("remote ADB while the bridge is down (SR-T37)", () => {
  it("answers the typed STF_UNAVAILABLE instead of an unhandled 500", async () => {
    // M4 J7 found four `platform.unhandled-error` 500s on this GET while the
    // bridge was stopped for 30 s: the bridge client's StfContractError
    // escaped the service.
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const bridgeCalls: string[] = [];
    const phase3 = new Phase3Service({
      repository: {
        getControlSession: async () => ({
          id: sessionId,
          userId: user.id,
          instanceId: "instance-1",
          bindingId: "binding-1",
          adbSerial: "127.0.0.1:56003",
          status: "active",
          adbExpiresAt: null,
          adbPermanent: false,
        }),
        getBindingForInstance: async () => ({
          id: "binding-1",
          adbSerial: "127.0.0.1:56003",
          status: "active",
        }),
      } as never,
      bridge: new BridgeClient({
        baseUrl: "http://127.0.0.1:3100",
        serviceKey: "k".repeat(40),
        fetch: (async (input: string | URL) => {
          bridgeCalls.push(new URL(String(input)).pathname);
          throw new TypeError("fetch failed");
        }) as typeof fetch,
      }),
      controller: {} as never,
    });
    const { app } = createTestApp(
      undefined,
      [PERMISSIONS.CONTROL_REMOTE_ADB_CREATE],
      false,
      false,
      phase3,
    );
    const login = await app.request("https://platform.test/api/v1/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Host: "platform.test",
        Origin: "https://platform.test",
      },
      body: JSON.stringify({
        account: user.username,
        password: "correct horse battery staple",
      }),
    });
    expect(login.status).toBe(200);
    const cookie = cookiePair(login.headers.get("set-cookie") ?? "");
    const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    try {
      const response = await app.request(
        `https://platform.test/api/v1/control-sessions/${sessionId}/remote-adb`,
        { headers: { Host: "platform.test", Cookie: cookie } },
      );
      expect(response.status).toBe(503);
      expect(
        (
          (await response.json()) as {
            error: { code: string; retryable: boolean };
          }
        ).error,
      ).toMatchObject({ code: "STF_UNAVAILABLE", retryable: true });
      expect(
        stdout.mock.calls.some(([line]) =>
          String(line).includes("platform.unhandled-error"),
        ),
      ).toBe(false);
    } finally {
      stdout.mockRestore();
    }
    // Only the relay's table was asked; never the capabilities.
    expect(bridgeCalls).toEqual(["/internal/v1/remote-adb/endpoints"]);
  });
});
