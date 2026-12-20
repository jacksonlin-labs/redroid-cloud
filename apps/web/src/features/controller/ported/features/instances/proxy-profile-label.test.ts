import { describe, expect, it } from "vitest";
import i18n from "@/i18n";
import {
  proxyProfileLabel,
  proxyProfileLabelById,
  proxyProfileOptionLabel,
} from "./proxy-profile-label";

const profile = {
  id: "net-11c7f1b5-ae18-49f8-b62a-e31ab06a4ff4",
  name: "香港出口 · 旁路由",
  mode: "socks5" as const,
};

describe("network profile labels", () => {
  // The id is a generated uuid so instances have something stable to reference.
  // It says nothing to a human, and a dropdown full of them is unusable.
  it("shows the name, not the generated id", () => {
    expect(proxyProfileLabel(profile)).toBe("香港出口 · 旁路由");
    expect(proxyProfileOptionLabel(profile)).toBe(
      i18n.t("instanceUi.proxy.option", {
        name: profile.name,
        mode: i18n.t("instanceUi.proxy.socks5"),
      }),
    );
  });

  it("falls back to the id when a profile has no usable name", () => {
    expect(proxyProfileLabel({ ...profile, name: "   " })).toBe(profile.id);
    expect(proxyProfileLabel({ id: "legacy-http" })).toBe("legacy-http");
  });

  // An instance keeps referencing a profile the catalog no longer lists; seeing
  // the raw id there is the point, because that is what it still points at.
  it("resolves an instance's stored id, and surfaces one it cannot resolve", () => {
    expect(proxyProfileLabelById(profile.id, [profile])).toBe(
      "香港出口 · 旁路由",
    );
    expect(proxyProfileLabelById("net-gone", [profile])).toBe("net-gone");
    expect(proxyProfileLabelById(undefined, [profile])).toBe("");
  });
});
