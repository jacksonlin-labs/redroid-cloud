import { describe, expect, it } from "vitest";

import { ERROR_CODES, errorCodeSchema } from "./errors.js";
import {
  ALL_PERMISSION_CODES,
  PERMISSION_CATALOG,
  permissionCodeSchema,
} from "./permissions.js";
import { apiErrorSchema, apiListSuccessSchema } from "./schemas/response.js";
import { sessionSchema } from "./schemas/session.js";
import {
  authContextSchema,
  changePasswordRequestSchema,
  loginRequestSchema,
} from "./schemas/auth.js";
import {
  createMenuRequestSchema,
  createPermissionRequestSchema,
  createRoleRequestSchema,
  createUserRequestSchema,
  temporaryCredentialSchema,
  updateMenuRequestSchema,
  updateRoleRequestSchema,
  userSummarySchema,
} from "./schemas/system.js";
import {
  controllerCatalogSchema,
  controllerImagePullSchema,
} from "./schemas/controller.js";
import { poolInstanceSchema } from "./schemas/phase3.js";
import { batchActionSchema } from "./schemas/automation.js";
import { workspaceSessionSchema } from "./schemas/phase4.js";

describe("permission catalog", () => {
  it("places every built-in permission on exactly one page", () => {
    const placed = PERMISSION_CATALOG.flatMap((section) =>
      section.pages.flatMap((page) => page.codes),
    );
    expect(new Set(placed).size).toBe(placed.length);
    expect([...placed].sort()).toEqual([...ALL_PERMISSION_CODES].sort());
  });
});

describe("Phase 0 shared contracts", () => {
  it("keeps a workspace readable when the API predates a capability", () => {
    // The capability enum grows ahead of the deployed API. An exhaustive map
    // would make the browser reject the whole workspace — no screen, no file
    // browser — until both sides ship together.
    const parsed = workspaceSessionSchema.parse({
      id: "11111111-1111-4111-8111-111111111111",
      instanceId: "instance-a",
      displayName: "device",
      serial: "127.0.0.1:56001",
      status: "active",
      owner: true,
      capabilities: { screen: "supported", "files.list": "supported" },
      websocketPath: "/ws/v1/control/11111111-1111-4111-8111-111111111111",
      lastHeartbeatAt: null,
    });

    expect(parsed.capabilities.screen).toBe("supported");
    expect(parsed.capabilities["files.upload"]).toBeUndefined();
  });

  it("keeps a new pool client compatible with an API rolling restart", () => {
    const parsed = poolInstanceSchema.parse({
      id: "ins-rolling-restart",
      displayName: "Rolling restart phone",
      controller: {
        desired: "running",
        observed: "available",
        health: "healthy",
        publication: "published",
        observedAt: "2026-08-20T04:00:00.000Z",
      },
      stf: {
        serial: "127.0.0.1:56001",
        present: true,
        ready: true,
        using: false,
        ownerLabel: null,
        observedAt: "2026-08-20T04:00:00.000Z",
        freshness: "fresh",
      },
      access: { visible: true, controllable: true, reason: null },
      groups: [],
      bookings: [],
      activeControlSessionId: null,
    });
    expect(parsed).toMatchObject({ androidRelease: null, apiLevel: null });
  });

  it("accepts the Controller cancellation result returned to the platform", () => {
    expect(
      controllerImagePullSchema.parse({
        reference: "redroid/redroid:16.0.0-latest",
        status: "canceled",
      }),
    ).toMatchObject({ status: "canceled" });
  });

  it("contains no duplicate permission literal", () => {
    expect(new Set(ALL_PERMISSION_CODES).size).toBe(
      ALL_PERMISSION_CODES.length,
    );
    expect(permissionCodeSchema.parse("cloud:group:delete")).toBe(
      "cloud:group:delete",
    );
    for (const code of ALL_PERMISSION_CODES)
      expect(permissionCodeSchema.parse(code)).toBe(code);
  });

  it("contains no duplicate stable error code", () => {
    expect(new Set(ERROR_CODES).size).toBe(ERROR_CODES.length);
    expect(errorCodeSchema.parse("GROUP_SCHEDULE_CONFLICT")).toBe(
      "GROUP_SCHEDULE_CONFLICT",
    );
  });

  it("rejects browser-visible token fields in the public session schema", () => {
    expect(() =>
      sessionSchema.parse({
        id: "5dd44b5f-53af-4afe-a280-31995da91679",
        state: "active",
        createdAt: "2026-08-09T00:00:00Z",
        lastSeenAt: "2026-08-09T00:01:00Z",
        idleExpiresAt: "2026-08-09T01:00:00Z",
        absoluteExpiresAt: "2026-08-09T08:00:00Z",
        authzVersion: 1,
        recentAuthenticationAt: "2026-08-09T00:00:00Z",
        passwordChangeRequired: false,
        accessToken: "must-not-be-accepted",
      }),
    ).toThrow();
  });

  it("parses stable list and error envelopes", () => {
    expect(
      apiListSuccessSchema(permissionCodeSchema).parse({
        data: ["dashboard:view"],
        pagination: { page: 1, pageSize: 20, total: 1 },
        meta: { requestId: "req_test", correlationId: "cor_test" },
      }).data,
    ).toEqual(["dashboard:view"]);

    expect(
      apiErrorSchema.parse({
        error: {
          code: "CAPABILITY_UNSUPPORTED",
          message: "unsupported",
          retryable: false,
        },
        meta: { requestId: "req_test", correlationId: "cor_test" },
      }).error.code,
    ).toBe("CAPABILITY_UNSUPPORTED");
  });

  it("freezes login and auth context without bearer or refresh tokens", () => {
    expect(
      loginRequestSchema.parse({
        account: "admin",
        password: "twelve-chars!",
      }),
    ).toEqual({ account: "admin", password: "twelve-chars!" });
    expect(authContextSchema.keyof().options).not.toContain("accessToken");
    expect(authContextSchema.keyof().options).not.toContain("refreshToken");
  });

  it("uses the development password minimum of eight characters", () => {
    expect(
      loginRequestSchema.parse({ account: "admin", password: "devpass8" }),
    ).toEqual({ account: "admin", password: "devpass8" });
    expect(
      changePasswordRequestSchema.parse({
        currentPassword: "oldpass8",
        newPassword: "newpass8",
      }).newPassword,
    ).toBe("newpass8");
    expect(
      temporaryCredentialSchema.parse({
        temporaryPassword: "temppass",
        passwordChangeRequired: true,
      }).temporaryPassword,
    ).toBe("temppass");
    expect(() =>
      loginRequestSchema.parse({ account: "admin", password: "seven77" }),
    ).toThrow();
  });

  it("freezes strict Phase 1 user, role, and menu mutation contracts", () => {
    expect(
      userSummarySchema.parse({
        id: "5dd44b5f-53af-4afe-a280-31995da91679",
        username: "phase1-user",
        email: "phase1-user@example.invalid",
        nickname: null,
        status: "disabled",
        authzVersion: 2,
        passwordChangeRequired: true,
        roles: ["developer"],
      }).status,
    ).toBe("disabled");
    expect(() => updateRoleRequestSchema.parse({})).toThrow();
    expect(() => updateMenuRequestSchema.parse({})).toThrow();
    expect(() =>
      updateRoleRequestSchema.parse({ status: "active", quota: 1 }),
    ).toThrow();
  });

  it("validates Phase 1 admin create contracts", () => {
    expect(
      createUserRequestSchema.parse({
        username: "dev-admin",
        email: "dev-admin@example.invalid",
        password: "12345678",
      }).roleIds,
    ).toEqual([]);
    expect(() =>
      createUserRequestSchema.parse({
        username: "bad account",
        email: "dev-admin@example.invalid",
        password: "12345678",
      }),
    ).toThrow();
    expect(
      createRoleRequestSchema.parse({ code: "ops_manager", name: "运维管理员" })
        .permissionCodes,
    ).toEqual([]);
    expect(
      createPermissionRequestSchema.parse({
        code: "system:report:export",
        name: "导出报表",
      }),
    ).toEqual({
      code: "system:report:export",
      name: "导出报表",
      description: null,
    });
    expect(permissionCodeSchema.parse("system:report:export")).toBe(
      "system:report:export",
    );
    expect(() =>
      createMenuRequestSchema.parse({
        type: "page",
        nameKey: "nav.missing-path",
      }),
    ).toThrow();
    expect(
      updateMenuRequestSchema.parse({
        parentId: null,
        type: "page",
        nameKey: "nav.users",
        path: "/system/users",
        permissionCode: "system:user:list",
        sort: 10,
        visible: true,
      }).nameKey,
    ).toBe("nav.users");
  });

  it("keeps device startup parameters on hardware profiles", () => {
    const catalog = controllerCatalogSchema.parse({
      images: [
        {
          id: "android-14",
          androidRelease: "14",
          apiLevel: 34,
          imageDigest: `redroid/redroid@sha256:${"a".repeat(64)}`,
          architecture: "amd64",
          status: "approved",
        },
      ],
      resourceProfiles: [
        {
          id: "pixel-10",
          cpuMillicores: 2000,
          memoryBytes: 4_294_967_296,
          memorySwapBytes: 4_294_967_296,
          pidsLimit: 4096,
          diskBytes: 8_589_934_592,
          inodeLimit: 1_200_000,
          bootProfile: {
            width: 1080,
            height: 2424,
            dpi: 420,
            fps: 60,
            gpuMode: "guest",
          },
          status: "approved",
        },
      ],
      proxyProfiles: [],
    });

    expect(catalog.resourceProfiles[0]?.bootProfile.height).toBe(2424);
  });
});

describe("T11 batch action schema", () => {
  it("rejects shell metacharacters in settings values and illegal package names", () => {
    expect(() =>
      batchActionSchema.parse({
        type: "settings.set",
        namespace: "system",
        key: "user_rotation",
        value: "1; reboot",
      }),
    ).toThrow();
    expect(() =>
      batchActionSchema.parse({
        type: "app.launch",
        packageName: "com.app; reboot",
      }),
    ).toThrow();
    expect(
      batchActionSchema.parse({
        type: "device.reboot",
      }),
    ).toEqual({ type: "device.reboot" });
  });
});
