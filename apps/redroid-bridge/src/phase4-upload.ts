import type { IncomingMessage, ServerResponse } from "node:http";
import { createHash, randomUUID } from "node:crypto";
import {
  createWriteStream,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";

import { apkPackageName } from "./apk-manifest.js";

import {
  phase4StableErrorSchema,
  type Phase4TicketGrant,
} from "@redroid/redroid-contract";

import {
  chooseControlSession,
  presentedControlTicket,
} from "./bearer-session.js";
import {
  browserSessionToken,
  type PlatformTicketClient,
} from "./platform-client.js";

export const DEFAULT_PHASE4_APK_MAX_BYTES = 2 * 1024 * 1024 * 1024;

type UploadRecord = {
  grant: Phase4TicketGrant;
  /** STF storage's resource; always "" since SR-T37, kept so stored records load. */
  href: string;
  manifest: unknown;
  fileName: string;
  size: number;
  launch: boolean;
  expiresAt: number;
  state:
    | "uploaded"
    | "installing"
    | "installed"
    | "uninstalled"
    | "failed"
    | "canceled";
  errorCode: string | null;
  contentSha256: string;
  /**
   * The APK on this host until it is installed (SR-T11); dropped by
   * `releaseApk` once it is on the device or will never be.
   */
  localPath?: string;
};

export class Phase4UploadRegistry {
  private readonly records = new Map<string, UploadRecord>();
  private readonly activeUploads = new Set<string>();

  constructor(private readonly directory: string) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    mkdirSync(this.apkDirectory, { recursive: true, mode: 0o700 });
    for (const name of readdirSync(directory)) {
      if (!/^[0-9a-f-]{36}\.json$/i.test(name)) continue;
      try {
        const record = JSON.parse(
          readFileSync(join(directory, name), "utf8"),
        ) as UploadRecord;
        if (
          record &&
          typeof record.expiresAt === "number" &&
          typeof record.fileName === "string" &&
          typeof record.href === "string" &&
          /^[a-f0-9]{64}$/.test(record.contentSha256) &&
          typeof record.grant?.controlSessionId === "string"
        ) {
          if (record.state === "installing") {
            record.state = "failed";
            record.errorCode = "STF_WORKER_UNAVAILABLE";
            this.persist(name.slice(0, -5), record);
          }
          this.records.set(name.slice(0, -5), record);
        }
      } catch {
        rmSync(join(directory, name), { force: true });
      }
    }
    this.prune();
    // An APK whose record is gone (expired, or a half-written upload from a
    // previous process) is never reachable again.
    for (const name of readdirSync(this.apkDirectory)) {
      const id = /^([0-9a-f-]{36})\.apk$/i.exec(name)?.[1];
      if (!id || this.records.get(id)?.localPath === undefined)
        rmSync(join(this.apkDirectory, name), { force: true });
    }
  }

  /** Where the native backend keeps uploaded APKs until they are installed. */
  get apkDirectory() {
    return join(this.directory, "apk");
  }

  apkPath(id: string) {
    if (!/^[0-9a-f-]{36}$/i.test(id))
      throw Object.assign(new Error("upload ref invalid"), {
        code: "TARGET_MISMATCH",
      });
    return join(this.apkDirectory, `${id}.apk`);
  }

  /** Drops the local APK once it is on the device (or will never be). */
  releaseApk(id: string) {
    const record = this.records.get(id);
    if (!record?.localPath) return;
    rmSync(record.localPath, { force: true });
    delete record.localPath;
    this.persist(id, record);
  }

  private persist(id: string, record: UploadRecord) {
    const content = JSON.stringify(record);
    if (Buffer.byteLength(content) > 1_048_576)
      throw Object.assign(new Error("APK metadata too large"), {
        code: "MESSAGE_TOO_LARGE",
      });
    const target = join(this.directory, `${id}.json`);
    const temporary = join(this.directory, `.${id}.${process.pid}.tmp`);
    writeFileSync(temporary, content, { mode: 0o600, flag: "wx" });
    renameSync(temporary, target);
  }

  startUpload(grant: Phase4TicketGrant) {
    if (this.activeUploads.has(grant.controlSessionId))
      throw Object.assign(new Error("upload concurrency limit"), {
        code: "BACKPRESSURE_LIMIT",
      });
    this.activeUploads.add(grant.controlSessionId);
  }

  finishUpload(grant: Phase4TicketGrant) {
    this.activeUploads.delete(grant.controlSessionId);
  }

  put(
    record: Omit<UploadRecord, "expiresAt" | "state" | "errorCode">,
    id: string = randomUUID(),
  ) {
    this.prune();
    const stored: UploadRecord = {
      ...record,
      expiresAt: Date.now() + 30 * 60_000,
      state: "uploaded",
      errorCode: null,
    };
    this.persist(id, stored);
    this.records.set(id, stored);
    return id;
  }

  begin(id: string, grant: Phase4TicketGrant) {
    this.prune();
    const record = this.records.get(id);
    if (
      !record ||
      record.grant.controlSessionId !== grant.controlSessionId ||
      record.grant.userId !== grant.userId ||
      record.grant.instanceId !== grant.instanceId ||
      record.grant.serial !== grant.serial
    )
      throw Object.assign(new Error("upload target mismatch"), {
        code: "TARGET_MISMATCH",
      });
    if (record.state !== "uploaded")
      throw Object.assign(new Error("upload state conflict"), {
        code: "STF_COMMAND_FAILED",
      });
    record.state = "installing";
    record.expiresAt = Date.now() + 30 * 60_000;
    this.persist(id, record);
    return record;
  }

  complete(
    id: string,
    state: "installed" | "failed" | "canceled",
    errorCode: string | null = null,
  ) {
    const record = this.records.get(id);
    if (!record) return;
    record.state = state;
    record.errorCode = errorCode;
    record.expiresAt = Date.now() + 30 * 60_000;
    this.persist(id, record);
  }

  list(grant: Phase4TicketGrant) {
    this.prune();
    return [...this.records].flatMap(([uploadRef, record]) =>
      record.grant.controlSessionId === grant.controlSessionId &&
      record.grant.userId === grant.userId &&
      record.grant.serial === grant.serial &&
      record.state !== "uninstalled"
        ? [
            {
              uploadRef,
              fileName: record.fileName,
              size: record.size,
              state: record.state,
              errorCode: record.errorCode,
            },
          ]
        : [],
    );
  }

  installedApplications(grant: Phase4TicketGrant) {
    this.prune();
    const applications = new Map<
      string,
      { packageName: string; name: string; system: false; activities: string[] }
    >();
    for (const record of this.records.values()) {
      if (
        record.state !== "installed" ||
        record.grant.userId !== grant.userId ||
        record.grant.instanceId !== grant.instanceId ||
        record.grant.serial !== grant.serial ||
        !record.manifest ||
        typeof record.manifest !== "object"
      )
        continue;
      const manifest = record.manifest as Record<string, unknown>;
      const packageName = manifest.package;
      const application =
        manifest.application && typeof manifest.application === "object"
          ? (manifest.application as Record<string, unknown>)
          : null;
      if (typeof packageName !== "string" || !application) continue;
      const source = Array.isArray(application.launcherActivities)
        ? application.launcherActivities
        : Array.isArray(application.activities)
          ? application.activities
          : [];
      const activities = source.flatMap((value) =>
        value &&
        typeof value === "object" &&
        typeof (value as Record<string, unknown>).name === "string"
          ? [String((value as Record<string, unknown>).name)]
          : [],
      );
      applications.set(packageName, {
        packageName,
        name: packageName,
        system: false,
        activities,
      });
    }
    return [...applications.values()];
  }

  markUninstalled(packageName: string, grant: Phase4TicketGrant) {
    for (const [id, record] of this.records) {
      if (
        record.state !== "installed" ||
        record.grant.userId !== grant.userId ||
        record.grant.instanceId !== grant.instanceId ||
        record.grant.serial !== grant.serial ||
        !record.manifest ||
        typeof record.manifest !== "object" ||
        (record.manifest as Record<string, unknown>).package !== packageName
      )
        continue;
      record.state = "uninstalled";
      record.expiresAt = Date.now() + 5 * 60_000;
      this.persist(id, record);
    }
  }

  cancel(id: string, grant: Phase4TicketGrant) {
    const record = this.records.get(id);
    if (!record) return null;
    if (
      record.grant.controlSessionId !== grant.controlSessionId ||
      record.grant.userId !== grant.userId ||
      record.grant.serial !== grant.serial
    )
      throw Object.assign(new Error("upload target mismatch"), {
        code: "TARGET_MISMATCH",
      });
    if (record.state === "installing")
      throw Object.assign(
        new Error("STF v3.7.9 cannot cancel a dispatched install"),
        { code: "CAPABILITY_UNSUPPORTED" },
      );
    if (record.state !== "uploaded")
      throw Object.assign(new Error("upload state conflict"), {
        code: "STF_COMMAND_FAILED",
      });
    record.state = "canceled";
    record.expiresAt = Date.now() + 5 * 60_000;
    this.persist(id, record);
    return record;
  }

  private prune() {
    const now = Date.now();
    for (const [id, record] of this.records)
      if (record.expiresAt <= now) {
        this.records.delete(id);
        if (record.localPath) rmSync(record.localPath, { force: true });
        rmSync(join(this.directory, `${id}.json`), { force: true });
      }
  }
}

const reply = (response: ServerResponse, status: number, value: unknown) => {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  response.end(JSON.stringify(value));
};

export const handlePhase4Upload = async (
  request: IncomingMessage,
  response: ServerResponse,
  options: {
    platform: PlatformTicketClient;
    allowedOrigins: readonly string[];
    allowedHosts: readonly string[];
    registry: Phase4UploadRegistry;
    maxBytes?: number;
  },
) => {
  const url = new URL(request.url ?? "/", "http://bridge.internal");
  const match = url.pathname.match(
    /^\/bridge\/v1\/control\/([0-9a-f-]{36})\/apk$/i,
  );
  if (request.method !== "POST" || !match?.[1]) return false;
  const sessionChoice = chooseControlSession({
    origin: request.headers.origin,
    cookie: request.headers.cookie,
    authorization: request.headers.authorization,
  });
  if (sessionChoice.kind === "invalid-bearer") {
    reply(response, 401, {
      error: { code: "CONTROL_TICKET_INVALID", message: "会话令牌无效" },
    });
    return true;
  }
  if (sessionChoice.kind !== "bearer") {
    const origin = request.headers.origin ?? "";
    const host = String(request.headers.host ?? "").toLowerCase();
    if (
      !options.allowedOrigins.includes(origin) ||
      !options.allowedHosts.includes(host)
    ) {
      reply(response, 403, {
        error: { code: "ORIGIN_NOT_ALLOWED", message: "上传来源不受信任" },
      });
      return true;
    }
  }
  const size = Number(request.headers["content-length"] ?? 0);
  const maxBytes = options.maxBytes ?? DEFAULT_PHASE4_APK_MAX_BYTES;
  const contentType = String(request.headers["content-type"] ?? "");
  const fileName = decodeURIComponent(
    String(request.headers["x-file-name"] ?? ""),
  );
  const launch = request.headers["x-launch"] === "true";
  if (
    !Number.isSafeInteger(size) ||
    size <= 0 ||
    size > maxBytes ||
    !/\.apk$/i.test(fileName) ||
    fileName.length > 255 ||
    ![
      "application/vnd.android.package-archive",
      "application/octet-stream",
    ].includes(contentType)
  ) {
    reply(response, 413, {
      error: { code: "MESSAGE_TOO_LARGE", message: "APK 类型或大小不受支持" },
    });
    return true;
  }
  const authorization = String(request.headers.authorization ?? "");
  const ticket = presentedControlTicket({
    origin: request.headers.origin,
    authorization,
    ticketQuery: url.searchParams.get("ticket"),
  });
  let activeGrant: Phase4TicketGrant | null = null;
  try {
    const webSessionToken =
      sessionChoice.kind === "bearer"
        ? sessionChoice.token
        : browserSessionToken(request.headers.cookie);
    if (!webSessionToken)
      throw Object.assign(new Error("browser session missing"), {
        code: "CONTROL_TICKET_INVALID",
      });
    const grant = await options.platform.consume(
      ticket,
      match[1],
      webSessionToken,
    );
    options.registry.startUpload(grant);
    activeGrant = grant;
    if (!grant.capabilities.includes("apps.install"))
      throw Object.assign(new Error("install capability missing"), {
        code: "CAPABILITY_UNSUPPORTED",
      });
    const id = randomUUID();
    const target = options.registry.apkPath(id);
    const partial = `${target}.part`;
    const digest = createHash("sha256");
    let receivedBytes = 0;
    try {
      await pipeline(
        request,
        async function* (source: AsyncIterable<Buffer>) {
          for await (const chunk of source) {
            receivedBytes += chunk.length;
            if (receivedBytes > size || receivedBytes > maxBytes)
              throw Object.assign(new Error("APK body exceeds declared size"), {
                code: "MESSAGE_TOO_LARGE",
              });
            digest.update(chunk);
            yield chunk;
          }
        },
        createWriteStream(partial, { mode: 0o600, flags: "wx" }),
      );
      if (receivedBytes !== size)
        throw Object.assign(new Error("APK body size mismatch"), {
          code: "STF_COMMAND_FAILED",
        });
      const packageName = await apkPackageName(partial);
      renameSync(partial, target);
      options.registry.put(
        {
          grant,
          href: "",
          // The manifest shape installedApplications() reads.
          manifest: {
            package: packageName,
            application: { launcherActivities: [] },
          },
          fileName,
          size,
          launch,
          contentSha256: digest.digest("hex"),
          localPath: target,
        },
        id,
      );
    } catch (error) {
      rmSync(partial, { force: true });
      rmSync(target, { force: true });
      throw error;
    }
    reply(response, 201, {
      data: { uploadRef: id, size, state: "uploaded" },
    });
  } catch (error) {
    const parsed = phase4StableErrorSchema.safeParse(
      (error as { code?: unknown })?.code,
    );
    const code = parsed.success ? parsed.data : "STF_COMMAND_FAILED";
    const status = code.startsWith("CONTROL_TICKET")
      ? code === "CONTROL_TICKET_INVALID"
        ? 401
        : 409
      : code === "CAPABILITY_UNSUPPORTED" || code === "PERMISSION_REVOKED"
        ? 403
        : code === "MESSAGE_TOO_LARGE"
          ? 413
          : code === "BACKPRESSURE_LIMIT" || code === "RATE_LIMITED"
            ? 429
            : code === "TARGET_MISMATCH"
              ? 409
              : 502;
    reply(response, status, {
      error: { code, message: "APK 上传失败" },
    });
  } finally {
    if (activeGrant) options.registry.finishUpload(activeGrant);
  }
  return true;
};
