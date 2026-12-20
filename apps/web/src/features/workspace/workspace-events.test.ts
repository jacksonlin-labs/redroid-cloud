import { describe, expect, it } from "vitest";

import {
  appendWorkspaceMessage,
  isPhase5WorkspaceMessage,
  workspaceFollowupAfterAck,
  remoteDebugEndpointAfterAck,
} from "./workspace-events.js";

describe("remote workspace event delivery", () => {
  it("forwards an ADB key challenge to the Phase 5 tools", () => {
    expect(isPhase5WorkspaceMessage("adb-key.confirmation-required")).toBe(
      true,
    );
    expect(isPhase5WorkspaceMessage("screen.frame")).toBe(false);
  });

  it("preserves a file list event when its command ack immediately follows", () => {
    const listed = appendWorkspaceMessage([], {
      type: "file.list",
      payload: { entries: [{ name: "Download" }] },
    });
    const acknowledged = appendWorkspaceMessage(listed, {
      type: "command.ack",
      replyTo: "list-request",
    });
    expect(acknowledged.map((entry) => entry.message.type)).toEqual([
      "file.list",
      "command.ack",
    ]);
  });

  it("forwards command failures so screenshot controls can leave their pending state", () => {
    expect(isPhase5WorkspaceMessage("command.error")).toBe(true);
  });

  it("refreshes the real application inventory after an install or uninstall ack", () => {
    expect(workspaceFollowupAfterAck("app.install")).toEqual(["apps.list"]);
    expect(workspaceFollowupAfterAck("app.uninstall")).toEqual(["apps.list"]);
    expect(workspaceFollowupAfterAck("app.stop")).toEqual([]);
    expect(workspaceFollowupAfterAck("app.launch")).toEqual([]);
  });

  it("clears a remote debug endpoint only after the close ack", () => {
    expect(
      remoteDebugEndpointAfterAck(
        "tcp://127.0.0.1:7400",
        "remote-debug.close",
        {},
      ),
    ).toBeNull();
    expect(
      remoteDebugEndpointAfterAck(null, "remote-debug.open", {
        endpoint: "tcp://127.0.0.1:7400",
      }),
    ).toBe("tcp://127.0.0.1:7400");
  });
});
