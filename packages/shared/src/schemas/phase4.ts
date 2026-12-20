import { z } from "zod";

export const workspaceCapabilitySchema = z.enum([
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

export const issueControlTicketRequestSchema = z
  .object({
    capabilities: z.array(workspaceCapabilitySchema).min(1).max(32),
  })
  .strict();

/**
 * Partial on purpose. A `z.record` keyed by an enum is exhaustive in Zod 4, so
 * a strict map would make every browser reject the whole workspace the moment
 * the enum grows a capability the running API does not know how to report yet.
 * The API always sends the full map; a key that is absent is read as "not
 * available", which is what an older API means by omitting it.
 */
export const workspaceCapabilityMapSchema = z.partialRecord(
  workspaceCapabilitySchema,
  z.enum(["supported", "unsupported", "unknown", "stale", "disabled"]),
);

export const workspaceSessionSchema = z
  .object({
    id: z.string().uuid(),
    instanceId: z.string().min(1),
    displayName: z.string().min(1),
    serial: z.string().min(1),
    status: z.enum([
      "active",
      "reconnecting",
      "releasing",
      "released",
      "orphaned",
    ]),
    owner: z.boolean(),
    capabilities: workspaceCapabilityMapSchema,
    websocketPath: z.string().startsWith("/ws/v1/control/"),
    lastHeartbeatAt: z.string().datetime({ offset: true }).nullable(),
  })
  .strict();

export const controlTicketSchemaV1 = z
  .object({
    value: z.string().min(32),
    expiresAt: z.string().datetime({ offset: true }),
    protocol: z.literal("redroid-control-v1"),
    websocketPath: z.string().startsWith("/ws/v1/control/"),
    capabilities: z.array(workspaceCapabilitySchema).min(1),
  })
  .strict();

export const apkInstallRequestMetadataSchema = z
  .object({
    fileName: z.string().min(1).max(255),
    size: z
      .number()
      .int()
      .positive()
      .max(512 * 1024 * 1024),
    contentType: z.enum([
      "application/vnd.android.package-archive",
      "application/octet-stream",
    ]),
    launch: z.boolean().default(false),
  })
  .strict();

export type WorkspaceCapability = z.infer<typeof workspaceCapabilitySchema>;
export type WorkspaceSession = z.infer<typeof workspaceSessionSchema>;
export type ControlTicketV1 = z.infer<typeof controlTicketSchemaV1>;
