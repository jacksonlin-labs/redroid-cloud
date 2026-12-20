import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

describe("Phase 1 browser credential boundary", () => {
  it("does not use browser storage, document cookies, bearer refresh, demo credentials, registration, or OTP", () => {
    const files = [
      "api.ts",
      "app.tsx",
      "features/auth/login-form.tsx",
      "components/layout/app-shell.tsx",
    ];
    const source = files
      .map((file) => readFileSync(new URL(file, import.meta.url), "utf8"))
      .join("\n");
    expect(source).not.toMatch(
      /localStorage|sessionStorage|document\.cookie|Authorization:\s*Bearer|refreshToken|accessToken/,
    );
    expect(source).not.toMatch(
      /sign-up|register|forgot-password|one-time password|demoCred/i,
    );
    expect(source).toContain('credentials: "same-origin"');
  });

  it("keeps the development password form aligned to the eight-character API rule", () => {
    const source = [
      "features/auth/login-form.tsx",
      "features/auth/change-password-form.tsx",
      "i18n.ts",
    ]
      .map((file) => readFileSync(new URL(file, import.meta.url), "utf8"))
      .join("\n");
    expect(source).toContain("minLength={8}");
    expect(source).toContain("至少 8 个字符");
    expect(source).toContain('t("account.passwordHint")');
    expect(source).not.toContain("minLength={12}");
  });

  it("uses the shadcn-admin shell with template-compatible appearance settings", () => {
    const shell = readFileSync(
      new URL("components/layout/app-shell.tsx", import.meta.url),
      "utf8",
    );
    const appearance = readFileSync(
      new URL("components/layout/appearance-sheet.tsx", import.meta.url),
      "utf8",
    );
    const appearanceProvider = readFileSync(
      new URL("components/appearance-provider.tsx", import.meta.url),
      "utf8",
    );
    const overview = readFileSync(
      new URL("features/dashboard/overview-page.tsx", import.meta.url),
      "utf8",
    );
    const translations = readFileSync(
      new URL("i18n.ts", import.meta.url),
      "utf8",
    );

    expect(shell).toContain("variant={variant}");
    expect(shell).toContain('layout === "full" ? "offcanvas" : "icon"');
    expect(shell).toContain("<SidebarMenuSub>");
    expect(shell).toContain("<CommandDialog");
    expect(shell).toContain("<AppearanceSheet />");
    expect(appearance).toContain("<Sheet>");
    expect(appearance).toContain('["inset", "floating", "sidebar"]');
    expect(appearance).toContain('["default", "compact", "full"]');
    expect(appearance).toContain('["ltr", "rtl"]');
    expect(appearanceProvider).toContain(': "inset";');
    expect(appearanceProvider).toContain(': "default";');
    expect(appearanceProvider).toContain(': "ltr";');
    expect(shell).toContain('t("nav.general")');
    expect(shell).toContain('t("nav.other")');
    expect(translations).toContain('general: "业务导航"');
    expect(translations).toContain('general: "General"');
    // The landing page reports what the platform and the Controller actually
    // return - devices, sessions, ADB endpoints and capacity - never a
    // hard-coded figure standing in for them.
    expect(overview).toContain("listPoolInstances");
    expect(overview).toContain("listControlSessions");
    expect(overview).toContain("listRemoteAdb");
    expect(overview).toContain("getControllerDashboard");
    expect(overview).not.toMatch(/demo050@example\.com|fake dashboard/i);
  });

  it("keeps Phase 3 real-data UI free of quota and browser STF credentials", () => {
    const source = [
      "api.ts",
      "features/phase3/phase3-pages.tsx",
      "features/phase3/instance-pool.ts",
    ]
      .map((file) => readFileSync(new URL(file, import.meta.url), "utf8"))
      .join("\n");
    expect(source).not.toMatch(
      /accountQuota|userQuota|tenantQuota|per-account quota/i,
    );
    expect(source).not.toMatch(/stfToken|STF_TOKEN|Authorization:\s*Bearer/i);
    expect(source).toContain('t("pool.unavailable")');
    expect(source).toContain('i18n.t("pool.state.unavailable")');
    expect(source).toContain(
      'session.capabilities.dataPlane !== "redroid-control-v1"',
    );
    expect(source).toContain("`/workspace/${session.id}`");
    expect(source).not.toMatch(/legacyStf|openLegacyStf/);
  });

  it("keeps Phase 4 control credentials and sensitive contents ephemeral", () => {
    const source = readFileSync(
      new URL("features/workspace/remote-workspace.tsx", import.meta.url),
      "utf8",
    );
    expect(source).not.toMatch(/localStorage|sessionStorage|document\.cookie/);
    expect(source).not.toMatch(/stfToken|STF_TOKEN|systemOwner|serviceKey/);
    expect(source).not.toMatch(/console\.(log|info|debug|warn|error)/);
    expect(source).not.toMatch(/#[0-9a-f]{3,8}|rounded-none|window\.confirm/i);
    expect(source).toContain("`redroid-ticket.${ticket.value}`");
    expect(source).not.toContain('searchParams.set("ticket"');
    expect(source).toContain('document.addEventListener("visibilitychange"');
    expect(source).toContain("inputEnabledRef.current = false");
    expect(source).toContain('send("screen.configure"');
    expect(source).toContain("requestFullscreen()");
    expect(source).toContain('t("workspace.screen.hide")');
    expect(source).toContain('t("workspace.screen.show")');
  });

  it("keeps Phase 3 pages inside the shared shadcn visual system", () => {
    const source = readFileSync(
      new URL("features/phase3/phase3-pages.tsx", import.meta.url),
      "utf8",
    );
    expect(source).not.toMatch(/#[0-9a-f]{3,8}/i);
    expect(source).not.toMatch(/rounded-none|window\.confirm/);
    expect(source).toContain('from "@/components/ui/alert-dialog"');
    expect(source).toContain('from "@/components/ui/skeleton"');
    expect(source).toContain("<CollectionToolbar");
    expect(source).toContain("text-muted-foreground");
    expect(source).toContain("rounded-md border");
  });

  it("keeps Phase 5 content and BASE-OFF boundaries in the real UI", () => {
    const tools = readFileSync(
      new URL("features/workspace/phase5-tools.tsx", import.meta.url),
      "utf8",
    );
    expect(tools).not.toMatch(
      /localStorage|sessionStorage|document\.cookie|console\.(log|info|debug|warn|error)/,
    );
    expect(tools).not.toMatch(
      /password.*store|store.*password|window\.confirm/i,
    );
    expect(tools).toContain('t("workspace.logcat.clearLocalView")');
    expect(tools).toContain("workspace.tools.baseOffHelp");
    expect(tools).toContain('t("workspace.store.vaultHelp")');
    expect(tools).not.toContain('"store-account.add"');
    expect(tools).toContain('has("screenshot.download")');
    expect(tools).toContain('has("remote-debug.revoke")');
  });

  it("keeps unfinished settings out of navigation and protects data cleanup", () => {
    const navigation = readFileSync(
      new URL("components/layout/navigation-projection.ts", import.meta.url),
      "utf8",
    );
    const cleanup = readFileSync(
      new URL(
        "features/controller/ported/features/quarantines/pages/quarantines-page.tsx",
        import.meta.url,
      ),
      "utf8",
    );
    const app = readFileSync(new URL("app.tsx", import.meta.url), "utf8");

    expect(navigation).toContain('"/account/api-tokens"');
    expect(navigation).toContain('"/system/settings"');
    expect(navigation).toContain('"/help"');
    expect(app).not.toContain("Phase5SystemPage");
    expect(cleanup).toContain("PERMISSIONS.OPS_CLEANUP_REQUEUE");
    expect(cleanup).toContain('t("quarantine.requeueImpact")');
    expect(cleanup).toContain("<ConfirmDialog");
    // The stale-record cleanup went with the legacy device backend (SR-T30).
    expect(cleanup).not.toMatch(/quarantine\.stale|deleteStaleStfDevice/);
    expect(cleanup).not.toMatch(/window\.confirm|localStorage|sessionStorage/);
  });
});
