import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { z } from "zod";

/**
 * The stored session is a live credential, so it lives in a 0600 file under the
 * user's home rather than an environment variable that would leak into every
 * child process and shell history.
 */
export const storedConfigSchema = z
  .object({
    baseUrl: z.string().url(),
    sessionToken: z.string().min(32),
    expiresAt: z.string(),
    insecure: z.boolean().default(false),
  })
  .strict();

export type StoredConfig = z.infer<typeof storedConfigSchema>;

export const configPath = () =>
  process.env.REDROID_CLI_CONFIG ?? join(homedir(), ".redroid", "config.json");

export const readConfig = (): StoredConfig | null => {
  try {
    return storedConfigSchema.parse(
      JSON.parse(readFileSync(configPath(), "utf8")),
    );
  } catch {
    return null;
  }
};

export const writeConfig = (config: StoredConfig) => {
  const path = configPath();
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  // writeFileSync only applies `mode` when it creates the file, so an existing
  // config that was written before this rule stays world-readable without this.
  chmodSync(path, 0o600);
};

/** True once the stored session is past its absolute deadline. */
export const configExpired = (config: StoredConfig, now: number): boolean => {
  const deadline = Date.parse(config.expiresAt);
  return !Number.isFinite(deadline) || deadline <= now;
};
