import type postgres from "postgres";

type JSONValue = postgres.JSONValue;

type JsonbSql = {
  types: (value: string, oid: number) => postgres.Parameter;
};

// postgres.js text oid. sql.json() uses jsonb oid 3802, and drizzle()
// replaces that serializer with an identity function, so an object reaches
// Buffer.byteLength. A text parameter plus ::jsonb parses once. An untyped
// parameter (oid 0) plus ::jsonb is stored as a jsonb string.
const TEXT_OID = 25;

export const jsonbParameter = (sql: JsonbSql, value: unknown) =>
  sql.types(JSON.stringify(toJsonValue(value)), TEXT_OID);

export const toJsonValue = (value: unknown): JSONValue => {
  if (value === null) return null;
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value))
      throw new Error("json value is not a finite number");
    return value;
  }
  if (typeof value === "object") {
    if (Array.isArray(value)) return value.map((item) => toJsonValue(item));
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null)
      throw new Error("json value is not a plain object");
    const record: { [key: string]: JSONValue | undefined } = {};
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined) continue;
      record[key] = toJsonValue(item);
    }
    return record;
  }
  throw new Error("json value is not serializable");
};
