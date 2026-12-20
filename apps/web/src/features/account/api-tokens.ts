/**
 * The decisions behind the API token page, kept out of the component so they
 * can be tested without rendering it.
 */

export type ScopePreset = "full" | "readonly";

const READ_ACTIONS = new Set(["list", "view", "read"]);

/**
 * A token can never hold more than its owner (the server refuses that), so
 * the presets are cut from the caller's own permissions. Read-only keeps the
 * codes whose last segment only looks (list / view / read), plus the
 * dashboard; everything that changes state is dropped.
 */
export const scopesForPreset = (
  permissions: readonly string[],
  preset: ScopePreset,
): string[] => {
  const unique = [...new Set(permissions)].sort();
  if (preset === "full") return unique;
  return unique.filter(
    (code) =>
      code === "dashboard:view" ||
      READ_ACTIONS.has(code.split(":").at(-1) ?? ""),
  );
};

export type ExpiryChoice = "30d" | "90d" | "365d" | "never";

const DAY_MS = 24 * 60 * 60_000;

export const expiresAtFor = (
  choice: ExpiryChoice,
  now: Date = new Date(),
): string | null => {
  if (choice === "never") return null;
  const days = choice === "30d" ? 30 : choice === "90d" ? 90 : 365;
  return new Date(now.getTime() + days * DAY_MS).toISOString();
};

/** What to paste into a terminal right after creating a token. */
export const cliLoginCommand = (origin: string, token: string): string =>
  `redroid login --url ${origin} --token ${token}`;

export type TokenState = "active" | "expired" | "revoked";

export const tokenState = (
  token: { revokedAt: string | null; expiresAt: string | null },
  now: Date = new Date(),
): TokenState => {
  if (token.revokedAt) return "revoked";
  if (token.expiresAt && Date.parse(token.expiresAt) <= now.getTime())
    return "expired";
  return "active";
};
