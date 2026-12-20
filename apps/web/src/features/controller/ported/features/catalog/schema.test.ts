import { describe, expect, it } from "vitest";
import i18n from "@/i18n";
import {
  catalogPayload,
  cloneCatalogValue,
  deviceFingerprint,
  deviceSchema,
  flattenValue,
  imageSchema,
  prepareCatalogEditorValue,
  proxySchema,
  resourceSchema,
} from "./schema";

describe("proxy catalog form", () => {
  it("builds a supported HTTP proxy payload from common form fields", () => {
    const parsed = proxySchema.safeParse({
      id: "office",
      name: "办公室出口",
      mode: "http",
      host: "proxy.example.com",
      port: "3128",
      bypassHosts: "localhost, *.internal.example.com",
      status: "enabled",
    });
    expect(parsed.success).toBe(true);

    const payload = catalogPayload("proxy-profiles", {
      id: "office",
      name: "办公室出口",
      mode: "http",
      host: "proxy.example.com",
      port: 3128,
      bypassHosts: "localhost, *.internal.example.com",
      status: "enabled",
    });
    expect(payload).toEqual({
      id: "office",
      name: "办公室出口",
      mode: "http",
      status: "enabled",
      config: {
        host: "proxy.example.com",
        port: 3128,
        bypassHosts: ["localhost", "*.internal.example.com"],
      },
    });
  });

  it("builds a SOCKS5 payload from the same fields as HTTP", () => {
    const parsed = proxySchema.safeParse({
      id: "hk-socks",
      name: "香港 SOCKS5",
      mode: "socks5",
      host: "192.168.10.102",
      port: "7897",
      status: "enabled",
    });
    expect(parsed.success).toBe(true);

    expect(
      catalogPayload("proxy-profiles", {
        id: "hk-socks",
        name: "香港 SOCKS5",
        mode: "socks5",
        host: "192.168.10.102",
        port: 7897,
        status: "enabled",
      }),
    ).toEqual({
      id: "hk-socks",
      name: "香港 SOCKS5",
      mode: "socks5",
      status: "enabled",
      config: {
        host: "192.168.10.102",
        port: 7897,
        bypassHosts: [],
      },
    });
  });

  // The id is what an instance references and cannot move; the name exists so
  // a profile whose upstream was replaced can still be called what it now is.
  it("keeps the id stable while the name is free to change", () => {
    const renamed = catalogPayload("proxy-profiles", {
      id: "hk-cdp-7897",
      name: "旁路由 · 7891",
      mode: "socks5",
      host: "192.168.10.30",
      port: 7891,
      status: "enabled",
    });

    expect(renamed).toMatchObject({ id: "hk-cdp-7897", name: "旁路由 · 7891" });
    expect(
      proxySchema.safeParse({
        id: "hk-cdp-7897",
        name: "",
        mode: "socks5",
        host: "192.168.10.30",
        port: "7891",
        status: "enabled",
      }).success,
    ).toBe(false);
  });

  // PAC was retired with ADR-014: egress is chosen on the host from the
  // container's source address, so there is no client left to run the script.
  it("no longer accepts the pac mode", () => {
    expect(
      proxySchema.safeParse({
        id: "automatic",
        mode: "pac",
        status: "enabled",
      }).success,
    ).toBe(false);
  });

  it("requires an upstream address for SOCKS5, same as HTTP", () => {
    expect(
      proxySchema.safeParse({
        id: "broken-socks",
        mode: "socks5",
        host: "",
        status: "enabled",
      }).success,
    ).toBe(false);
  });

  it("flattens API proxy config into editable fields", () => {
    expect(
      flattenValue("proxy-profiles", {
        id: "office",
        mode: "http",
        status: "disabled",
        config: {
          host: "proxy.example.com",
          port: 8080,
          bypassHosts: ["localhost", "127.0.0.1"],
        },
      }),
    ).toMatchObject({
      host: "proxy.example.com",
      port: 8080,
      bypassHosts: "localhost, 127.0.0.1",
      status: "disabled",
    });
  });
});

describe("catalog cloning", () => {
  it("derives display names for legacy records without exposing internal IDs", () => {
    expect(
      flattenValue("images", {
        id: "image-internal-id",
        androidRelease: "14",
      }),
    ).toMatchObject({ name: "Android 14" });
    expect(
      flattenValue("resource-profiles", {
        id: "pilot-small",
        bootProfile: {},
      }),
    ).toMatchObject({ name: "Medium Phone" });
  });

  it("assigns internal IDs to new image and hardware records", () => {
    expect(
      prepareCatalogEditorValue(
        "images",
        "create",
        { name: "Android 16" },
        () => "image-generated-id",
      ),
    ).toMatchObject({ id: "image-generated-id", name: "Android 16" });
    expect(
      prepareCatalogEditorValue(
        "resource-profiles",
        "create",
        { name: "Pixel 10" },
        () => "model-generated-id",
      ),
    ).toMatchObject({ id: "model-generated-id", name: "Pixel 10" });
  });

  it("keeps an existing internal ID while editing", () => {
    expect(
      prepareCatalogEditorValue(
        "images",
        "edit",
        { id: "image-existing", name: "Android 14" },
        () => "image-unused",
      ),
    ).toMatchObject({ id: "image-existing", name: "Android 14" });
  });

  it("assigns a fresh internal ID when cloning hardware", () => {
    expect(
      prepareCatalogEditorValue(
        "resource-profiles",
        "clone",
        {
          id: "model-existing",
          name: "Medium Phone",
          bootProfile: {},
        },
        () => "model-clone-id",
      ),
    ).toMatchObject({
      id: "model-clone-id",
      name: i18n.t("catalog.cloneName", { name: "Medium Phone" }),
    });
  });

  it("copies a runtime specification but requires a new ID", () => {
    expect(
      cloneCatalogValue("resource-profiles", {
        id: "pilot-small",
        name: "Medium Phone",
        status: "approved",
        cpuMillicores: 2000,
        memoryBytes: 3221225472,
        memorySwapBytes: 3221225472,
        pidsLimit: 4096,
        diskBytes: 8589934592,
        inodeLimit: 1000000,
        bootProfile: {
          width: 1080,
          height: 2424,
          dpi: 420,
          fps: 60,
          gpuMode: "guest",
        },
      }),
    ).toEqual({
      id: "",
      name: i18n.t("catalog.cloneName", { name: "Medium Phone" }),
      status: "approved",
      cpuCores: 2,
      memoryGiB: 3,
      swapGiB: 3,
      pidsLimit: 4096,
      diskGiB: 8,
      inodeLimit: 1000000,
      width: 1080,
      height: 2424,
      dpi: 420,
      fps: 60,
      gpuMode: "guest",
    });
  });

  it("converts operator-friendly resource units to the Controller payload", () => {
    expect(
      catalogPayload("resource-profiles", {
        id: "pilot-small",
        name: "Medium Phone",
        status: "approved",
        cpuCores: 2,
        memoryGiB: 2,
        swapGiB: 3,
        pidsLimit: 3072,
        diskGiB: 30,
        inodeLimit: 600000,
        width: 720,
        height: 1280,
        dpi: 320,
        fps: 60,
        gpuMode: "guest",
      }),
    ).toMatchObject({
      id: "pilot-small",
      name: "Medium Phone",
      cpuMillicores: 2000,
      memoryBytes: 2147483648,
      memorySwapBytes: 3221225472,
      diskBytes: 32212254720,
      bootProfile: {
        width: 720,
        height: 1280,
        dpi: 320,
        fps: 60,
        gpuMode: "guest",
      },
    });
  });

  it("rejects fractional CPU cores", () => {
    const parsed = resourceSchema.safeParse({
      id: "pixel-10",
      name: "Pixel 10",
      status: "approved",
      cpuCores: 1.5,
      memoryGiB: 4,
      swapGiB: 4,
      pidsLimit: 4096,
      diskGiB: 8,
      inodeLimit: 1200000,
      width: 1080,
      height: 2424,
      dpi: 420,
      fps: 60,
      gpuMode: "guest",
    });

    expect(parsed.success).toBe(false);
  });

  it("keeps immutable IDs separate from editable catalog names", () => {
    const parsed = imageSchema.parse({
      id: "android-14-pilot",
      name: "Android 14 测试镜像",
      androidRelease: "14",
      apiLevel: 34,
      imageDigest: `redroid/redroid@sha256:${"a".repeat(64)}`,
      architecture: "amd64",
      minimumKernel: "6.1",
      status: "approved",
    });

    expect(catalogPayload("images", parsed)).toMatchObject({
      id: "android-14-pilot",
      name: "Android 14 测试镜像",
    });
  });

  it("flattens a cloned network policy without carrying its ID", () => {
    expect(
      cloneCatalogValue("proxy-profiles", {
        id: "office",
        mode: "http",
        status: "enabled",
        config: {
          host: "proxy.example.com",
          port: 3128,
          bypassHosts: ["localhost"],
        },
      }),
    ).toMatchObject({
      id: "",
      mode: "http",
      status: "enabled",
      host: "proxy.example.com",
      port: 3128,
      bypassHosts: "localhost",
    });
  });
});

describe("device profile form", () => {
  const validFields = {
    id: "galaxy-s24-ultra-a14",
    name: "Galaxy S24 Ultra",
    brand: "samsung",
    manufacturer: "samsung",
    model: "SM-S928B",
    device: "e3q",
    productName: "e3qxxx",
    androidRelease: "14",
    buildId: "UP1A.231005.007",
    incremental: "S928BXXU1AXBA",
    securityPatch: "2025-09-01",
    serialCharset: "alnum-upper",
    serialLength: 11,
    macPrefix: "a4:50:46",
    status: "approved",
  };

  it("accepts a realistic profile and nests it under spec", () => {
    expect(deviceSchema.safeParse(validFields).success).toBe(true);

    const payload = catalogPayload("device-profiles", validFields) as {
      id: string;
      spec: Record<string, unknown>;
    };
    expect(payload.id).toBe("galaxy-s24-ultra-a14");
    expect(payload.spec.model).toBe("SM-S928B");
    expect(payload.spec.serialLength).toBe(11);
    // Blank optionals are dropped rather than sent as empty strings, which the
    // contract would reject as a prop value.
    expect(payload.spec.socModel).toBeUndefined();
  });

  // A space is legal now - the identity layer carries such values - so the form
  // has to accept it rather than refuse a real Pixel model.
  it("accepts a model containing a space", () => {
    const parsed = deviceSchema.safeParse({ ...validFields, model: "Pixel 8" });
    expect(parsed.success).toBe(true);
  });

  // A stray space the operator did not mean would become part of the
  // fingerprint, so it is trimmed off rather than carried.
  it("trims a value before it reaches the payload", () => {
    const parsed = deviceSchema.safeParse({
      ...validFields,
      model: "  Pixel 8  ",
    });
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.model).toBe("Pixel 8");

    const payload = catalogPayload("device-profiles", {
      ...validFields,
      model: "  Pixel 8  ",
    }) as { spec: { model: string } };
    expect(payload.spec.model).toBe("Pixel 8");
  });

  // U+00A0 renders like a space and survives the parser, which makes it the
  // obvious workaround - and a worse outcome than not spoofing at all.
  it("refuses a non-breaking space too", () => {
    expect(
      deviceSchema.safeParse({
        ...validFields,
        model: "Pixel\u00a08", // U+00A0, not a space
      }).success,
    ).toBe(false);
  });

  it("refuses fingerprint separators in the fields that build it", () => {
    for (const field of ["brand", "device", "productName", "buildId"]) {
      expect(
        deviceSchema.safeParse({ ...validFields, [field]: "a/b" }).success,
      ).toBe(false);
    }
  });

  it("refuses a malformed security patch, release or MAC prefix", () => {
    expect(
      deviceSchema.safeParse({ ...validFields, securityPatch: "2025-9-1" })
        .success,
    ).toBe(false);
    expect(
      deviceSchema.safeParse({ ...validFields, androidRelease: "Android14" })
        .success,
    ).toBe(false);
    expect(
      deviceSchema.safeParse({ ...validFields, macPrefix: "A4:50:46" }).success,
    ).toBe(false);
  });

  it("builds the fingerprint exactly as the Controller does", () => {
    expect(deviceFingerprint(validFields)).toBe(
      "samsung/e3qxxx/e3q:14/UP1A.231005.007/S928BXXU1AXBA:user/release-keys",
    );
  });

  it("flattens a stored profile back into editable fields", () => {
    const flattened = flattenValue("device-profiles", {
      id: "galaxy-s24-ultra-a14",
      name: "Galaxy S24 Ultra",
      status: "blocked",
      spec: { model: "SM-S928B", brand: "samsung", serialLength: 11 },
    });
    expect(flattened.model).toBe("SM-S928B");
    expect(flattened.status).toBe("blocked");
    // Optional fields come back as empty strings so the inputs stay controlled.
    expect(flattened.socModel).toBe("");
    expect(flattened.serialCharset).toBe("alnum-upper");
  });

  it("clones a profile without carrying its id", () => {
    const clone = cloneCatalogValue("device-profiles", {
      id: "galaxy-s24-ultra-a14",
      name: "Galaxy S24 Ultra",
      status: "approved",
      spec: { model: "SM-S928B" },
    });
    expect(clone.id).toBe("");
    expect(clone.name).toBe(
      i18n.t("catalog.cloneName", { name: "Galaxy S24 Ultra" }),
    );
  });
});
