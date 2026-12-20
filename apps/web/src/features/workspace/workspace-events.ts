export type WorkspaceServerMessage = {
  type?: string;
  replyTo?: string;
  error?: { code?: string; message?: string };
  payload?: Record<string, unknown>;
};

export type WorkspaceMessageEnvelope = {
  id: number;
  message: WorkspaceServerMessage;
};

export const appendWorkspaceMessage = (
  current: WorkspaceMessageEnvelope[],
  message: WorkspaceServerMessage,
): WorkspaceMessageEnvelope[] =>
  [...current, { id: (current.at(-1)?.id ?? 0) + 1, message }].slice(-100);

const phase5WorkspaceMessageTypes = new Set([
  "command.ack",
  "command.error",
  "logcat.entry",
  "logcat.state",
  "screenshot.list",
  "file.list",
  "transfer.ready",
  "port-forward.list",
  "device-info",
  "adb-key.confirmation-required",
]);

export const isPhase5WorkspaceMessage = (type?: string) =>
  phase5WorkspaceMessageTypes.has(type ?? "");

export const remoteDebugEndpointAfterAck = (
  current: string | null,
  commandType: string | undefined,
  payload: Record<string, unknown>,
) => {
  if (commandType === "remote-debug.close") return null;
  if (
    commandType === "remote-debug.open" &&
    typeof payload.endpoint === "string"
  )
    return payload.endpoint;
  return current;
};

export const workspaceFollowupAfterAck = (commandType?: string) =>
  commandType === "app.install" || commandType === "app.uninstall"
    ? (["apps.list"] as const)
    : ([] as const);
