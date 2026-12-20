import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

import {
  APK_UPLOAD_MAX_BYTES,
  issueFreshCapabilityTicket,
  triggerBrowserDownload,
} from "./workspace-content.js";

describe("workspace content transfers", () => {
  it("never offers to weaken ADB auth in the debug panel", () => {
    const source = readFileSync(
      new URL("./phase5-tools.tsx", import.meta.url),
      "utf8",
    );
    expect(source).not.toContain("workspace.debug.identityConflict");
    expect(source).not.toContain("disable ADB auth");
  });

  it("allows APK files above 300 MiB while retaining a 2 GiB safety bound", () => {
    expect(APK_UPLOAD_MAX_BYTES).toBe(2 * 1024 * 1024 * 1024);
    expect(301 * 1024 * 1024).toBeLessThan(APK_UPLOAD_MAX_BYTES);
  });

  it("reprobes and retries a ticket once when the capability observation is stale", async () => {
    const issue = vi
      .fn()
      .mockRejectedValueOnce(
        Object.assign(new Error("stale"), { code: "CAPABILITY_STALE" }),
      )
      .mockResolvedValueOnce({ value: "fresh-ticket" });
    const reprobe = vi.fn().mockResolvedValue(undefined);
    await expect(issueFreshCapabilityTicket(issue, reprobe)).resolves.toEqual({
      value: "fresh-ticket",
    });
    expect(reprobe).toHaveBeenCalledOnce();
    expect(issue).toHaveBeenCalledTimes(2);
  });

  it("attaches an explicit download anchor before clicking it", () => {
    const click = vi.fn();
    const remove = vi.fn();
    const appendChild = vi.fn();
    const anchor = { href: "", download: "", click, remove };
    triggerBrowserDownload("blob:test", "screen.png", {
      createElement: () => anchor,
      body: { appendChild },
    });
    expect(anchor.download).toBe("screen.png");
    expect(appendChild).toHaveBeenCalledWith(anchor);
    expect(click).toHaveBeenCalledOnce();
    expect(remove).toHaveBeenCalledOnce();
  });
});
