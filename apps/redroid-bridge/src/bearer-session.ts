import { browserSessionToken } from "./platform-client.js";

const BEARER = "Bearer ";

/** A Bearer session token, or null when the header is absent or not Bearer. */
export function bearerSessionToken(
  authorization: string | undefined,
): string | null {
  if (!authorization?.startsWith(BEARER)) return null;
  const token = authorization.slice(BEARER.length).trim();
  if (token.length < 32 || token.length > 256 || /\s/.test(token)) return null;
  return token;
}

export type ControlSessionChoice =
  | { kind: "browser"; token: string | null }
  | { kind: "bearer"; token: string }
  | { kind: "anonymous" }
  | { kind: "invalid-bearer" };

/**
 * Origin present: cookie session, Bearer ignored.
 * No Origin and a well-formed Bearer: that token.
 * No Origin and a malformed Bearer: invalid-bearer.
 * No Origin and no Bearer: anonymous (callers keep today's Origin rejection).
 */
export function chooseControlSession(headers: {
  origin?: string;
  cookie?: string;
  authorization?: string;
}): ControlSessionChoice {
  if (headers.origin !== undefined)
    return { kind: "browser", token: browserSessionToken(headers.cookie) };
  if (headers.authorization === undefined || headers.authorization === "")
    return { kind: "anonymous" };
  if (!headers.authorization.startsWith(BEARER)) return { kind: "anonymous" };
  const token = bearerSessionToken(headers.authorization);
  return token ? { kind: "bearer", token } : { kind: "invalid-bearer" };
}

/** Browser uploads keep the Redroid-Ticket header. Bearer uploads use ?ticket=. */
export function presentedControlTicket(input: {
  origin?: string;
  authorization?: string;
  ticketQuery: string | null;
}): string {
  if (input.origin === undefined) return input.ticketQuery ?? "";
  const authorization = input.authorization ?? "";
  return authorization.startsWith("Redroid-Ticket ")
    ? authorization.slice("Redroid-Ticket ".length)
    : "";
}
