#!/usr/bin/env node
import { basename } from "node:path";

import { createHttpVisionPort } from "@redroid/mcp-tools";

import { activeSessionFor, ApiError, PlatformClient } from "./client.js";
import {
  configExpired,
  configPath,
  readConfig,
  writeConfig,
} from "./config.js";
import { createAdbDevicePort } from "./mcp/adb.js";
import { createPlatformPort } from "./mcp/platform.js";
import { createMcpServer } from "./mcp/server.js";
import { INSTALL_HINT, resolveTool, runTool } from "./tools.js";

const USAGE = `redroid — Redroid Cloud 命令行

  redroid login --url <平台地址> --token <API token> [--insecure]
  redroid list
  redroid connect <实例ID|名称>
  redroid release <实例ID|名称>
  redroid mcp
  redroid logout

API token 在控制台左侧「其他 → API Token」（/account/api-tokens）创建，scope 至少要含
control:session:open、control:remote-adb:create。

redroid mcp 以 stdio 方式提供 MCP 服务，供 Claude Code、Codex、Cursor 一类
支持 MCP 的 Agent 调用。它读取 redroid login 写下的本地会话，不在配置里放凭据，
并且只暴露该会话实际持有的权限对应的工具。退出时会释放它开过的所有租约。

--insecure 跳过 TLS 证书校验，只用于自签证书的局域网环境。

adb 不在 PATH 上时用 REDROID_ADB 指定。connect 之后设备就是一台普通的网络
ADB 设备，scrcpy、Android Studio、appium 照常用自己的命令连它。`;

const fail = (message: string): never => {
  process.stderr.write(`${message}\n`);
  process.exit(1);
};

/** Splits `--flag value` pairs from positionals. */
export const parseArgv = (argv: readonly string[]) => {
  const flags = new Map<string, string | true>();
  const positional: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]!;
    if (token.startsWith("--")) {
      const name = token.slice(2);
      const next = argv[index + 1];
      if (next !== undefined && !next.startsWith("--")) {
        flags.set(name, next);
        index += 1;
      } else flags.set(name, true);
      continue;
    }
    positional.push(token);
  }
  return { flags, positional };
};

const requireSession = () => {
  const config = readConfig();
  if (!config)
    fail(`未登录。先运行 redroid login（配置将写入 ${configPath()}）`);
  if (configExpired(config!, Date.now()))
    fail("会话已过期，请重新运行 redroid login");
  if (config!.insecure) process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
  return {
    config: config!,
    client: new PlatformClient(config!.baseUrl, config!.sessionToken),
  };
};

/** Accepts an instance id or its display name, so nobody has to paste a hash. */
const resolveInstance = async (client: PlatformClient, needle: string) => {
  const instances = await client.listInstances();
  const match =
    instances.find((instance) => instance.id === needle) ??
    instances.find((instance) => instance.displayName === needle);
  if (!match)
    fail(
      `找不到实例 ${needle}。可用：\n${instances
        .map((instance) => `  ${instance.id}  ${instance.displayName}`)
        .join("\n")}`,
    );
  return match!;
};

const endpointFor = async (client: PlatformClient, needle: string) => {
  const instance = await resolveInstance(client, needle);
  const existing = activeSessionFor(
    await client.listControlSessions(),
    instance.id,
  );
  // Reuse whatever the operator already holds rather than racing the console
  // for the device; a second acquire would be refused anyway.
  const session = existing ?? (await client.acquireControl(instance.id));
  if (!existing)
    process.stderr.write(`已取得 ${instance.displayName} 的控制会话\n`);
  const endpoint = await client.openRemoteAdb(session.id);
  return { instance, session, endpoint, reused: existing !== null };
};

const adbConnect = async (endpoint: string) => {
  const adb = resolveTool("adb");
  if (!adb) fail(INSTALL_HINT.adb!);
  const code = await runTool(adb!, ["connect", endpoint]);
  if (code !== 0) fail(`adb connect ${endpoint} 失败（退出码 ${code}）`);
};

const main = async () => {
  const { flags, positional } = parseArgv(process.argv.slice(2));
  const command = positional[0];

  if (!command || flags.has("help") || command === "help")
    return void process.stdout.write(`${USAGE}\n`);

  if (command === "login") {
    const url = flags.get("url");
    const token = flags.get("token");
    if (typeof url !== "string" || typeof token !== "string")
      fail("用法：redroid login --url <平台地址> --token <API token>");
    if (flags.get("insecure") === true)
      process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
    const session = await PlatformClient.exchangeToken(
      url as string,
      token as string,
    );
    writeConfig({
      baseUrl: url as string,
      sessionToken: session.sessionToken,
      expiresAt: session.expiresAt,
      insecure: flags.get("insecure") === true,
    });
    return void process.stdout.write(
      `已登录 ${session.profile.username}，会话有效至 ${session.expiresAt}\n配置：${configPath()}\n`,
    );
  }

  if (command === "logout") {
    writeConfig({
      baseUrl: readConfig()?.baseUrl ?? "https://localhost",
      sessionToken: "0".repeat(64),
      expiresAt: new Date(0).toISOString(),
      insecure: false,
    });
    return void process.stdout.write("已清除本机会话\n");
  }

  const { client } = requireSession();

  if (command === "mcp") {
    const platform = createPlatformPort(client);
    // Every diagnostic goes to stderr: a stray line on stdout desynchronises
    // the MCP client, and the failure looks like a hung agent.
    const log = (message: string) =>
      void process.stderr.write(`[redroid mcp] ${message}\n`);
    const scopes = await client.permissions();
    log(`已登录，可用工具按 ${scopes.length} 项权限过滤`);
    const visionUrl = process.env.REDROID_VISION_WORKER_URL?.trim();
    const ocrEnabled = process.env.REDROID_VISION_OCR_ENABLED === "true";
    const server = createMcpServer({
      context: {
        platform,
        device: createAdbDevicePort(),
        ...(visionUrl
          ? {
              vision: createHttpVisionPort({
                baseUrl: visionUrl,
                ocr: ocrEnabled,
              }),
            }
          : {}),
        scopes,
      },
      input: process.stdin,
      output: process.stdout,
      log,
    });
    const shutdown = async () => {
      await server.drain().catch(() => undefined);
      await platform.releaseAll().catch(() => undefined);
    };
    // A lease outliving the agent that took it is the failure mode this whole
    // design is built to avoid, so every way out of here releases.
    for (const signal of ["SIGINT", "SIGTERM"] as const)
      process.once(signal, () => {
        void shutdown().then(() => process.exit(0));
      });
    await server.closed;
    await shutdown();
    return;
  }

  if (command === "list") {
    const instances = await client.listInstances();
    for (const instance of instances)
      process.stdout.write(
        `${instance.id}  ${instance.displayName}  ${instance.controller.observed}\n`,
      );
    return;
  }

  const target = positional[1];
  if (!target) fail(`用法：redroid ${command} <实例ID|名称>`);

  if (command === "connect") {
    const { endpoint } = await endpointFor(client, target!);
    await adbConnect(endpoint.endpoint);
    return void process.stdout.write(
      `${endpoint.endpoint} 已连接，有效至 ${endpoint.expiresAt}\n`,
    );
  }

  if (command === "release") {
    const instance = await resolveInstance(client, target!);
    const session = activeSessionFor(
      await client.listControlSessions(),
      instance.id,
    );
    if (!session) return void process.stdout.write("没有活跃的控制会话\n");
    await client.closeRemoteAdb(session.id).catch(() => undefined);
    await client.releaseControl(session.id);
    return void process.stdout.write(`已释放 ${instance.displayName}\n`);
  }

  fail(`未知命令 ${command}\n\n${USAGE}`);
};

// Only run when invoked as the binary. `parseArgv` is imported by the tests,
// and without this guard importing the module would execute the CLI.
if (process.argv[1] && import.meta.url.endsWith(basename(process.argv[1])))
  main().catch((error: unknown) => {
    if (error instanceof ApiError) fail(`${error.code}: ${error.message}`);
    fail(error instanceof Error ? error.message : String(error));
  });
