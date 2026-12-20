import { describe, expect, it, vi } from "vitest";
import { StfContractError } from "@redroid/redroid-contract";

import { PlatformError } from "../auth/errors.js";
import type { AuthenticatedActor, RequestEvidence } from "../auth/model.js";
import { Phase3Service } from "./service.js";

// SR-T28: the platform holds device leases (01 §5.12); since SR-T37 it is the
// only lease there is.

const userId = "00000000-0000-4000-8000-000000000001";
const otherUserId = "00000000-0000-4000-8000-0000000000b2";
const evidence: RequestEvidence = {
  requestId: "platform-lease-test",
  correlationId: "platform-lease-test",
  ipHash: null,
  userAgentSummary: "vitest",
};
const actor = {
  user: { id: userId, username: "new-user", roles: ["platform_admin"] },
  storedSession: { id: "00000000-0000-4000-8000-000000000002" },
} as unknown as AuthenticatedActor;
const NOW = new Date("2026-10-03T10:00:00Z");

const session = {
  id: "00000000-0000-4000-8000-000000000003",
  userId,
  webSessionId: "00000000-0000-4000-8000-000000000002",
  instanceId: "instance-1",
  bindingId: "binding-1",
  adbSerial: "127.0.0.1:56003",
  bridgeRef: "native:x",
  status: "active",
  startedAt: NOW,
  lastHeartbeatAt: NOW,
  releasedAt: null,
  reason: null,
  adbOpenedAt: null,
  adbExpiresAt: null,
  adbPermanent: false,
};
const binding = {
  id: "binding-1",
  controllerInstanceId: "instance-1",
  logicalSerial: "rd-1",
  adbSerial: "127.0.0.1:56003",
  status: "active",
  remoteAdbPort: 7600,
};
const platformCapabilities = {
  contractVersion: "3.7.9",
  dataPlane: "redroid-control-v1",
  deviceBackend: {
    commands: "native",
    screen: "native",
    remoteAdb: "native",
    lease: "platform",
    remoteAdbPorts: { min: 7600, max: 7699 },
  },
};
const readyDevice = {
  serial: "127.0.0.1:56003",
  present: true,
  ready: true,
  using: false,
  ownerRef: null,
  remoteConnect: false,
  remoteConnectEndpoint: null,
  observedAt: NOW.toISOString(),
  freshness: "fresh",
};

const bridgeWith = <T extends Record<string, unknown>>(
  overrides: T = {} as T,
) => ({
  capabilities: vi.fn().mockResolvedValue(platformCapabilities),
  getDevice: vi.fn().mockResolvedValue(readyDevice),
  teardownControlSession: vi
    .fn()
    .mockResolvedValue({ channels: 1, remoteAdbConnections: 0, streams: 0 }),
  openRemoteAdbEndpoint: vi.fn().mockResolvedValue({
    controlSessionId: session.id,
    serial: session.adbSerial,
    port: 7600,
    endpoint: "192.168.10.144:7600",
    openedAt: NOW.toISOString(),
    connections: 0,
  }),
  closeRemoteAdbEndpoint: vi.fn().mockResolvedValue(0),
  listRemoteAdbEndpoints: vi.fn().mockResolvedValue([]),
  batchDeviceStatus: vi.fn().mockResolvedValue({
    devices: [readyDevice],
    missingSerials: [],
    observedAt: NOW.toISOString(),
    freshness: "fresh",
  }),
  ...overrides,
});

const serviceWith = (
  repository: Record<string, unknown>,
  bridge: Record<string, unknown>,
  controller: Record<string, unknown> = {},
) =>
  new Phase3Service({
    repository: repository as never,
    bridge: bridge as never,
    controller: controller as never,
    now: () => NOW,
  });

describe("acquire under the platform lease", () => {
  it("reserves the session on the platform alone", async () => {
    const repository = {
      featureEnabled: vi.fn().mockResolvedValue(true),
      beginOperation: vi.fn().mockResolvedValue({ state: "started" }),
      finishOperation: vi.fn(),
      upsertBinding: vi.fn(),
      getBindingForInstance: vi.fn().mockResolvedValue(binding),
      reserveControl: vi
        .fn()
        .mockResolvedValue({ ...session, status: "acquiring" }),
      markControlActive: vi.fn(async (id: string, bridgeRef: string) => ({
        ...session,
        id,
        bridgeRef,
      })),
      audit: vi.fn(),
    };
    const bridge = bridgeWith();
    const controller = {
      getInstance: vi.fn().mockResolvedValue({
        id: "instance-1",
        observedState: "available",
        healthState: "healthy",
      }),
      listInstances: vi.fn().mockResolvedValue([]),
    };
    await serviceWith(repository, bridge, controller).acquireControl(
      actor,
      "instance-1",
      "key-1",
      evidence,
    );
    expect(bridge.capabilities).not.toHaveBeenCalled();
    expect(repository.markControlActive).toHaveBeenCalledWith(
      session.id,
      expect.stringMatching(/^native:[0-9a-f-]{36}$/),
    );
    expect(repository.audit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: "stf.control.acquire",
        metadata: expect.objectContaining({ backend: "native" }),
      }),
    );
  });

  it("refuses a device the 5038 inventory does not show ready", async () => {
    const repository = {
      featureEnabled: vi.fn().mockResolvedValue(true),
      beginOperation: vi.fn().mockResolvedValue({ state: "started" }),
      finishOperation: vi.fn(),
      upsertBinding: vi.fn(),
      getBindingForInstance: vi.fn().mockResolvedValue(binding),
      reserveControl: vi.fn(),
    };
    const bridge = bridgeWith({
      getDevice: vi.fn().mockResolvedValue({ ...readyDevice, ready: false }),
    });
    await expect(
      serviceWith(repository, bridge, {
        getInstance: vi.fn().mockResolvedValue({
          observedState: "available",
          healthState: "healthy",
        }),
        listInstances: vi.fn().mockResolvedValue([]),
      }).acquireControl(actor, "instance-1", "key-2", evidence),
    ).rejects.toMatchObject({ code: "STF_DEVICE_NOT_READY" });
    expect(repository.reserveControl).not.toHaveBeenCalled();
  });
});

describe("release under the platform lease", () => {
  const releaseRepository = () => ({
    featureEnabled: vi.fn().mockResolvedValue(true),
    getControlSession: vi.fn().mockResolvedValue(session),
    markControlReleasing: vi.fn(),
    markControlReleased: vi.fn(),
    audit: vi.fn(),
  });

  it("tears the session down on the bridge", async () => {
    const repository = releaseRepository();
    const bridge = bridgeWith();
    await serviceWith(repository, bridge).releaseControl(
      actor,
      session.id,
      false,
      evidence,
    );
    expect(bridge.teardownControlSession).toHaveBeenCalledWith(
      session.id,
      expect.anything(),
    );
    expect(repository.markControlReleased).toHaveBeenCalledWith(
      session.id,
      userId,
      "user_release",
    );
  });

  it("releases without reading capabilities", async () => {
    const repository = releaseRepository();
    const bridge = bridgeWith({
      capabilities: vi.fn().mockRejectedValue(new Error("bridge restarting")),
    });
    await serviceWith(repository, bridge).releaseControl(
      actor,
      session.id,
      false,
      evidence,
    );
    expect(bridge.teardownControlSession).toHaveBeenCalled();
    expect(repository.markControlReleased).toHaveBeenCalledWith(
      session.id,
      userId,
      "user_release",
    );
  });

  it("still releases when the teardown does not answer", async () => {
    const repository = releaseRepository();
    const bridge = bridgeWith({
      teardownControlSession: vi.fn().mockRejectedValue(new Error("timeout")),
    });
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    await serviceWith(repository, bridge).releaseControl(
      actor,
      session.id,
      true,
      evidence,
    );
    expect(repository.markControlReleased).toHaveBeenCalledWith(
      session.id,
      userId,
      "force_release",
    );
    expect(stderr).toHaveBeenCalledWith(
      expect.stringContaining("platform.control.teardown"),
    );
    stderr.mockRestore();
  });
});

describe("reconcile under the platform lease", () => {
  const reconcileWith = (
    sessions: unknown[],
    instance: Record<string, unknown> = {},
  ) => {
    const repository = {
      listControlSessions: vi.fn().mockResolvedValue(sessions),
      markControlReleased: vi.fn(),
      setAdbEndpointWindow: vi.fn(),
      allocateRemoteAdbPort: vi.fn().mockResolvedValue(7600),
      getControlSession: vi.fn(),
      getUser: vi.fn().mockResolvedValue({ id: userId, username: "new-user" }),
      audit: vi.fn(),
    };
    const bridge = bridgeWith();
    const controller = {
      getInstance: vi.fn().mockResolvedValue({ id: "instance-1", ...instance }),
      renewLease: vi.fn(),
    };
    return {
      repository,
      bridge,
      controller,
      service: serviceWith(repository, bridge, controller),
    };
  };

  it("releases a session whose heartbeat stopped, never reading device owners", async () => {
    const { repository, bridge, service } = reconcileWith([
      { ...session, lastHeartbeatAt: new Date(NOW.valueOf() - 10 * 60_000) },
    ]);
    await service.reconcileSessions(evidence);
    expect(bridge.getDevice).not.toHaveBeenCalled();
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

  it("keeps a session held by a permanent ADB endpoint and reopens it", async () => {
    const { repository, bridge, service } = reconcileWith([
      {
        ...session,
        adbPermanent: true,
        lastHeartbeatAt: new Date(NOW.valueOf() - 10 * 60_000),
      },
    ]);
    await service.reconcileSessions(evidence);
    expect(repository.markControlReleased).not.toHaveBeenCalled();
    expect(bridge.openRemoteAdbEndpoint).toHaveBeenCalledWith(
      session.id,
      { serial: session.adbSerial, userId, port: 7600 },
      expect.anything(),
    );
  });

  it("renews a Controller lease that lapses within 2 minutes (D11)", async () => {
    const expires = new Date(NOW.valueOf() + 90_000).toISOString();
    const { repository, controller, service } = reconcileWith([session], {
      leaseExpiresAt: expires,
    });
    await service.reconcileSessions(evidence);
    expect(controller.renewLease).toHaveBeenCalledWith(
      "instance-1",
      600,
      `lease-renew:instance-1:${Date.parse(expires)}`,
      expect.objectContaining({ actor: userId }),
    );
    expect(repository.audit).toHaveBeenCalledWith(
      expect.objectContaining({ actorId: userId, source: "worker" }),
      expect.objectContaining({
        action: "instance.lease.renew",
        metadata: { controlSessionId: session.id, ttlSeconds: 600 },
      }),
    );
  });

  it("leaves a release in flight to finish with its own reason", async () => {
    const { repository, bridge, service } = reconcileWith([
      { ...session, status: "releasing", lastHeartbeatAt: NOW },
    ]);
    await service.reconcileSessions(evidence);
    expect(repository.markControlReleased).not.toHaveBeenCalled();
    expect(bridge.teardownControlSession).not.toHaveBeenCalled();
  });

  it("reclaims a leftover non-active session once its heartbeat timed out", async () => {
    const { repository, service } = reconcileWith([
      {
        ...session,
        status: "releasing",
        adbPermanent: true,
        lastHeartbeatAt: new Date(NOW.valueOf() - 10 * 60_000),
      },
    ]);
    await service.reconcileSessions(evidence);
    expect(repository.markControlReleased).toHaveBeenCalledWith(
      session.id,
      userId,
      "owner_reconciled",
    );
  });

  it("does not renew a lease already at leaseMaxAt", async () => {
    const expires = new Date(NOW.valueOf() + 60_000).toISOString();
    const { controller, service } = reconcileWith([session], {
      leaseExpiresAt: expires,
      leaseMaxAt: expires,
    });
    await service.reconcileSessions(evidence);
    expect(controller.renewLease).not.toHaveBeenCalled();
  });

  it("leaves a lease with more than 2 minutes alone", async () => {
    const { controller, service } = reconcileWith([session], {
      leaseExpiresAt: new Date(NOW.valueOf() + 5 * 60_000).toISOString(),
    });
    await service.reconcileSessions(evidence);
    expect(controller.renewLease).not.toHaveBeenCalled();
  });

  it("keeps the platform's clocks when the bridge does not answer, skipping the relay", async () => {
    const { repository, bridge, service } = reconcileWith([
      { ...session, lastHeartbeatAt: new Date(NOW.valueOf() - 10 * 60_000) },
      {
        ...session,
        id: "00000000-0000-4000-8000-000000000009",
        adbPermanent: true,
      },
    ]);
    bridge.capabilities.mockRejectedValue(
      new StfContractError("STF_UNAVAILABLE", "STF Bridge 不可用", 503, true),
    );
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    try {
      await service.reconcileSessions(evidence);
      expect(stderr).toHaveBeenCalledWith(
        expect.stringContaining(`"task":"relay","status":"skipped"`),
      );
    } finally {
      stderr.mockRestore();
    }
    expect(repository.markControlReleased).toHaveBeenCalledWith(
      session.id,
      userId,
      "heartbeat_timeout",
    );
    expect(bridge.openRemoteAdbEndpoint).not.toHaveBeenCalled();
    expect(bridge.listRemoteAdbEndpoints).not.toHaveBeenCalled();
  });
});

describe("remote ADB when the bridge is down (M4 J7: 500s from platform.unhandled-error)", () => {
  const ownedRepository = () => ({
    getControlSession: vi.fn().mockResolvedValue(session),
    getBindingForInstance: vi.fn().mockResolvedValue(binding),
    listControlSessions: vi.fn().mockResolvedValue([session]),
    getSystemSetting: vi.fn().mockResolvedValue(null),
    setAdbPermanent: vi.fn(),
    setAdbEndpointWindow: vi.fn(),
    allocateRemoteAdbPort: vi.fn().mockResolvedValue(7600),
    audit: vi.fn(),
  });
  const down = () =>
    new StfContractError("STF_UNAVAILABLE", "STF Bridge 不可用", 503, true);
  const bridgeDown = () =>
    bridgeWith({
      capabilities: vi.fn().mockRejectedValue(down()),
      listRemoteAdbEndpoints: vi.fn().mockRejectedValue(down()),
      openRemoteAdbEndpoint: vi.fn().mockRejectedValue(down()),
      closeRemoteAdbEndpoint: vi.fn().mockRejectedValue(down()),
    });
  const unavailable = {
    code: "STF_UNAVAILABLE",
    status: 503,
    retryable: true,
  };

  it("reads the endpoint from the relay's table without asking for capabilities", async () => {
    const bridge = bridgeWith({
      listRemoteAdbEndpoints: vi.fn().mockResolvedValue([
        {
          controlSessionId: session.id,
          serial: session.adbSerial,
          port: 7600,
          endpoint: "192.168.10.144:7600",
          openedAt: NOW.toISOString(),
          connections: 0,
        },
      ]),
    });
    await expect(
      serviceWith(ownedRepository(), bridge, {
        getInstance: vi.fn().mockRejectedValue(new Error("controller away")),
      }).readRemoteAdb(actor, session.id, evidence),
    ).resolves.toMatchObject({ open: true, endpoint: "192.168.10.144:7600" });
    expect(bridge.capabilities).not.toHaveBeenCalled();
  });

  it.each([
    [
      "read",
      (service: Phase3Service) =>
        service.readRemoteAdb(actor, session.id, evidence),
    ],
    [
      "list",
      (service: Phase3Service) => service.listRemoteAdb(actor, evidence),
    ],
    [
      "open",
      (service: Phase3Service) =>
        service.openRemoteAdb(actor, session.id, evidence),
    ],
    [
      "close",
      (service: Phase3Service) =>
        service.closeRemoteAdb(actor, session.id, evidence),
    ],
    [
      "permanent",
      (service: Phase3Service) =>
        service.setRemoteAdbPermanent(actor, session.id, true, evidence),
    ],
  ])(
    "answers %s with the typed bridge error, not an internal one",
    async (_name, call) => {
      // A PlatformError, which the app answers as such; a raw StfContractError
      // carries the same fields but reaches the route as an internal error.
      const error = await call(
        serviceWith(ownedRepository(), bridgeDown()),
      ).then(
        () => null,
        (reason: unknown) => reason,
      );
      expect(error).toBeInstanceOf(PlatformError);
      expect(error).toMatchObject(unavailable);
    },
  );

  it("refuses to open an endpoint when the bridge runs no relay", async () => {
    const bridge = bridgeWith({
      capabilities: vi.fn().mockResolvedValue({
        ...platformCapabilities,
        deviceBackend: {
          ...platformCapabilities.deviceBackend,
          remoteAdbPorts: null,
        },
      }),
    });
    await expect(
      serviceWith(ownedRepository(), bridge).openRemoteAdb(
        actor,
        session.id,
        evidence,
      ),
    ).rejects.toMatchObject({ code: "FEATURE_DISABLED", status: 503 });
    expect(bridge.openRemoteAdbEndpoint).not.toHaveBeenCalled();
  });
});

describe("pool, keys and the retired STF cleanup", () => {
  it("marks a device in use from the platform's own sessions", async () => {
    const instance = {
      id: "instance-1",
      displayName: "A14",
      logicalSerial: "rd-1",
      adbPort: 56003,
      desiredState: "running",
      observedState: "available",
      healthState: "healthy",
      publicationState: "published",
      publish: true,
      updatedAt: NOW.toISOString(),
    };
    const repository = {
      featureEnabled: vi.fn().mockResolvedValue(true),
      upsertBinding: vi.fn(),
      listControlSessions: vi
        .fn()
        .mockResolvedValue([{ ...session, userId: otherUserId }]),
      listGroups: vi.fn().mockResolvedValue([]),
    };
    const [row] = await serviceWith(repository, bridgeWith(), {
      listInstances: vi.fn().mockResolvedValue([instance]),
    }).listPool(
      {
        ...actor,
        user: { ...actor.user, roles: ["operator"] },
      } as unknown as AuthenticatedActor,
      evidence,
    );
    expect(row?.device).toEqual(row?.stf);
    expect(row?.device).toMatchObject({
      present: true,
      ready: true,
      using: true,
      ownerLabel: "已占用",
    });
    expect(row?.access).toMatchObject({
      controllable: false,
      reason: "设备已被占用",
    });
  });

  it("keeps ADB keys on the platform only", async () => {
    const repository = {
      featureEnabled: vi.fn().mockResolvedValue(true),
      addAdbPublicKey: vi.fn().mockResolvedValue({
        id: "key-1",
        title: "t",
        fingerprint: "f",
        syncStatus: "synced",
        lastErrorCode: null,
        createdAt: NOW,
      }),
      getAdbPublicKey: vi.fn().mockResolvedValue({
        id: "key-1",
        fingerprint: "f",
        publicKey: "QAAAAA==",
      }),
      deleteAdbPublicKey: vi.fn(),
      audit: vi.fn(),
    };
    const bridge = bridgeWith();
    const service = serviceWith(repository, bridge);
    const key = Buffer.alloc(524);
    key.writeUInt32LE(64, 0);
    key.writeUInt32LE(65_537, 520);
    key[8] = 1;
    await expect(
      service.addAdbPublicKey(
        actor,
        { title: "laptop", publicKey: `${key.toString("base64")} me@laptop` },
        evidence,
      ),
    ).resolves.toMatchObject({ syncStatus: "synced" });
    await service.deleteAdbPublicKey(actor, "key-1", evidence);
    expect(bridge.capabilities).not.toHaveBeenCalled();
    expect(repository.deleteAdbPublicKey).toHaveBeenCalledWith("key-1");
  });

  it("disables a user by ending their sessions, with no device-side account", async () => {
    const repository = {
      activeSessionsForUser: vi.fn().mockResolvedValue([session]),
      markControlReleasing: vi.fn(),
      markControlReleased: vi.fn(),
    };
    const bridge = bridgeWith();
    await serviceWith(repository, bridge).disableUser(userId, evidence);
    expect(bridge.teardownControlSession).toHaveBeenCalledWith(
      session.id,
      expect.anything(),
    );
    expect(repository.markControlReleased).toHaveBeenCalledWith(
      session.id,
      userId,
      "user_disabled",
    );
  });
});
