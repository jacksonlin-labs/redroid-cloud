/**
 * Remote-ADB relay constants (03 §7). The relay is the device side of the
 * ADB transport a user's own `adb connect` talks to; see 01 §5.11.
 */

export const A_SYNC = 0x434e5953,
  A_CNXN = 0x4e584e43,
  A_AUTH = 0x48545541,
  A_OPEN = 0x4e45504f,
  A_OKAY = 0x59414b4f,
  A_CLSE = 0x45534c43,
  A_WRTE = 0x45545257;
export const AUTH_TOKEN = 1,
  AUTH_SIGNATURE = 2,
  AUTH_RSAPUBLICKEY = 3;
export const VERSION_MIN = 0x01000000,
  VERSION_SKIP_CHECKSUM = 0x01000001;
export const MAX_DATA = 256 * 1024;
export const TOKEN_BYTES = 20;
export const AUTH_DEADLINE_MS = 130_000;
export const KEY_CONFIRM_WAIT_MS = 120_000;
export const KEY_CONFIRM_POLL_MS = 2_000;
export const MAX_STREAMS_PER_CONNECTION = 256;

/** A service name starting with one of these is refused (CLSE(0, remoteId)). */
export const DENIED_SERVICE_PREFIXES = [
  "reverse:",
  "root:",
  "unroot:",
  "remount:",
  "disable-verity:",
  "enable-verity:",
  "tcpip:",
  "usb:",
  "sideload:",
  "sideload-host:",
  "reconnect",
] as const;

/** Service categories for the audit, by prefix; anything else is other. */
export const SERVICE_CATEGORIES = [
  ["shell", ["shell:", "shell,"]],
  ["exec", ["exec:"]],
  ["sync", ["sync:"]],
  ["jdwp", ["jdwp:", "track-jdwp"]],
  ["tcp", ["tcp:"]],
  ["localabstract", ["localabstract:", "localreserved:", "localfilesystem:"]],
  ["abb", ["abb:", "abb_exec:", "cmd:"]],
  ["framebuffer", ["framebuffer:"]],
] as const;

/**
 * SR-T29: the banner's features are the device's features intersected with
 * this list; transport features such as delayed_ack never appear.
 */
export const FEATURE_ALLOWLIST = [
  "shell_v2",
  "cmd",
  "stat_v2",
  "ls_v2",
  "fixed_push_mkdir",
  "apex",
  "abb",
  "fixed_push_symlink_timestamp",
  "abb_exec",
  "track_app",
  "sendrecv_v2",
  "sendrecv_v2_brotli",
  "sendrecv_v2_lz4",
  "sendrecv_v2_zstd",
  "sendrecv_v2_dry_run_send",
] as const;
