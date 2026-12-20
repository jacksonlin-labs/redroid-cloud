import { timingSafeEqual } from "node:crypto";

/**
 * Header the platform uses to open a control channel of its own.
 *
 * There are two doors into this channel and they defend against different
 * things. The browser door checks Origin, Host and a cookie, because a browser
 * credential is ambient: it travels on requests the user did not intend, so the
 * request has to prove where it came from. A server presenting the bridge
 * service key is not a browser and cannot be made to send one by a page, so
 * those checks answer a question it was never exposed to - the same reasoning
 * that exempts bearer credentials from CSRF on the platform API.
 *
 * What the service door does not change is authority. The ticket is still
 * required, still consumed against the session it was issued for, and still
 * carries the capabilities the platform put in it. This header decides who may
 * ask, never what they may do.
 */
export const BRIDGE_SERVICE_UPGRADE_HEADER = "x-redroid-bridge-key";
/** The session the ticket belongs to, where a browser would send a cookie. */
export const BRIDGE_SERVICE_SESSION_HEADER = "x-redroid-session";

export const serviceKeyMatches = (
  presented: string,
  expected: string | undefined,
): boolean => {
  if (!expected || expected.length < 32 || presented.length === 0) return false;
  const left = Buffer.from(presented);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
};

export type BridgeCaller = "browser" | "service" | "rejected";

/**
 * A wrong key is not a browser falling back: something presented a credential
 * and got it wrong, and letting it through the browser door would hide that.
 */
export const classifyBridgeCaller = (
  presented: string,
  expected: string | undefined,
): BridgeCaller => {
  if (presented.length === 0) return "browser";
  return serviceKeyMatches(presented, expected) ? "service" : "rejected";
};
