import { z } from "zod";
import { SETTINGS_SHORTCUT_IDS } from "./settings-shortcuts.js";

export const REDROID_CONTROL_PROTOCOL = "redroid-control-v1" as const;
export const STF_WORKER_CONTRACT = "3.7.9" as const;

export const phase4CapabilitySchema = z.enum([
  "screen",
  "input",
  "keyboard-rotation",
  "clipboard.read",
  "clipboard.write",
  "apps.list",
  "apps.install",
  "apps.launch",
  "apps.stop",
  "apps.uninstall",
  "apps.clear-data",
  "shell",
  "navigation",
  "remote-debug",
  "remote-debug.revoke",
  "logcat",
  "logcat.export",
  "screenshot",
  "screenshot.download",
  "files.list",
  "files.download",
  "files.upload",
  "advanced-input",
  "port-forward",
  "port-forward.list",
  "device-reboot",
  "store-account.list",
  "store-account.remove",
  "store-account.add",
  "device-settings.ringer",
  "device-settings.wifi",
  "device-settings.bluetooth",
  "device-info",
]);

export const phase4CapabilityStateSchema = z.enum([
  "supported",
  "unsupported",
  "disabled",
  "unknown",
  "stale",
]);

/** Screen stream formats (03 §4); `video/h264` uses binary frame v2 (03 §5). */
export const phase4ScreenFormatSchema = z.enum(["image/jpeg", "video/h264"]);
export type Phase4ScreenFormat = z.infer<typeof phase4ScreenFormatSchema>;

const messageId = z.string().regex(/^msg_[A-Za-z0-9_-]{8,96}$/);
const sequence = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const base = z.object({ version: z.literal(1), id: messageId, sequence });

export const phase4ClientMessageSchema = z.discriminatedUnion("type", [
  base
    .extend({ type: z.literal("session.ping"), payload: z.object({}).strict() })
    .strict(),
  base
    .extend({
      type: z.literal("screen.configure"),
      payload: z
        .object({
          enabled: z.boolean(),
          width: z.number().int().min(64).max(4096),
          height: z.number().int().min(64).max(4096),
          format: phase4ScreenFormatSchema,
        })
        .strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal("input.touch"),
      payload: z
        .object({
          action: z.enum(["down", "move", "up", "cancel"]),
          contact: z.number().int().min(0).max(9),
          x: z.number().min(0).max(1),
          y: z.number().min(0).max(1),
          pressure: z.number().min(0).max(1).default(0.5),
        })
        .strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal("input.key"),
      payload: z
        .object({
          key: z.enum(["back", "home", "app_switch", "menu"]),
          action: z.enum(["down", "up", "press"]),
        })
        .strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal("input.text"),
      payload: z.object({ text: z.string().max(4096) }).strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal("input.keyboard"),
      payload: z
        .object({
          key: z.enum([
            "del",
            "tab",
            "enter",
            "escape",
            "dpad_left",
            "dpad_up",
            "dpad_right",
            "dpad_down",
            "forward_del",
          ]),
          action: z.enum(["down", "up", "press"]),
        })
        .strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal("device.rotate"),
      payload: z
        .object({
          rotation: z.union([
            z.literal(0),
            z.literal(90),
            z.literal(180),
            z.literal(270),
          ]),
        })
        .strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal("clipboard.get"),
      payload: z.object({}).strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal("clipboard.set"),
      payload: z.object({ text: z.string().max(65_536) }).strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal("apps.list"),
      payload: z
        .object({
          cursor: z.number().int().nonnegative().default(0),
          limit: z.number().int().min(1).max(200).default(100),
        })
        .strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal("app.launch"),
      payload: z
        .object({
          packageName: z
            .string()
            .regex(/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+$/),
          activity: z
            .string()
            .regex(/^[A-Za-z0-9_.$]+$/)
            .max(512)
            .nullable()
            .default(null),
        })
        .strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal("app.stop"),
      payload: z
        .object({
          packageName: z
            .string()
            .regex(/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+$/),
        })
        .strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal("app.uninstall"),
      payload: z
        .object({
          packageName: z
            .string()
            .regex(/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+$/),
        })
        .strict(),
    })
    .strict(),
  base
    .extend({
      // `pm clear`: the app returns to its first-launch state. Irreversible,
      // so it has its own capability (control:app:clear-data) rather than
      // riding on apps.stop or apps.uninstall.
      type: z.literal("app.clear-data"),
      payload: z
        .object({
          packageName: z
            .string()
            .regex(/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+$/),
        })
        .strict(),
    })
    .strict(),
  base
    .extend({
      // A closed enum, not a component or an intent string: the device
      // resolves each shortcut itself, so the same message works across
      // Android releases and nothing client-supplied reaches the shell.
      type: z.literal("settings.shortcut"),
      payload: z
        .object({
          shortcut: z.enum(SETTINGS_SHORTCUT_IDS),
        })
        .strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal("app.install"),
      payload: z.object({ uploadRef: z.string().uuid() }).strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal("app.install.cancel"),
      payload: z.object({ uploadRef: z.string().uuid() }).strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal("app.install.status"),
      payload: z.object({}).strict(),
    })
    .strict(),
  base
    .extend({
      // A one-shot command, as opposed to shell.open's terminal.
      //
      // It grants nothing shell.open does not: capabilityFor maps every
      // `shell.*` message onto the same `shell` capability, and a PTY can
      // already run anything. What it adds is a caller that is not a terminal -
      // a server-side client that wants one command's output and no session.
      //
      // The output is capped rather than streamed. The control channel's
      // message ceiling is 64 KiB, and binary or unbounded transfers belong on
      // the content and upload routes that exist for them.
      type: z.literal("shell.command"),
      payload: z
        .object({
          command: z.string().min(1).max(8_192),
          timeoutMs: z.number().int().min(1_000).max(120_000).optional(),
        })
        .strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal("shell.open"),
      payload: z
        .object({
          cols: z.number().int().min(20).max(400),
          rows: z.number().int().min(5).max(200),
        })
        .strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal("shell.input"),
      payload: z
        .object({
          shellSessionId: z.string().uuid(),
          data: z.string().max(16_384),
        })
        .strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal("shell.resize"),
      payload: z
        .object({
          shellSessionId: z.string().uuid(),
          cols: z.number().int().min(20).max(400),
          rows: z.number().int().min(5).max(200),
        })
        .strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal("shell.close"),
      payload: z.object({ shellSessionId: z.string().uuid() }).strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal("url.open"),
      payload: z
        .object({
          url: z
            .string()
            .url()
            .max(2048)
            .refine((value) => /^https?:\/\//i.test(value), {
              message: "only http/https URLs are supported",
            }),
          browser: z.string().max(512).nullable().default(null),
        })
        .strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal("remote-debug.open"),
      payload: z.object({}).strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal("remote-debug.close"),
      payload: z.object({}).strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal("logcat.start"),
      payload: z
        .object({
          level: z
            .enum(["verbose", "debug", "info", "warn", "error", "fatal"])
            .default("verbose"),
          filters: z
            .object({
              pid: z.number().int().positive().nullable().default(null),
              tid: z.number().int().positive().nullable().default(null),
              tag: z.string().max(128).default(""),
              text: z.string().max(256).default(""),
              since: z
                .string()
                .datetime({ offset: true })
                .nullable()
                .default(null),
            })
            .strict(),
        })
        .strict(),
    })
    .strict(),
  base
    .extend({ type: z.literal("logcat.stop"), payload: z.object({}).strict() })
    .strict(),
  base
    .extend({
      type: z.literal("logcat.clear-view"),
      payload: z.object({}).strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal("logcat.export"),
      payload: z
        .object({ format: z.enum(["text", "jsonl"]).default("text") })
        .strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal("screenshot.capture"),
      payload: z.object({}).strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal("screenshot.list"),
      payload: z.object({}).strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal("screenshot.clear"),
      payload: z.object({}).strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal("file.list"),
      payload: z.object({ path: z.string().min(1).max(4096) }).strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal("file.download"),
      payload: z.object({ path: z.string().min(1).max(4096) }).strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal("advanced-input.key"),
      payload: z
        .object({
          key: z.enum([
            "power",
            "camera",
            "search",
            "switch_charset",
            "volume_up",
            "volume_down",
            "mute",
            "media_rewind",
            "media_previous",
            "media_play_pause",
            "media_stop",
            "media_next",
            "media_fast_forward",
          ]),
        })
        .strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal("port-forward.list"),
      payload: z.object({}).strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal("port-forward.create"),
      payload: z
        .object({
          host: z.enum(["127.0.0.1", "localhost"]),
          targetPort: z.number().int().min(1).max(65535),
          devicePort: z.number().int().min(1024).max(65535),
        })
        .strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal("port-forward.remove"),
      payload: z.object({ id: z.string().min(1).max(256) }).strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal("device.reboot"),
      payload: z.object({ confirm: z.literal("ANDROID_REBOOT") }).strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal("device.power-off"),
      payload: z.object({ confirm: z.literal("ANDROID_POWER_OFF") }).strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal("device-settings.get"),
      payload: z
        .object({ setting: z.enum(["ringer", "wifi", "bluetooth"]) })
        .strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal("device-settings.set"),
      payload: z
        .object({
          setting: z.enum(["ringer", "wifi", "bluetooth"]),
          value: z.union([
            z.boolean(),
            z.enum(["NORMAL", "SILENT", "VIBRATE"]),
          ]),
        })
        .strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal("device-info.get"),
      payload: z.object({ reprobe: z.boolean().default(false) }).strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal("store-account.list"),
      payload: z.object({}).strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal("store-account.remove"),
      payload: z
        .object({
          type: z.string().min(1).max(128),
          account: z.string().min(1).max(256),
        })
        .strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal("store-account.add"),
      payload: z.object({}).strict(),
    })
    .strict(),
]);

export const phase4StableErrorSchema = z.enum([
  // A native screen whose encoder failed and fell back to snapshots (03 §9.2).
  "SCREEN_ENCODER_UNAVAILABLE",
  "CONTROL_TICKET_INVALID",
  "CONTROL_TICKET_EXPIRED",
  "CONTROL_TICKET_REPLAYED",
  "CONTROL_SESSION_NOT_ACTIVE",
  "OWNER_MISMATCH",
  "PERMISSION_REVOKED",
  "CAPABILITY_UNSUPPORTED",
  "FEATURE_DISABLED",
  "TARGET_MISMATCH",
  "SEQUENCE_REPLAYED",
  "RATE_LIMITED",
  "MESSAGE_TOO_LARGE",
  "BACKPRESSURE_LIMIT",
  "STF_WORKER_UNAVAILABLE",
  "STF_COMMAND_FAILED",
  // The PTY shell reaches the device through the local adb server rather
  // than an STF worker, so its failures stay distinguishable from STF ones.
  "ADB_UNAVAILABLE",
  "ADB_TARGET_REJECTED",
  "ADB_PROTOCOL_ERROR",
  "TRANSFER_CANCELED",
  "SHELL_LIMIT_REACHED",
  "SHELL_TIMEOUT",
  "PROTOCOL_MESSAGE_UNSUPPORTED",
  "PATH_INVALID",
  "PATH_TRAVERSAL_REJECTED",
  "SYMLINK_REJECTED",
  "HEADER_INJECTION_REJECTED",
  "CONTENT_TOO_LARGE",
  "CONTENT_RETENTION_EXPIRED",
  "ENDPOINT_NOT_ALLOWED",
  "VAULT_UNAVAILABLE",
  "CAPABILITY_STALE",
  "STALE_DEVICE_NOT_ELIGIBLE",
  "INTERNAL_ERROR",
]);

const serverEnvelope = z.object({ version: z.literal(1) });
export const phase4ServerMessageSchema = z.union([
  serverEnvelope
    .extend({
      type: z.literal("command.ack"),
      replyTo: messageId,
      sequence,
      payload: z.record(z.string(), z.unknown()),
    })
    .strict(),
  serverEnvelope
    .extend({
      type: z.literal("command.error"),
      replyTo: messageId.optional(),
      sequence: sequence.optional(),
      error: z
        .object({
          code: phase4StableErrorSchema,
          message: z.string().min(1).max(256),
        })
        .strict(),
    })
    .strict(),
  serverEnvelope
    .extend({
      type: z.literal("session.ready"),
      payload: z
        .object({
          sessionId: z.string().uuid(),
          instanceId: z.string().min(1),
          serial: z.string().min(1),
          capabilities: z.array(phase4CapabilitySchema),
          screen: z
            .object({
              width: z.number().int().positive(),
              height: z.number().int().positive(),
              rotation: z.union([
                z.literal(0),
                z.literal(90),
                z.literal(180),
                z.literal(270),
              ]),
            })
            .strict(),
          // Absent means the bridge only streams image/jpeg (03 §4).
          screenFormats: z.array(phase4ScreenFormatSchema).min(1).optional(),
        })
        .strict(),
    })
    .strict(),
  serverEnvelope
    .extend({
      type: z.literal("screen.control"),
      payload: z
        .object({
          state: z.enum(["started", "updated"]),
          width: z.number().int().positive().optional(),
          height: z.number().int().positive().optional(),
          mode: z.enum(["video", "degraded"]).optional(),
        })
        .strict(),
    })
    .strict(),
  serverEnvelope
    .extend({
      type: z.literal("screen.disconnected"),
      payload: z.object({ retryable: z.boolean() }).strict(),
    })
    .strict(),
  serverEnvelope
    .extend({
      type: z.literal("screen.error"),
      payload: z
        .object({
          code: phase4StableErrorSchema,
          retryable: z.boolean().optional(),
        })
        .strict(),
    })
    .strict(),
  serverEnvelope
    .extend({
      type: z.literal("app.install.progress"),
      payload: z
        .object({
          uploadRef: z.string().uuid(),
          progress: z.number().min(0).max(100).nullable(),
        })
        .strict(),
    })
    .strict(),
  serverEnvelope
    .extend({
      type: z.literal("shell.output"),
      payload: z
        .object({
          shellSessionId: z.string().uuid(),
          data: z.string().max(16_384),
        })
        .strict(),
    })
    .strict(),
  serverEnvelope
    .extend({
      type: z.literal("shell.exit"),
      payload: z
        .object({
          shellSessionId: z.string().uuid(),
          exitCode: z.number().int(),
        })
        .strict(),
    })
    .strict(),
  serverEnvelope
    .extend({
      type: z.literal("shell.error"),
      payload: z
        .object({
          shellSessionId: z.string().uuid(),
          code: phase4StableErrorSchema,
        })
        .strict(),
    })
    .strict(),
  serverEnvelope
    .extend({
      type: z.literal("logcat.entry"),
      payload: z
        .object({
          sequence: z.number().int().nonnegative(),
          timestamp: z.string().datetime({ offset: true }),
          pid: z.number().int().nonnegative(),
          tid: z.number().int().nonnegative(),
          level: z.string().max(16),
          tag: z.string().max(128),
          text: z.string().max(8192),
        })
        .strict(),
    })
    .strict(),
  serverEnvelope
    .extend({
      type: z.literal("logcat.state"),
      payload: z
        .object({
          running: z.boolean(),
          retainedEntries: z.number().int().nonnegative(),
          retainedBytes: z.number().int().nonnegative(),
          exportRef: z.string().uuid().nullable(),
        })
        .strict(),
    })
    .strict(),
  serverEnvelope
    .extend({
      type: z.literal("screenshot.list"),
      payload: z
        .object({
          items: z
            .array(
              z
                .object({
                  id: z.string().uuid(),
                  capturedAt: z.string().datetime({ offset: true }),
                  size: z.number().int().nonnegative(),
                  downloadRef: z.string().uuid(),
                })
                .strict(),
            )
            .max(100),
        })
        .strict(),
    })
    .strict(),
  serverEnvelope
    .extend({
      type: z.literal("file.list"),
      payload: z
        .object({
          path: z.string().min(1).max(4096),
          parent: z.string().min(1).max(4096).nullable(),
          entries: z
            .array(
              z
                .object({
                  name: z.string().min(1).max(1024),
                  path: z.string().min(1).max(4096),
                  type: z.enum(["file", "directory", "other"]),
                  size: z.number().int().nonnegative().nullable(),
                  modifiedAt: z.string().nullable(),
                  permission: z.string().max(32).nullable(),
                })
                .strict(),
            )
            .max(10000),
        })
        .strict(),
    })
    .strict(),
  serverEnvelope
    .extend({
      type: z.literal("transfer.ready"),
      payload: z
        .object({
          kind: z.enum(["logcat", "screenshot", "file"]),
          ref: z.string().uuid(),
          size: z.number().int().nonnegative().nullable(),
          expiresAt: z.string().datetime({ offset: true }),
        })
        .strict(),
    })
    .strict(),
  serverEnvelope
    .extend({
      type: z.literal("port-forward.list"),
      payload: z
        .object({
          items: z
            .array(
              z
                .object({
                  id: z.string().min(1).max(256),
                  host: z.string().max(255),
                  port: z.number().int().min(1).max(65535),
                })
                .strict(),
            )
            .max(100),
        })
        .strict(),
    })
    .strict(),
  serverEnvelope
    .extend({
      type: z.literal("device-info"),
      payload: z
        .object({
          state: z.enum(["supported", "unsupported", "unknown", "stale"]),
          observedAt: z.string().datetime({ offset: true }).nullable(),
          fields: z.record(
            z.string(),
            z
              .object({
                state: z.enum([
                  "supported",
                  "unsupported",
                  "unknown",
                  "stale",
                  "not-applicable",
                ]),
                value: z
                  .union([z.string(), z.number(), z.boolean()])
                  .nullable(),
              })
              .strict(),
          ),
        })
        .strict(),
    })
    .strict(),
  serverEnvelope
    .extend({
      type: z.literal("adb-key.confirmation-required"),
      payload: z
        .object({
          fingerprint: z.string().regex(/^(?:[a-f0-9]{2}:){15}[a-f0-9]{2}$/i),
          title: z.string().trim().min(1).max(128),
          // Prefilled into the confirmation dialog by the native relay.
          publicKey: z.string().min(1).max(1024).optional(),
          remoteAddress: z.string().min(1).max(64).optional(),
        })
        .strict(),
    })
    .strict(),
]);

/**
 * What the platform hands the bridge for a consumed control ticket. SR-T38
 * dropped `stfVersion`, `identityEmail` and `identityName`: they named the STF
 * worker and the STF shadow identity (03 §10). Strict on both sides, so the
 * platform and the bridge ship in the same release.
 */
export const phase4TicketGrantSchema = z
  .object({
    protocol: z.literal(REDROID_CONTROL_PROTOCOL),
    controlSessionId: z.string().uuid(),
    webSessionId: z.string().uuid(),
    userId: z.string().uuid(),
    authzVersion: z.number().int().positive(),
    instanceId: z.string().min(1),
    serial: z.string().min(1),
    capabilities: z.array(phase4CapabilitySchema).min(1),
    expiresAt: z.string().datetime({ offset: true }),
    correlationId: z.string().min(1).max(128),
  })
  .strict();

export const stfWorkerEndpointSchema = z
  .object({
    contractVersion: z.literal(STF_WORKER_CONTRACT),
    serial: z.string().min(1),
    channel: z.string().min(1).max(512),
    screenUrl: z.string().url(),
    display: z
      .object({
        width: z.number().int().positive(),
        height: z.number().int().positive(),
        rotation: z.union([
          z.literal(0),
          z.literal(90),
          z.literal(180),
          z.literal(270),
        ]),
      })
      .strict(),
    applications: z
      .array(
        z
          .object({
            packageName: z.string().min(1),
            name: z.string().min(1),
            system: z.boolean(),
            activities: z.array(z.string()),
          })
          .strict(),
      )
      .max(10_000),
    info: z.record(
      z.string(),
      z.union([z.string(), z.number(), z.boolean()]).nullable(),
    ),
  })
  .strict();

export type Phase4Capability = z.infer<typeof phase4CapabilitySchema>;
export type Phase4ClientMessage = z.infer<typeof phase4ClientMessageSchema>;
export type Phase4TicketGrant = z.infer<typeof phase4TicketGrantSchema>;
export type Phase4StableError = z.infer<typeof phase4StableErrorSchema>;
export type Phase4ServerMessage = z.infer<typeof phase4ServerMessageSchema>;
export type StfWorkerEndpoint = z.infer<typeof stfWorkerEndpointSchema>;
