export type RuntimeEnvironment = Record<string, string | undefined>;

export const requiredSetting = (
  environment: RuntimeEnvironment,
  name: string,
): string => {
  const value = environment[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
};

export const listSetting = (
  environment: RuntimeEnvironment,
  name: string,
): string[] =>
  requiredSetting(environment, name)
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);

export const positiveIntegerSetting = (
  environment: RuntimeEnvironment,
  name: string,
  fallback: number,
): number => {
  const value = Number(environment[name] ?? fallback);
  if (!Number.isSafeInteger(value) || value < 1)
    throw new Error(`${name} must be a positive integer`);
  return value;
};

export const DEFAULT_MOBILE_RELEASES_DIR =
  "/var/lib/redroid-cloud/mobile-releases";
export const DEFAULT_MOBILE_DIAGNOSTICS_DIR =
  "/var/lib/redroid-cloud/mobile-diagnostics";

export type MobileRuntimePaths = {
  releasesDir: string;
  diagnosticsDir: string;
  tlsAnchorPath: string | null;
  tlsServerCertPath: string | null;
};

const configuredPath = (
  environment: RuntimeEnvironment,
  name: string,
): string | null => {
  const value = environment[name]?.trim();
  return value ? value : null;
};

/** Releases and diagnostics have defaults. TLS paths stay unset until configured. */
export const mobileRuntimePaths = (
  environment: RuntimeEnvironment,
): MobileRuntimePaths => ({
  releasesDir:
    configuredPath(environment, "RC_MOBILE_RELEASES_DIR") ??
    DEFAULT_MOBILE_RELEASES_DIR,
  diagnosticsDir:
    configuredPath(environment, "RC_MOBILE_DIAGNOSTICS_DIR") ??
    DEFAULT_MOBILE_DIAGNOSTICS_DIR,
  tlsAnchorPath: configuredPath(environment, "RC_TLS_ANCHOR_PATH"),
  tlsServerCertPath: configuredPath(environment, "RC_TLS_SERVER_CERT_PATH"),
});

export const booleanSetting = (
  environment: RuntimeEnvironment,
  name: string,
  fallback: boolean,
): boolean => {
  const value = environment[name];
  if (value === undefined || value === "") return fallback;
  if (value === "true") return true;
  if (value === "false") return false;
  throw new Error(`${name} must be exactly true or false`);
};
