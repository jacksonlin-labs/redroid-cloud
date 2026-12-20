/**
 * UTF-8 bytes of this string are the Ed25519 signing input for a license
 * payload. Keys sort by Unicode code point, there is no whitespace, and
 * numbers and strings follow JSON.stringify.
 */
export function canonicalJson(value: unknown): string {
  return encode(value);
}

function encode(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string" || typeof value === "boolean")
    return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value))
      throw new Error("canonical JSON rejects non-finite numbers");
    return JSON.stringify(value);
  }
  if (Array.isArray(value))
    return `[${value.map((item) => encode(item)).join(",")}]`;
  if (typeof value === "object") {
    if (Object.getPrototypeOf(value) !== Object.prototype)
      throw new Error("canonical JSON rejects non-plain objects");
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort((left, right) =>
      left < right ? -1 : left > right ? 1 : 0,
    );
    return `{${keys
      .map((key) => {
        const item = record[key];
        if (item === undefined)
          throw new Error("canonical JSON rejects undefined");
        return `${JSON.stringify(key)}:${encode(item)}`;
      })
      .join(",")}}`;
  }
  throw new Error("canonical JSON rejects this value");
}
