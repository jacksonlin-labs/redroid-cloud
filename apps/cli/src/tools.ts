import { spawn, spawnSync } from "node:child_process";

/**
 * Where adb usually lives when it is not on PATH. Homebrew and Scoop put it
 * there, but Android Studio's bundled SDK does not, and "command not found" is
 * a poor answer when the binary is sitting in a well-known place.
 */
const FALLBACK_PATHS: Record<string, readonly string[]> = {
  adb: [
    `${process.env.HOME ?? ""}/Library/Android/sdk/platform-tools/adb`,
    `${process.env.HOME ?? ""}/Android/Sdk/platform-tools/adb`,
    `${process.env.LOCALAPPDATA ?? ""}\\Android\\Sdk\\platform-tools\\adb.exe`,
  ],
};

const runnable = (command: string): boolean => {
  const probe = spawnSync(command, ["--version"], {
    stdio: "ignore",
    shell: false,
  });
  return !probe.error;
};

/**
 * Resolves a tool to something spawnable, preferring PATH. Returns null when
 * neither PATH nor the well-known locations have it, so the caller can print an
 * install hint instead of a spawn error.
 */
export const resolveTool = (name: "adb"): string | null => {
  // An explicit path wins: adb is routinely shipped inside an Android SDK the
  // operator never put on PATH.
  const override = process.env[`REDROID_${name.toUpperCase()}`];
  if (override) return runnable(override) ? override : null;
  if (runnable(name)) return name;
  for (const candidate of FALLBACK_PATHS[name] ?? [])
    if (candidate && !candidate.startsWith("\\") && runnable(candidate))
      return candidate;
  return null;
};

export const INSTALL_HINT: Record<string, string> = {
  adb: "找不到 adb。安装：macOS `brew install --cask android-platform-tools`，Windows `scoop install adb`；或用 REDROID_ADB=/路径/adb 指定。",
};

export const runTool = (
  command: string,
  args: readonly string[],
): Promise<number> =>
  new Promise((resolve) => {
    const child = spawn(command, [...args], { stdio: "inherit", shell: false });
    child.on("error", () => resolve(127));
    child.on("close", (code) => resolve(code ?? 0));
  });
