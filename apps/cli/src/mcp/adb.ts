import { spawn } from "node:child_process";
import { stat } from "node:fs/promises";

import type { DevicePort, ShellResult } from "@redroid/mcp-tools";

import { INSTALL_HINT, resolveTool } from "../tools.js";

/**
 * The device data plane is plain ADB.
 *
 * Once a lease is open the instance is an ordinary network ADB device, so the
 * stdio server needs no second control plane to reach it - which is the same
 * observation the CLI's `connect` already rests on. A bridge WebSocket client
 * only becomes necessary for the HTTP transport, where the server does not sit
 * on the operator's machine.
 */
export function createAdbDevicePort(): DevicePort {
  const run = (
    args: readonly string[],
    timeoutMs: number,
  ): Promise<{ stdout: Buffer; code: number }> =>
    new Promise((resolve, reject) => {
      const adb = resolveTool("adb");
      if (!adb) return reject(new Error(INSTALL_HINT.adb!));
      const child = spawn(adb, [...args], { shell: false });
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      // Kill rather than leak: a hung `adb shell` would otherwise hold the
      // server's event loop open long after the agent moved on.
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error(`adb ${args[0]} 超时（${timeoutMs}ms）`));
      }, timeoutMs);
      child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
      child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
      child.on("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        const output = Buffer.concat(stdout);
        if (code !== 0 && output.length === 0) {
          reject(
            new Error(
              Buffer.concat(stderr).toString("utf8").trim() ||
                `adb ${args.join(" ")} 退出码 ${code}`,
            ),
          );
          return;
        }
        resolve({ stdout: output, code: code ?? 0 });
      });
    });

  return {
    async shell(endpoint, command, timeoutMs): Promise<ShellResult> {
      // `; echo` carries the remote exit code back: adb's own exit code
      // reports whether adb ran, not whether the command succeeded.
      const result = await run(
        ["-s", endpoint, "exec-out", `${command}; echo "__rc_exit:$?"`],
        timeoutMs,
      );
      const text = result.stdout.toString("utf8");
      const marker = text.lastIndexOf("__rc_exit:");
      if (marker < 0) return { stdout: text, exitCode: result.code };
      return {
        stdout: text.slice(0, marker).replace(/\n$/, ""),
        exitCode: Number(text.slice(marker + "__rc_exit:".length).trim()) || 0,
      };
    },
    async execOut(endpoint, args, timeoutMs) {
      const result = await run(
        ["-s", endpoint, "exec-out", ...args],
        timeoutMs,
      );
      return result.stdout;
    },
    async push(endpoint, localPath, remotePath, timeoutMs) {
      await assertLocalFile(localPath);
      const result = await run(
        ["-s", endpoint, "push", localPath, remotePath],
        timeoutMs,
      );
      return result.stdout.toString("utf8").trim();
    },
    async pull(endpoint, remotePath, localPath, timeoutMs) {
      const result = await run(
        ["-s", endpoint, "pull", remotePath, localPath],
        timeoutMs,
      );
      return result.stdout.toString("utf8").trim();
    },
    async install(endpoint, apkPath, timeoutMs) {
      await assertLocalFile(apkPath);
      // -r replaces an existing install rather than failing on it, which is
      // what an agent iterating on a build almost always wants.
      const result = await run(
        ["-s", endpoint, "install", "-r", apkPath],
        timeoutMs,
      );
      return result.stdout.toString("utf8").trim();
    },
  };
}

/**
 * Checks the path before adb does, so a typo comes back as "no such file"
 * rather than as adb's own diagnostics wrapped in a failed transfer.
 */
async function assertLocalFile(path: string): Promise<void> {
  const info = await stat(path).catch(() => null);
  if (!info) throw new Error(`本机找不到文件：${path}`);
  if (!info.isFile()) throw new Error(`不是一个文件：${path}`);
}

/** `adb connect`, so the leased device is reachable by serial afterwards. */
export async function adbConnect(endpoint: string): Promise<void> {
  const adb = resolveTool("adb");
  if (!adb) throw new Error(INSTALL_HINT.adb!);
  await new Promise<void>((resolve, reject) => {
    const child = spawn(adb, ["connect", endpoint], { shell: false });
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0
        ? resolve()
        : reject(new Error(`adb connect ${endpoint} 失败（退出码 ${code}）`)),
    );
  });
}
