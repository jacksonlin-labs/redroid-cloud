import { describe, expect, it } from "vitest";
import i18n from "@/i18n";
import type {
  ImageProfile,
  ProxyProfile,
  ResourceProfile,
} from "@/features/controller/ported/lib/api";
import { filterCatalogRows } from "./catalog-page";
import {
  canDeleteCatalogImage,
  catalogDisplayName,
} from "../components/catalog-table";

const image = {
  id: "android-14-pilot",
  name: "Android 14 Pilot",
  androidRelease: "14",
  apiLevel: 34,
  imageDigest: `redroid/redroid@sha256:${"a".repeat(64)}`,
  architecture: "amd64",
  hasIdentityLayer: false,
  status: "approved",
} satisfies ImageProfile;

const hardware = {
  id: "pixel-10",
  name: "Pixel 10",
  cpuMillicores: 4000,
  memoryBytes: 8 * 2 ** 30,
  memorySwapBytes: 8 * 2 ** 30,
  pidsLimit: 4096,
  diskBytes: 16 * 2 ** 30,
  inodeLimit: 1_000_000,
  bootProfile: {
    width: 1080,
    height: 2424,
    dpi: 420,
    fps: 60,
    gpuMode: "guest",
  },
  status: "approved",
} satisfies ResourceProfile;

const network = {
  id: "office-http",
  mode: "http",
  status: "enabled",
  config: { host: "proxy.internal", port: 8080, bypassHosts: [] },
} satisfies ProxyProfile;

describe("catalog collection filters", () => {
  it("uses editable catalog names without exposing internal IDs as labels", () => {
    expect(catalogDisplayName("images", image)).toBe("Android 14 Pilot");
    expect(catalogDisplayName("resource-profiles", hardware)).toBe("Pixel 10");
    expect(catalogDisplayName("images", { ...image, name: "" })).toBe(
      i18n.t("catalog.unnamedImage"),
    );
    expect(
      catalogDisplayName("resource-profiles", { ...hardware, name: "" }),
    ).toBe(i18n.t("catalog.unnamedModel"));
  });

  it("only enables image deletion after the Controller confirms no instance references", () => {
    expect(canDeleteCatalogImage({ ...image, instanceCount: 0 })).toBe(true);
    expect(canDeleteCatalogImage({ ...image, instanceCount: 1 })).toBe(false);
    expect(canDeleteCatalogImage(image)).toBe(false);
  });

  it("searches image names and digest-backed metadata", () => {
    expect(
      filterCatalogRows("images", [image], "android-14", "approved", "all"),
    ).toEqual([image]);
    expect(filterCatalogRows("images", [image], "arm64", "all", "all")).toEqual(
      [],
    );
  });

  it("searches hardware presets and respects catalog status", () => {
    expect(
      filterCatalogRows(
        "resource-profiles",
        [hardware],
        "pixel 10",
        "approved",
        "all",
      ),
    ).toEqual([hardware]);
    expect(
      filterCatalogRows("resource-profiles", [hardware], "", "blocked", "all"),
    ).toEqual([]);
  });

  it("combines network status and access-mode filters", () => {
    expect(
      filterCatalogRows(
        "proxy-profiles",
        [network],
        "proxy.internal",
        "enabled",
        "http",
      ),
    ).toEqual([network]);
    expect(
      filterCatalogRows("proxy-profiles", [network], "", "enabled", "socks5"),
    ).toEqual([]);
  });
});
