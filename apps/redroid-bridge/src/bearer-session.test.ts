import { describe, expect, it } from "vitest";

import { chooseControlSession, presentedControlTicket } from "./bearer-session.js";

const MATCH = "m".repeat(43);
const OTHER = "o".repeat(43);

describe("chooseControlSession", () => {
  const cells = [
    {
      name: "origin + cookie",
      headers: { origin: "https://platform.test", cookie: `__Host-redroid_session=${MATCH}` },
      kind: "browser",
      token: MATCH,
    },
    {
      name: "origin + bearer only",
      headers: { origin: "https://platform.test", authorization: `Bearer ${MATCH}` },
      kind: "browser",
      token: null,
    },
    {
      name: "origin + cookie and bearer keeps the cookie",
      headers: {
        origin: "https://platform.test",
        cookie: `__Host-redroid_session=${MATCH}`,
        authorization: `Bearer ${OTHER}`,
      },
      kind: "browser",
      token: MATCH,
    },
    {
      name: "origin + neither",
      headers: { origin: "https://platform.test" },
      kind: "browser",
      token: null,
    },
    {
      name: "no origin + cookie only",
      headers: { cookie: `__Host-redroid_session=${MATCH}` },
      kind: "anonymous",
      token: undefined,
    },
    {
      name: "no origin + bearer",
      headers: { authorization: `Bearer ${MATCH}` },
      kind: "bearer",
      token: MATCH,
    },
    {
      name: "no origin + neither",
      headers: {},
      kind: "anonymous",
      token: undefined,
    },
    {
      name: "no origin + malformed bearer",
      headers: { authorization: "Bearer short" },
      kind: "invalid-bearer",
      token: undefined,
    },
  ] as const;

  for (const cell of cells) {
    it(cell.name, () => {
      const choice = chooseControlSession(cell.headers);
      expect(choice.kind).toBe(cell.kind);
      if (choice.kind === "browser" || choice.kind === "bearer")
        expect(choice.token).toBe(cell.token ?? null);
    });
  }

  it("keeps the browser ticket header and reads the bearer ticket from the query", () => {
    expect(
      presentedControlTicket({
        origin: "https://platform.test",
        authorization: "Redroid-Ticket opaque-ticket",
        ticketQuery: "ignored",
      }),
    ).toBe("opaque-ticket");
    expect(
      presentedControlTicket({
        authorization: `Bearer ${MATCH}`,
        ticketQuery: "second-ticket",
      }),
    ).toBe("second-ticket");
  });
});
