import { describe, expect, it } from "vitest";

import {
  applyShellInput,
  createShellLineEditorState,
  formatShellNotice,
  renderShellLine,
  SHELL_HISTORY_LIMIT,
  type ShellLineEditorState,
} from "./shell-line-editor.js";

const OPTIONS = { prompt: "$ ", columns: 80 };

const type = (
  data: string,
  state: ShellLineEditorState = createShellLineEditorState(),
  options = OPTIONS,
) => applyShellInput(state, data, options);

const after = (data: string, state?: ShellLineEditorState) =>
  type(data, state).state;

describe("shell line editor", () => {
  it("buffers printable input without submitting it", () => {
    const result = type("getprop ro.build.version.sdk");

    expect(result.state.buffer).toBe("getprop ro.build.version.sdk");
    expect(result.state.cursor).toBe(28);
    expect(result.submits).toEqual([]);
  });

  it("submits a line on Enter and clears the buffer", () => {
    const result = type("pm list packages\r");

    expect(result.submits).toEqual(["pm list packages"]);
    expect(result.state.buffer).toBe("");
    expect(result.state.cursor).toBe(0);
  });

  it("splits a multi-line paste into one submit per line", () => {
    const result = type("id\nwhoami\nls /sdcard\n");

    expect(result.submits).toEqual(["id", "whoami", "ls /sdcard"]);
  });

  it("treats a pasted CRLF as a single line break", () => {
    expect(type("id\r\nwhoami\r\n").submits).toEqual(["id", "whoami"]);
  });

  it("echoes only the first line of a paste", () => {
    // The caller runs the queued lines one at a time and echoes each as it
    // starts; echoing them all up front would detach commands from output.
    const result = type("id\nwhoami\nls\n");

    expect(result.echo).toContain("id");
    expect(result.echo).not.toContain("whoami");
    expect(result.echo).not.toContain("ls");
  });

  it("still shows the trailing partial line of a paste once it is redrawn", () => {
    const result = type("id\nwho");

    expect(result.submits).toEqual(["id"]);
    expect(result.state.buffer).toBe("who");
    expect(renderShellLine(result.state, OPTIONS).echo).toContain("$ who");
  });

  it("submits an empty line so the caller can redraw the prompt", () => {
    expect(type("\r").submits).toEqual([""]);
  });

  it("edits mid-line with the arrow keys", () => {
    const state = after("logcat\x1b[D\x1b[D\x1b[Dx");

    expect(state.buffer).toBe("logxcat");
    expect(state.cursor).toBe(4);
  });

  it("deletes backwards and forwards", () => {
    expect(after("abc\x7f").buffer).toBe("ab");
    expect(after("abc\x1b[D\x1b[3~").buffer).toBe("ab");
  });

  it("ignores backspace at the start of the line", () => {
    const state = after("\x7f");

    expect(state.buffer).toBe("");
    expect(state.cursor).toBe(0);
  });

  it("supports the readline control keys", () => {
    expect(after("hello\x01X").buffer).toBe("Xhello");
    expect(after("hello\x01\x05!").buffer).toBe("hello!");
    expect(after("keep drop\x17").buffer).toBe("keep ");
    expect(after("drop me\x15kept").buffer).toBe("kept");
    expect(after("keep drop\x1b[D\x1b[D\x1b[D\x1b[D\x0b").buffer).toBe("keep ");
  });

  it("moves by word with alt-b and alt-f", () => {
    expect(after("dumpsys battery\x1bb").cursor).toBe(8);
    expect(after("dumpsys battery\x01\x1bf").cursor).toBe(7);
  });

  it("walks history with the up and down arrows", () => {
    const first = after("id\rwhoami\r");
    const up = after("\x1b[A", first);
    expect(up.buffer).toBe("whoami");

    const twice = after("\x1b[A", up);
    expect(twice.buffer).toBe("id");

    const back = after("\x1b[B\x1b[B", twice);
    expect(back.buffer).toBe("");
  });

  it("restores a half-typed line after browsing history", () => {
    const seeded = after("id\r");
    const browsing = after("half\x1b[A", seeded);
    expect(browsing.buffer).toBe("id");

    expect(after("\x1b[B", browsing).buffer).toBe("half");
  });

  it("does not record blank or repeated commands in history", () => {
    expect(after("id\r\r   \rid\r").history).toEqual(["id"]);
  });

  it("caps history at the retention limit", () => {
    let state = createShellLineEditorState();
    for (let index = 0; index < SHELL_HISTORY_LIMIT + 10; index += 1)
      state = after(`echo ${index}\r`, state);

    expect(state.history).toHaveLength(SHELL_HISTORY_LIMIT);
    expect(state.history.at(-1)).toBe(`echo ${SHELL_HISTORY_LIMIT + 9}`);
  });

  it("reports Ctrl-C and drops the pending line", () => {
    const result = type("rm -rf /\x03");

    expect(result.interrupt).toBe(true);
    expect(result.state.buffer).toBe("");
    expect(result.echo).toContain("^C");
  });

  it("parks the caret at the end of the line before writing ^C", () => {
    // With the caret left mid-line, a `^C` written in place would overwrite the
    // command the operator just abandoned.
    const result = type("getprop\x01");
    const echo = applyShellInput(result.state, "\x03", OPTIONS).echo;

    expect(echo).toBe("\r\x1b[9C^C\r\n");
  });

  it("parks the caret at the end of a wrapped line before writing ^C", () => {
    const options = { prompt: "$ ", columns: 10 };
    const typed = applyShellInput(
      createShellLineEditorState(),
      `${"x".repeat(20)}\x01`,
      options,
    );

    expect(applyShellInput(typed.state, "\x03", options).echo).toBe(
      "\x1b[2B\r\x1b[2C^C\r\n",
    );
  });

  it("reports Ctrl-D only on an empty line", () => {
    expect(type("\x04").eof).toBe(true);
    expect(type("ls\x04").eof).toBe(false);
  });

  it("reports Ctrl-L so the caller can clear the scrollback", () => {
    const result = type("ls\x0c");

    expect(result.clear).toBe(true);
    expect(result.state.buffer).toBe("ls");
  });

  it("drops tabs and stray control bytes instead of corrupting the line", () => {
    expect(after("a\tb\x00c\x1e").buffer).toBe("abc");
  });

  it("keeps bracketed paste markers out of the buffer", () => {
    expect(after("\x1b[200~echo hi\x1b[201~").buffer).toBe("echo hi");
  });
});

describe("shell notices", () => {
  it("colours platform lines apart from device output", () => {
    expect(formatShellNotice("[退出码 127]", "error")).toBe(
      "\x1b[91m[退出码 127]\x1b[0m\r\n",
    );
    expect(formatShellNotice("已连接")).toBe("\x1b[90m已连接\x1b[0m\r\n");
  });
});

describe("shell line rendering", () => {
  it("clears the line and positions the caret inside it", () => {
    const state = {
      ...createShellLineEditorState(),
      buffer: "abcd",
      cursor: 2,
    };

    expect(renderShellLine(state, OPTIONS)).toEqual({
      echo: "\r\x1b[J$ abcd\r\x1b[4C",
      cursorRow: 0,
    });
  });

  it("climbs back over the rows a wrapped line occupied", () => {
    const state = {
      ...createShellLineEditorState(),
      buffer: "x".repeat(18),
      cursor: 18,
      cursorRow: 2,
    };

    const rendered = renderShellLine(state, { prompt: "$ ", columns: 10 });

    expect(rendered.echo.startsWith("\x1b[2A\r\x1b[J")).toBe(true);
    expect(rendered.cursorRow).toBe(2);
  });

  it("commits the deferred wrap when the line fills the last row exactly", () => {
    const state = {
      ...createShellLineEditorState(),
      buffer: "x".repeat(8),
      cursor: 8,
    };

    const rendered = renderShellLine(state, { prompt: "$ ", columns: 10 });

    expect(rendered.echo).toBe("\r\x1b[J$ xxxxxxxx\r\n\r");
    expect(rendered.cursorRow).toBe(1);
  });

  it("survives a degenerate viewport width", () => {
    const state = { ...createShellLineEditorState(), buffer: "ab", cursor: 1 };

    expect(() =>
      renderShellLine(state, { prompt: "$ ", columns: 0 }),
    ).not.toThrow();
  });
});
