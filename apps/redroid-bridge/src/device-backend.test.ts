import { describe, expect, it } from "vitest";
import { phase4ClientMessageSchema } from "@redroid/redroid-contract";

import {
  GATEWAY_MESSAGE_TYPES,
  MESSAGE_GROUP,
  unroutedMessageTypes,
} from "./device-backend.js";

const clientMessageTypes = phase4ClientMessageSchema.options.map(
  (option) => option.shape.type.value as string,
);

describe("MESSAGE_GROUP", () => {
  it("routes every redroid-control-v1 client message to a group or the gateway", () => {
    expect(clientMessageTypes.length).toBeGreaterThan(40);
    expect(unroutedMessageTypes(clientMessageTypes)).toEqual([]);
  });

  it("names no message type the protocol does not have", () => {
    for (const type of [
      ...Object.keys(MESSAGE_GROUP),
      ...GATEWAY_MESSAGE_TYPES,
    ])
      expect(clientMessageTypes).toContain(type);
  });

  it("keeps the gateway's own messages out of every group", () => {
    for (const type of GATEWAY_MESSAGE_TYPES)
      expect(MESSAGE_GROUP[type]).toBeUndefined();
  });

  it("puts screen, input and clipboard on screen and remote debug on remote-adb (03 §2)", () => {
    expect(MESSAGE_GROUP["screen.configure"]).toBe("screen");
    expect(MESSAGE_GROUP["clipboard.get"]).toBe("screen");
    expect(MESSAGE_GROUP["advanced-input.key"]).toBe("screen");
    expect(MESSAGE_GROUP["device.rotate"]).toBe("screen");
    expect(MESSAGE_GROUP["remote-debug.open"]).toBe("remote-adb");
    expect(MESSAGE_GROUP["remote-debug.close"]).toBe("remote-adb");
    expect(MESSAGE_GROUP["shell.open"]).toBe("commands");
    expect(MESSAGE_GROUP["device.reboot"]).toBe("commands");
  });
});
