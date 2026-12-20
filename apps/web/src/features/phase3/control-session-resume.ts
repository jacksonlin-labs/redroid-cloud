/**
 * Resuming a control session that a different browser opened.
 *
 * A control session is pinned to the web session that acquired it, so the
 * session row stays `active` for the user while the workspace endpoint refuses
 * every other browser with `CONTROL_SESSION_NOT_ACTIVE`. Sending the operator
 * to `/workspace/:id` from there only shows the failure, even though "结束使用"
 * followed by a fresh "连接" always works. Resume therefore probes the
 * workspace first and, on exactly that refusal, performs the release-then-
 * acquire pair on the operator's behalf.
 */

import i18n from "@/i18n";

export type ResumeControlSessionPorts = {
  /** Reads the workspace the way the workspace page will, before navigating. */
  openWorkspace: (sessionId: string) => Promise<unknown>;
  release: (sessionId: string) => Promise<void>;
  acquire: (instanceId: string) => Promise<{
    id: string;
    capabilities: { dataPlane: string };
  }>;
};

export type ResumeControlSessionResult = {
  sessionId: string;
  /** True when the old session had to be ended and a new one acquired. */
  tookOver: boolean;
};

/**
 * Only a session the API says is unusable for this browser is worth taking
 * over. A binding or permission failure has to keep surfacing, because
 * releasing would drop the operator's device for no gain.
 */
const takeoverCodes = new Set(["CONTROL_SESSION_NOT_ACTIVE"]);

export const isSessionOwnedElsewhere = (error: unknown): boolean =>
  takeoverCodes.has(String((error as { code?: unknown })?.code ?? ""));

export const resumeControlSession = async (
  session: { id: string; instanceId: string },
  ports: ResumeControlSessionPorts,
): Promise<ResumeControlSessionResult> => {
  try {
    await ports.openWorkspace(session.id);
    return { sessionId: session.id, tookOver: false };
  } catch (error) {
    if (!isSessionOwnedElsewhere(error)) throw error;
  }
  await ports.release(session.id);
  const acquired = await ports.acquire(session.instanceId);
  if (acquired.capabilities.dataPlane !== "redroid-control-v1")
    throw new Error(i18n.t("overview.workspaceDisabled"));
  return { sessionId: acquired.id, tookOver: true };
};
