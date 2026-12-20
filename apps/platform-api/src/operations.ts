export interface ReadinessSnapshot {
  ready: boolean;
  migrationCount: number;
  permissionCount: number;
  roleCount: number;
  menuCount: number;
  activeSuperAdminCount: number;
}

export interface OperationalMetricsSnapshot {
  activeSessions: number;
  revokedSessions: number;
  expiredSessions: number;
  blockedLoginBuckets: number;
  pendingOutbox: number;
  failedOutbox: number;
  oldestPendingOutboxSeconds: number;
  activeControlSessions: number;
  orphanedControlSessions: number;
  pendingPlatformOperations: number;
  failedPlatformOperations: number;
}

export interface PlatformOperations {
  readiness(): Promise<ReadinessSnapshot>;
  operationalMetrics(now?: Date): Promise<OperationalMetricsSnapshot>;
  beginControllerMutation?(
    input: ControllerMutationStart,
  ): Promise<ControllerMutationStartResult>;
  finishControllerMutation?(input: ControllerMutationFinish): Promise<void>;
}

export interface ControllerMutationStart {
  actorId: string;
  actorLabel: string;
  mutationType: string;
  idempotencyKey: string;
  requestHash: string;
  targetType: string;
  targetId: string;
  requestId: string;
  correlationId: string;
  ipHash: string | null;
  userAgentSummary: string | null;
}

export type ControllerMutationStartResult =
  | { state: "new" | "pending" }
  | { state: "replay"; result: "succeeded"; response: unknown }
  | { state: "replay"; result: "failed"; errorCode?: string }
  | { state: "conflict" };

export interface ControllerMutationFinish extends ControllerMutationStart {
  result: "succeeded" | "failed";
  response: unknown;
  errorCode?: string;
}
