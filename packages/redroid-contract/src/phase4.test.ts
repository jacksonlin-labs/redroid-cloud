import { describe, expect, it } from "vitest";

import {
  phase4ClientMessageSchema,
  phase4ServerMessageSchema,
  phase4TicketGrantSchema,
} from "./phase4.js";

describe("Phase 4 redroid-control-v1 contract", () => {
  it("accepts a versioned target-safe touch command", () => {
    expect(
      phase4ClientMessageSchema.parse({
        version: 1,
        id: "msg_touch_0001",
        sequence: 4,
        type: "input.touch",
        payload: { action: "down", contact: 0, x: 0.5, y: 0.25, pressure: 0.5 },
      }).type,
    ).toBe("input.touch");
  });

  it("rejects unknown commands and out-of-bounds coordinates", () => {
    expect(() =>
      phase4ClientMessageSchema.parse({
        version: 1,
        id: "msg_invalid_01",
        sequence: 1,
        type: "input.raw-adb",
        payload: {},
      }),
    ).toThrow();
    expect(() =>
      phase4ClientMessageSchema.parse({
        version: 1,
        id: "msg_touch_0002",
        sequence: 2,
        type: "input.touch",
        payload: { action: "move", contact: 0, x: 1.1, y: 0.2, pressure: 0.5 },
      }),
    ).toThrow();
  });

  it("binds grants to one user, web session, control session, instance and serial", () => {
    const grant = phase4TicketGrantSchema.parse({
      protocol: "redroid-control-v1",
      controlSessionId: "00000000-0000-4000-8000-000000000001",
      webSessionId: "00000000-0000-4000-8000-000000000002",
      userId: "00000000-0000-4000-8000-000000000003",
      authzVersion: 7,
      instanceId: "ins-contract",
      serial: "127.0.0.1:56000",
      capabilities: ["screen", "input"],
      expiresAt: "2026-08-11T12:00:30Z",
      correlationId: "cor_contract",
    });
    expect(grant.instanceId).toBe("ins-contract");
  });

  // 03 §10: strict on both sides, which is why the platform and the bridge
  // ship together; a grant in the pre-SR-T38 shape is refused.
  it("refuses the STF worker version and shadow identity fields (SR-T38)", () => {
    const grant = {
      protocol: "redroid-control-v1",
      controlSessionId: "00000000-0000-4000-8000-000000000001",
      webSessionId: "00000000-0000-4000-8000-000000000002",
      userId: "00000000-0000-4000-8000-000000000003",
      authzVersion: 7,
      instanceId: "ins-contract",
      serial: "127.0.0.1:56000",
      capabilities: ["screen"],
      expiresAt: "2026-08-11T12:00:30Z",
      correlationId: "cor_contract",
    };
    expect(phase4TicketGrantSchema.safeParse(grant).success).toBe(true);
    for (const [field, value] of [
      ["stfVersion", "3.7.9"],
      ["identityEmail", "shadow@example.invalid"],
      ["identityName", "shadow"],
    ] as const)
      expect(
        phase4TicketGrantSchema.safeParse({ ...grant, [field]: value }).success,
        field,
      ).toBe(false);
  });

  it("rejects non-stable server errors and oversized shell chunks", () => {
    expect(() =>
      phase4ServerMessageSchema.parse({
        version: 1,
        type: "command.error",
        error: { code: "UPSTREAM_STACK", message: "redacted" },
      }),
    ).toThrow();
    expect(() =>
      phase4ServerMessageSchema.parse({
        version: 1,
        type: "shell.output",
        payload: {
          shellSessionId: "00000000-0000-4000-8000-000000000004",
          data: "x".repeat(16_385),
        },
      }),
    ).toThrow();
  });

  it("accepts only a bounded STF ADB public-key confirmation challenge", () => {
    expect(
      phase4ServerMessageSchema.parse({
        version: 1,
        type: "adb-key.confirmation-required",
        payload: {
          fingerprint: "8a:dc:8f:ff:f0:a8:1b:71:71:4a:7e:63:49:4a:58:d3",
          title: "dev@workstation.local",
        },
      }),
    ).toMatchObject({ type: "adb-key.confirmation-required" });
    expect(() =>
      phase4ServerMessageSchema.parse({
        version: 1,
        type: "adb-key.confirmation-required",
        payload: { fingerprint: "not-a-fingerprint", title: "host" },
      }),
    ).toThrow();
  });
});

describe("shell.command", () => {
  it("accepts a one-shot command with an optional timeout", () => {
    const parsed = phase4ClientMessageSchema.parse({
      version: 1,
      id: "msg_shell_command_0001",
      sequence: 7,
      type: "shell.command",
      payload: { command: "getprop ro.product.model", timeoutMs: 5_000 },
    });
    expect(parsed.type).toBe("shell.command");
  });

  it("refuses an empty command and an unbounded timeout", () => {
    for (const payload of [
      { command: "" },
      { command: "id", timeoutMs: 10 },
      { command: "id", timeoutMs: 600_000 },
      { command: "id", extra: true },
    ]) {
      expect(() =>
        phase4ClientMessageSchema.parse({
          version: 1,
          id: "msg_shell_command_0001",
          sequence: 8,
          type: "shell.command",
          payload,
        }),
      ).toThrow();
    }
  });
});

describe("SR-T15 increments (03 §4)", () => {
  const configure = (format: string) => ({
    version: 1,
    id: "msg_screen_0001",
    sequence: 1,
    type: "screen.configure",
    payload: { enabled: true, width: 720, height: 1280, format },
  });
  const ready = (extra: Record<string, unknown> = {}) => ({
    version: 1,
    type: "session.ready",
    payload: {
      sessionId: "11111111-1111-4111-8111-111111111111",
      instanceId: "ins-1",
      serial: "127.0.0.1:56000",
      capabilities: ["screen"],
      screen: { width: 1080, height: 2400, rotation: 0 },
      ...extra,
    },
  });

  it('still accepts the old screen.configure {format:"image/jpeg"}', () => {
    expect(phase4ClientMessageSchema.parse(configure("image/jpeg")).type).toBe(
      "screen.configure",
    );
  });

  it("accepts video/h264 and nothing else as a screen format", () => {
    expect(phase4ClientMessageSchema.parse(configure("video/h264")).type).toBe(
      "screen.configure",
    );
    expect(() =>
      phase4ClientMessageSchema.parse(configure("video/vp8")),
    ).toThrow();
  });

  it("still accepts session.ready without screenFormats", () => {
    expect(phase4ServerMessageSchema.parse(ready()).type).toBe("session.ready");
  });

  it("accepts session.ready announcing its formats, and refuses an empty list", () => {
    expect(
      phase4ServerMessageSchema.parse(
        ready({ screenFormats: ["video/h264", "image/jpeg"] }),
      ).type,
    ).toBe("session.ready");
    expect(() =>
      phase4ServerMessageSchema.parse(ready({ screenFormats: [] })),
    ).toThrow();
  });

  it("accepts screen.control with and without size and mode", () => {
    for (const payload of [
      { state: "started" },
      { state: "updated", width: 1080, height: 2400, mode: "video" },
      { state: "updated", mode: "degraded" },
    ])
      expect(
        phase4ServerMessageSchema.parse({
          version: 1,
          type: "screen.control",
          payload,
        }).type,
      ).toBe("screen.control");
    expect(() =>
      phase4ServerMessageSchema.parse({
        version: 1,
        type: "screen.control",
        payload: { state: "updated", mode: "fast" },
      }),
    ).toThrow();
  });

  it("accepts screen.error with retryable and the encoder code, old shape still valid", () => {
    for (const payload of [
      { code: "STF_WORKER_UNAVAILABLE" },
      { code: "SCREEN_ENCODER_UNAVAILABLE", retryable: true },
    ])
      expect(
        phase4ServerMessageSchema.parse({
          version: 1,
          type: "screen.error",
          payload,
        }).type,
      ).toBe("screen.error");
  });

  it("accepts a prefilled adb-key confirmation and the old bare one", () => {
    const fingerprint = "aa:bb:cc:dd:ee:ff:00:11:22:33:44:55:66:77:88:99";
    for (const payload of [
      { fingerprint, title: "workstation" },
      {
        fingerprint,
        title: "workstation",
        publicKey: "QAAAAA== user@host",
        remoteAddress: "192.168.10.20",
      },
    ])
      expect(
        phase4ServerMessageSchema.parse({
          version: 1,
          type: "adb-key.confirmation-required",
          payload,
        }).type,
      ).toBe("adb-key.confirmation-required");
    expect(() =>
      phase4ServerMessageSchema.parse({
        version: 1,
        type: "adb-key.confirmation-required",
        payload: { fingerprint, title: "w", publicKey: "x".repeat(1025) },
      }),
    ).toThrow();
  });
});
