/**
 * `adb shell input text` is the most reliable way to corrupt what an agent
 * meant to type, and it fails quietly.
 *
 * Two separate escapes are needed and they are easy to confuse:
 *
 *  1. The whole command travels through the device's shell, so anything the
 *     shell would interpret has to be quoted. Single quotes do that for
 *     everything except a single quote itself.
 *  2. `input text` then does its own decoding, in which a literal space is a
 *     terminator and `%s` means a space. A quoted space survives the shell and
 *     is then eaten by input, so it has to be replaced regardless of quoting.
 *
 * Getting either wrong produces text that is close to right, which is worse
 * than an error: nothing reports a failure and the agent proceeds from a
 * screen it misread.
 */

/** Wraps a value so the device's shell passes it through untouched. */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/**
 * Encodes text for `input text`: spaces become %s, and a literal percent is
 * escaped first so it cannot be mistaken for one of input's own sequences.
 */
export function encodeInputText(value: string): string {
  return value.replaceAll("%", "%%").replaceAll(" ", "%s");
}

/** The full command, both escapes applied in the right order. */
export function inputTextCommand(value: string): string {
  return `input text ${shellQuote(encodeInputText(value))}`;
}

/**
 * Key names accepted without a KEYCODE_ prefix, so an agent can say "back"
 * rather than remembering Android's constant names. Anything else is passed
 * through after a format check, which keeps the full keycode space available
 * without letting arbitrary text into the command.
 */
const KEY_ALIASES: Record<string, string> = {
  back: "KEYCODE_BACK",
  home: "KEYCODE_HOME",
  menu: "KEYCODE_MENU",
  enter: "KEYCODE_ENTER",
  delete: "KEYCODE_DEL",
  backspace: "KEYCODE_DEL",
  tab: "KEYCODE_TAB",
  space: "KEYCODE_SPACE",
  escape: "KEYCODE_ESCAPE",
  power: "KEYCODE_POWER",
  recents: "KEYCODE_APP_SWITCH",
  volume_up: "KEYCODE_VOLUME_UP",
  volume_down: "KEYCODE_VOLUME_DOWN",
  search: "KEYCODE_SEARCH",
  up: "KEYCODE_DPAD_UP",
  down: "KEYCODE_DPAD_DOWN",
  left: "KEYCODE_DPAD_LEFT",
  right: "KEYCODE_DPAD_RIGHT",
};

export const KEY_ALIAS_NAMES = Object.keys(KEY_ALIASES);

export function resolveKeycode(name: string): string {
  const normalized = name.trim().toLowerCase();
  const alias = KEY_ALIASES[normalized];
  if (alias) return alias;
  const raw = name.trim().toUpperCase();
  if (/^KEYCODE_[A-Z0-9_]+$/.test(raw)) return raw;
  if (/^[0-9]{1,4}$/.test(raw)) return raw;
  throw new Error(
    `无法识别的按键 ${name}。可用别名：${KEY_ALIAS_NAMES.join("、")}，` +
      "或直接给出 KEYCODE_* 名称或数字。",
  );
}

/**
 * Android package names, checked before they reach a command line. The pattern
 * is deliberately strict: a package name is the one argument an agent derives
 * from screen content, which is the least trustworthy source it has.
 */
export function assertPackageName(value: string): string {
  const name = value.trim();
  if (!/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+$/.test(name))
    throw new Error(`不是合法的包名：${value}`);
  return name;
}

/**
 * Permission names reach `pm grant` / `pm revoke` the same way package names
 * do. The alphabet is the Java dotted form (`android.permission.CAMERA`);
 * anything else is refused rather than quoted.
 */
export function assertPermissionName(value: string): string {
  const name = value.trim();
  if (!/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+$/.test(name))
    throw new Error(`不是合法的权限名：${value}`);
  return name;
}

/** Device-absolute paths only, and no traversal. */
export function assertDevicePath(value: string): string {
  const path = value.trim();
  if (!path.startsWith("/")) throw new Error(`设备路径必须以 / 开头：${value}`);
  if (path.split("/").includes(".."))
    throw new Error(`设备路径不能包含 ..：${value}`);
  return path;
}

/** A screen coordinate. Rejects anything that is not a plain whole number. */
export function assertCoordinate(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0)
    throw new Error(`${label} 必须是非负整数，收到 ${String(value)}`);
  if (value > 20000) throw new Error(`${label} 超出合理范围：${value}`);
  return value;
}
