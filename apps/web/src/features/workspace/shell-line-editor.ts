/**
 * Local line editing for the workspace terminal.
 *
 * The Phase 4 bridge runs every line as an independent one-shot
 * `shell.command` transaction, so there is no PTY on the device to echo
 * keystrokes, keep history, or move a cursor. The terminal therefore does its
 * own readline in the browser and only ships completed lines to the bridge.
 * Keeping that logic here — free of xterm and the DOM — is what makes it
 * testable.
 */

export const SHELL_HISTORY_LIMIT = 200;

const ESC = "\x1b";

export interface ShellLineEditorState {
  buffer: string;
  cursor: number;
  history: string[];
  /** Index into `history` while browsing; `history.length` means "not browsing". */
  historyCursor: number;
  /** The line that was being typed before history browsing started. */
  draft: string;
  /** Rows the cursor currently sits below the first row of the rendered line. */
  cursorRow: number;
}

export interface ShellLineEditorResult {
  state: ShellLineEditorState;
  /** Escape sequences and text to write straight back to the terminal. */
  echo: string;
  /** Completed lines, in order. A multi-line paste yields more than one. */
  submits: string[];
  /** Ctrl-C: the caller aborts whatever is running. */
  interrupt: boolean;
  /** Ctrl-L: the caller clears the scrollback. */
  clear: boolean;
  /** Ctrl-D on an empty line: the caller closes the session. */
  eof: boolean;
}

export interface ShellRenderOptions {
  prompt: string;
  columns: number;
}

export const createShellLineEditorState = (
  history: string[] = [],
): ShellLineEditorState => ({
  buffer: "",
  cursor: 0,
  history: [...history],
  historyCursor: history.length,
  draft: "",
  cursorRow: 0,
});

/**
 * Redraws the whole input line and leaves the cursor where the caret belongs.
 *
 * A line longer than the viewport wraps onto several rows, so the redraw has to
 * climb back to the first row before clearing. `cursorRow` carries that count
 * over from the previous render.
 */
export const renderShellLine = (
  state: ShellLineEditorState,
  { prompt, columns }: ShellRenderOptions,
): { echo: string; cursorRow: number } => {
  const width = Math.max(1, Math.floor(columns));
  const line = `${prompt}${state.buffer}`;
  let echo = state.cursorRow > 0 ? `${ESC}[${state.cursorRow}A` : "";
  echo += `\r${ESC}[J`;
  echo += line;
  // Writing exactly `width` columns leaves the terminal in the deferred-wrap
  // state: the caret is still on the row it filled. A newline commits the wrap
  // so the arithmetic below matches what the screen actually shows.
  if (line.length > 0 && line.length % width === 0) echo += "\r\n";
  const endRow = Math.floor(line.length / width);
  const position = prompt.length + state.cursor;
  const cursorRow = Math.floor(position / width);
  const cursorColumn = position % width;
  if (endRow > cursorRow) echo += `${ESC}[${endRow - cursorRow}A`;
  echo += "\r";
  if (cursorColumn > 0) echo += `${ESC}[${cursorColumn}C`;
  return { echo, cursorRow };
};

/**
 * Moves the caret past the end of the rendered line and breaks to a new row.
 *
 * The caret can sit anywhere in the line, so both the row and the column have
 * to be corrected — otherwise a trailer such as `^C` overwrites the command
 * the operator just abandoned instead of following it.
 */
const closeShellLine = (
  state: ShellLineEditorState,
  { prompt, columns }: ShellRenderOptions,
  trailer = "",
) => {
  const width = Math.max(1, Math.floor(columns));
  const length = `${prompt}${state.buffer}`.length;
  const endRow = Math.floor(length / width);
  const endColumn = length % width;
  let echo =
    endRow > state.cursorRow ? `${ESC}[${endRow - state.cursorRow}B` : "";
  echo += "\r";
  if (endColumn > 0) echo += `${ESC}[${endColumn}C`;
  return `${echo}${trailer}\r\n`;
};

/**
 * Formats a platform-authored line so it reads as annotation rather than device
 * output. It lives here, next to the other escape-sequence work, so the
 * workspace can append notices to the scrollback while the terminal — and the
 * xterm bundle behind it — is unmounted.
 */
export const formatShellNotice = (
  text: string,
  tone: "info" | "error" = "info",
) => `${ESC}[${tone === "error" ? "91" : "90"}m${text}${ESC}[0m\r\n`;

const rememberHistory = (history: string[], line: string) => {
  const command = line.trim();
  if (!command || history.at(-1) === command) return history;
  return [...history, command].slice(-SHELL_HISTORY_LIMIT);
};

type EditorKey =
  | "submit"
  | "backspace"
  | "delete"
  | "left"
  | "right"
  | "up"
  | "down"
  | "home"
  | "end"
  | "word-left"
  | "word-right"
  | "kill-word-back"
  | "kill-to-start"
  | "kill-to-end"
  | "interrupt"
  | "eof"
  | "clear"
  | "ignore";

/**
 * Escape sequences, longest first so that `ESC [1~` is not mistaken for
 * `ESC [1` followed by a literal `~`.
 */
const ESCAPE_KEYS: ReadonlyArray<readonly [string, EditorKey]> = [
  [`${ESC}[200~`, "ignore"],
  [`${ESC}[201~`, "ignore"],
  [`${ESC}[1;5D`, "word-left"],
  [`${ESC}[1;5C`, "word-right"],
  [`${ESC}[3~`, "delete"],
  [`${ESC}[1~`, "home"],
  [`${ESC}[4~`, "end"],
  [`${ESC}[A`, "up"],
  [`${ESC}[B`, "down"],
  [`${ESC}[C`, "right"],
  [`${ESC}[D`, "left"],
  [`${ESC}[H`, "home"],
  [`${ESC}[F`, "end"],
  [`${ESC}OA`, "up"],
  [`${ESC}OB`, "down"],
  [`${ESC}OC`, "right"],
  [`${ESC}OD`, "left"],
  [`${ESC}OH`, "home"],
  [`${ESC}OF`, "end"],
  [`${ESC}\x7f`, "kill-word-back"],
  [`${ESC}b`, "word-left"],
  [`${ESC}f`, "word-right"],
];

const CONTROL_KEYS: Readonly<Record<string, EditorKey>> = {
  "\r": "submit",
  "\n": "submit",
  "\x7f": "backspace",
  "\b": "backspace",
  "\x01": "home",
  "\x02": "left",
  "\x03": "interrupt",
  "\x04": "eof",
  "\x05": "end",
  "\x06": "right",
  "\x0b": "kill-to-end",
  "\x0c": "clear",
  "\x15": "kill-to-start",
  "\x17": "kill-word-back",
  "\t": "ignore",
};

const isSpace = (character: string) => /\s/.test(character);

const wordStart = (buffer: string, cursor: number) => {
  let index = cursor;
  while (index > 0 && isSpace(buffer[index - 1] ?? "")) index -= 1;
  while (index > 0 && !isSpace(buffer[index - 1] ?? "")) index -= 1;
  return index;
};

const wordEnd = (buffer: string, cursor: number) => {
  let index = cursor;
  while (index < buffer.length && isSpace(buffer[index] ?? "")) index += 1;
  while (index < buffer.length && !isSpace(buffer[index] ?? "")) index += 1;
  return index;
};

const browseHistory = (
  state: ShellLineEditorState,
  direction: -1 | 1,
): ShellLineEditorState => {
  const target = state.historyCursor + direction;
  if (target < 0 || target > state.history.length) return state;
  // Stepping off the newest entry has to restore whatever was half-typed.
  const draft =
    state.historyCursor === state.history.length ? state.buffer : state.draft;
  const buffer =
    target === state.history.length ? draft : (state.history[target] ?? "");
  return {
    ...state,
    historyCursor: target,
    draft,
    buffer,
    cursor: buffer.length,
  };
};

/** Applies one editing key. Returns `null` for keys this function does not own. */
const applyKey = (
  state: ShellLineEditorState,
  key: EditorKey,
): ShellLineEditorState | null => {
  const { buffer, cursor } = state;
  switch (key) {
    case "backspace":
      if (cursor === 0) return state;
      return {
        ...state,
        buffer: buffer.slice(0, cursor - 1) + buffer.slice(cursor),
        cursor: cursor - 1,
      };
    case "delete":
      if (cursor >= buffer.length) return state;
      return {
        ...state,
        buffer: buffer.slice(0, cursor) + buffer.slice(cursor + 1),
      };
    case "left":
      return { ...state, cursor: Math.max(0, cursor - 1) };
    case "right":
      return { ...state, cursor: Math.min(buffer.length, cursor + 1) };
    case "home":
      return { ...state, cursor: 0 };
    case "end":
      return { ...state, cursor: buffer.length };
    case "word-left":
      return { ...state, cursor: wordStart(buffer, cursor) };
    case "word-right":
      return { ...state, cursor: wordEnd(buffer, cursor) };
    case "kill-word-back": {
      const start = wordStart(buffer, cursor);
      return {
        ...state,
        buffer: buffer.slice(0, start) + buffer.slice(cursor),
        cursor: start,
      };
    }
    case "kill-to-start":
      return { ...state, buffer: buffer.slice(cursor), cursor: 0 };
    case "kill-to-end":
      return { ...state, buffer: buffer.slice(0, cursor) };
    case "up":
      return browseHistory(state, -1);
    case "down":
      return browseHistory(state, 1);
    default:
      return null;
  }
};

/**
 * Feeds one chunk of terminal input through the editor.
 *
 * xterm hands over whole chunks — a paste arrives as a single string — so the
 * chunk is walked token by token and every effect is folded into one result.
 */
export const applyShellInput = (
  state: ShellLineEditorState,
  data: string,
  options: ShellRenderOptions,
): ShellLineEditorResult => {
  let current = state;
  let echo = "";
  const submits: string[] = [];
  let interrupt = false;
  let clear = false;
  let eof = false;
  let index = 0;
  // Only the first line of a paste is echoed here. The rest are queued by the
  // caller and echoed as each one starts, so commands and their output stay
  // interleaved in the order they actually ran.
  let echoing = true;

  const append = (text: string) => {
    if (echoing) echo += text;
  };

  const redraw = () => {
    const rendered = renderShellLine(current, options);
    current = { ...current, cursorRow: rendered.cursorRow };
    append(rendered.echo);
  };

  while (index < data.length) {
    const escape = data.startsWith(ESC, index)
      ? ESCAPE_KEYS.find(([sequence]) => data.startsWith(sequence, index))
      : undefined;
    if (escape) {
      index += escape[0].length;
      const next = applyKey(current, escape[1]);
      if (next) {
        current = next;
        redraw();
      }
      continue;
    }

    const character = data[index] ?? "";
    index += 1;
    const control = CONTROL_KEYS[character];

    if (control === "submit") {
      // A pasted `\r\n` is one break, not two.
      if (character === "\r" && data[index] === "\n") index += 1;
      append(closeShellLine(current, options));
      const history = rememberHistory(current.history, current.buffer);
      submits.push(current.buffer);
      current = {
        ...current,
        history,
        historyCursor: history.length,
        buffer: "",
        cursor: 0,
        draft: "",
        cursorRow: 0,
      };
      echoing = false;
      continue;
    }
    if (control === "interrupt") {
      interrupt = true;
      append(closeShellLine(current, options, "^C"));
      current = {
        ...current,
        buffer: "",
        cursor: 0,
        draft: "",
        cursorRow: 0,
        historyCursor: current.history.length,
      };
      continue;
    }
    if (control === "eof") {
      if (current.buffer.length === 0) eof = true;
      continue;
    }
    if (control === "clear") {
      clear = true;
      current = { ...current, cursorRow: 0 };
      append(`${ESC}[H${ESC}[2J`);
      redraw();
      continue;
    }
    if (control === "ignore") continue;
    if (control) {
      const next = applyKey(current, control);
      if (next) {
        current = next;
        redraw();
      }
      continue;
    }
    // Drop the remaining C0 controls and stray escapes rather than letting them
    // corrupt the line.
    if (character < " " || character === ESC) continue;

    current = {
      ...current,
      buffer:
        current.buffer.slice(0, current.cursor) +
        character +
        current.buffer.slice(current.cursor),
      cursor: current.cursor + 1,
      historyCursor: current.history.length,
    };
    redraw();
  }

  return { state: current, echo, submits, interrupt, clear, eof };
};
