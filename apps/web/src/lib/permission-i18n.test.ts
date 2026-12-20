import { ALL_PERMISSION_CODES } from "@redroid/shared";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { translatePermissionName } from "./permission-i18n";

let i18n: typeof import("../i18n").default;

beforeAll(async () => {
  // i18n.ts reads the saved language and sets <html lang> at import time.
  vi.stubGlobal("window", {
    localStorage: { getItem: () => null, setItem: () => undefined },
  });
  vi.stubGlobal("document", { documentElement: { lang: "" } });
  i18n = (await import("../i18n")).default;
});

describe("permission names", () => {
  it.each(["zh-CN", "en"])(
    "gives every built-in code a written %s name",
    async (language) => {
      await i18n.changeLanguage(language);
      const t = i18n.getFixedT(language);
      for (const code of ALL_PERMISSION_CODES) {
        expect(
          t(`permissions.names.${code}`, {
            defaultValue: "",
            nsSeparator: false,
          }),
          code,
        ).not.toBe("");
      }
    },
  );

  it("uses the written name and falls back to the pattern for custom codes", async () => {
    await i18n.changeLanguage("zh-CN");
    const t = i18n.getFixedT("zh-CN");
    expect(translatePermissionName("control:file:upload", t)).toBe("上传文件");
    expect(translatePermissionName("cloud:instance:list", t)).toBe(
      "查看实例列表",
    );
    expect(translatePermissionName("custom:image:list", t)).toBe("查看镜像");
  });
});
