/**
 * Timestamps read back from Postgres, as ISO-8601 strings.
 *
 * The automation stores share their postgres.js client with drizzle, which
 * replaces the timestamptz parser: rows come back as Postgres text
 * ("2026-09-24 06:40:57.551+00"), not Date. Passed through as-is, that text
 * sorts before any ISO string (" " < "T"), so on LAN every artifact compared
 * as already expired the moment it was written. Everything read from a row
 * goes through here.
 */
export const isoTimestamp = (value: Date | string): string => {
  const parsed = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(parsed.getTime()))
    throw new TypeError(`不是有效的时间戳：${String(value)}`);
  return parsed.toISOString();
};

export const isoTimestampOrNull = (
  value: Date | string | null,
): string | null => (value === null ? null : isoTimestamp(value));
