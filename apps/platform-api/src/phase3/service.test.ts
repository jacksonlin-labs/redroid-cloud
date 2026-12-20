import { readFileSync } from "node:fs";

import { PERMISSIONS } from "@redroid/shared";
import { describe, expect, it, vi } from "vitest";

import type { AuthenticatedActor, RequestEvidence } from "../auth/model.js";
import { PlatformError } from "../auth/errors.js";
import type { AutomationConflictPort } from "../automation/types.js";
import {
  phase5CapabilityProbe,
  Phase3Service,
  stfAdbFingerprint,
} from "./service.js";

const userId = "00000000-0000-4000-8000-000000000001";
const evidence: RequestEvidence = {
  requestId: "phase3-test",
  correlationId: "phase3-test",
  ipHash: null,
  userAgentSummary: "vitest",
};
const actor = {
  user: { id: userId, username: "phase3-user", roles: ["platform_admin"] },
  storedSession: { id: "00000000-0000-4000-8000-000000000002" },
} as unknown as AuthenticatedActor;

const session = {
  id: "00000000-0000-4000-8000-000000000003",
  userId,
  webSessionId: "00000000-0000-4000-8000-000000000002",
  instanceId: "instance-1",
  bindingId: "binding-1",
  adbSerial: "127.0.0.1:5555",
  bridgeRef: "lease-1",
  status: "active",
  startedAt: new Date("2026-08-10T00:00:00Z"),
  lastHeartbeatAt: new Date("2026-08-10T00:00:00Z"),
  releasedAt: null,
  reason: null,
  adbOpenedAt: null,
  adbExpiresAt: null,
  adbPermanent: false,
};

describe("Phase 5 digest capability probe", () => {
  it.each([27, 30, 33, 34, 35, 36])(
    "accounts, info, clipboard, screenshots and reboot on API %i; device settings never",
    (apiLevel) => {
      expect(phase5CapabilityProbe({ deviceReady: true, apiLevel })).toEqual({
        "clipboard.read": {
          state: "supported",
          errorCode: null,
          source: "policy",
        },
        screenshot: { state: "supported", errorCode: null, source: "policy" },
        "screenshot.download": {
          state: "supported",
          errorCode: null,
          source: "policy",
        },
        "device-reboot": {
          state: "supported",
          errorCode: null,
          source: "policy",
        },
        "store-account.list": {
          state: "supported",
          errorCode: null,
          source: "policy",
        },
        "store-account.remove": {
          state: "unsupported",
          errorCode: "CAPABILITY_UNSUPPORTED",
          source: "policy",
        },
        "store-account.add": {
          state: "unsupported",
          errorCode: "VAULT_UNAVAILABLE",
          source: "policy",
        },
        "device-settings.ringer": {
          state: "unsupported",
          errorCode: "CAPABILITY_UNSUPPORTED",
          source: "policy",
        },
        "device-settings.wifi": {
          state: "unsupported",
          errorCode: "CAPABILITY_UNSUPPORTED",
          source: "policy",
        },
        "device-settings.bluetooth": {
          state: "unsupported",
          errorCode: "CAPABILITY_UNSUPPORTED",
          source: "policy",
        },
        "device-info": {
          state: "supported",
          errorCode: null,
          source: "policy",
        },
      });
    },
  );

  it("fails closed when the device is not ready", () => {
    expect(
      phase5CapabilityProbe({ deviceReady: false, apiLevel: 34 }),
    ).toMatchObject({
      "clipboard.read": {
        state: "unsupported",
        errorCode: "CAPABILITY_UNSUPPORTED",
      },
      "store-account.list": {
        state: "unsupported",
        errorCode: "CAPABILITY_UNSUPPORTED",
      },
      screenshot: { state: "unsupported", errorCode: "CAPABILITY_UNSUPPORTED" },
      "device-info": { state: "unsupported" },
    });
    // 03 §8.3: every observation is `policy`; `stf-rest` went with STF.
    for (const observation of Object.values(
      phase5CapabilityProbe({ deviceReady: false, apiLevel: 34 }),
    ))
      expect(observation.source).toBe("policy");
  });

  it("stays unknown without a known level, and below API 27", () => {
    for (const apiLevel of [undefined, 26])
      expect(
        phase5CapabilityProbe({ deviceReady: true, apiLevel }),
      ).toMatchObject({
        "clipboard.read": { state: "unknown" },
        screenshot: { state: "unknown" },
        "device-info": { state: "unknown" },
        // Nothing device-side to verify: these are refused on every level.
        "device-settings.wifi": { state: "unsupported" },
      });
  });
});

const serviceWith = (
  repository: Record<string, unknown>,
  bridge: Record<string, unknown>,
  controller: Record<string, unknown> = {},
  automation?: AutomationConflictPort,
) =>
  new Phase3Service({
    repository: repository as never,
    bridge: {
      capabilities: async () => ({
        contractVersion: "3.7.9",
        dataPlane: "redroid-control-v1",
        deviceBackend: {
          commands: "native",
          screen: "native",
          remoteAdb: "native",
          lease: "platform",
          remoteAdbPorts: { min: 7600, max: 7699 },
        },
      }),
      teardownControlSession: async () => ({
        channels: 0,
        remoteAdbConnections: 0,
        streams: 0,
      }),
      ...bridge,
    } as never,
    controller: controller as never,
    now: () => new Date("2026-08-10T00:05:00Z"),
    automation,
  });

describe("Phase 3 service safety gates", () => {
  it("derives the STF fingerprint from the complete Android public key struct", () => {
    const struct = Buffer.alloc(524);
    struct.writeUInt32LE(64, 0);
    struct[8] = 1;
    struct.writeUInt32LE(65_537, 520);
    expect(stfAdbFingerprint(struct)).toMatch(
      /^(?:[a-f0-9]{2}:){15}[a-f0-9]{2}$/,
    );
  });

  it("rejects a public key that does not match the live ADB challenge", async () => {
    const struct = Buffer.alloc(524);
    struct.writeUInt32LE(64, 0);
    struct[8] = 1;
    struct.writeUInt32LE(65_537, 520);
    const repository = {
      featureEnabled: vi.fn().mockResolvedValue(true),
      addAdbPublicKey: vi.fn(),
    };
    const bridge = { addAdbPublicKey: vi.fn() };
    await expect(
      serviceWith(repository, bridge).addAdbPublicKey(
        actor,
        {
          title: "challenged-key",
          publicKey: `${struct.toString("base64")} workstation`,
          expectedStfFingerprint:
            "00:00:00:00:00:00:00:00:00:00:00:00:00:00:00:00",
        },
        evidence,
      ),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    expect(repository.addAdbPublicKey).not.toHaveBeenCalled();
    expect(bridge.addAdbPublicKey).not.toHaveBeenCalled();
  });

  it("rejects a base64-shaped blob that is not an Android RSA ADB public key", async () => {
    const repository = {
      featureEnabled: vi.fn().mockResolvedValue(true),
      addAdbPublicKey: vi.fn(),
    };
    const bridge = { addAdbPublicKey: vi.fn() };
    await expect(
      serviceWith(repository, bridge).addAdbPublicKey(
        actor,
        {
          title: "not-an-adb-key",
          publicKey: `${Buffer.alloc(524, 1).toString("base64")} test`,
        },
        evidence,
      ),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    expect(repository.addAdbPublicKey).not.toHaveBeenCalled();
    expect(bridge.addAdbPublicKey).not.toHaveBeenCalled();
  });

  it("returns a Platform API token once while persisting only its hash and prefix", async () => {
    const createApiToken = vi.fn().mockImplementation(async (input) => ({
      id: "00000000-0000-4000-8000-000000000009",
      name: input.name,
      prefix: input.prefix,
      scopes: input.scopes,
      expiresAt: null,
      lastUsedAt: null,
      revokedAt: null,
      createdAt: "2026-08-10T00:05:00.000Z",
    }));
    const audit = vi.fn();
    const repository = {
      featureEnabled: vi.fn().mockResolvedValue(true),
      createApiToken,
      audit,
    };
    const tokenActor = {
      ...actor,
      profile: { permissions: [PERMISSIONS.DASHBOARD_VIEW] },
    } as unknown as AuthenticatedActor;
    const created = await serviceWith(repository, {}).createApiToken(
      tokenActor,
      {
        name: "automation",
        scopes: [PERMISSIONS.DASHBOARD_VIEW],
        expiresAt: null,
      },
      evidence,
    );
    expect(created.token).toMatch(/^rdp_[A-Za-z0-9_-]{43}$/);
    expect(createApiToken).toHaveBeenCalledWith(
      expect.objectContaining({
        tokenHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        prefix: created.token.slice(0, 12),
      }),
    );
    expect(JSON.stringify(createApiToken.mock.calls)).not.toContain(
      created.token,
    );
    expect(audit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "platform.api-token.create" }),
    );
  });

  it("hands the bridge a grant without the STF worker version or shadow identity (SR-T38)", async () => {
    const repository = {
      consumeTicket: vi.fn().mockResolvedValue({
        controlSessionId: session.id,
        webSessionId: session.webSessionId,
        userId,
        authzVersion: 1,
        instanceId: session.instanceId,
        serial: session.adbSerial,
        capabilities: ["screen", "input"],
        expiresAt: new Date("2026-08-10T00:05:30.000Z"),
        correlationId: "phase4-consume-test",
      }),
    };
    const grant = await serviceWith(repository, {}).consumeTicket(
      "ticket-value",
      session.id,
      "web-session-token",
    );
    expect(Object.keys(grant).sort()).toEqual([
      "authzVersion",
      "capabilities",
      "controlSessionId",
      "correlationId",
      "expiresAt",
      "instanceId",
      "protocol",
      "serial",
      "userId",
      "webSessionId",
    ]);
    expect(grant.protocol).toBe("redroid-control-v1");
  });

  it("records Bridge metadata through the existing worker audit source", async () => {
    const audit = vi.fn();
    const repository = {
      validateControlGrant: vi
        .fn()
        .mockResolvedValue([PERMISSIONS.CONTROL_CLIPBOARD_READ]),
      featureEnabled: vi.fn().mockResolvedValue(true),
      getUser: vi
        .fn()
        .mockResolvedValue({ id: userId, username: "phase4-user" }),
      audit,
    };
    await serviceWith(repository, {}).auditControlAction(
      {
        protocol: "redroid-control-v1",
        controlSessionId: session.id,
        webSessionId: session.webSessionId,
        userId,
        authzVersion: 1,
        instanceId: session.instanceId,
        serial: session.adbSerial,
        capabilities: ["clipboard.read"],
        expiresAt: "2026-08-10T00:05:30.000Z",
        correlationId: "phase4-audit-test",
      },
      {
        eventId: "00000000-0000-4000-8000-000000000004",
        action: "stf.control.clipboard-read",
        result: "succeeded",
        metadata: { direction: "read" },
      },
    );
    // SR-T38: the grant has no display name; the record names the real user.
    expect(repository.getUser).toHaveBeenCalledWith(userId);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        source: "worker",
        actorId: userId,
        actorLabel: "phase4-user",
      }),
      expect.objectContaining({
        action: "stf.control.clipboard-read",
        metadata: expect.objectContaining({ direction: "read" }),
      }),
    );
  });

  it("issues only a short-lived hashed Phase 4 ticket bound to web session and capabilities", async () => {
    const createTicket = vi.fn();
    const repository = {
      featureEnabled: vi.fn().mockResolvedValue(true),
      getControlSession: vi.fn().mockResolvedValue(session),
      createTicket,
    };
    const phase4Actor = {
      user: {
        id: userId,
        username: "phase4-user",
        authzVersion: 7,
        roles: ["developer"],
      },
      storedSession: { id: session.webSessionId },
      profile: {
        permissions: [
          PERMISSIONS.CONTROL_SESSION_OPEN,
          PERMISSIONS.CONTROL_SCREEN_VIEW,
          PERMISSIONS.CONTROL_INPUT_SEND,
        ],
      },
    } as unknown as AuthenticatedActor;

    const ticket = await serviceWith(repository, {}).issueTicket(
      phase4Actor,
      session.id,
      ["screen", "input"],
      evidence,
    );

    expect(ticket.value).toHaveLength(43);
    expect(ticket.expiresAt).toBe("2026-08-10T00:05:30.000Z");
    expect(ticket.capabilities).toEqual(["screen", "input"]);
    expect(createTicket).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: session.id,
        webSessionId: session.webSessionId,
        authzVersion: 7,
        correlationId: evidence.correlationId,
        capabilities: ["screen", "input"],
        ticketHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
    );
    expect(JSON.stringify(createTicket.mock.calls)).not.toContain(ticket.value);
  });

  it("fails a Phase 4 ticket closed when a requested capability flag is disabled", async () => {
    const repository = {
      featureEnabled: vi
        .fn()
        .mockImplementation(async (key: string) => key !== "workspace.input"),
      getControlSession: vi.fn().mockResolvedValue(session),
      createTicket: vi.fn(),
    };
    const phase4Actor = {
      user: { id: userId, authzVersion: 1 },
      storedSession: { id: session.webSessionId },
      profile: {
        permissions: [
          PERMISSIONS.CONTROL_SESSION_OPEN,
          PERMISSIONS.CONTROL_INPUT_SEND,
        ],
      },
    } as unknown as AuthenticatedActor;
    await expect(
      serviceWith(repository, {}).issueTicket(
        phase4Actor,
        session.id,
        ["input"],
        evidence,
      ),
    ).rejects.toMatchObject({ code: "FEATURE_DISABLED", status: 503 });
    expect(repository.createTicket).not.toHaveBeenCalled();
  });

  it("reprobes capabilities for job planning without a control session", async () => {
    const actor = {
      user: { id: userId, authzVersion: 1 },
      storedSession: { id: session.webSessionId },
      profile: { permissions: [] },
    } as unknown as AuthenticatedActor;
    const saveCapabilityObservation = vi.fn();
    const audit = vi.fn();
    const getDevice = vi.fn().mockResolvedValue({ present: true, ready: true });
    await serviceWith(
      {
        getBindingForInstance: vi.fn(async (instanceId: string) =>
          instanceId === "ins-live"
            ? {
                id: "binding-live",
                status: "active",
                adbSerial: "127.0.0.1:7401",
              }
            : { id: "binding-gone", status: "retired", adbSerial: "x" },
        ),
        saveCapabilityObservation,
        audit,
      },
      { getDevice, capabilities: vi.fn().mockResolvedValue({}) },
      { getInstance: vi.fn().mockResolvedValue({ apiLevel: 34 }) },
    ).reprobeInstanceCapabilities(
      actor,
      ["ins-live", "ins-gone", "ins-live"],
      evidence,
    );
    // Once per live device; a device without an active binding stays unknown.
    expect(getDevice).toHaveBeenCalledTimes(1);
    expect(saveCapabilityObservation).toHaveBeenCalledWith(
      expect.objectContaining({
        bindingId: "binding-live",
        capability: "screenshot",
        state: "supported",
        staleAt: new Date("2026-08-10T00:10:00Z"),
      }),
    );
    expect(audit).toHaveBeenCalledTimes(1);
    expect(audit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: "stf.capability.reprobe",
        targetType: "instance",
        targetId: "ins-live",
      }),
    );
  });

  it("gates device capabilities across supported, unsupported and stale reprobe states", async () => {
    const capabilityActor = {
      user: { id: userId, authzVersion: 1 },
      storedSession: { id: session.webSessionId },
      profile: {
        permissions: [
          PERMISSIONS.CONTROL_SESSION_OPEN,
          PERMISSIONS.CONTROL_INFO_VIEW,
        ],
      },
    } as unknown as AuthenticatedActor;
    const baseRepository = {
      featureEnabled: vi.fn().mockResolvedValue(true),
      getControlSession: vi.fn().mockResolvedValue(session),
      createTicket: vi.fn(),
    };
    await expect(
      serviceWith(
        {
          ...baseRepository,
          capabilityObservations: vi.fn().mockResolvedValue(
            new Map([
              [
                "device-info",
                {
                  state: "unsupported",
                  staleAt: new Date("2026-08-10T00:10:00Z"),
                },
              ],
            ]),
          ),
        },
        {},
      ).issueTicket(capabilityActor, session.id, ["device-info"], evidence),
    ).rejects.toMatchObject({ code: "CAPABILITY_UNSUPPORTED" });
    // A stale observation is refreshed on the spot instead of refusing the
    // ticket: HTTP MCP and the agent worker have no page that reprobes.
    const saveCapabilityObservation = vi.fn();
    const audit = vi.fn();
    const staleRepository = {
      ...baseRepository,
      createTicket: vi.fn(),
      getBindingForInstance: vi.fn().mockResolvedValue({
        id: session.bindingId,
        status: "active",
        adbSerial: "127.0.0.1:7401",
      }),
      saveCapabilityObservation,
      audit,
      capabilityObservations: vi
        .fn()
        .mockResolvedValueOnce(
          new Map([
            [
              "device-info",
              {
                state: "supported",
                staleAt: new Date("2026-08-10T00:04:59Z"),
              },
            ],
          ]),
        )
        .mockResolvedValueOnce(
          new Map([
            [
              "device-info",
              {
                state: "supported",
                staleAt: new Date("2026-08-10T00:10:00Z"),
              },
            ],
          ]),
        ),
    };
    await expect(
      serviceWith(
        staleRepository,
        {
          getDevice: vi.fn().mockResolvedValue({ present: true, ready: true }),
          capabilities: vi.fn().mockResolvedValue({}),
        },
        { getInstance: vi.fn().mockResolvedValue({ apiLevel: 33 }) },
      ).issueTicket(capabilityActor, session.id, ["device-info"], evidence),
    ).resolves.toMatchObject({ capabilities: ["device-info"] });
    expect(saveCapabilityObservation).toHaveBeenCalledWith(
      expect.objectContaining({
        capability: "device-info",
        state: "supported",
      }),
    );
    expect(audit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: "stf.capability.reprobe" }),
    );
    // No observation and a device that is not ready: the reprobe records
    // unsupported, and the ticket is still refused for that reason.
    await expect(
      serviceWith(
        {
          ...staleRepository,
          saveCapabilityObservation: vi.fn(),
          audit: vi.fn(),
          capabilityObservations: vi
            .fn()
            .mockResolvedValueOnce(new Map())
            .mockResolvedValueOnce(
              new Map([
                [
                  "device-info",
                  {
                    state: "unsupported",
                    staleAt: new Date("2026-08-10T00:10:00Z"),
                  },
                ],
              ]),
            ),
        },
        {
          getDevice: vi.fn().mockResolvedValue({ present: true, ready: false }),
          capabilities: vi.fn().mockResolvedValue({}),
        },
        { getInstance: vi.fn().mockResolvedValue({ apiLevel: 33 }) },
      ).issueTicket(capabilityActor, session.id, ["device-info"], evidence),
    ).rejects.toMatchObject({ code: "CAPABILITY_UNSUPPORTED" });
    const createTicket = vi.fn();
    await expect(
      serviceWith(
        {
          ...baseRepository,
          createTicket,
          capabilityObservations: vi.fn().mockResolvedValue(
            new Map([
              [
                "device-info",
                {
                  state: "supported",
                  staleAt: new Date("2026-08-10T00:10:00Z"),
                },
              ],
            ]),
          ),
        },
        {},
      ).issueTicket(capabilityActor, session.id, ["device-info"], evidence),
    ).resolves.toMatchObject({ capabilities: ["device-info"] });
    expect(createTicket).toHaveBeenCalledOnce();
  });

  it("preserves VAULT_UNAVAILABLE for the fail-closed Store account add gate", async () => {
    const storeActor = {
      user: { id: userId, authzVersion: 1 },
      storedSession: { id: session.webSessionId },
      profile: {
        permissions: [
          PERMISSIONS.CONTROL_SESSION_OPEN,
          PERMISSIONS.CONTROL_AUTOMATION_STORE_ACCOUNT,
        ],
      },
    } as unknown as AuthenticatedActor;
    const repository = {
      featureEnabled: vi.fn().mockResolvedValue(true),
      getControlSession: vi.fn().mockResolvedValue(session),
      capabilityObservations: vi.fn().mockResolvedValue(
        new Map([
          [
            "store-account.add",
            {
              state: "unsupported",
              staleAt: new Date("2026-08-10T00:10:00Z"),
              errorCode: "VAULT_UNAVAILABLE",
            },
          ],
        ]),
      ),
    };
    await expect(
      serviceWith(repository, {}).issueTicket(
        storeActor,
        session.id,
        ["store-account.add"],
        evidence,
      ),
    ).rejects.toMatchObject({ code: "VAULT_UNAVAILABLE" });
  });

  it("validates the complete control target tuple and rejects a crossed instance or serial", async () => {
    const validateControlGrant = vi
      .fn()
      .mockImplementation(async (input) =>
        input.sessionId === session.id &&
        input.webSessionId === session.webSessionId &&
        input.userId === session.userId &&
        input.authzVersion === 7 &&
        input.instanceId === session.instanceId &&
        input.serial === session.adbSerial
          ? [PERMISSIONS.CONTROL_INPUT_SEND]
          : [],
      );
    const repository = {
      validateControlGrant,
      featureEnabled: vi.fn().mockResolvedValue(true),
    };
    const service = serviceWith(repository, {});
    const exact = {
      sessionId: session.id,
      webSessionId: session.webSessionId,
      userId: session.userId,
      authzVersion: 7,
      instanceId: session.instanceId,
      serial: session.adbSerial,
      capabilities: ["input" as const],
    };

    await expect(service.validateGrant(exact)).resolves.toBeUndefined();
    await expect(
      service.validateGrant({ ...exact, instanceId: "instance-2" }),
    ).rejects.toMatchObject({
      code: "CONTROL_SESSION_NOT_ACTIVE",
      status: 409,
    });
    await expect(
      service.validateGrant({ ...exact, serial: "127.0.0.1:56002" }),
    ).rejects.toMatchObject({
      code: "CONTROL_SESSION_NOT_ACTIVE",
      status: 409,
    });
    expect(validateControlGrant).toHaveBeenCalledWith(exact);
  });

  it("excludes Controller tombstones and invalid ADB ports from STF bindings", async () => {
    const repository = {
      featureEnabled: vi.fn().mockResolvedValue(true),
      upsertBinding: vi.fn(),
    };
    const bridge = {
      batchDeviceStatus: vi.fn().mockResolvedValue({
        devices: [],
        missingSerials: ["127.0.0.1:56000"],
        observedAt: "2026-08-10T00:05:00Z",
        freshness: "fresh",
      }),
    };
    const base = {
      id: "live",
      logicalSerial: "rd-live",
      adbPort: 56000,
      observedState: "available",
      publish: true,
      updatedAt: "2026-08-10T00:00:00Z",
    };
    const controller = {
      listInstances: vi.fn().mockResolvedValue([
        base,
        {
          ...base,
          id: "deleted",
          logicalSerial: "rd-deleted",
          adbPort: 0,
          observedState: "deleted",
        },
        { ...base, id: "invalid", logicalSerial: "rd-invalid", adbPort: 0 },
      ]),
    };
    const result = await serviceWith(
      repository,
      bridge,
      controller,
    ).reconcileBindings(evidence);
    expect(result.instances.map((instance) => instance.id)).toEqual(["live"]);
    expect(bridge.batchDeviceStatus).toHaveBeenCalledWith(
      ["127.0.0.1:56000"],
      expect.anything(),
    );
    expect(repository.upsertBinding).toHaveBeenCalledOnce();
  });

  it("excludes stopped and unpublished instances from the remote device pool", async () => {
    const running = {
      id: "running",
      displayName: "Running phone",
      logicalSerial: "rd-running",
      adbPort: 56001,
      desiredState: "running",
      observedState: "available",
      healthState: "healthy",
      publicationState: "published",
      publish: true,
      updatedAt: "2026-08-10T00:00:00Z",
    };
    const stopped = {
      ...running,
      id: "stopped",
      displayName: "Stopped phone",
      logicalSerial: "rd-stopped",
      adbPort: 56000,
      desiredState: "stopped",
      observedState: "stopped",
      healthState: "unknown",
      publicationState: "unpublished",
    };
    const repository = {
      featureEnabled: vi.fn().mockResolvedValue(true),
      upsertBinding: vi.fn(),
      listControlSessions: vi.fn().mockResolvedValue([]),
    };
    const bridge = {
      batchDeviceStatus: vi.fn().mockResolvedValue({
        devices: [
          {
            serial: "127.0.0.1:56001",
            present: true,
            ready: true,
            using: false,
            ownerRef: null,
            observedAt: "2026-08-10T00:05:00Z",
            freshness: "fresh",
          },
          {
            serial: "127.0.0.1:56000",
            present: false,
            ready: true,
            using: false,
            ownerRef: null,
            observedAt: "2026-08-10T00:05:00Z",
            freshness: "fresh",
          },
        ],
        missingSerials: [],
        observedAt: "2026-08-10T00:05:00Z",
        freshness: "fresh",
      }),
      listGroups: vi.fn().mockResolvedValue([]),
    };
    const controller = {
      listInstances: vi.fn().mockResolvedValue([running, stopped]),
    };

    const result = await serviceWith(repository, bridge, controller).listPool(
      actor,
      evidence,
    );

    expect(result.map((instance) => instance.id)).toEqual(["running"]);
    expect(result[0]).toMatchObject({ androidRelease: null, apiLevel: null });
  });

  it("fails acquireControl with wait/abort choices while an automation job holds the instance", async () => {
    await expect(
      serviceWith(
        { featureEnabled: vi.fn().mockResolvedValue(true) },
        {},
        {},
        {
          inspect: vi.fn().mockResolvedValue({
            jobId: "job-1",
            taskRunId: "run-1",
            instanceId: "instance-1",
          }),
          abort: vi.fn(),
        },
      ).acquireControl(actor, "instance-1", "idemp-job-lock", evidence),
    ).rejects.toMatchObject({
      code: "AUTOMATION_JOB_ACTIVE",
      status: 409,
      details: { choices: ["wait", "abort"], jobId: "job-1" },
    } satisfies Partial<PlatformError>);
  });

  it("fails Controller lifecycle closed while a control session is active", async () => {
    const service = serviceWith(
      { activeControlForInstance: vi.fn().mockResolvedValue(session) },
      {},
    );
    await expect(
      service.assertNoActiveControl("instance-1"),
    ).rejects.toMatchObject({
      code: "CONTROL_SESSION_ACTIVE",
      status: 409,
    } satisfies Partial<PlatformError>);
  });

  it("fails Controller lifecycle closed while an automation job holds the instance", async () => {
    const service = serviceWith(
      { activeControlForInstance: vi.fn().mockResolvedValue(null) },
      {},
      {},
      {
        inspect: vi.fn().mockResolvedValue({
          jobId: "job-1",
          taskRunId: "run-1",
          instanceId: "instance-1",
        }),
        abort: vi.fn(),
      },
    );
    await expect(
      service.assertNoActiveControl("instance-1"),
    ).rejects.toMatchObject({
      code: "AUTOMATION_JOB_ACTIVE",
      status: 409,
      details: { choices: ["wait", "abort"], jobId: "job-1" },
    } satisfies Partial<PlatformError>);
  });

  it("force releases active controls immediately when authorization changes", async () => {
    const repository = {
      activeSessionsForUser: vi.fn().mockResolvedValue([session]),
      markControlReleasing: vi.fn(),
      markControlReleased: vi.fn(),
    };
    const bridge = {
      teardownControlSession: vi.fn().mockResolvedValue({
        channels: 1,
        remoteAdbConnections: 0,
        streams: 0,
      }),
    };
    await serviceWith(repository, bridge).releaseUserControlSessions(
      userId,
      "authorization_changed",
      evidence,
    );
    expect(repository.markControlReleasing).toHaveBeenCalledWith(session.id);
    expect(bridge.teardownControlSession).toHaveBeenCalledWith(
      session.id,
      expect.anything(),
    );
    expect(repository.markControlReleased).toHaveBeenCalledWith(
      session.id,
      userId,
      "authorization_changed",
    );
  });

  // The console heartbeat stopped five minutes before `now` in every case
  // below, so without an endpoint each of these sessions would be released.
  const reconcileWith = async (over: Record<string, unknown>) => {
    const repository = {
      listControlSessions: vi
        .fn()
        .mockResolvedValue([
          { ...session, adbOpenedAt: null, adbPermanent: false, ...over },
        ]),
      markControlReleased: vi.fn(),
      setAdbEndpointWindow: vi.fn(),
      allocateRemoteAdbPort: vi.fn().mockResolvedValue(7600),
    };
    const bridge = {
      getDevice: vi.fn(),
      teardownControlSession: vi.fn().mockResolvedValue({
        channels: 0,
        remoteAdbConnections: 0,
        streams: 0,
      }),
      openRemoteAdbEndpoint: vi.fn().mockResolvedValue({}),
      closeRemoteAdbEndpoint: vi.fn().mockResolvedValue(0),
      listRemoteAdbEndpoints: vi.fn().mockResolvedValue([]),
    };
    await serviceWith(repository, bridge, {
      getInstance: vi.fn().mockResolvedValue({ id: session.instanceId }),
    }).reconcileSessions(evidence);
    return { repository, bridge };
  };

  it("keeps a session whose ADB endpoint is still open without a console heartbeat", async () => {
    const { repository, bridge } = await reconcileWith({
      adbExpiresAt: new Date("2026-08-10T08:00:00Z"),
    });
    expect(repository.markControlReleased).not.toHaveBeenCalled();
    expect(bridge.teardownControlSession).not.toHaveBeenCalled();
    expect(bridge.closeRemoteAdbEndpoint).not.toHaveBeenCalled();
    // Held: reopened on its port, which is also what survives a bridge restart.
    expect(bridge.openRemoteAdbEndpoint).toHaveBeenCalled();
    expect(bridge.getDevice).not.toHaveBeenCalled();
  });

  it("releases the unattended device once its endpoint lapsed", async () => {
    const { repository, bridge } = await reconcileWith({
      adbExpiresAt: new Date("2026-08-10T00:04:00Z"),
    });
    expect(bridge.teardownControlSession).toHaveBeenCalledWith(
      session.id,
      expect.anything(),
    );
    expect(repository.markControlReleased).toHaveBeenCalledWith(
      session.id,
      userId,
      "heartbeat_timeout",
    );
  });

  it("never expires a permanent endpoint", async () => {
    const { repository, bridge } = await reconcileWith({
      adbPermanent: true,
      adbExpiresAt: new Date("2026-08-10T00:01:00Z"),
    });
    expect(bridge.closeRemoteAdbEndpoint).not.toHaveBeenCalled();
    expect(bridge.openRemoteAdbEndpoint).toHaveBeenCalled();
    expect(repository.markControlReleased).not.toHaveBeenCalled();
  });

  // Groups moved from STF to Postgres. STF's group model never gated device
  // access, so the round trip only bought a second source of truth; these tests
  // pin the invariants that survived the move and the one it created.
  const groupRecord = (over: Record<string, unknown> = {}) => ({
    id: "11111111-1111-4111-8111-111111111111",
    name: "managed",
    groupClass: "once",
    state: "ready",
    startAt: new Date("2026-08-12T02:00:00.000Z"),
    stopAt: new Date("2026-08-12T03:00:00.000Z"),
    repetitions: 0,
    displayTimeZone: "UTC",
    createdByUserId: userId,
    instanceIds: [] as string[],
    memberUserIds: [] as string[],
    updatedAt: new Date("2026-08-10T00:00:00.000Z"),
    ...over,
  });

  const groupWrite = (over: Record<string, unknown> = {}) => ({
    name: "managed",
    class: "once" as const,
    state: "ready" as const,
    schedule: {
      startAt: "2026-08-12T02:00:00.000Z",
      stopAt: "2026-08-12T03:00:00.000Z",
      repetitions: 0,
      displayTimeZone: "UTC",
    },
    instanceIds: [] as string[],
    memberUserIds: [] as string[],
    ...over,
  });

  it("deletes a group without invoking any Controller mutation", async () => {
    const record = groupRecord();
    const repository = {
      featureEnabled: vi.fn().mockResolvedValue(true),
      listGroups: vi.fn().mockResolvedValue([record]),
      deleteGroup: vi.fn().mockResolvedValue(true),
      beginOperation: vi.fn().mockResolvedValue({ state: "new" }),
      finishOperation: vi.fn(),
      audit: vi.fn(),
      withGroupMutationLock: vi
        .fn()
        .mockImplementation(async (_groupId, operation) => operation()),
    };
    const controller = {
      deleteInstance: vi.fn(),
      stopInstance: vi.fn(),
      resetInstance: vi.fn(),
    };
    await serviceWith(repository, {}, controller).deleteGroup(
      actor,
      record.id,
      "idem-group-delete",
      evidence,
    );
    expect(repository.deleteGroup).toHaveBeenCalledOnce();
    // A group is a label over instances, never their lifecycle.
    expect(controller.deleteInstance).not.toHaveBeenCalled();
    expect(controller.stopInstance).not.toHaveBeenCalled();
    expect(controller.resetInstance).not.toHaveBeenCalled();
  });

  it("never reaches STF when writing a group", async () => {
    const record = groupRecord();
    const repository = {
      featureEnabled: vi.fn().mockResolvedValue(true),
      listGroups: vi.fn().mockResolvedValue([record]),
      mapInstanceIds: vi.fn().mockResolvedValue(new Map()),
      mapUsers: vi.fn().mockResolvedValue(new Map()),
      updateGroup: vi.fn().mockResolvedValue(groupRecord({ name: "renamed" })),
      beginOperation: vi.fn().mockResolvedValue({ state: "new" }),
      finishOperation: vi.fn(),
      audit: vi.fn(),
      withGroupMutationLock: vi
        .fn()
        .mockImplementation(async (_groupId, operation) => operation()),
    };
    // Any property access on this proxy is a bridge call that should not happen.
    const bridge = new Proxy(
      {},
      {
        get(_target, property) {
          throw new Error(
            `group write reached STF via bridge.${String(property)}`,
          );
        },
      },
    );
    const service = serviceWith(repository, bridge);
    const [current] = await service.listGroups(actor, evidence);

    await expect(
      service.updateGroup(
        actor,
        record.id,
        groupWrite({ name: "renamed" }),
        current!.version,
        "idem-no-stf",
        evidence,
      ),
    ).resolves.toMatchObject({ name: "renamed" });
    expect(repository.updateGroup).toHaveBeenCalledOnce();
  });

  it("serializes group updates before checking the optimistic version", async () => {
    let record = groupRecord({ name: "initial" });
    let lockTail: Promise<unknown> = Promise.resolve();
    const repository = {
      featureEnabled: vi.fn().mockResolvedValue(true),
      listGroups: vi.fn().mockImplementation(async () => [record]),
      mapInstanceIds: vi.fn().mockResolvedValue(new Map()),
      mapUsers: vi.fn().mockResolvedValue(new Map()),
      updateGroup: vi
        .fn()
        .mockImplementation(async (_groupId, input: { name: string }) => {
          record = groupRecord({ name: input.name, updatedAt: new Date() });
          return record;
        }),
      beginOperation: vi.fn().mockResolvedValue({ state: "new" }),
      finishOperation: vi.fn(),
      audit: vi.fn(),
      withGroupMutationLock: vi
        .fn()
        .mockImplementation((_groupId, operation) => {
          const result = lockTail.then(() => operation());
          lockTail = result.then(
            () => undefined,
            () => undefined,
          );
          return result;
        }),
    };
    const service = serviceWith(repository, {});
    const [current] = await service.listGroups(actor, evidence);

    const results = await Promise.allSettled([
      service.updateGroup(
        actor,
        record.id,
        groupWrite({ name: "winner" }),
        current!.version,
        "idem-race-a",
        evidence,
      ),
      service.updateGroup(
        actor,
        record.id,
        groupWrite({ name: "loser" }),
        current!.version,
        "idem-race-b",
        evidence,
      ),
    ]);

    expect(
      results.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    expect(
      results.find((result) => result.status === "rejected"),
    ).toMatchObject({
      reason: expect.objectContaining({
        code: "RESOURCE_VERSION_CONFLICT",
        status: 409,
      }),
    });
    // The loser must not have written; the lock is what makes the version check
    // meaningful rather than advisory.
    expect(repository.updateGroup).toHaveBeenCalledOnce();
  });

  it("shows a non-admin only the groups they created or belong to", async () => {
    const otherUserId = "00000000-0000-4000-8000-000000000004";
    const repository = {
      featureEnabled: vi.fn().mockResolvedValue(true),
      listGroups: vi.fn().mockResolvedValue([
        groupRecord({
          id: "22222222-2222-4222-8222-222222222222",
          name: "mine",
          createdByUserId: userId,
        }),
        groupRecord({
          id: "33333333-3333-4333-8333-333333333333",
          name: "member-of",
          createdByUserId: otherUserId,
          memberUserIds: [userId],
        }),
        groupRecord({
          id: "44444444-4444-4444-8444-444444444444",
          name: "someone-elses",
          createdByUserId: otherUserId,
          memberUserIds: [otherUserId],
        }),
      ]),
    };
    // `actor` is a platform_admin, which sees everything by design.
    const developer = {
      user: { id: userId, username: "phase3-dev", roles: ["developer"] },
      storedSession: actor.storedSession,
    } as unknown as AuthenticatedActor;

    await expect(
      serviceWith(repository, {}).listGroups(developer, evidence),
    ).resolves.toEqual([
      expect.objectContaining({ name: "mine" }),
      expect.objectContaining({ name: "member-of" }),
    ]);
    await expect(
      serviceWith(repository, {}).listGroups(actor, evidence),
    ).resolves.toHaveLength(3);
  });
});

describe("remote-ADB relay (SR-T25)", () => {
  const keyText = readFileSync(
    new URL(
      "../../../redroid-bridge/fixtures/remote-adb/test-adbkey.pub",
      import.meta.url,
    ),
    "utf8",
  ).trim();

  it("returns the holder's keys with the STF fingerprint", async () => {
    const repository = {
      getControlSession: vi.fn().mockResolvedValue(session),
      listAdbPublicKeyTexts: vi.fn().mockResolvedValue([keyText]),
    };
    await expect(
      serviceWith(repository, {}).remoteAdbKeys(session.id),
    ).resolves.toEqual({
      userId,
      keys: [
        {
          fingerprint: "71:c3:13:19:ab:d3:ac:68:c8:6b:3f:f2:d3:f3:67:cf",
          publicKey: keyText,
        },
      ],
    });
    expect(repository.listAdbPublicKeyTexts).toHaveBeenCalledWith(userId);
  });

  it.each([
    ["missing", null],
    ["released", { ...session, status: "released" }],
  ])("refuses keys for a %s session", async (_name, record) => {
    const repository = {
      getControlSession: vi.fn().mockResolvedValue(record),
      listAdbPublicKeyTexts: vi.fn(),
    };
    await expect(
      serviceWith(repository, {}).remoteAdbKeys(session.id),
    ).rejects.toMatchObject({ code: "CONTROL_SESSION_NOT_ACTIVE" });
    expect(repository.listAdbPublicKeyTexts).not.toHaveBeenCalled();
  });

  it("audits a connect as the session holder from the worker source", async () => {
    const audit = vi.fn();
    const repository = {
      getControlSession: vi.fn().mockResolvedValue(session),
      getUser: vi.fn().mockResolvedValue({
        id: userId,
        username: "phase3-user",
        status: "active",
      }),
      audit,
    };
    await serviceWith(repository, {}).auditRemoteAdb(session.id, {
      eventId: "00000000-0000-4000-8000-000000000005",
      action: "stf.control.remote-adb-connect",
      result: "succeeded",
      metadata: { fingerprint: "aa", protocolVersion: 16777217 },
    });
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: userId,
        actorLabel: "phase3-user",
        source: "worker",
      }),
      expect.objectContaining({
        action: "stf.control.remote-adb-connect",
        targetId: session.id,
        metadata: expect.objectContaining({
          serial: session.adbSerial,
          fingerprint: "aa",
        }),
      }),
    );
  });

  it("refuses a connect audit after release but records the disconnect", async () => {
    const released = { ...session, status: "released" };
    const audit = vi.fn();
    const repository = {
      getControlSession: vi.fn().mockResolvedValue(released),
      getUser: vi.fn().mockResolvedValue(null),
      audit,
    };
    const service = serviceWith(repository, {});
    await expect(
      service.auditRemoteAdb(session.id, {
        eventId: "00000000-0000-4000-8000-000000000006",
        action: "stf.control.remote-adb-connect",
        result: "succeeded",
      }),
    ).rejects.toMatchObject({ code: "CONTROL_SESSION_NOT_ACTIVE" });
    await service.auditRemoteAdb(session.id, {
      eventId: "00000000-0000-4000-8000-000000000007",
      action: "stf.control.remote-adb-disconnect",
      result: "succeeded",
      metadata: { durationMs: 10 },
    });
    expect(audit).toHaveBeenCalledTimes(1);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ actorId: userId, actorLabel: userId }),
      expect.objectContaining({ action: "stf.control.remote-adb-disconnect" }),
    );
  });

  it("refuses an audit for an unknown session", async () => {
    const repository = { getControlSession: vi.fn().mockResolvedValue(null) };
    await expect(
      serviceWith(repository, {}).auditRemoteAdb(session.id, {
        eventId: "00000000-0000-4000-8000-000000000008",
        action: "stf.control.remote-adb-disconnect",
        result: "succeeded",
      }),
    ).rejects.toMatchObject({ code: "RESOURCE_NOT_VISIBLE" });
  });
});

describe("native remote ADB (SR-T27)", () => {
  const binding = {
    id: "binding-1",
    controllerInstanceId: session.instanceId,
    logicalSerial: "logical-1",
    adbSerial: session.adbSerial,
    status: "active",
    remoteAdbPort: null,
  };
  const ports = { min: 7600, max: 7699 };
  const nativeCapabilities = {
    contractVersion: "3.7.9",
    dataPlane: "redroid-control-v1",
    deviceBackend: {
      commands: "native",
      screen: "native",
      remoteAdb: "native",
      lease: "platform",
      remoteAdbPorts: ports,
    },
  };
  const endpoint = {
    controlSessionId: session.id,
    serial: session.adbSerial,
    port: 7600,
    endpoint: "192.168.10.144:7600",
    openedAt: "2026-08-10T00:05:00.000Z",
    connections: 0,
  };
  const repositoryWith = <T extends Record<string, unknown>>(
    overrides: T = {} as T,
  ) => ({
    featureEnabled: vi.fn().mockResolvedValue(true),
    getControlSession: vi.fn().mockResolvedValue(session),
    getBindingForInstance: vi.fn().mockResolvedValue(binding),
    getSystemSetting: vi.fn().mockResolvedValue(null),
    allocateRemoteAdbPort: vi.fn().mockResolvedValue(7600),
    setAdbEndpointWindow: vi.fn(),
    setAdbPermanent: vi.fn(),
    getUser: vi.fn().mockResolvedValue({
      id: userId,
      username: "phase3-user",
      status: "active",
    }),
    audit: vi.fn(),
    ...overrides,
  });
  const bridgeWith = <T extends Record<string, unknown>>(
    overrides: T = {} as T,
  ) => ({
    capabilities: vi.fn().mockResolvedValue(nativeCapabilities),
    openRemoteAdbEndpoint: vi.fn().mockResolvedValue(endpoint),
    closeRemoteAdbEndpoint: vi.fn().mockResolvedValue(1),
    listRemoteAdbEndpoints: vi.fn().mockResolvedValue([endpoint]),
    teardownControlSession: vi
      .fn()
      .mockResolvedValue({ channels: 0, remoteAdbConnections: 1, streams: 0 }),
    getDevice: vi.fn(),
    ...overrides,
  });
  const controller = { getInstance: vi.fn().mockRejectedValue(new Error("x")) };

  it("opens the relay endpoint on the binding's port and records the window", async () => {
    const repository = repositoryWith();
    const bridge = bridgeWith();
    const opened = await serviceWith(
      repository,
      bridge,
      controller,
    ).openRemoteAdb(actor, session.id, evidence);
    expect(repository.allocateRemoteAdbPort).toHaveBeenCalledWith(
      binding.id,
      ports,
    );
    expect(bridge.openRemoteAdbEndpoint).toHaveBeenCalledWith(
      session.id,
      { serial: session.adbSerial, userId, port: 7600 },
      expect.anything(),
    );
    expect(opened).toMatchObject({
      endpoint: "192.168.10.144:7600",
      serial: session.adbSerial,
    });
    expect(repository.setAdbEndpointWindow).toHaveBeenCalledWith(
      session.id,
      expect.objectContaining({ openedAt: endpoint.openedAt }),
    );
    expect(repository.audit).toHaveBeenCalledWith(
      expect.objectContaining({ actorId: userId }),
      expect.objectContaining({ action: "stf.control.remote-adb-open" }),
    );
  });

  it("answers REMOTE_ADB_PORT_EXHAUSTED when no port is left", async () => {
    const repository = repositoryWith({
      allocateRemoteAdbPort: vi.fn().mockResolvedValue(null),
    });
    const bridge = bridgeWith();
    await expect(
      serviceWith(repository, bridge, controller).openRemoteAdb(
        actor,
        session.id,
        evidence,
      ),
    ).rejects.toMatchObject({ code: "REMOTE_ADB_PORT_EXHAUSTED", status: 503 });
    expect(bridge.openRemoteAdbEndpoint).not.toHaveBeenCalled();
  });

  it("reads and lists the endpoint from the relay's table", async () => {
    const repository = repositoryWith({
      listControlSessions: vi.fn().mockResolvedValue([session]),
    });
    const bridge = bridgeWith();
    const service = serviceWith(repository, bridge, controller);
    await expect(
      service.readRemoteAdb(actor, session.id, evidence),
    ).resolves.toMatchObject({ open: true, endpoint: "192.168.10.144:7600" });
    await expect(service.listRemoteAdb(actor, evidence)).resolves.toMatchObject(
      {
        endpoints: [{ sessionId: session.id, endpoint: "192.168.10.144:7600" }],
      },
    );
    expect(bridge.getDevice).not.toHaveBeenCalled();
    bridge.listRemoteAdbEndpoints.mockResolvedValue([]);
    await expect(
      service.readRemoteAdb(actor, session.id, evidence),
    ).resolves.toMatchObject({ open: false });
  });

  it("closes the relay endpoint on close, and tears the session down on release", async () => {
    const repository = repositoryWith({
      markControlReleasing: vi.fn(),
      markControlReleased: vi.fn(),
    });
    const bridge = bridgeWith();
    const service = serviceWith(repository, bridge, controller);
    await service.closeRemoteAdb(actor, session.id, evidence);
    expect(bridge.closeRemoteAdbEndpoint).toHaveBeenCalledWith(
      session.id,
      expect.anything(),
    );
    expect(repository.setAdbEndpointWindow).toHaveBeenCalledWith(
      session.id,
      null,
    );
    await service.releaseControl(actor, session.id, false, evidence);
    // 03 §3.3: the teardown closes the endpoint with the channel and stream.
    expect(bridge.teardownControlSession).toHaveBeenCalledWith(
      session.id,
      expect.anything(),
    );
    expect(repository.markControlReleased).toHaveBeenCalled();
  });

  it("opens for the control channel as the session holder (03 §3.6)", async () => {
    const repository = repositoryWith();
    const bridge = bridgeWith();
    await expect(
      serviceWith(repository, bridge, controller).openRemoteAdbForChannel(
        session.id,
        evidence,
      ),
    ).resolves.toMatchObject({ endpoint: "192.168.10.144:7600" });
    expect(repository.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: userId,
        actorLabel: "phase3-user",
        source: "worker",
      }),
      expect.objectContaining({ action: "stf.control.remote-adb-open" }),
    );
    repository.getControlSession.mockResolvedValue({
      ...session,
      status: "released",
    });
    await expect(
      serviceWith(repository, bridge, controller).openRemoteAdbForChannel(
        session.id,
        evidence,
      ),
    ).rejects.toMatchObject({ code: "CONTROL_SESSION_NOT_ACTIVE" });
  });

  it("reconciles: reopens held endpoints, closes expired and orphaned ones", async () => {
    const held = {
      ...session,
      id: "00000000-0000-4000-8000-000000000011",
      adbPermanent: true,
    };
    // Still heartbeating, so only its lapsed window is closed.
    const expired = {
      ...session,
      id: "00000000-0000-4000-8000-000000000012",
      lastHeartbeatAt: new Date("2026-08-10T00:05:00Z"),
      adbExpiresAt: new Date("2026-08-10T00:00:00Z"),
    };
    const orphan = {
      ...endpoint,
      controlSessionId: "00000000-0000-4000-8000-000000000013",
    };
    const repository = repositoryWith({
      listControlSessions: vi.fn().mockResolvedValue([held, expired]),
      getControlSession: vi.fn(async (id: string) =>
        id === orphan.controlSessionId
          ? { ...session, status: "released" }
          : held,
      ),
      markControlReleased: vi.fn(),
    });
    const bridge = bridgeWith({
      listRemoteAdbEndpoints: vi.fn().mockResolvedValue([orphan]),
    });
    await serviceWith(repository, bridge, controller).reconcileSessions(
      evidence,
    );
    expect(bridge.openRemoteAdbEndpoint).toHaveBeenCalledWith(
      held.id,
      { serial: session.adbSerial, userId, port: 7600 },
      expect.anything(),
    );
    expect(bridge.closeRemoteAdbEndpoint).toHaveBeenCalledWith(
      expired.id,
      expect.anything(),
    );
    expect(repository.setAdbEndpointWindow).toHaveBeenCalledWith(
      expired.id,
      null,
    );
    expect(bridge.closeRemoteAdbEndpoint).toHaveBeenCalledWith(
      orphan.controlSessionId,
      expect.anything(),
    );
    expect(bridge.getDevice).not.toHaveBeenCalled();
    expect(repository.markControlReleased).not.toHaveBeenCalled();
  });
});
