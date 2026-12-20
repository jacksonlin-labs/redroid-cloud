import { useCallback, useEffect, useRef } from "react";
import {
  PERMISSIONS,
  type AuthContext,
  type ControlSession,
} from "@redroid/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { heartbeatControl, listControlSessions } from "@/api";

const HEARTBEAT_INTERVAL_MS = 15_000;

/**
 * A heartbeat this browser session can never succeed at. The session belongs to
 * the user but is held by one of their other browser sessions, or the server
 * has already ended it — retrying is not going to change either.
 */
const UNRECOVERABLE = new Set([
  "CONTROL_SESSION_NOT_ACTIVE",
  "CONTROL_SESSION_NOT_FOUND",
  "RESOURCE_NOT_VISIBLE",
  "AUTH_REQUIRED",
]);

const errorCode = (reason: unknown): string =>
  typeof reason === "object" && reason !== null && "code" in reason
    ? String((reason as { code: unknown }).code)
    : "";

/**
 * What to do with a round of heartbeat results.
 *
 * Extracted so the loop-prevention rule is testable on its own: it is the part
 * that went wrong, and it is invisible from the component's rendered output.
 */
export function heartbeatOutcome(
  ids: readonly string[],
  results: readonly PromiseSettledResult<unknown>[],
  now: number,
  lastInvalidatedAt: number,
  intervalMs: number,
): { abandon: string[]; invalidate: boolean } {
  const abandon: string[] = [];
  let retryable = false;
  results.forEach((result, index) => {
    if (result.status !== "rejected") return;
    const id = ids[index];
    if (id && UNRECOVERABLE.has(errorCode(result.reason))) abandon.push(id);
    else retryable = true;
  });
  return {
    abandon,
    invalidate:
      retryable &&
      abandon.length === 0 &&
      now - lastInvalidatedAt >= intervalMs,
  };
}

export function ownActiveControlSessionIds(
  sessions: readonly ControlSession[],
  userId: string,
) {
  return sessions
    .filter(
      (session) => session.userId === userId && session.status === "active",
    )
    .map((session) => session.id)
    .sort();
}

export function ControlSessionKeepalive({ context }: { context: AuthContext }) {
  const queryClient = useQueryClient();
  const enabled =
    context.profile.permissions.includes(PERMISSIONS.CONTROL_SESSION_LIST) &&
    context.profile.permissions.includes(PERMISSIONS.CONTROL_SESSION_OPEN);
  const sessions = useQuery({
    queryKey: ["phase3", "sessions"],
    queryFn: listControlSessions,
    enabled,
    refetchInterval: HEARTBEAT_INTERVAL_MS,
  });
  /**
   * Sessions whose heartbeat failed for a reason a retry cannot fix.
   *
   * Without this the component beat itself to death: a rejected heartbeat
   * invalidated the session list, the refetch re-rendered, the effect re-ran and
   * fired another heartbeat immediately, which failed for the same permanent
   * reason. Measured at roughly 330 requests a second against a live host, which
   * is enough to make every button in the app look dead.
   *
   * A ref rather than state on purpose: recording a giveup must not itself cause
   * the render that restarts the loop.
   */
  const abandoned = useRef(new Set<string>());
  const lastInvalidatedAt = useRef(0);
  const sessionKey = ownActiveControlSessionIds(
    sessions.data ?? [],
    context.profile.id,
  )
    .filter((id) => !abandoned.current.has(id))
    .join(",");

  // Ids the server no longer reports are dropped, so a session that comes back
  // legitimately — a new one on the same device, say — is beaten again.
  const liveIds = ownActiveControlSessionIds(
    sessions.data ?? [],
    context.profile.id,
  ).join(",");
  useEffect(() => {
    const live = new Set(liveIds ? liveIds.split(",") : []);
    for (const id of abandoned.current)
      if (!live.has(id)) abandoned.current.delete(id);
  }, [liveIds]);

  const sendHeartbeats = useCallback(async () => {
    if (!sessionKey) return;
    const ids = sessionKey.split(",");
    const results = await Promise.allSettled(
      ids.map((sessionId) => heartbeatControl(sessionId, context.csrfToken)),
    );
    const outcome = heartbeatOutcome(
      ids,
      results,
      Date.now(),
      lastInvalidatedAt.current,
      HEARTBEAT_INTERVAL_MS,
    );
    for (const id of outcome.abandon) abandoned.current.add(id);
    if (outcome.invalidate) {
      lastInvalidatedAt.current = Date.now();
      await queryClient.invalidateQueries({
        queryKey: ["phase3", "sessions"],
      });
    }
  }, [context.csrfToken, queryClient, sessionKey]);

  useEffect(() => {
    if (!enabled || !sessionKey) return;
    void sendHeartbeats();
    const heartbeat = window.setInterval(
      () => void sendHeartbeats(),
      HEARTBEAT_INTERVAL_MS,
    );
    const resume = () => {
      if (document.visibilityState === "visible") void sendHeartbeats();
    };
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      window.clearInterval(heartbeat);
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [enabled, sendHeartbeats, sessionKey]);

  return null;
}
