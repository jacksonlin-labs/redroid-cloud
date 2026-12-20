import { useEffect, useImperativeHandle, useRef, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { Terminal } from "@xterm/xterm";

import {
  applyShellInput,
  createShellLineEditorState,
  formatShellNotice,
  renderShellLine,
  type ShellLineEditorState,
} from "./shell-line-editor.js";

import "@xterm/xterm/css/xterm.css";

export const SHELL_PROMPT = "$ ";
const SHELL_SCROLLBACK_LINES = 5_000;
/** Enough to survive a tab switch without letting a `dumpsys` dump grow forever. */
const SHELL_REPLAY_LIMIT = 256 * 1024;
/** Mirrors the `shell.resize` bounds the Phase 4 contract accepts. */
const MIN_COLUMNS = 20;
const MAX_COLUMNS = 400;
const MIN_ROWS = 5;
const MAX_ROWS = 200;
/** One frame of keystrokes per message keeps a PTY well under the command rate. */
const INPUT_COALESCE_MS = 16;
/** `shell.input.data` is capped at 16 KiB by the Phase 4 contract. */
const INPUT_CHUNK = 16_384;
/**
 * Must stay clear of the bridge's 250ms sensitive-command window: every
 * `shell.*` message competes for one budget, so a resize landing right behind
 * a `shell.open` would be rejected as RATE_LIMITED.
 */
const RESIZE_DEBOUNCE_MS = 300;

const clamp = (value: number, minimum: number, maximum: number) =>
  Math.min(maximum, Math.max(minimum, Math.round(value) || minimum));

/**
 * A terminal is dark in either app theme, so this palette is deliberately not
 * derived from the oklch design tokens — xterm cannot parse them anyway.
 */
const SHELL_THEME = {
  background: "#020617",
  foreground: "#e2e8f0",
  cursor: "#38bdf8",
  cursorAccent: "#020617",
  selectionBackground: "#1d4ed880",
  black: "#0f172a",
  red: "#f87171",
  green: "#4ade80",
  yellow: "#fbbf24",
  blue: "#60a5fa",
  magenta: "#c084fc",
  cyan: "#22d3ee",
  white: "#e2e8f0",
  brightBlack: "#475569",
  brightRed: "#fca5a5",
  brightGreen: "#86efac",
  brightYellow: "#fcd34d",
  brightBlue: "#93c5fd",
  brightMagenta: "#d8b4fe",
  brightCyan: "#67e8f9",
  brightWhite: "#f8fafc",
} as const;

export type ShellMode = "oneshot" | "pty";

export interface ShellTerminalHandle {
  /**
   * Switches between local line editing and raw pass-through. The bridge only
   * reports which one it opened when `shell.open` is acknowledged, so the mode
   * arrives after the terminal is already on screen.
   */
  setMode: (mode: ShellMode) => void;
  /** Raw device output. */
  write: (data: string) => void;
  /** A platform-authored line, kept visually distinct from device output. */
  notice: (text: string, tone?: "info" | "error") => void;
  /** Shows the prompt and accepts input again, or starts the next queued line. */
  prompt: () => void;
  /** Refuses input until the next `prompt()` and drops anything queued. */
  lock: () => void;
  clear: () => void;
  focus: () => void;
  /** Current viewport in cells, already clamped to the contract bounds. */
  size: () => { cols: number; rows: number };
  search: (query: string, direction: "next" | "previous") => void;
}

export interface ShellTerminalProps {
  ref?: RefObject<ShellTerminalHandle | null>;
  /** Survives the unmount Radix performs when another tool tab is selected. */
  scrollbackRef: RefObject<string>;
  historyRef: RefObject<string[]>;
  /** One completed line, in `oneshot` mode only. */
  onCommand: (command: string) => void;
  /** Raw bytes, in `pty` mode only. */
  onInput: (data: string) => void;
  /** `busy` tells the caller whether there is a running command to abort. */
  onInterrupt: (busy: boolean) => void;
  onEof: () => void;
  onResize: (size: { cols: number; rows: number }) => void;
  /**
   * Fired once the terminal is live. Radix unmounts this tab whenever another
   * tool tab is selected, so the workspace re-arms the prompt here rather than
   * assuming the terminal outlived the command it was running.
   */
  onReady: () => void;
}

const ShellTerminal = ({
  ref,
  scrollbackRef,
  historyRef,
  onCommand,
  onInput,
  onInterrupt,
  onEof,
  onResize,
  onReady,
}: ShellTerminalProps) => {
  const { t } = useTranslation();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const handleRef = useRef<ShellTerminalHandle | null>(null);
  // The callbacks change identity on every parent render; the terminal is set
  // up once, so it reads them through a ref instead of being torn down.
  const callbacks = useRef({
    onCommand,
    onInput,
    onInterrupt,
    onEof,
    onResize,
    onReady,
  });
  useEffect(() => {
    callbacks.current = {
      onCommand,
      onInput,
      onInterrupt,
      onEof,
      onResize,
      onReady,
    };
  }, [onCommand, onInput, onInterrupt, onEof, onResize, onReady]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const terminal = new Terminal({
      convertEol: true,
      cursorBlink: true,
      fontSize: 12,
      lineHeight: 1.2,
      fontFamily:
        'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace',
      scrollback: SHELL_SCROLLBACK_LINES,
      theme: SHELL_THEME,
    });
    const fitAddon = new FitAddon();
    const searchAddon = new SearchAddon();
    terminal.loadAddon(fitAddon);
    terminal.loadAddon(searchAddon);
    terminal.open(container);

    let editor: ShellLineEditorState = createShellLineEditorState(
      historyRef.current,
    );
    let ready = false;
    let queue: string[] = [];
    let mode: ShellMode = "oneshot";
    let pending = "";
    let inputTimer: ReturnType<typeof setTimeout> | null = null;
    let resizeTimer: ReturnType<typeof setTimeout> | null = null;

    const flushInput = () => {
      inputTimer = null;
      const data = pending;
      pending = "";
      if (!data) return;
      for (let offset = 0; offset < data.length; offset += INPUT_CHUNK)
        callbacks.current.onInput(data.slice(offset, offset + INPUT_CHUNK));
    };

    /**
     * Coalesces a frame of keystrokes into one message. A paste already arrives
     * as a single chunk and is flushed immediately rather than delayed.
     */
    const queueInput = (data: string) => {
      pending += data;
      if (pending.length >= INPUT_CHUNK) {
        if (inputTimer) clearTimeout(inputTimer);
        flushInput();
        return;
      }
      if (!inputTimer) inputTimer = setTimeout(flushInput, INPUT_COALESCE_MS);
    };

    const options = () => ({ prompt: SHELL_PROMPT, columns: terminal.cols });

    const emit = (data: string) => {
      terminal.write(data);
      scrollbackRef.current = `${scrollbackRef.current}${data}`.slice(
        -SHELL_REPLAY_LIMIT,
      );
    };

    const renderPrompt = () => {
      editor = { ...editor, cursorRow: 0 };
      const rendered = renderShellLine(editor, options());
      editor = { ...editor, cursorRow: rendered.cursorRow };
      emit(rendered.echo);
    };

    const run = (command: string) => {
      ready = false;
      callbacks.current.onCommand(command);
    };

    // Ctrl-C with a selection should copy rather than reach the line editor.
    terminal.attachCustomKeyEventHandler((event) => {
      if (
        event.type === "keydown" &&
        (event.ctrlKey || event.metaKey) &&
        !event.shiftKey &&
        event.key.toLowerCase() === "c" &&
        terminal.hasSelection()
      )
        return false;
      return true;
    });

    const dataListener = terminal.onData((data) => {
      if (mode === "pty") {
        // The device shell owns echo, line editing, history and signals, so
        // nothing is interpreted here.
        if (ready) queueInput(data);
        return;
      }
      if (!ready) {
        // Only Ctrl-C reaches a running command; everything else would race the
        // bridge's one-command-at-a-time mutex.
        if (data.includes("\x03")) {
          emit("^C\r\n");
          queue = [];
          callbacks.current.onInterrupt(true);
        }
        return;
      }

      const result = applyShellInput(editor, data, options());
      editor = result.state;
      historyRef.current = result.state.history;
      if (result.clear) terminal.clear();
      emit(result.echo);

      if (result.interrupt) {
        queue = [];
        callbacks.current.onInterrupt(false);
        renderPrompt();
        return;
      }
      if (result.eof) {
        callbacks.current.onEof();
        return;
      }
      const [first, ...rest] = result.submits;
      if (first === undefined) return;
      queue = [...queue, ...rest];
      run(first);
    });

    const resizeListener = terminal.onResize(({ cols, rows }) => {
      // xterm reflows the wrapped input line itself; only the row the caret
      // landed on has to be recomputed so the next redraw climbs the right
      // number of rows.
      const position = SHELL_PROMPT.length + editor.cursor;
      editor = {
        ...editor,
        cursorRow: Math.floor(position / Math.max(1, cols)),
      };
      // Dragging the workspace splitter fires a burst of resizes.
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        resizeTimer = null;
        callbacks.current.onResize({
          cols: clamp(cols, MIN_COLUMNS, MAX_COLUMNS),
          rows: clamp(rows, MIN_ROWS, MAX_ROWS),
        });
      }, RESIZE_DEBOUNCE_MS);
    });

    const handle: ShellTerminalHandle = {
      setMode: (next) => {
        mode = next;
        if (next === "pty") queue = [];
      },
      write: (data) => emit(data),
      notice: (text, tone) => emit(formatShellNotice(text, tone)),
      prompt: () => {
        // A PTY prints its own prompt; drawing one here would duplicate it.
        if (mode === "pty") {
          ready = true;
          return;
        }
        const next = queue.shift();
        if (next === undefined) {
          ready = true;
          renderPrompt();
          return;
        }
        // A queued line was never echoed as it was typed, so show it now.
        emit(`${SHELL_PROMPT}${next}\r\n`);
        run(next);
      },
      lock: () => {
        ready = false;
        queue = [];
        pending = "";
        if (inputTimer) clearTimeout(inputTimer);
        inputTimer = null;
      },
      clear: () => {
        terminal.clear();
        scrollbackRef.current = "";
      },
      focus: () => terminal.focus(),
      size: () => ({
        cols: clamp(terminal.cols, MIN_COLUMNS, MAX_COLUMNS),
        rows: clamp(terminal.rows, MIN_ROWS, MAX_ROWS),
      }),
      search: (query, direction) => {
        if (!query) return;
        if (direction === "next") searchAddon.findNext(query);
        else searchAddon.findPrevious(query);
      },
    };
    handleRef.current = handle;

    // The tools panel can be collapsed and Radix unmounts inactive tabs, so the
    // container is regularly measured at zero. Fitting then would shrink the
    // terminal to a degenerate 2x1 and push a meaningless `shell.resize`; the
    // observer fires again with real numbers once the panel is visible.
    const fit = () => {
      if (container.clientWidth < 32 || container.clientHeight < 16) return;
      try {
        fitAddon.fit();
      } catch {
        // Nothing to fit while the container is still detached from layout.
      }
    };
    const observer = new ResizeObserver(fit);
    observer.observe(container);
    fit();

    if (scrollbackRef.current) terminal.write(scrollbackRef.current);
    terminal.focus();
    callbacks.current.onReady();

    return () => {
      if (inputTimer) clearTimeout(inputTimer);
      if (resizeTimer) clearTimeout(resizeTimer);
      observer.disconnect();
      dataListener.dispose();
      resizeListener.dispose();
      handleRef.current = null;
      terminal.dispose();
    };
  }, [historyRef, scrollbackRef]);

  useImperativeHandle(
    ref,
    () => ({
      setMode: (mode) => handleRef.current?.setMode(mode),
      write: (data) => handleRef.current?.write(data),
      notice: (text, tone) => handleRef.current?.notice(text, tone),
      prompt: () => handleRef.current?.prompt(),
      lock: () => handleRef.current?.lock(),
      clear: () => handleRef.current?.clear(),
      focus: () => handleRef.current?.focus(),
      size: () =>
        handleRef.current?.size() ?? { cols: MIN_COLUMNS, rows: MIN_ROWS },
      search: (query, direction) => handleRef.current?.search(query, direction),
    }),
    [],
  );

  return (
    <div
      ref={containerRef}
      className="min-h-0 flex-1 overflow-hidden bg-slate-950 px-2 py-1"
      // xterm renders its own scrollable viewport and owns focus handling.
      role="application"
      aria-label={t("workspace.shell.aria")}
    />
  );
};

export default ShellTerminal;
