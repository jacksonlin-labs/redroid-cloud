import { createHash, randomBytes, randomUUID } from "node:crypto";

import type { ControllerClient } from "@redroid/controller-client";
import {
  PERMISSIONS,
  adbLeaseSettingsSchema,
  controlSessionSchema,
  groupSummarySchema,
  type ControlSession,
  type ControlTicket,
  type GroupSummary,
  type GroupWriteRequest,
  type PoolInstance,
  workspaceSessionSchema,
} from "@redroid/shared";
import {
  phase4TicketGrantSchema,
  type Phase4Capability,
  type Phase4TicketGrant,
  StfContractError,
} from "@redroid/redroid-contract";

import { PlatformError } from "../auth/errors.js";
import type { AuthenticatedActor, RequestEvidence } from "../auth/model.js";
import type { AutomationConflictPort } from "../automation/types.js";
import { BridgeClient } from "./bridge-client.js";
import {
  ControlTicketConsumeError,
  Phase3Repository,
  type ControlSessionRecord,
  type DeviceBindingRecord,
  type GroupRecord,
  type MutationEvidence,
} from "./repository.js";

const CAPABILITY_POLICY: Readonly<
  Record<Phase4Capability, { permission: string; flag: string }>
> = {
  screen: {
    permission: PERMISSIONS.CONTROL_SCREEN_VIEW,
    flag: "workspace.screen",
  },
  input: {
    permission: PERMISSIONS.CONTROL_INPUT_SEND,
    flag: "workspace.input",
  },
  "keyboard-rotation": {
    permission: PERMISSIONS.CONTROL_INPUT_SEND,
    flag: "workspace.keyboard-rotation",
  },
  "clipboard.read": {
    permission: PERMISSIONS.CONTROL_CLIPBOARD_READ,
    flag: "workspace.clipboard",
  },
  "clipboard.write": {
    permission: PERMISSIONS.CONTROL_CLIPBOARD_WRITE,
    flag: "workspace.clipboard",
  },
  "apps.list": {
    permission: PERMISSIONS.CONTROL_APP_LIST,
    flag: "workspace.apps",
  },
  "apps.install": {
    permission: PERMISSIONS.CONTROL_APP_INSTALL,
    flag: "workspace.apps",
  },
  "apps.launch": {
    permission: PERMISSIONS.CONTROL_APP_LAUNCH,
    flag: "workspace.apps",
  },
  "apps.stop": {
    permission: PERMISSIONS.CONTROL_APP_STOP,
    flag: "workspace.apps",
  },
  "apps.uninstall": {
    permission: PERMISSIONS.CONTROL_APP_UNINSTALL,
    flag: "workspace.apps",
  },
  "apps.clear-data": {
    permission: PERMISSIONS.CONTROL_APP_CLEAR_DATA,
    flag: "workspace.apps",
  },
  shell: { permission: PERMISSIONS.CONTROL_SHELL_USE, flag: "workspace.shell" },
  navigation: {
    permission: PERMISSIONS.CONTROL_URL_NAVIGATE,
    flag: "workspace.navigation",
  },
  "remote-debug": {
    permission: PERMISSIONS.CONTROL_REMOTE_ADB_CREATE,
    flag: "stf.remote-adb",
  },
  "remote-debug.revoke": {
    permission: PERMISSIONS.CONTROL_REMOTE_ADB_REVOKE,
    flag: "stf.remote-adb",
  },
  logcat: {
    permission: PERMISSIONS.CONTROL_LOGCAT_VIEW,
    flag: "workspace.logcat",
  },
  "logcat.export": {
    permission: PERMISSIONS.CONTROL_LOGCAT_EXPORT,
    flag: "workspace.logcat",
  },
  screenshot: {
    permission: PERMISSIONS.CONTROL_SCREENSHOT_CAPTURE,
    flag: "workspace.screenshot",
  },
  "screenshot.download": {
    permission: PERMISSIONS.CONTROL_SCREENSHOT_DOWNLOAD,
    flag: "workspace.screenshot",
  },
  "files.list": {
    permission: PERMISSIONS.CONTROL_FILE_LIST,
    flag: "workspace.files",
  },
  "files.download": {
    permission: PERMISSIONS.CONTROL_FILE_DOWNLOAD,
    flag: "workspace.files",
  },
  "files.upload": {
    permission: PERMISSIONS.CONTROL_FILE_UPLOAD,
    flag: "workspace.files",
  },
  "advanced-input": {
    permission: PERMISSIONS.CONTROL_INPUT_SEND,
    flag: "workspace.advanced-input",
  },
  "port-forward": {
    permission: PERMISSIONS.CONTROL_PORT_FORWARD_UPDATE,
    flag: "workspace.port-forward",
  },
  "port-forward.list": {
    permission: PERMISSIONS.CONTROL_PORT_FORWARD_LIST,
    flag: "workspace.port-forward",
  },
  "device-reboot": {
    permission: PERMISSIONS.CONTROL_DEVICE_REBOOT,
    flag: "workspace.reboot",
  },
  "store-account.list": {
    permission: PERMISSIONS.CONTROL_AUTOMATION_STORE_ACCOUNT,
    flag: "workspace.store-account",
  },
  "store-account.remove": {
    permission: PERMISSIONS.CONTROL_AUTOMATION_STORE_ACCOUNT,
    flag: "workspace.store-account",
  },
  "store-account.add": {
    permission: PERMISSIONS.CONTROL_AUTOMATION_STORE_ACCOUNT,
    flag: "workspace.store-account",
  },
  "device-settings.ringer": {
    permission: PERMISSIONS.CONTROL_AUTOMATION_DEVICE_SETTINGS,
    flag: "workspace.device-settings",
  },
  "device-settings.wifi": {
    permission: PERMISSIONS.CONTROL_AUTOMATION_DEVICE_SETTINGS,
    flag: "workspace.device-settings",
  },
  "device-settings.bluetooth": {
    permission: PERMISSIONS.CONTROL_AUTOMATION_DEVICE_SETTINGS,
    flag: "workspace.device-settings",
  },
  "device-info": {
    permission: PERMISSIONS.CONTROL_INFO_VIEW,
    flag: "workspace.info",
  },
};

const GATED_CAPABILITIES = new Set<Phase4Capability>([
  "clipboard.read",
  "screenshot",
  "screenshot.download",
  "device-reboot",
  "store-account.list",
  "store-account.remove",
  "store-account.add",
  "device-settings.ringer",
  "device-settings.wifi",
  "device-settings.bluetooth",
  "device-info",
]);

type CapabilityProbeObservation = {
  state: "supported" | "unsupported" | "unknown";
  errorCode: "CAPABILITY_UNSUPPORTED" | "VAULT_UNAVAILABLE" | null;
  source: "policy";
};

export const phase5CapabilityProbe = (input: {
  deviceReady: boolean;
  apiLevel?: number;
}): Record<string, CapabilityProbeObservation> => {
  // Version-independent: the bridge's own ADB code reads accounts from
  // `dumpsys account`, device facts from a probe, takes screenshots with
  // screencap, reboots through adb and reads the clipboard over scrcpy on
  // every image. They need a known level, not one of the levels first
  // verified — the fleet runs A12 to A16 images.
  const anyLevel = (): CapabilityProbeObservation =>
    !input.deviceReady
      ? {
          state: "unsupported",
          errorCode: "CAPABILITY_UNSUPPORTED",
          source: "policy",
        }
      : (input.apiLevel ?? -1) >= 27
        ? { state: "supported", errorCode: null, source: "policy" }
        : { state: "unknown", errorCode: null, source: "policy" };
  const unsupported = (
    errorCode: CapabilityProbeObservation["errorCode"] = "CAPABILITY_UNSUPPORTED",
  ): CapabilityProbeObservation => ({
    state: "unsupported",
    errorCode,
    source: "policy",
  });
  // ADR-021 §五: no device-side helper for ringer, Wi-Fi or Bluetooth, and
  // Store accounts can be listed but not changed.
  return {
    "clipboard.read": anyLevel(),
    screenshot: anyLevel(),
    "screenshot.download": anyLevel(),
    "device-reboot": anyLevel(),
    "store-account.list": anyLevel(),
    "store-account.remove": unsupported(),
    "store-account.add": unsupported("VAULT_UNAVAILABLE"),
    "device-settings.ringer": unsupported(),
    "device-settings.wifi": unsupported(),
    "device-settings.bluetooth": unsupported(),
    "device-info": anyLevel(),
  };
};

export interface Phase3ServiceOptions {
  repository: Phase3Repository;
  bridge: BridgeClient;
  controller: ControllerClient;
  controlHeartbeatTimeoutMs?: number;
  ticketTtlMs?: number;
  now?: () => Date;
  automation?: AutomationConflictPort;
}

const stableHash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

export const stfAdbFingerprint = (decodedAndroidKey: Buffer): string =>
  createHash("md5")
    .update(decodedAndroidKey)
    .digest("hex")
    .match(/../g)!
    .join(":");

const mapExternalError = (error: unknown): never => {
  if (error instanceof PlatformError) throw error;
  if (error instanceof StfContractError)
    throw new PlatformError(
      error.code as never,
      error.message,
      ([400, 401, 403, 404, 409, 429, 500, 502, 503].includes(error.status)
        ? error.status
        : 502) as 400 | 401 | 403 | 404 | 409 | 429 | 500 | 502 | 503,
      error.retryable,
      error.details,
    );
  if (error instanceof Error && error.message === "CONTROL_SESSION_ACTIVE")
    throw new PlatformError(
      "CONTROL_SESSION_ACTIVE",
      "设备已有活动控制会话",
      409,
    );
  if (error instanceof Error && error.message === "CONTROL_SESSION_NOT_ACTIVE")
    throw new PlatformError(
      "CONTROL_SESSION_NOT_ACTIVE",
      "控制会话不是活动状态",
      409,
    );
  throw new PlatformError("INTERNAL_ERROR", "Phase 3 操作失败", 500);
};

/**
 * Postgres 23505. A duplicate group name is a user error (409), not a fault, so
 * it has to be told apart from any other insert failure.
 */
const isUniqueViolation = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  (error as { code?: unknown }).code === "23505";

export class Phase3Service {
  private readonly repository: Phase3Repository;
  private readonly bridge: BridgeClient;
  private readonly controller: ControllerClient;
  private readonly now: () => Date;
  private readonly heartbeatTimeoutMs: number;
  private readonly ticketTtlMs: number;

  constructor(private readonly options: Phase3ServiceOptions) {
    this.repository = options.repository;
    this.bridge = options.bridge;
    this.controller = options.controller;
    this.now = options.now ?? (() => new Date());
    this.heartbeatTimeoutMs = options.controlHeartbeatTimeoutMs ?? 90_000;
    this.ticketTtlMs = options.ticketTtlMs ?? 30_000;
  }

  private context(evidence: RequestEvidence) {
    return {
      requestId: evidence.requestId,
      correlationId: evidence.correlationId,
    };
  }

  private mutationEvidence(
    actor: AuthenticatedActor,
    evidence: RequestEvidence,
  ): MutationEvidence {
    return {
      actorId: actor.user.id,
      actorLabel: actor.user.username,
      requestId: evidence.requestId,
      correlationId: evidence.correlationId,
      ipHash: evidence.ipHash,
      userAgentSummary: evidence.userAgentSummary,
    };
  }

  private async requireFlag(key: string) {
    if (!(await this.repository.featureEnabled(key)))
      throw new PlatformError(
        "FEATURE_DISABLED",
        `${key} 尚未启用`,
        503,
        false,
        { feature: key },
      );
  }

  private isGroupAdmin(actor: AuthenticatedActor) {
    return (
      actor.user.roles.includes("super_admin") ||
      actor.user.roles.includes("platform_admin")
    );
  }

  async reconcileBindings(evidence: RequestEvidence) {
    await this.requireFlag("stf.devices");
    const instances = (await this.controller.listInstances()).filter(
      (instance) =>
        instance.observedState !== "deleted" && instance.adbPort > 0,
    );
    const serials = instances.map(
      (instance) => `127.0.0.1:${instance.adbPort}`,
    );
    let statuses: Awaited<
      ReturnType<BridgeClient["batchDeviceStatus"]>
    > | null = null;
    try {
      statuses =
        serials.length > 0
          ? await this.bridge.batchDeviceStatus(serials, this.context(evidence))
          : {
              devices: [],
              missingSerials: [],
              observedAt: this.now().toISOString(),
              freshness: "fresh",
            };
    } catch {
      statuses = null;
    }
    const bySerial = new Map(
      statuses?.devices.map((device) => [device.serial, device]) ?? [],
    );
    for (const [index, instance] of instances.entries()) {
      const adbSerial = serials[index]!;
      const device = bySerial.get(adbSerial);
      await this.repository.upsertBinding({
        controllerInstanceId: instance.id,
        logicalSerial: instance.logicalSerial,
        adbSerial,
        controllerSeenAt: new Date(instance.updatedAt),
        adbSeenAt: device ? new Date(device.observedAt) : null,
        status: device ? "active" : instance.publish ? "pending" : "detached",
      });
    }
    return { instances, statuses };
  }

  async listPool(
    actor: AuthenticatedActor,
    evidence: RequestEvidence,
  ): Promise<PoolInstance[]> {
    const { instances, statuses } = await this.reconcileBindings(evidence);
    const remoteInstances = instances.filter(
      (instance) =>
        instance.publish &&
        instance.desiredState === "running" &&
        instance.observedState === "available" &&
        instance.publicationState === "published",
    );
    const bySerial = new Map(
      statuses?.devices.map((device) => [device.serial, device]) ?? [],
    );
    const sessions = await this.repository.listControlSessions();
    const sessionByInstance = new Map(
      sessions
        .filter((session) =>
          [
            "requested",
            "acquiring",
            "active",
            "reconnecting",
            "releasing",
          ].includes(session.status),
        )
        .map((session) => [session.instanceId, session]),
    );
    const groups = await this.visibleGroups(actor).catch(() => []);
    // In use: a platform session holds it. The bridge's adb device list
    // knows nothing of ownership (03 §3.2), so the sessions are what counts.
    return Promise.all(
      remoteInstances.map(async (instance) => {
        const serial = `127.0.0.1:${instance.adbPort}`;
        const device = bySerial.get(serial);
        const matchingGroups = groups.filter((group) =>
          group.instanceIds.includes(instance.id),
        );
        const held = sessionByInstance.get(instance.id);
        const occupied = held !== undefined;
        const ownerLabel = !held
          ? null
          : held.userId === actor.user.id
            ? actor.user.username
            : this.isGroupAdmin(actor)
              ? "其他平台用户"
              : "已占用";
        const ready = device?.present === true && device.ready === true;
        const deviceView = {
          serial,
          present: device?.present ?? null,
          ready: device?.ready ?? null,
          using: held ? true : (device?.using ?? null),
          ownerLabel,
          observedAt: device?.observedAt ?? null,
          freshness: statuses
            ? (device?.freshness ?? "fresh")
            : ("unknown" as const),
        };
        return {
          id: instance.id,
          displayName: instance.displayName,
          androidRelease: instance.androidRelease ?? null,
          apiLevel: instance.apiLevel ?? null,
          controller: {
            desired: instance.desiredState,
            observed: instance.observedState,
            health: instance.healthState,
            publication: instance.publicationState,
            observedAt: instance.updatedAt,
          },
          stf: deviceView,
          device: deviceView,
          access: {
            visible: true,
            controllable:
              ready && !occupied && instance.observedState === "available",
            reason: !statuses
              ? "STF 状态未知"
              : !ready
                ? "设备未就绪"
                : occupied
                  ? "设备已被占用"
                  : instance.observedState !== "available"
                    ? "Controller 实例不可用"
                    : null,
          },
          groups: matchingGroups.map((group) => ({
            id: group.id,
            name: group.name,
          })),
          bookings: matchingGroups
            .filter(
              (group) =>
                !["standard", "bookable", "debug"].includes(group.class),
            )
            .map((group) => ({
              id: group.id,
              name: group.name,
              startAt: group.schedule.startAt,
              stopAt: group.schedule.stopAt,
            })),
          activeControlSessionId:
            sessionByInstance.get(instance.id)?.id ?? null,
        } satisfies PoolInstance;
      }),
    );
  }

  /**
   * Groups live in Postgres now. STF's group model never gated device access —
   * acquiring control sets device ownership and reads no group — so proxying
   * them through STF only bought a second source of truth. STF's own "Common"
   * root group, which every device and identity belongs to, is untouched.
   */
  private mapGroup(record: GroupRecord): GroupSummary {
    const startAt = record.startAt?.toISOString() ?? null;
    const stopAt = record.stopAt?.toISOString() ?? null;
    return groupSummarySchema.parse({
      id: record.id,
      name: record.name,
      class: record.groupClass,
      state: record.state,
      active: this.groupActive(record),
      schedule: {
        startAt,
        stopAt,
        repetitions: record.repetitions,
        displayTimeZone: record.displayTimeZone,
      },
      instanceIds: record.instanceIds,
      memberUserIds: record.memberUserIds,
      technicalOwner: "platform-system-owner",
      observedAt: this.now().toISOString(),
      freshness: "fresh",
      version: stableHash({
        id: record.id,
        name: record.name,
        class: record.groupClass,
        state: record.state,
        startAt,
        stopAt,
        repetitions: record.repetitions,
        displayTimeZone: record.displayTimeZone,
        instanceIds: record.instanceIds,
        memberUserIds: record.memberUserIds,
      }),
    });
  }

  /**
   * A group with no window is always active; one with a window is active only
   * inside it. This is read-only — nothing in the platform grants access from
   * it, so an expired booking does not revoke a control session.
   */
  private groupActive(record: GroupRecord): boolean {
    if (!record.startAt || !record.stopAt) return true;
    const now = this.now().valueOf();
    return now >= record.startAt.valueOf() && now < record.stopAt.valueOf();
  }

  private async visibleGroups(
    actor: AuthenticatedActor,
  ): Promise<GroupSummary[]> {
    await this.requireFlag("stf.groups");
    const records = await this.repository.listGroups();
    const mapped = records.map((record) => ({
      record,
      summary: this.mapGroup(record),
    }));
    if (this.isGroupAdmin(actor)) return mapped.map((entry) => entry.summary);
    return mapped
      .filter(
        (entry) =>
          entry.record.createdByUserId === actor.user.id ||
          entry.record.memberUserIds.includes(actor.user.id),
      )
      .map((entry) => entry.summary);
  }

  listGroups(actor: AuthenticatedActor, _evidence: RequestEvidence) {
    return this.visibleGroups(actor);
  }

  async getGroup(
    actor: AuthenticatedActor,
    groupId: string,
    _evidence: RequestEvidence,
  ) {
    const visible = await this.visibleGroups(actor);
    const group = visible.find((candidate) => candidate.id === groupId);
    if (!group)
      throw new PlatformError("RESOURCE_NOT_VISIBLE", "分组不存在", 404);
    return group;
  }

  /**
   * Instance ids are checked against device_bindings so a group cannot name an
   * instance the platform does not know. Members are checked against users so a
   * group cannot name a deleted account.
   */
  private async resolveGroupInput(input: GroupWriteRequest) {
    const bindings = await this.repository.mapInstanceIds(input.instanceIds);
    if (bindings.size !== new Set(input.instanceIds).size)
      throw new PlatformError(
        "INSTANCE_NOT_FOUND",
        "存在未绑定设备的实例",
        409,
      );
    const memberUserIds = [...new Set(input.memberUserIds)];
    const users = await this.repository.mapUsers(memberUserIds);
    if (users.size !== memberUserIds.length)
      throw new PlatformError("RESOURCE_NOT_VISIBLE", "存在无效的成员", 409);
    return {
      name: input.name,
      groupClass: input.class,
      state: input.state,
      startAt: input.schedule.startAt,
      stopAt: input.schedule.stopAt,
      repetitions: input.schedule.repetitions,
      displayTimeZone: input.schedule.displayTimeZone,
      instanceIds: [...new Set(input.instanceIds)],
      memberUserIds,
    };
  }

  private async operation<T>(
    actor: AuthenticatedActor,
    evidence: RequestEvidence,
    input: {
      type: string;
      targetType: string;
      targetId: string;
      idempotencyKey: string;
      body: unknown;
    },
    invoke: () => Promise<T>,
  ): Promise<T> {
    if (!input.idempotencyKey)
      throw new PlatformError("VALIDATION_FAILED", "缺少 Idempotency-Key", 400);
    const base = {
      type: input.type,
      actorId: actor.user.id,
      targetType: input.targetType,
      targetId: input.targetId,
      idempotencyKey: input.idempotencyKey,
      requestHash: stableHash(input.body),
      correlationId: evidence.correlationId,
    };
    const started = await this.repository.beginOperation(base);
    if (started.state === "conflict")
      throw new PlatformError(
        "IDEMPOTENCY_CONFLICT",
        "幂等键已用于不同请求",
        409,
      );
    if (started.state === "pending")
      throw new PlatformError(
        "RESOURCE_VERSION_CONFLICT",
        "相同请求正在处理",
        409,
        true,
      );
    if (started.state === "succeeded") return started.response as T;
    try {
      const result = await invoke();
      await this.repository.finishOperation(
        base,
        "succeeded",
        result ?? {},
        null,
      );
      return result;
    } catch (error) {
      await this.repository.finishOperation(
        base,
        "failed",
        {},
        error instanceof StfContractError || error instanceof PlatformError
          ? error.code
          : "INTERNAL_ERROR",
      );
      throw error;
    }
  }

  async createGroup(
    actor: AuthenticatedActor,
    input: GroupWriteRequest,
    idempotencyKey: string,
    evidence: RequestEvidence,
  ) {
    await this.requireFlag("stf.group-write");
    return this.operation(
      actor,
      evidence,
      {
        type: "group.create",
        targetType: "platform_group",
        targetId: input.name,
        idempotencyKey,
        body: input,
      },
      async () => {
        const resolved = await this.resolveGroupInput(input);
        // The creator is always a member; otherwise a non-admin could create a
        // group they cannot then see.
        const memberUserIds = [
          ...new Set([actor.user.id, ...resolved.memberUserIds]),
        ];
        const created = await this.repository
          .createGroup({
            ...resolved,
            memberUserIds,
            createdByUserId: actor.user.id,
          })
          .catch((error: unknown) => {
            if (isUniqueViolation(error))
              throw new PlatformError(
                "VALIDATION_FAILED",
                "分组名称已存在",
                409,
              );
            throw error;
          });
        const result = this.mapGroup(created);
        await this.repository.audit(this.mutationEvidence(actor, evidence), {
          action: "platform.group.create",
          targetType: "platform_group",
          targetId: created.id,
          result: "succeeded",
          metadata: {
            class: created.groupClass,
            instanceCount: resolved.instanceIds.length,
            memberCount: memberUserIds.length,
          },
        });
        return result;
      },
    );
  }

  async updateGroup(
    actor: AuthenticatedActor,
    groupId: string,
    input: GroupWriteRequest,
    version: string,
    idempotencyKey: string,
    evidence: RequestEvidence,
  ) {
    await this.requireFlag("stf.group-write");
    return this.repository.withGroupMutationLock(groupId, async () => {
      const current = await this.getGroup(actor, groupId, evidence);
      if (current.version !== version)
        throw new PlatformError(
          "RESOURCE_VERSION_CONFLICT",
          "分组已被他人修改",
          409,
        );
      return this.operation(
        actor,
        evidence,
        {
          type: "group.update",
          targetType: "platform_group",
          targetId: groupId,
          idempotencyKey,
          body: input,
        },
        async () => {
          const resolved = await this.resolveGroupInput(input);
          const updated = await this.repository
            .updateGroup(groupId, resolved)
            .catch((error: unknown) => {
              if (isUniqueViolation(error))
                throw new PlatformError(
                  "VALIDATION_FAILED",
                  "分组名称已存在",
                  409,
                );
              throw error;
            });
          const result = this.mapGroup(updated);
          await this.repository.audit(this.mutationEvidence(actor, evidence), {
            action: "platform.group.update",
            targetType: "platform_group",
            targetId: groupId,
            result: "succeeded",
            metadata: {
              class: updated.groupClass,
              instanceCount: resolved.instanceIds.length,
              memberCount: resolved.memberUserIds.length,
            },
          });
          return result;
        },
      );
    });
  }

  async deleteGroup(
    actor: AuthenticatedActor,
    groupId: string,
    idempotencyKey: string,
    evidence: RequestEvidence,
  ) {
    await this.requireFlag("stf.group-write");
    return this.repository.withGroupMutationLock(groupId, async () => {
      // Resolves visibility, so a non-admin cannot delete a group they cannot see.
      await this.getGroup(actor, groupId, evidence);
      return this.operation(
        actor,
        evidence,
        {
          type: "group.delete",
          targetType: "platform_group",
          targetId: groupId,
          idempotencyKey,
          body: { groupId },
        },
        async () => {
          const deleted = await this.repository.deleteGroup(groupId);
          if (!deleted)
            throw new PlatformError("RESOURCE_NOT_VISIBLE", "分组不存在", 404);
          await this.repository.audit(this.mutationEvidence(actor, evidence), {
            action: "platform.group.delete",
            targetType: "platform_group",
            targetId: groupId,
            result: "succeeded",
            metadata: { controllerMutation: false },
          });
          return {};
        },
      );
    });
  }

  async listBookings(actor: AuthenticatedActor, _evidence: RequestEvidence) {
    await this.requireFlag("stf.bookings");
    return (await this.visibleGroups(actor))
      .filter(
        (group) => !["standard", "bookable", "debug"].includes(group.class),
      )
      .map((group) => ({
        id: group.id,
        groupId: group.id,
        name: group.name,
        class: group.class,
        state: group.state,
        startAt: group.schedule.startAt,
        stopAt: group.schedule.stopAt,
        repetitions: group.schedule.repetitions,
        instanceIds: group.instanceIds,
        observedAt: group.observedAt,
        freshness: group.freshness,
      }));
  }

  private requireBookingClass(input: GroupWriteRequest) {
    if (["standard", "bookable", "debug"].includes(input.class))
      throw new PlatformError(
        "VALIDATION_FAILED",
        "预约必须使用 STF 时间分组 class",
        400,
      );
  }

  async createBooking(
    actor: AuthenticatedActor,
    input: GroupWriteRequest,
    idempotencyKey: string,
    evidence: RequestEvidence,
  ) {
    await this.requireFlag("stf.booking-write");
    this.requireBookingClass(input);
    return this.createGroup(actor, input, idempotencyKey, evidence);
  }

  async updateBooking(
    actor: AuthenticatedActor,
    groupId: string,
    input: GroupWriteRequest,
    version: string,
    idempotencyKey: string,
    evidence: RequestEvidence,
  ) {
    await this.requireFlag("stf.booking-write");
    this.requireBookingClass(input);
    return this.updateGroup(
      actor,
      groupId,
      input,
      version,
      idempotencyKey,
      evidence,
    );
  }

  async deleteBooking(
    actor: AuthenticatedActor,
    groupId: string,
    idempotencyKey: string,
    evidence: RequestEvidence,
  ) {
    await this.requireFlag("stf.booking-write");
    const booking = await this.getGroup(actor, groupId, evidence);
    if (["standard", "bookable", "debug"].includes(booking.class))
      throw new PlatformError(
        "VALIDATION_FAILED",
        "目标不是 STF 时间预约",
        400,
      );
    return this.deleteGroup(actor, groupId, idempotencyKey, evidence);
  }

  private controlView(
    record: ControlSessionRecord,
    dataPlane: "phase4-pending" | "redroid-control-v1" = "phase4-pending",
  ): ControlSession {
    return controlSessionSchema.parse({
      id: record.id,
      userId: record.userId,
      instanceId: record.instanceId,
      status: record.status,
      startedAt: record.startedAt?.toISOString() ?? null,
      lastHeartbeatAt: record.lastHeartbeatAt?.toISOString() ?? null,
      releasedAt: record.releasedAt?.toISOString() ?? null,
      reason: record.reason,
      capabilities: { control: "supported", dataPlane },
    });
  }

  async listControlSessions(actor: AuthenticatedActor) {
    const [sessions, phase4Enabled] = await Promise.all([
      this.repository.listControlSessions(
        this.isGroupAdmin(actor) ? undefined : actor.user.id,
      ),
      this.repository.featureEnabled("workspace.screen"),
    ]);
    return sessions.map((record) =>
      this.controlView(
        record,
        phase4Enabled ? "redroid-control-v1" : "phase4-pending",
      ),
    );
  }

  async getWorkspace(actor: AuthenticatedActor, sessionId: string) {
    const session = await this.repository.getControlSession(sessionId);
    if (
      !session ||
      session.userId !== actor.user.id ||
      session.webSessionId !== actor.storedSession.id ||
      !["active", "reconnecting", "releasing", "released", "orphaned"].includes(
        session.status,
      )
    )
      throw new PlatformError(
        "CONTROL_SESSION_NOT_ACTIVE",
        "控制会话不可用",
        404,
      );
    const binding = await this.repository.getBindingForInstance(
      session.instanceId,
    );
    if (!binding || binding.status !== "active")
      throw new PlatformError("TARGET_MISMATCH", "控制目标绑定不可用", 409);
    const [observations, instance] = await Promise.all([
      this.repository.capabilityObservations(binding.id),
      this.controller.getInstance(session.instanceId),
    ]);
    const capabilities = Object.fromEntries(
      await Promise.all(
        Object.entries(CAPABILITY_POLICY).map(async ([capability, policy]) => {
          let state:
            "supported" | "unsupported" | "unknown" | "stale" | "disabled";
          if (!actor.profile.permissions.includes(policy.permission as never))
            state = "unsupported";
          else if (!(await this.repository.featureEnabled(policy.flag)))
            state = "disabled";
          else if (GATED_CAPABILITIES.has(capability as Phase4Capability)) {
            const observation = observations.get(capability);
            state = !observation
              ? "unknown"
              : observation.staleAt && observation.staleAt <= this.now()
                ? "stale"
                : observation.state;
          } else state = "supported";
          return [capability, state];
        }),
      ),
    );
    return workspaceSessionSchema.parse({
      id: session.id,
      instanceId: session.instanceId,
      displayName: instance.displayName,
      serial: binding.adbSerial,
      status: session.status,
      owner: true,
      capabilities,
      websocketPath: `/ws/v1/control/${session.id}`,
      lastHeartbeatAt: session.lastHeartbeatAt?.toISOString() ?? null,
    });
  }

  /**
   * Settings for the remote ADB endpoint. The platform enforces the deadline
   * itself - the reconciler closes an endpoint once `adb_expires_at` passes -
   * because only the platform knows which endpoints are pinned open. STF's own
   * timer (`STF_CONNECT_EXPIRY_MS`) is a backstop and must be set longer than
   * this, or it cuts endpoints short and permanent ones get reopened on a new
   * connection.
   */
  private async adbLeaseSettings() {
    const stored = await this.repository.getSystemSetting("control.adb-lease");
    const parsed = adbLeaseSettingsSchema.safeParse(stored?.value ?? {});
    return parsed.success ? parsed.data : adbLeaseSettingsSchema.parse({});
  }

  /**
   * Resolves a control session the actor still owns, without demanding it be
   * the same browser session. The console, the CLI and a CI job are all
   * legitimate holders of the same device lease; tying this to
   * `storedSession.id` is what made ADB usable only from the tab that opened
   * it.
   */
  private async ownedControlSession(actor: AuthenticatedActor, id: string) {
    const session = await this.repository.getControlSession(id);
    if (
      !session ||
      session.userId !== actor.user.id ||
      session.status !== "active"
    )
      throw new PlatformError(
        "CONTROL_SESSION_NOT_ACTIVE",
        "控制会话不可用",
        409,
      );
    const binding = await this.repository.getBindingForInstance(
      session.instanceId,
    );
    if (!binding || binding.status !== "active")
      throw new PlatformError("TARGET_MISMATCH", "控制目标绑定不可用", 409);
    return { session, binding };
  }

  /**
   * What an Agent needs to know about the device before it touches it: which
   * Android it is and how big the screen is, so tap coordinates are computed
   * against the real display. The Controller is the source; a Controller that
   * does not answer costs the prompt its detail, not the endpoint its row.
   */
  private async adbDeviceFacts(instanceId: string) {
    try {
      const instance = await this.controller.getInstance(instanceId);
      return {
        displayName: instance.displayName,
        androidRelease: instance.androidRelease ?? null,
        apiLevel: instance.apiLevel ?? null,
        width: instance.bootProfile?.width ?? null,
        height: instance.bootProfile?.height ?? null,
        dpi: instance.bootProfile?.dpi ?? null,
      };
    } catch {
      return null;
    }
  }

  /**
   * The relay's port range (03 §3.1), read from the bridge once per
   * operation that allocates or reopens an endpoint; null when the bridge
   * runs no relay.
   */
  private async remoteAdbPorts(
    evidence: RequestEvidence,
  ): Promise<{ min: number; max: number } | null> {
    return (
      (await this.bridge.capabilities(this.context(evidence))).deviceBackend
        ?.remoteAdbPorts ?? null
    );
  }

  /**
   * Frees the device side of a released session: the bridge's teardown
   * (channel, relay, stream; 2 s, a failure is only logged: the session is
   * released either way and the reconciler closes leftovers).
   */
  private async teardownLogged(sessionId: string, evidence: RequestEvidence) {
    await this.bridge
      .teardownControlSession(sessionId, this.context(evidence))
      .catch((error: unknown) => {
        process.stderr.write(
          `${JSON.stringify({ event: "platform.control.teardown", status: "failed", sessionId, message: error instanceof Error ? error.message : String(error) })}\n`,
        );
      });
  }

  /** The session's relay endpoint, from the bridge's endpoint table. */
  private async nativeEndpoint(sessionId: string, evidence: RequestEvidence) {
    const endpoints = await this.bridge.listRemoteAdbEndpoints(
      this.context(evidence),
    );
    return (
      endpoints.find((endpoint) => endpoint.controlSessionId === sessionId) ??
      null
    );
  }

  /**
   * Opens the relay endpoint on the binding's port, allocating one on first
   * use (03 §8.1). The same port comes back for every later session.
   */
  private async openNativeEndpoint(
    session: { id: string; userId: string },
    binding: { id: string; adbSerial: string },
    ports: { min: number; max: number },
    evidence: RequestEvidence,
  ) {
    const port = await this.repository.allocateRemoteAdbPort(binding.id, ports);
    if (port === null)
      throw new PlatformError(
        "REMOTE_ADB_PORT_EXHAUSTED",
        "远程 ADB 端口已用完，请联系管理员扩大端口范围",
        503,
      );
    return this.bridge.openRemoteAdbEndpoint(
      session.id,
      { serial: binding.adbSerial, userId: session.userId, port },
      this.context(evidence),
    );
  }

  async openRemoteAdb(
    actor: AuthenticatedActor,
    sessionId: string,
    evidence: RequestEvidence,
  ) {
    const { session, binding } = await this.ownedControlSession(
      actor,
      sessionId,
    );
    return this.openRemoteAdbFor(
      session,
      binding,
      this.mutationEvidence(actor, evidence),
      evidence,
    ).catch(mapExternalError);
  }

  /**
   * 03 §3.6: the native remote-adb group's `remote-debug.open`. Same as the
   * REST open, for the session's holder, recorded from the worker source.
   */
  async openRemoteAdbForChannel(sessionId: string, evidence: RequestEvidence) {
    const { session, binding } = await this.activeSessionTarget(sessionId);
    return this.openRemoteAdbFor(
      session,
      binding,
      await this.holderEvidence(session, evidence),
      evidence,
    );
  }

  /** 03 §3.6: the native remote-adb group's `remote-debug.close`. */
  async closeRemoteAdbForChannel(sessionId: string, evidence: RequestEvidence) {
    const { session, binding } = await this.activeSessionTarget(sessionId);
    await this.closeRemoteAdbFor(
      session,
      binding,
      await this.holderEvidence(session, evidence),
      evidence,
    );
  }

  private async activeSessionTarget(sessionId: string) {
    const session = await this.repository.getControlSession(sessionId);
    if (!session || session.status !== "active")
      throw new PlatformError(
        "CONTROL_SESSION_NOT_ACTIVE",
        "控制会话不可用",
        409,
      );
    const binding = await this.repository.getBindingForInstance(
      session.instanceId,
    );
    if (!binding || binding.status !== "active")
      throw new PlatformError("TARGET_MISMATCH", "控制目标绑定不可用", 409);
    return { session, binding };
  }

  /** The session holder as the actor of a worker-source audit record. */
  private async holderEvidence(
    session: { id: string; userId: string },
    evidence: RequestEvidence,
  ): Promise<MutationEvidence> {
    const user = await this.repository.getUser(session.userId);
    return {
      actorId: session.userId,
      actorLabel: user?.username ?? session.userId,
      requestId: evidence.requestId,
      correlationId: evidence.correlationId,
      ipHash: null,
      userAgentSummary: "redroid-bridge",
      source: "worker",
    };
  }

  private async openRemoteAdbFor(
    session: { id: string; userId: string; instanceId: string },
    binding: { id: string; adbSerial: string },
    mutation: MutationEvidence,
    evidence: RequestEvidence,
  ) {
    const [ports, settings] = await Promise.all([
      this.remoteAdbPorts(evidence),
      this.adbLeaseSettings(),
    ]);
    if (!ports)
      throw new PlatformError("FEATURE_DISABLED", "远程 ADB 中继未启用", 503);
    const opened = await this.openNativeEndpoint(
      session,
      binding,
      ports,
      evidence,
    );
    // The platform owns the window (01 §5.11); the relay keeps no deadline.
    const expiresAt = new Date(
      new Date(opened.openedAt).valueOf() + settings.maxTtlSeconds * 1000,
    ).toISOString();
    await this.repository.setAdbEndpointWindow(session.id, {
      openedAt: opened.openedAt,
      expiresAt,
    });
    await this.repository.audit(mutation, {
      action: "stf.control.remote-adb-open",
      targetType: "control_session",
      targetId: session.id,
      result: "succeeded",
      // The endpoint itself is deliberately not audited: it is a live
      // credential-adjacent address, and the serial already identifies which
      // device this was.
      metadata: {
        instanceId: session.instanceId,
        serial: binding.adbSerial,
        ttlSeconds: settings.maxTtlSeconds,
      },
    });
    return {
      endpoint: opened.endpoint,
      serial: binding.adbSerial,
      openedAt: opened.openedAt,
      expiresAt,
    };
  }

  /**
   * Reads the endpoint's live state from the relay rather than from any row
   * we keep: only the bridge knows whether it is still bound, which is why
   * reopening the console used to claim there was no endpoint while scrcpy
   * was happily using one. A bridge that does not answer is reported as
   * such (STF_UNAVAILABLE, 503), not as an internal error.
   */
  async readRemoteAdb(
    actor: AuthenticatedActor,
    sessionId: string,
    evidence: RequestEvidence,
  ) {
    const { session, binding } = await this.ownedControlSession(
      actor,
      sessionId,
    );
    const live = await this.liveEndpoint(session.id, evidence).catch(
      mapExternalError,
    );
    if (!live) return { open: false as const, serial: binding.adbSerial };
    return {
      open: true as const,
      serial: binding.adbSerial,
      endpoint: live.endpoint,
      observedAt: live.observedAt,
      // Null when this platform did not open the endpoint and so never
      // recorded a window. The console then shows the endpoint without a
      // countdown rather than a deadline nobody can vouch for.
      expiresAt: session.adbExpiresAt?.toISOString() ?? null,
      permanent: session.adbPermanent,
      device: await this.adbDeviceFacts(session.instanceId),
    };
  }

  /** Where the session's endpoint is reachable right now (the relay's table). */
  private async liveEndpoint(
    sessionId: string,
    evidence: RequestEvidence,
  ): Promise<{ endpoint: string; observedAt: string } | null> {
    const endpoint = await this.nativeEndpoint(sessionId, evidence);
    return endpoint
      ? { endpoint: endpoint.endpoint, observedAt: this.now().toISOString() }
      : null;
  }

  /**
   * Pins an open endpoint so it never lapses, or unpins it. Unpinning starts a
   * fresh window from now rather than restoring the old deadline, which has
   * usually passed and would close the endpoint on the next reconcile.
   */
  async setRemoteAdbPermanent(
    actor: AuthenticatedActor,
    sessionId: string,
    permanent: boolean,
    evidence: RequestEvidence,
  ) {
    const { session, binding } = await this.ownedControlSession(
      actor,
      sessionId,
    );
    if (
      !(await this.liveEndpoint(session.id, evidence).catch(mapExternalError))
    )
      throw new PlatformError(
        "VALIDATION_FAILED",
        "调试端点未开启，无法设置永久",
        409,
      );
    const settings = await this.adbLeaseSettings();
    const expiresAt = permanent
      ? (session.adbExpiresAt ?? this.now()).toISOString()
      : new Date(
          this.now().valueOf() + settings.maxTtlSeconds * 1000,
        ).toISOString();
    await this.repository.setAdbPermanent(session.id, permanent, expiresAt);
    await this.repository.audit(this.mutationEvidence(actor, evidence), {
      action: "stf.control.remote-adb-permanent",
      targetType: "control_session",
      targetId: session.id,
      result: "succeeded",
      metadata: {
        instanceId: session.instanceId,
        serial: binding.adbSerial,
        permanent,
      },
    });
    return this.readRemoteAdb(actor, sessionId, evidence);
  }

  /**
   * Every remote ADB endpoint the actor is allowed to see, so there is one
   * place to answer "what is currently reachable over ADB, and by whom".
   * Group admins see the fleet; everyone else sees their own sessions.
   */
  async listRemoteAdb(actor: AuthenticatedActor, evidence: RequestEvidence) {
    const sessions = await this.repository.listControlSessions(
      this.isGroupAdmin(actor) ? undefined : actor.user.id,
    );
    const active = sessions.filter((session) => session.status === "active");
    // One read of the relay's table for every row.
    const endpoints = new Map(
      (
        await this.bridge
          .listRemoteAdbEndpoints(this.context(evidence))
          .catch(mapExternalError)
      ).map((endpoint) => [endpoint.controlSessionId, endpoint]),
    );
    const rows = await Promise.all(
      active.map(async (session) => {
        const binding = await this.repository.getBindingForInstance(
          session.instanceId,
        );
        if (!binding || binding.status !== "active") return null;
        const endpoint = endpoints.get(session.id);
        if (!endpoint) return null;
        return {
          sessionId: session.id,
          instanceId: session.instanceId,
          serial: binding.adbSerial,
          endpoint: endpoint.endpoint,
          ownerRef: null,
          observedAt: this.now().toISOString(),
          openedAt: session.adbOpenedAt?.toISOString() ?? null,
          expiresAt: session.adbExpiresAt?.toISOString() ?? null,
          permanent: session.adbPermanent,
          device: await this.adbDeviceFacts(session.instanceId),
        };
      }),
    );
    return { endpoints: rows.filter((row) => row !== null) };
  }

  async closeRemoteAdb(
    actor: AuthenticatedActor,
    sessionId: string,
    evidence: RequestEvidence,
  ) {
    const { session, binding } = await this.ownedControlSession(
      actor,
      sessionId,
    );
    await this.closeRemoteAdbFor(
      session,
      binding,
      this.mutationEvidence(actor, evidence),
      evidence,
    ).catch(mapExternalError);
  }

  private async closeRemoteAdbFor(
    session: { id: string; userId: string; instanceId: string },
    binding: { adbSerial: string },
    mutation: MutationEvidence,
    evidence: RequestEvidence,
  ) {
    await this.bridge.closeRemoteAdbEndpoint(
      session.id,
      this.context(evidence),
    );
    await this.repository.setAdbEndpointWindow(session.id, null);
    await this.repository.audit(mutation, {
      action: "stf.control.remote-adb-close",
      targetType: "control_session",
      targetId: session.id,
      result: "succeeded",
      metadata: { instanceId: session.instanceId, serial: binding.adbSerial },
    });
  }

  async readSystemSettings(actor: AuthenticatedActor) {
    void actor;
    const stored = await this.repository.getSystemSetting("control.adb-lease");
    return {
      adbLease: await this.adbLeaseSettings(),
      updatedAt: stored?.updatedAt?.toISOString() ?? null,
    };
  }

  async writeSystemSettings(
    actor: AuthenticatedActor,
    input: { adbLease: unknown },
    evidence: RequestEvidence,
  ) {
    const adbLease = adbLeaseSettingsSchema.parse(input.adbLease);
    const updatedAt = await this.repository.setSystemSetting(
      "control.adb-lease",
      adbLease,
      actor.user.id,
    );
    await this.repository.audit(this.mutationEvidence(actor, evidence), {
      action: "system.setting.update",
      targetType: "system_setting",
      targetId: "control.adb-lease",
      result: "succeeded",
      metadata: adbLease,
    });
    return { adbLease, updatedAt: updatedAt.toISOString() };
  }

  async reprobeCapabilities(
    actor: AuthenticatedActor,
    sessionId: string,
    evidence: RequestEvidence,
  ) {
    const session = await this.repository.getControlSession(sessionId);
    if (
      !session ||
      session.userId !== actor.user.id ||
      session.webSessionId !== actor.storedSession.id ||
      session.status !== "active"
    )
      throw new PlatformError(
        "CONTROL_SESSION_NOT_ACTIVE",
        "控制会话不可探测",
        409,
      );
    await this.refreshCapabilityObservations(actor, session, evidence);
    return this.getWorkspace(actor, sessionId);
  }

  /**
   * Re-derives the gated-capability observations for a session's device and
   * records the reprobe. Observations go stale after five minutes; the
   * workspace reprobes on open, and issueTicket reprobes on demand so a caller
   * without a page (HTTP MCP, the agent worker) is not refused a capability
   * merely because nobody looked at the device recently.
   */
  private async refreshCapabilityObservations(
    actor: AuthenticatedActor,
    session: { id: string; instanceId: string },
    evidence: RequestEvidence,
  ) {
    const binding = await this.repository.getBindingForInstance(
      session.instanceId,
    );
    if (!binding || binding.status !== "active")
      throw new PlatformError("TARGET_MISMATCH", "控制目标绑定不可用", 409);
    const observations = await this.probeCapabilities(
      binding,
      session.instanceId,
      evidence,
    );
    await this.auditReprobe(
      actor,
      evidence,
      "control_session",
      session.id,
      observations,
    );
  }

  /**
   * Reprobes the gated capabilities of devices a job is about to be planned
   * on. Job submission has no control session, so without this an unattended
   * caller (the SDK, CI) saw every gated action as "stale" five minutes after
   * anyone last opened the device, and the job was refused. Devices without
   * an active binding are left as they are: they stay unknown.
   */
  async reprobeInstanceCapabilities(
    actor: AuthenticatedActor,
    instanceIds: readonly string[],
    evidence: RequestEvidence,
  ): Promise<void> {
    for (const instanceId of new Set(instanceIds)) {
      const binding = await this.repository.getBindingForInstance(instanceId);
      if (!binding || binding.status !== "active") continue;
      const observations = await this.probeCapabilities(
        binding,
        instanceId,
        evidence,
      );
      await this.auditReprobe(
        actor,
        evidence,
        "instance",
        instanceId,
        observations,
      );
    }
  }

  private async probeCapabilities(
    binding: { id: string; adbSerial: string },
    instanceId: string,
    evidence: RequestEvidence,
  ) {
    const [device, instance] = await Promise.all([
      this.bridge.getDevice(binding.adbSerial, this.context(evidence)),
      this.controller.getInstance(instanceId),
    ]);
    const deviceState =
      device.present && device.ready
        ? ("supported" as const)
        : ("unsupported" as const);
    const staleAt = new Date(this.now().valueOf() + 5 * 60_000);
    const observations = Object.entries(
      phase5CapabilityProbe({
        deviceReady: deviceState === "supported",
        apiLevel: instance.apiLevel,
      }),
    ).map(([capability, observation]) => ({ capability, ...observation }));
    await Promise.all(
      observations.map((observation) =>
        this.repository.saveCapabilityObservation({
          bindingId: binding.id,
          capability: observation.capability,
          state: observation.state,
          source: observation.source,
          staleAt,
          errorCode: observation.errorCode,
        }),
      ),
    );
    return observations;
  }

  private async auditReprobe(
    actor: AuthenticatedActor,
    evidence: RequestEvidence,
    targetType: "control_session" | "instance",
    targetId: string,
    observations: ReadonlyArray<{ state: string }>,
  ) {
    await this.repository.audit(this.mutationEvidence(actor, evidence), {
      action: "stf.capability.reprobe",
      targetType,
      targetId,
      result: "succeeded",
      metadata: {
        supported: observations.filter((value) => value.state === "supported")
          .length,
        unsupported: observations.filter(
          (value) => value.state === "unsupported",
        ).length,
        count: observations.length,
      },
    });
  }

  async acquireControl(
    actor: AuthenticatedActor,
    instanceId: string,
    idempotencyKey: string,
    evidence: RequestEvidence,
    onAutomationJob?: "wait" | "abort",
  ) {
    await this.requireFlag("stf.control");
    await this.requireFlag("workspace.screen");
    const lease = await this.options.automation?.inspect(instanceId);
    if (lease) {
      if (onAutomationJob === "abort")
        await this.options.automation?.abort(instanceId, actor.user.id);
      else
        throw new PlatformError(
          "AUTOMATION_JOB_ACTIVE",
          "实例正被自动化作业占用",
          409,
          false,
          {
            jobId: lease.jobId,
            taskRunId: lease.taskRunId,
            instanceId,
            choices: ["wait", "abort"],
            selected: onAutomationJob ?? null,
          },
        );
    }
    return this.operation(
      actor,
      evidence,
      {
        type: "control.acquire",
        targetType: "controller_instance",
        targetId: instanceId,
        idempotencyKey,
        body: { instanceId },
      },
      async () => {
        const instance = await this.controller.getInstance(instanceId);
        if (
          instance.observedState !== "available" ||
          instance.healthState !== "healthy"
        )
          throw new PlatformError(
            "INSTANCE_NOT_READY",
            "Controller 实例未就绪",
            409,
          );
        await this.reconcileBindings(evidence);
        const binding = await this.repository.getBindingForInstance(instanceId);
        if (!binding || binding.status !== "active")
          throw new PlatformError(
            "STF_DEVICE_NOT_PRESENT",
            "实例尚未出现在 STF",
            409,
          );
        const device = await this.bridge.getDevice(
          binding.adbSerial,
          this.context(evidence),
        );
        if (!device.present)
          throw new PlatformError(
            "STF_DEVICE_NOT_PRESENT",
            "STF 设备不在线",
            409,
          );
        if (!device.ready)
          throw new PlatformError(
            "STF_DEVICE_NOT_READY",
            "STF 设备未就绪",
            409,
          );
        let reservation: ControlSessionRecord;
        try {
          reservation = await this.repository.reserveControl({
            userId: actor.user.id,
            webSessionId: actor.storedSession.id,
            binding,
          });
        } catch (error) {
          mapExternalError(error);
        }
        try {
          // The lease is the reservation row itself: one active session per
          // binding (01 §5.12). Nothing is acquired on the device side.
          const active = await this.repository.markControlActive(
            reservation!.id,
            `native:${randomUUID()}`,
          );
          await this.repository.audit(this.mutationEvidence(actor, evidence), {
            action: "stf.control.acquire",
            targetType: "control_session",
            targetId: active.id,
            result: "succeeded",
            metadata: {
              instanceId,
              serial: binding.adbSerial,
              backend: "native",
            },
          });
          return this.controlView(active, "redroid-control-v1");
        } catch (error) {
          await this.repository.markControlFailed(
            reservation!.id,
            error instanceof StfContractError || error instanceof PlatformError
              ? error.code
              : "INTERNAL_ERROR",
          );
          mapExternalError(error);
        }
      },
    );
  }

  async heartbeat(actor: AuthenticatedActor, sessionId: string) {
    await this.repository
      .heartbeat(sessionId, actor.user.id, actor.storedSession.id)
      .catch(mapExternalError);
  }

  async issueTicket(
    actor: AuthenticatedActor,
    sessionId: string,
    requestedCapabilities: readonly Phase4Capability[],
    evidence: RequestEvidence,
  ): Promise<ControlTicket> {
    await this.requireFlag("stf.control");
    const session = await this.repository.getControlSession(sessionId);
    if (
      !session ||
      session.userId !== actor.user.id ||
      session.webSessionId !== actor.storedSession.id ||
      session.status !== "active"
    )
      throw new PlatformError(
        "CONTROL_SESSION_NOT_ACTIVE",
        "控制会话不可签发 ticket",
        409,
      );
    const capabilities = [...new Set(requestedCapabilities)];
    if (capabilities.length === 0)
      throw new PlatformError("VALIDATION_FAILED", "至少选择一项远程能力", 400);
    const gated = capabilities.filter((capability) =>
      GATED_CAPABILITIES.has(capability),
    );
    let observations =
      gated.length > 0
        ? await this.repository.capabilityObservations(session.bindingId)
        : new Map();
    const needsProbe = gated.some((capability) => {
      const observation = observations.get(capability) as
        { staleAt: Date | null } | undefined;
      return (
        !observation ||
        (observation.staleAt !== null && observation.staleAt <= this.now())
      );
    });
    if (needsProbe) {
      await this.refreshCapabilityObservations(actor, session, evidence);
      observations = await this.repository.capabilityObservations(
        session.bindingId,
      );
    }
    for (const capability of capabilities) {
      const policy = CAPABILITY_POLICY[capability];
      if (!actor.profile.permissions.includes(policy.permission as never))
        throw new PlatformError("PERMISSION_DENIED", "缺少远程能力权限", 403);
      if (!(await this.repository.featureEnabled(policy.flag)))
        throw new PlatformError(
          "FEATURE_DISABLED",
          "远程能力尚未启用",
          503,
          false,
          { capability },
        );
      if (GATED_CAPABILITIES.has(capability)) {
        const observation = observations.get(capability) as
          | { state: string; staleAt: Date | null; errorCode?: string | null }
          | undefined;
        if (!observation)
          throw new PlatformError(
            "CAPABILITY_UNSUPPORTED",
            "能力尚未完成 probe",
            409,
            false,
            { capability, state: "unknown" },
          );
        if (observation.staleAt && observation.staleAt <= this.now())
          throw new PlatformError(
            "CAPABILITY_STALE",
            "能力状态已过期，必须重新探测",
            409,
            true,
            { capability, state: "stale" },
          );
        if (
          observation.state !== "supported" &&
          observation.errorCode === "VAULT_UNAVAILABLE"
        )
          throw new PlatformError(
            "VAULT_UNAVAILABLE",
            "合格 secret vault 不可用",
            409,
            false,
            { capability, state: observation.state },
          );
        if (observation.state !== "supported")
          throw new PlatformError(
            "CAPABILITY_UNSUPPORTED",
            "目标设备不支持该能力",
            409,
            false,
            { capability, state: observation.state },
          );
      }
    }
    const value = randomBytes(32).toString("base64url");
    const expiresAt = new Date(this.now().valueOf() + this.ticketTtlMs);
    await this.repository.createTicket({
      sessionId,
      webSessionId: actor.storedSession.id,
      ticketHash: createHash("sha256").update(value).digest("hex"),
      capabilities,
      authzVersion: actor.user.authzVersion,
      correlationId: evidence.correlationId,
      expiresAt,
    });
    return {
      value,
      expiresAt: expiresAt.toISOString(),
      dataPlane: "redroid-control-v1",
      protocol: "redroid-control-v1",
      websocketPath: `/ws/v1/control/${sessionId}`,
      capabilities,
    };
  }

  async consumeTicket(
    ticketValue: string,
    sessionId: string,
    webSessionToken: string,
  ): Promise<Phase4TicketGrant> {
    const ticketHash = createHash("sha256").update(ticketValue).digest("hex");
    const webSessionTokenHash = createHash("sha256")
      .update(webSessionToken)
      .digest("hex");
    let consumed;
    try {
      consumed = await this.repository.consumeTicket(
        ticketHash,
        sessionId,
        webSessionTokenHash,
      );
    } catch (error) {
      if (error instanceof ControlTicketConsumeError)
        throw new PlatformError(
          error.code,
          "控制票据不可用",
          error.code === "PERMISSION_REVOKED" ? 403 : 409,
        );
      throw error;
    }
    return phase4TicketGrantSchema.parse({
      protocol: "redroid-control-v1",
      controlSessionId: consumed.controlSessionId,
      webSessionId: consumed.webSessionId,
      userId: consumed.userId,
      authzVersion: consumed.authzVersion,
      instanceId: consumed.instanceId,
      serial: consumed.serial,
      capabilities: consumed.capabilities,
      expiresAt: consumed.expiresAt.toISOString(),
      correlationId: consumed.correlationId,
    });
  }

  async validateGrant(input: {
    sessionId: string;
    webSessionId: string;
    userId: string;
    authzVersion: number;
    instanceId: string;
    serial: string;
    capabilities: readonly Phase4Capability[];
  }): Promise<void> {
    const permissions = await this.repository.validateControlGrant(input);
    if (permissions.length === 0)
      throw new PlatformError(
        "CONTROL_SESSION_NOT_ACTIVE",
        "控制会话已失效",
        409,
      );
    for (const capability of input.capabilities) {
      const policy = CAPABILITY_POLICY[capability];
      if (!policy || !permissions.includes(policy.permission))
        throw new PlatformError(
          "PERMISSION_REVOKED",
          "远程能力权限已撤销",
          403,
        );
      if (!(await this.repository.featureEnabled(policy.flag)))
        throw new PlatformError("FEATURE_DISABLED", "远程能力已关闭", 503);
    }
  }

  /**
   * One audit row per MCP tool call.
   *
   * The control session and the ADB port are already audited, but they are too
   * coarse to answer the question a device handed to an agent raises: not "did
   * it hold the phone" but "what did it do with it". Written with the same
   * evidence an HTTP mutation carries, so the trail reads the same either way.
   */
  async auditAgentToolCall(
    actor: AuthenticatedActor,
    evidence: RequestEvidence,
    input: {
      tool: string;
      instanceId: string | null;
      result: "succeeded" | "failed";
      errorMessage?: string;
      durationMs: number;
    },
  ): Promise<void> {
    await this.repository.audit(
      {
        actorId: actor.user.id,
        actorLabel: actor.user.username,
        requestId: evidence.requestId,
        correlationId: evidence.correlationId,
        ipHash: evidence.ipHash,
        userAgentSummary: evidence.userAgentSummary,
        source: "api",
      },
      {
        action: `agent.tool.${input.tool}`,
        targetType: input.instanceId ? "instance" : "session",
        targetId: input.instanceId ?? actor.session.id,
        result: input.result,
        metadata: {
          tool: input.tool,
          durationMs: input.durationMs,
          ...(input.errorMessage ? { errorMessage: input.errorMessage } : {}),
        },
      },
    );
  }

  async auditControlAction(
    grant: Phase4TicketGrant,
    input: {
      eventId: string;
      action: string;
      result: "succeeded" | "failed" | "canceled";
      errorCode?: string;
      metadata?: Record<string, string | number | boolean | null>;
    },
  ): Promise<void> {
    await this.validateGrant({
      sessionId: grant.controlSessionId,
      webSessionId: grant.webSessionId,
      userId: grant.userId,
      authzVersion: grant.authzVersion,
      instanceId: grant.instanceId,
      serial: grant.serial,
      capabilities: grant.capabilities,
    });
    // The grant no longer carries a display name (SR-T38): label the record
    // with the user it names, as every other worker-source record does.
    const user = await this.repository.getUser(grant.userId);
    await this.repository.audit(
      {
        actorId: grant.userId,
        actorLabel: user?.username ?? grant.userId,
        requestId: `bridge:${grant.controlSessionId}`,
        correlationId: grant.correlationId,
        ipHash: null,
        userAgentSummary: "redroid-bridge",
        source: "worker",
      },
      {
        eventId: input.eventId,
        action: input.action,
        targetType: "control_session",
        targetId: grant.controlSessionId,
        result: input.result,
        metadata: {
          instanceId: grant.instanceId,
          serial: grant.serial,
          ...(input.errorCode ? { errorCode: input.errorCode } : {}),
          ...(input.metadata ?? {}),
        },
      },
    );
  }

  /**
   * 03 §3.5: the keys the remote-ADB relay may accept on this session's
   * endpoint, which are the session holder's registered keys.
   */
  async remoteAdbKeys(controlSessionId: string): Promise<{
    userId: string;
    keys: Array<{ fingerprint: string; publicKey: string }>;
  }> {
    const session = await this.repository.getControlSession(controlSessionId);
    if (!session || session.status !== "active")
      throw new PlatformError(
        "CONTROL_SESSION_NOT_ACTIVE",
        "控制会话未激活",
        409,
      );
    const keys = await this.repository.listAdbPublicKeyTexts(session.userId);
    return {
      userId: session.userId,
      keys: keys.map((publicKey) => ({
        fingerprint: stfAdbFingerprint(
          Buffer.from(publicKey.trim().split(/\s+/)[0] ?? "", "base64"),
        ),
        publicKey,
      })),
    };
  }

  /**
   * Remote-ADB relay connect and disconnect audit (03 §9.1). A relay
   * connection has no web session or ticket grant, so this is keyed by the
   * control session; the actor is its holder. A connect needs the session to
   * be active; a disconnect is recorded whatever the session's state, since
   * it usually follows the release.
   */
  async auditRemoteAdb(
    controlSessionId: string,
    input: {
      eventId: string;
      action:
        "stf.control.remote-adb-connect" | "stf.control.remote-adb-disconnect";
      result: "succeeded" | "failed" | "canceled";
      errorCode?: string;
      metadata?: Record<string, string | number | boolean | null>;
    },
  ): Promise<void> {
    const session = await this.repository.getControlSession(controlSessionId);
    if (!session)
      throw new PlatformError("RESOURCE_NOT_VISIBLE", "控制会话不存在", 404);
    if (
      input.action === "stf.control.remote-adb-connect" &&
      session.status !== "active"
    )
      throw new PlatformError(
        "CONTROL_SESSION_NOT_ACTIVE",
        "控制会话未激活",
        409,
      );
    const user = await this.repository.getUser(session.userId);
    await this.repository.audit(
      {
        actorId: session.userId,
        actorLabel: user?.username ?? session.userId,
        requestId: `bridge:${session.id}`,
        correlationId: `remote-adb:${session.id}`,
        ipHash: null,
        userAgentSummary: "redroid-bridge",
        source: "worker",
      },
      {
        eventId: input.eventId,
        action: input.action,
        targetType: "control_session",
        targetId: session.id,
        result: input.result,
        metadata: {
          instanceId: session.instanceId,
          serial: session.adbSerial,
          ...(input.errorCode ? { errorCode: input.errorCode } : {}),
          ...(input.metadata ?? {}),
        },
      },
    );
  }

  async releaseControl(
    actor: AuthenticatedActor,
    sessionId: string,
    force: boolean,
    evidence: RequestEvidence,
  ) {
    await this.requireFlag("stf.control");
    const session = await this.repository.getControlSession(sessionId);
    if (!session)
      throw new PlatformError(
        "CONTROL_SESSION_NOT_ACTIVE",
        "控制会话不存在",
        404,
      );
    if (!force && session.userId !== actor.user.id)
      throw new PlatformError("RESOURCE_NOT_VISIBLE", "控制会话不存在", 404);
    await this.repository.markControlReleasing(sessionId);
    try {
      await this.teardownLogged(session.id, evidence);
      await this.repository.markControlReleased(
        sessionId,
        actor.user.id,
        force ? "force_release" : "user_release",
      );
      await this.repository.audit(this.mutationEvidence(actor, evidence), {
        action: force ? "stf.control.force-release" : "stf.control.release",
        targetType: "control_session",
        targetId: sessionId,
        result: "succeeded",
      });
    } catch (error) {
      mapExternalError(error);
    }
  }

  async releaseWebSessionControlSessions(
    webSessionIds: readonly string[],
    evidence: RequestEvidence,
  ) {
    for (const webSessionId of webSessionIds) {
      const active =
        await this.repository.activeSessionsForWebSession(webSessionId);
      for (const session of active) {
        await this.repository.markControlReleasing(session.id);
        await this.teardownLogged(session.id, evidence);
        await this.repository.markControlReleased(
          session.id,
          session.userId,
          "mobile_device_revoked",
        );
      }
    }
  }

  async releaseUserControlSessions(
    userId: string,
    reason: "authorization_changed" | "user_disabled",
    evidence: RequestEvidence,
  ) {
    const active = await this.repository.activeSessionsForUser(userId);
    for (const session of active) {
      await this.repository.markControlReleasing(session.id);
      await this.teardownLogged(session.id, evidence);
      await this.repository.markControlReleased(session.id, userId, reason);
    }
  }

  /**
   * Ends the user's control sessions. There is no device-side account to
   * disable; the user's own status already shuts every grant
   * (validateControlGrant).
   */
  async disableUser(userId: string, evidence: RequestEvidence) {
    await this.releaseUserControlSessions(userId, "user_disabled", evidence);
  }

  async addAdbPublicKey(
    actor: AuthenticatedActor,
    input: {
      title: string;
      publicKey: string;
      expectedStfFingerprint?: string;
    },
    evidence: RequestEvidence,
  ) {
    await this.requireFlag("stf.adb-keys");
    if (/PRIVATE KEY/.test(input.publicKey))
      throw new PlatformError("VALIDATION_FAILED", "只允许 ADB 公钥", 400);
    const parts = input.publicKey.trim().split(/\s+/);
    const encoded = parts[0] ?? "";
    const decoded = /^[A-Za-z0-9+/]+={0,2}$/.test(encoded)
      ? Buffer.from(encoded, "base64")
      : Buffer.alloc(0);
    if (
      decoded.length !== 524 ||
      decoded.readUInt32LE(0) !== 64 ||
      decoded.readUInt32LE(520) !== 65_537 ||
      decoded.subarray(8, 264).every((value) => value === 0)
    )
      throw new PlatformError("VALIDATION_FAILED", "ADB 公钥格式无效", 400);
    if (
      input.expectedStfFingerprint &&
      stfAdbFingerprint(decoded) !== input.expectedStfFingerprint.toLowerCase()
    )
      throw new PlatformError(
        "VALIDATION_FAILED",
        "ADB 公钥与当前连接指纹不匹配",
        400,
      );
    const fingerprint = `SHA256:${createHash("sha256")
      .update(decoded)
      .digest("base64")
      .replace(/=+$/, "")}`;
    // 01 §5.12: the relay reads keys from the platform; nothing to sync.
    const row = await this.repository.addAdbPublicKey({
      userId: actor.user.id,
      title: input.title,
      fingerprint,
      publicKey: input.publicKey.trim(),
    });
    await this.repository.audit(this.mutationEvidence(actor, evidence), {
      action: "stf.adb-key.sync",
      targetType: "adb_public_key",
      targetId: row.id,
      result: "succeeded",
      metadata: { fingerprint, backend: "native" },
    });
    return {
      ...row,
      syncStatus: "synced",
      lastErrorCode: null,
      createdAt: row.createdAt.toISOString(),
    };
  }

  /**
   * Deletes one of the actor's own keys. The relay checks keys when a
   * connection authenticates, so an adb session already attached through
   * this key keeps working until it disconnects; the next connection from
   * that machine is challenged again.
   */
  async deleteAdbPublicKey(
    actor: AuthenticatedActor,
    keyId: string,
    evidence: RequestEvidence,
  ) {
    await this.requireFlag("stf.adb-keys");
    const row = await this.repository.getAdbPublicKey(actor.user.id, keyId);
    if (!row)
      throw new PlatformError("RESOURCE_NOT_VISIBLE", "ADB 公钥不存在", 404);
    await this.repository.deleteAdbPublicKey(row.id);
    await this.repository.audit(this.mutationEvidence(actor, evidence), {
      action: "stf.adb-key.delete",
      targetType: "adb_public_key",
      targetId: row.id,
      result: "succeeded",
      metadata: { fingerprint: row.fingerprint },
    });
  }

  async listAdbPublicKeys(actor: AuthenticatedActor) {
    await this.requireFlag("stf.adb-keys");
    return (await this.repository.listAdbPublicKeys(actor.user.id)).map(
      (row) => ({
        ...row,
        createdAt: row.createdAt.toISOString(),
      }),
    );
  }

  async createApiToken(
    actor: AuthenticatedActor,
    input: { name: string; scopes: string[]; expiresAt: string | null },
    evidence: RequestEvidence,
  ) {
    await this.requireFlag("platform.api-tokens");
    const scopes = [...new Set(input.scopes)];
    if (
      scopes.some(
        (scope) => !actor.profile.permissions.includes(scope as never),
      )
    )
      throw new PlatformError(
        "PERMISSION_DENIED",
        "Token scope 超出当前用户权限",
        403,
      );
    const expiresAt = input.expiresAt ? new Date(input.expiresAt) : null;
    if (expiresAt && expiresAt <= this.now())
      throw new PlatformError(
        "VALIDATION_FAILED",
        "Token 过期时间必须在未来",
        400,
      );
    const token = `rdp_${randomBytes(32).toString("base64url")}`;
    const summary = await this.repository.createApiToken({
      userId: actor.user.id,
      name: input.name,
      prefix: token.slice(0, 12),
      tokenHash: createHash("sha256").update(token).digest("hex"),
      scopes,
      expiresAt,
    });
    await this.repository.audit(this.mutationEvidence(actor, evidence), {
      action: "platform.api-token.create",
      targetType: "api_token",
      targetId: summary.id,
      result: "succeeded",
      metadata: { scopes: scopes.length, expires: expiresAt !== null },
    });
    return { ...summary, token };
  }

  async listApiTokens(actor: AuthenticatedActor) {
    await this.requireFlag("platform.api-tokens");
    return this.repository.listApiTokens(actor.user.id);
  }

  async revokeApiToken(
    actor: AuthenticatedActor,
    tokenId: string,
    evidence: RequestEvidence,
  ) {
    await this.requireFlag("platform.api-tokens");
    if (!(await this.repository.revokeApiToken(actor.user.id, tokenId)))
      throw new PlatformError("RESOURCE_NOT_VISIBLE", "API token 不存在", 404);
    await this.repository.audit(this.mutationEvidence(actor, evidence), {
      action: "platform.api-token.revoke",
      targetType: "api_token",
      targetId: tokenId,
      result: "succeeded",
    });
  }

  async getPreferences(actor: AuthenticatedActor) {
    await this.requireFlag("ui.preferences");
    return this.repository.getPreferences(actor.user.id);
  }

  async setPreferences(
    actor: AuthenticatedActor,
    value: unknown,
    evidence: RequestEvidence,
  ) {
    await this.requireFlag("ui.preferences");
    await this.repository.setPreferences(actor.user.id, value);
    await this.repository.audit(this.mutationEvidence(actor, evidence), {
      action: "platform.preference.update",
      targetType: "user",
      targetId: actor.user.id,
      result: "succeeded",
    });
    return value;
  }

  async getAnnouncement() {
    await this.requireFlag("platform.announcement");
    const setting = await this.repository.getSystemSetting(
      "platform.announcement",
    );
    return setting
      ? {
          ...(setting.value as Record<string, unknown>),
          updatedAt: setting.updatedAt.toISOString(),
        }
      : {
          enabled: false,
          severity: "info",
          title: "",
          body: "",
          updatedAt: null,
        };
  }

  async setAnnouncement(
    actor: AuthenticatedActor,
    value: { enabled: boolean; severity: string; title: string; body: string },
    evidence: RequestEvidence,
  ) {
    await this.requireFlag("platform.announcement");
    const updatedAt = await this.repository.setSystemSetting(
      "platform.announcement",
      value,
      actor.user.id,
    );
    await this.repository.audit(this.mutationEvidence(actor, evidence), {
      action: "platform.announcement.update",
      targetType: "system_setting",
      targetId: "platform.announcement",
      result: "succeeded",
      metadata: { enabled: value.enabled, severity: value.severity },
    });
    return { ...value, updatedAt: updatedAt.toISOString() };
  }

  async assertNoActiveControl(instanceId: string) {
    const session = await this.repository.activeControlForInstance(instanceId);
    if (session)
      throw new PlatformError(
        "CONTROL_SESSION_ACTIVE",
        "实例存在活动控制会话",
        409,
        false,
        { instanceId, sessionId: session.id },
      );
    const lease = await this.options.automation?.inspect(instanceId);
    if (lease)
      throw new PlatformError(
        "AUTOMATION_JOB_ACTIVE",
        "实例正被自动化作业占用",
        409,
        false,
        {
          jobId: lease.jobId,
          taskRunId: lease.taskRunId,
          instanceId,
          choices: ["wait", "abort"],
        },
      );
    return {
      mode: "phase3-active-session" as const,
      activeSessions: 0 as const,
    };
  }

  async reconcileSessions(evidence: RequestEvidence) {
    const sessions = await this.repository.listControlSessions();
    // Endpoints live in the bridge, which keeps none across a restart, so
    // this pass is also what restores them. A bridge that does not answer
    // skips the relay work for this pass, never the platform's own clocks.
    const nativePorts = await this.remoteAdbPorts(evidence).catch(
      (error: unknown) => {
        process.stderr.write(
          `${JSON.stringify({ event: "platform.phase3-reconcile", task: "relay", status: "skipped", message: error instanceof Error ? error.message : String(error) })}\n`,
        );
        return null;
      },
    );
    await this.reconcilePlatformSessions(sessions, nativePorts, evidence);
  }

  /**
   * 01 §5.12: nothing on the device side says who owns it,
   * so only the platform's own clocks decide. A session whose heartbeat
   * stopped, with no ADB window holding it, is torn down and released; an
   * expired window is closed; a held one is reopened (which is also what
   * restores endpoints after a bridge restart); and an instance in use gets
   * its Controller lease renewed before it lapses (D11).
   */
  private async reconcilePlatformSessions(
    sessions: Awaited<ReturnType<Phase3Repository["listControlSessions"]>>,
    nativePorts: { min: number; max: number } | null,
    evidence: RequestEvidence,
  ) {
    for (const session of sessions.filter((value) =>
      ["active", "reconnecting", "orphaned", "releasing"].includes(
        value.status,
      ),
    )) {
      const now = this.now().valueOf();
      const endpointExpired =
        !session.adbPermanent &&
        session.adbExpiresAt !== null &&
        session.adbExpiresAt.valueOf() <= now;
      const endpointHeld =
        session.adbPermanent ||
        (session.adbExpiresAt !== null && !endpointExpired);
      const stale =
        !endpointHeld &&
        session.lastHeartbeatAt !== null &&
        now - session.lastHeartbeatAt.valueOf() > this.heartbeatTimeoutMs;
      const silent =
        session.lastHeartbeatAt !== null &&
        now - session.lastHeartbeatAt.valueOf() > this.heartbeatTimeoutMs;
      try {
        // A non-active session is left over from a failed acquire or
        // release; leave it one heartbeat timeout so a release that is in
        // flight right now finishes with its own reason.
        if (stale || (session.status !== "active" && silent)) {
          await this.teardownLogged(session.id, evidence);
          await this.repository.markControlReleased(
            session.id,
            session.userId,
            stale ? "heartbeat_timeout" : "owner_reconciled",
          );
          continue;
        }
        if (session.status !== "active") continue;
        if (nativePorts) {
          if (endpointExpired) {
            await this.bridge.closeRemoteAdbEndpoint(
              session.id,
              this.context(evidence),
            );
            await this.repository.setAdbEndpointWindow(session.id, null);
          } else if (endpointHeld)
            await this.openNativeEndpoint(
              session,
              { id: session.bindingId, adbSerial: session.adbSerial },
              nativePorts,
              evidence,
            );
        }
        await this.renewControllerLease(session, evidence);
      } catch {
        // Unknown state stays recorded for the next pass.
      }
    }
    if (nativePorts) await this.closeOrphanEndpoints(evidence);
  }

  /**
   * D11: STF used to keep an instance in use past its Controller lease; now
   * the platform renews it (600 s, capped by leaseMaxAt on the Controller)
   * when it lapses within 2 minutes and the device is held.
   */
  private async renewControllerLease(
    session: { id: string; userId: string; instanceId: string },
    evidence: RequestEvidence,
  ) {
    const instance = await this.controller.getInstance(session.instanceId);
    const expiresAt = instance.leaseExpiresAt
      ? Date.parse(instance.leaseExpiresAt)
      : Number.NaN;
    if (
      !Number.isFinite(expiresAt) ||
      expiresAt - this.now().valueOf() > 2 * 60_000
    )
      return;
    // Already at the Controller's ceiling: a renewal could only be refused.
    if (instance.leaseMaxAt && Date.parse(instance.leaseMaxAt) <= expiresAt)
      return;
    const ttlSeconds = 600;
    const holder = await this.holderEvidence(session, evidence);
    await this.controller.renewLease(
      session.instanceId,
      ttlSeconds,
      // One renewal per lease deadline, however often the pass runs.
      `lease-renew:${session.instanceId}:${expiresAt}`,
      { actor: session.userId, correlationId: evidence.correlationId },
    );
    await this.repository.audit(holder, {
      action: "instance.lease.renew",
      targetType: "instance",
      targetId: session.instanceId,
      result: "succeeded",
      metadata: { controlSessionId: session.id, ttlSeconds },
    });
  }

  /**
   * Closes relay endpoints whose session is no longer active: a release
   * whose close failed, or a session ended while the bridge was away.
   */
  private async closeOrphanEndpoints(evidence: RequestEvidence) {
    const endpoints = await this.bridge
      .listRemoteAdbEndpoints(this.context(evidence))
      .catch(() => []);
    for (const endpoint of endpoints) {
      const session = await this.repository.getControlSession(
        endpoint.controlSessionId,
      );
      if (session?.status === "active") continue;
      await this.bridge
        .closeRemoteAdbEndpoint(
          endpoint.controlSessionId,
          this.context(evidence),
        )
        .catch(() => 0);
    }
  }
}
