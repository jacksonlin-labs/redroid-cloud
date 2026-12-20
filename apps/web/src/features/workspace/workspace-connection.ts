import i18n from "@/i18n";

/**
 * Close codes the bridge uses to say the session is gone for good. Reconnecting
 * after one of these cannot succeed, and for `replaced_by_new_connection` it is
 * actively harmful: the bridge keeps a single client per control session
 * (`phase4-gateway.ts`, `previous.close(4009, ...)`), so two windows that both
 * reconnect when kicked will evict each other forever.
 */
const WORKSPACE_TERMINAL_CLOSE_KEYS: Readonly<Record<number, string>> = {
  4003: "workspace.close.authExpired",
  4009: "workspace.close.takenOver",
};

export function workspaceCloseReason(code: number): string | null {
  const key = WORKSPACE_TERMINAL_CLOSE_KEYS[code];
  return key ? i18n.t(key) : null;
}

export function shouldReconnectWorkspaceSocket<T>(
  activeSocket: T | null,
  closedSocket: T,
  intentionalClose: boolean,
  closeCode = 0,
) {
  if (intentionalClose || activeSocket !== closedSocket) return false;
  return workspaceCloseReason(closeCode) === null;
}
