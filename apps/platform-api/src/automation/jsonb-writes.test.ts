import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// The automation stores share their postgres.js client with drizzle, which
// replaces the jsonb serializer with an identity function. sql.json(object)
// then fails at Bind in production while a bare-client test passes, so the
// call is banned here and every jsonb write goes through jsonbParameter.
const directory = fileURLToPath(new URL(".", import.meta.url));
const forbidden = /\b(?:sql|tx|this\.sql|client)\.json\(/;

describe("automation jsonb writes", () => {
  it("never calls sql.json() or tx.json() in automation sources", () => {
    const offenders = readdirSync(directory)
      .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
      .flatMap((name) =>
        readFileSync(`${directory}${name}`, "utf8")
          .split("\n")
          .map((line, index) => ({ name, line, number: index + 1 }))
          .filter(
            ({ line }) => !/^\s*(\/\/|\*)/.test(line) && forbidden.test(line),
          )
          .map(({ name, number, line }) => `${name}:${number} ${line.trim()}`),
      );
    expect(offenders).toEqual([]);
  });
});
