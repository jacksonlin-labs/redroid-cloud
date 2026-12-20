import { expect, test, type Page } from "@playwright/test";

const adminId = "00000000-0000-4000-8000-000000000001";
const userId = "00000000-0000-4000-8000-000000000002";
const menuId = "00000000-0000-4000-8000-000000000003";

const context = (permissions: string[]) => ({
  profile: {
    id: adminId,
    username: "phase1-admin",
    email: "phase1-admin@example.invalid",
    nickname: "平台管理员",
    status: "active",
    roles: ["super_admin"],
    permissions,
    authzVersion: 1,
  },
  session: {
    id: "00000000-0000-4000-8000-000000000004",
    state: "active",
    createdAt: "2026-08-09T08:00:00.000Z",
    lastSeenAt: "2026-08-09T08:00:00.000Z",
    idleExpiresAt: "2026-08-09T08:30:00.000Z",
    absoluteExpiresAt: "2026-08-09T16:00:00.000Z",
    authzVersion: 1,
    recentAuthenticationAt: "2026-08-09T08:00:00.000Z",
    passwordChangeRequired: false,
  },
  csrfToken: "a".repeat(43),
  navigation: [
    {
      id: menuId,
      type: "page",
      nameKey: "nav.dashboard",
      path: "/",
      icon: null,
      permissionCode: "dashboard:view",
      activeMatch: null,
      children: [],
    },
    {
      id: "00000000-0000-4000-8000-000000000005",
      type: "group",
      nameKey: "nav.system",
      path: null,
      icon: null,
      permissionCode: null,
      activeMatch: null,
      children: [
        {
          id: "00000000-0000-4000-8000-000000000006",
          type: "page",
          nameKey: "nav.users",
          path: "/system/users",
          icon: null,
          permissionCode: "system:user:list",
          activeMatch: null,
          children: [],
        },
      ],
    },
  ],
});

const envelope = (data: unknown) => ({
  data,
  meta: { requestId: "req_e2e", correlationId: "cor_e2e" },
});
const errorEnvelope = (code: string, message: string) => ({
  error: { code, message, retryable: false },
  meta: { requestId: "req_e2e", correlationId: "cor_e2e" },
});

async function mockApi(page: Page, permissions: string[]) {
  let authenticated = false;
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/v1/auth/session") {
      await route.fulfill({
        status: authenticated ? 200 : 401,
        contentType: "application/json",
        body: JSON.stringify(
          authenticated
            ? envelope(context(permissions))
            : errorEnvelope("AUTH_REQUIRED", "需要登录"),
        ),
      });
      return;
    }
    if (url.pathname === "/api/v1/auth/login") {
      authenticated = true;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(envelope(context(permissions))),
      });
      return;
    }
    if (url.pathname === "/api/v1/auth/logout") {
      authenticated = false;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(envelope({})),
      });
      return;
    }
    if (url.pathname === "/api/v1/controller/dashboard") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(
          envelope({
            generatedAt: "2026-08-10T00:00:00Z",
            observationOnly: false,
            version: "contract-fixture",
            services: { controller: { status: "healthy" } },
            capacity: {},
            pools: {},
            instances: {},
            operations: {},
            exceptions: {
              findings: 0,
              failedOperations: 0,
              failedQuarantines: 0,
            },
          }),
        ),
      });
      return;
    }
    if (url.pathname === "/api/v1/controller/operations") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          data: { operations: [] },
          pagination: { page: 1, pageSize: 5, total: 0 },
        }),
      });
      return;
    }
    if (url.pathname === "/api/v1/users") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(
          envelope({
            users: [
              {
                id: userId,
                username: "phase1-user",
                email: "phase1-user@example.invalid",
                nickname: "普通用户",
                status: "active",
                authzVersion: 3,
                passwordChangeRequired: false,
                roles: ["developer"],
              },
            ],
          }),
        ),
      });
      return;
    }
    if (url.pathname === "/api/v1/pool/instances") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(
          envelope({
            instances: [
              {
                id: "ins-android-14",
                displayName: "Android 14 · 研发池",
                androidRelease: "14",
                apiLevel: 34,
                controller: {
                  desired: "running",
                  observed: "available",
                  health: "healthy",
                  publication: "published",
                  observedAt: "2026-08-11T02:30:00.000Z",
                },
                stf: {
                  serial: "127.0.0.1:56000",
                  present: true,
                  ready: true,
                  using: false,
                  ownerLabel: null,
                  observedAt: "2026-08-11T02:30:03.000Z",
                  freshness: "fresh",
                },
                access: { visible: true, controllable: true, reason: null },
                groups: [{ id: "group-dev", name: "研发预约池" }],
                bookings: [],
                activeControlSessionId: null,
              },
            ],
          }),
        ),
      });
      return;
    }
    if (url.pathname === "/api/v1/control-sessions") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(envelope({ sessions: [] })),
      });
      return;
    }
    await route.fulfill({
      status: 404,
      contentType: "application/json",
      body: JSON.stringify(errorEnvelope("USER_NOT_FOUND", "目标不存在")),
    });
  });
}

test("keyboard-only login, direct system route, and logout", async ({
  page,
}) => {
  await mockApi(page, ["dashboard:view", "system:user:list"]);
  await page.goto("/");
  await page.getByLabel("账号").focus();
  await page.keyboard.type("phase1-admin");
  await page.keyboard.press("Tab");
  await page.keyboard.type("correct horse battery staple");
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("heading", { name: "Android 管理工作台" }),
  ).toBeVisible();
  await page.goto("/system/users");
  await expect(page.getByRole("heading", { name: "用户管理" })).toBeVisible();
  await expect(page.getByText("普通用户", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "账户菜单" }).click();
  await page.getByRole("menuitem", { name: "退出登录" }).focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("button", { name: "登录", exact: true }),
  ).toBeVisible();
});

test("direct route remains forbidden without the shared permission", async ({
  page,
}) => {
  let usersRequested = false;
  await mockApi(page, ["dashboard:view"]);
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/v1/users")
      usersRequested = true;
  });
  await page.goto("/");
  await page.getByLabel("账号").fill("phase1-admin");
  await page.getByLabel("密码").fill("correct horse battery staple");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await page.goto("/system/users");
  await expect(
    page.getByRole("heading", { name: "没有查看此页面的权限" }),
  ).toBeVisible();
  expect(usersRequested).toBe(false);
});

test("management remains usable at a 200 percent zoom equivalent", async ({
  page,
}) => {
  await page.setViewportSize({ width: 640, height: 450 });
  await mockApi(page, ["dashboard:view", "system:user:list"]);
  await page.goto("/");
  await page.getByLabel("账号").fill("phase1-admin");
  await page.getByLabel("密码").fill("correct horse battery staple");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await page.goto("/system/users");
  await expect(page.getByRole("heading", { name: "用户管理" })).toBeVisible();
  await expect(page.getByRole("button", { name: "账户菜单" })).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth <=
        document.documentElement.clientWidth,
    ),
  ).toBe(true);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth <=
        document.documentElement.clientWidth,
    ),
  ).toBe(true);
});

test("Phase 3 pool exposes direct device control actions", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockApi(page, [
    "dashboard:view",
    "cloud:instance:list",
    "control:session:list",
    "control:session:open",
  ]);
  await page.goto("/");
  await page.getByLabel("账号").fill("phase1-admin");
  await page.getByLabel("密码").fill("correct horse battery staple");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await page.goto("/cloud/pool");

  await expect(page.getByRole("heading", { name: "设备管理" })).toBeVisible();
  await expect(
    page.getByText("Android 14 · 研发池", { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "连接" })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "操作" })).toBeVisible();
  await expect(page.getByText("事实源采样时间")).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "Android 14 · 研发池" }),
  ).toHaveCount(0);
  await expect(page.getByText("Phase 3 · STF v3.7.9")).toHaveCount(0);

  const tableContainer = page.locator("[data-slot=table]").locator("../..");
  await expect(tableContainer).toHaveClass(/rounded-md/);
});

test("shadcn admin role sheet, create actions, theme, and language stay synchronized", async ({
  page,
}) => {
  await page.goto("/system/roles?preview");
  await expect(page.getByRole("heading", { name: "角色权限" })).toBeVisible();
  await page.getByRole("button", { name: "新建角色" }).click();
  await page.getByLabel("编码").fill("release_manager");
  await page.getByLabel("名称").fill("发布管理员");
  await page.getByRole("button", { name: "创建角色" }).click();
  await expect(page.getByRole("dialog", { name: "新建角色" })).toBeHidden();

  await page.getByRole("button", { name: "打开操作菜单" }).nth(1).click();
  await page.getByRole("menuitem", { name: "编辑角色" }).click();
  await expect(page.getByRole("dialog", { name: "编辑角色" })).toBeVisible();
  await expect(page.getByLabel("名称")).toHaveValue("设备运营");
  await page.getByRole("button", { name: /已选择.*项权限/ }).click();
  await expect(page.getByText("查看工作台")).toBeVisible();
  await expect(page.getByText("dashboard:view", { exact: true })).toBeVisible();
  const permissionViewport = page.locator('[data-slot="scroll-area-viewport"]');
  await permissionViewport.hover();
  await page.mouse.wheel(0, 600);
  await expect
    .poll(() => permissionViewport.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Close" }).click();
  await expect(page.getByRole("dialog", { name: "编辑角色" })).toBeHidden();

  await page.getByRole("button", { name: "主题设置" }).click();
  await expect(page.getByText("调整外观与布局以符合您的偏好。")).toBeVisible();
  await expect(
    page.getByText("Sidebar", { exact: true }).first(),
  ).toBeVisible();
  await expect(page.getByText("Layout", { exact: true })).toBeVisible();
  await expect(page.getByText("Direction", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Floating" }).click();
  await expect(
    page.locator('[data-slot="sidebar"][data-variant="floating"]'),
  ).toBeVisible();
  await page.getByRole("button", { name: "Compact" }).click();
  await expect(
    page.locator('[data-slot="sidebar"][data-state="collapsed"]'),
  ).toHaveAttribute("data-collapsible", "icon");
  await page.getByRole("button", { name: "Right to Left" }).click();
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  expect(
    await page.evaluate(() => ({
      sidebar: localStorage.getItem("redroid-sidebar-variant"),
      layout: localStorage.getItem("redroid-layout"),
      direction: localStorage.getItem("redroid-direction"),
    })),
  ).toEqual({ sidebar: "floating", layout: "compact", direction: "rtl" });
  await page.getByRole("button", { name: "恢复默认" }).click();
  await expect(page.locator("html")).toHaveAttribute("dir", "ltr");
  await expect(
    page.locator('[data-slot="sidebar"][data-variant="inset"]'),
  ).toHaveAttribute("data-state", "expanded");
  await page.getByRole("button", { name: "深色" }).click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(page.locator("html")).toHaveClass(/dark/);

  await page.getByRole("button", { name: "语言" }).click();
  await page.getByRole("menuitem", { name: "English" }).click();
  await expect(page.getByRole("heading", { name: "Roles" })).toBeVisible();
  await page.goto("/system/users?preview");
  await expect(page.getByRole("button", { name: "New user" })).toBeVisible();
  await page.goto("/system/menus?preview");
  await expect(page.getByRole("button", { name: "New menu" })).toBeVisible();
});

test("login width, menu editor, permission catalog, and faceted filters match the template", async ({
  page,
}) => {
  await mockApi(page, ["dashboard:view"]);
  await page.goto("/");
  await expect(page.locator("form")).toBeVisible();
  expect(
    await page
      .locator("form")
      .evaluate(
        (node) =>
          node.closest("[data-slot=card]")?.getBoundingClientRect().width ?? 0,
      ),
  ).toBeGreaterThanOrEqual(360);

  await page.goto("/system/menus?preview");
  await expect(page.getByRole("tab", { name: "权限目录" })).toBeVisible();
  await page.getByRole("tab", { name: "权限目录" }).click();
  await expect(page.getByText("查看工作台")).toBeVisible();
  await expect(page.getByRole("button", { name: "新建权限" })).toBeVisible();
  await page.getByRole("button", { name: "新建权限" }).click();
  await expect(page.getByRole("dialog", { name: "新建权限" })).toBeVisible();
  await expect(page.getByLabel("权限编码")).toBeVisible();
  await page.getByRole("button", { name: "取消" }).click();
  await page.getByRole("tab", { name: "菜单" }).click();
  await page.getByRole("button", { name: "打开操作菜单" }).first().click();
  await page.getByRole("menuitem", { name: "编辑菜单" }).click();
  await expect(page.getByRole("dialog", { name: "编辑菜单" })).toBeVisible();
  await page.keyboard.press("Escape");

  await page.goto("/system/users?preview");
  await expect(page.getByRole("button", { name: "状态" })).toBeVisible();
  await expect(page.getByRole("button", { name: "角色" })).toBeVisible();
});

test("login events render returned rows instead of appearing frozen", async ({
  page,
}) => {
  await mockApi(page, ["dashboard:view", "system:login-log:list"]);
  await page.goto("/");
  await page.getByLabel("账号").fill("phase1-admin");
  await page.getByLabel("密码").fill("correct horse battery staple");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await page.goto("/system/login-events?preview");
  await expect(page.getByText("Chrome / macOS").first()).toBeVisible();
  await expect(page.getByText("admin", { exact: true }).first()).toBeVisible();
});

test("Controller pages preserve lifecycle controls within the reorganized cloud-phone workflow", async ({
  page,
}) => {
  const controllerMethods: string[] = [];
  let savedImageBody: Record<string, unknown> | null = null;
  let removedImageReference = "";
  let proxyCheckBody: Record<string, unknown> | null = null;
  let deletedNetworkId = "";
  let imageBuildBody: Record<string, unknown> | null = null;
  let localImageRemoved = false;
  let purgedInstanceId = "";
  await page.route("**/api/v1/controller/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    controllerMethods.push(request.method());
    let response: unknown;
    if (url.pathname === "/api/v1/controller/dashboard") {
      response = envelope({
        generatedAt: "2026-08-10T00:00:00Z",
        observationOnly: true,
        version: "contract-fixture",
        services: { controller: { status: "healthy" } },
        capacity: {},
        pools: {},
        instances: { available: 1 },
        operations: { running: 0 },
        exceptions: {
          findings: 0,
          failedOperations: 0,
          failedQuarantines: 0,
        },
      });
    } else if (request.method() === "POST" && url.pathname.endsWith("/purge")) {
      purgedInstanceId = url.pathname.split("/").at(-2) ?? "";
      response = envelope({ instanceId: purgedInstanceId, status: "purged" });
    } else if (url.pathname.startsWith("/api/v1/controller/instances")) {
      const instance = {
        id: "ins-one",
        displayName: "Android 14 Lab",
        logicalSerial: "redroid-ins-one",
        desiredState: "running",
        observedState: "available",
        healthState: "healthy",
        publicationState: "published",
        publish: true,
        androidRelease: "14",
        imageId: "android-14",
        adbPort: 56000,
        dataPath: "/srv/redroid/instances/ins-one/data",
        projectId: 20000,
        updatedAt: "2026-08-10T00:00:00Z",
        integration: {
          stf: "unavailable",
          observedAt: "2026-08-10T00:00:00Z",
          source: "controller",
        },
      };
      const stoppedInstance = {
        ...instance,
        id: "ins-stopped",
        displayName: "Android 14 Stopped",
        logicalSerial: "redroid-ins-stopped",
        desiredState: "stopped",
        observedState: "stopped",
        publicationState: "unpublished",
        adbPort: 56001,
        projectId: 20001,
      };
      // A deleted instance keeps its record, and that record still pins the
      // image it ran - which is what purging is for.
      const deletedInstance = {
        ...instance,
        id: "ins-gone",
        displayName: "Android 14 Old",
        logicalSerial: "redroid-ins-gone",
        desiredState: "deleted",
        observedState: "deleted",
        publicationState: "unpublished",
        adbPort: 56002,
        projectId: 20002,
      };
      response = url.pathname.endsWith("/ins-one")
        ? envelope(instance)
        : url.pathname.endsWith("/ins-stopped")
          ? envelope(stoppedInstance)
          : url.pathname.endsWith("/ins-gone")
            ? envelope(deletedInstance)
            : envelope({
                instances: [instance, stoppedInstance, deletedInstance],
              });
    } else if (
      request.method() === "PUT" &&
      url.pathname === "/api/v1/controller/catalog/images/android-14"
    ) {
      savedImageBody = request.postDataJSON() as Record<string, unknown>;
      response = envelope(savedImageBody);
    } else if (url.pathname === "/api/v1/controller/catalog") {
      response = envelope({
        images: [
          {
            id: "android-14",
            name: "Android 14 Pilot",
            androidRelease: "14",
            apiLevel: 34,
            imageDigest: `redroid/redroid@sha256:${"a".repeat(64)}`,
            architecture: "amd64",
            status: "approved",
            instanceCount: 2,
          },
          {
            id: "image-5e1f0000-0000-4000-8000-000000000001",
            name: "Android 15 Spare",
            androidRelease: "15",
            apiLevel: 35,
            imageDigest: `example/other@sha256:${"f".repeat(64)}`,
            architecture: "amd64",
            status: "testing",
            instanceCount: 0,
          },
        ],
        resourceProfiles: [
          {
            id: "standard",
            name: "Medium Phone",
            cpuMillicores: 2000,
            memoryBytes: 4294967296,
            memorySwapBytes: 4294967296,
            pidsLimit: 4096,
            diskBytes: 10737418240,
            inodeLimit: 100000,
            bootProfile: {
              width: 1080,
              height: 2400,
              dpi: 420,
              fps: 60,
              gpuMode: "guest",
            },
            status: "approved",
          },
        ],
        proxyProfiles: [
          {
            id: "office-http",
            name: "办公室出口",
            mode: "http",
            config: { host: "proxy.internal", port: 3128, bypassHosts: [] },
            status: "enabled",
          },
        ],
      });
    } else if (url.pathname === "/api/v1/controller/catalog/gms-payloads") {
      // The upstream matrix as it actually is: MindTheGapps stopped publishing
      // x86_64 after 13.0.0, while arm64 carries one per release.
      response = envelope({
        architectures: {
          x86_64: [
            { androidRelease: "12", version: "12.1.0", pinned: false },
            { androidRelease: "13", version: "13.0.0", pinned: true },
          ],
          "arm64-v8a": [
            { androidRelease: "13", version: "13.0.0", pinned: true },
            { androidRelease: "16", version: "16.0.0", pinned: true },
          ],
        },
        newest: { x86_64: "13.0.0", "arm64-v8a": "16.0.0" },
        // The Controller looks inside the base for libndk_translation.so:
        // reDroid 14 carries it, 16 does not.
        ...(url.searchParams.get("base")
          ? {
              resolution: url.searchParams.get("version")?.startsWith("14")
                ? {
                    base: url.searchParams.get("base"),
                    architecture: "x86_64",
                    androidRelease: "14",
                    translation: true,
                    kind: "translated",
                    version: "14.0.0",
                    payloadArchitecture: "arm64-v8a",
                  }
                : {
                    base: url.searchParams.get("base"),
                    architecture: "x86_64",
                    androidRelease: "16",
                    translation: false,
                    kind: "substitute",
                    version: "13.0.0",
                    payloadArchitecture: "x86_64",
                  },
            }
          : {}),
      });
    } else if (url.pathname === "/api/v1/controller/catalog/image-builds") {
      if (request.method() === "POST") {
        imageBuildBody = request.postDataJSON() as Record<string, unknown>;
        response = envelope({
          tag: "redroid-cloud/redroid:16.0.0-identity-r1",
          base: String(imageBuildBody.base),
          version: "16.0.0",
          revision: 1,
          withGms: true,
          status: "running",
          phase: "fetch_gapps",
          detail: "拉取 MindTheGapps",
          startedAt: "2026-09-16T00:00:00Z",
          updatedAt: "2026-09-16T00:00:00Z",
        });
      } else {
        response = envelope({
          builds: imageBuildBody
            ? [
                {
                  tag: "redroid-cloud/redroid:16.0.0-identity-r1",
                  base: String(imageBuildBody.base),
                  version: "16.0.0",
                  revision: 1,
                  withGms: true,
                  status: "running",
                  phase: "fetch_gapps",
                  detail: "拉取 MindTheGapps",
                  startedAt: "2026-09-16T00:00:00Z",
                  updatedAt: "2026-09-16T00:00:00Z",
                },
              ]
            : [],
        });
      }
    } else if (
      request.method() === "DELETE" &&
      url.pathname.startsWith("/api/v1/controller/catalog/proxy-profiles/")
    ) {
      deletedNetworkId = url.pathname.split("/").pop() ?? "";
      response = envelope({});
    } else if (url.pathname === "/api/v1/controller/catalog/proxy-checks") {
      proxyCheckBody = request.postDataJSON() as Record<string, unknown>;
      response = envelope({
        reachable: false,
        latencyMs: 12,
        target: "www.gstatic.com:443",
        failure: "PROXY_UNREACHABLE",
        detail: "dial tcp 10.0.0.9:3128: connect: connection refused",
        checkedAt: "2026-09-16T00:00:00Z",
      });
    } else if (url.pathname === "/api/v1/controller/catalog/image-candidates") {
      response = envelope({
        candidates: [
          {
            reference: "redroid/redroid:14.0.0-latest",
            digest: `sha256:${"a".repeat(64)}`,
            repository: "redroid/redroid",
            tag: "14.0.0-latest",
            architecture: "amd64",
            os: "linux",
            sizeBytes: 1,
            inferredAndroidRelease: "14",
            inferredApiLevel: 34,
            alreadyCataloged: true,
            importable: false,
          },
          ...(localImageRemoved
            ? []
            : [
                {
                  reference: "redroid/redroid:16.0.0_64only-latest",
                  digest: `sha256:${"b".repeat(64)}`,
                  repository: "redroid/redroid",
                  tag: "16.0.0_64only-latest",
                  architecture: "amd64",
                  os: "linux",
                  sizeBytes: 2,
                  inferredAndroidRelease: "16",
                  inferredApiLevel: 36,
                  alreadyCataloged: false,
                  importable: true,
                },
              ]),
          {
            reference: "grafana/grafana:13.1.3",
            digest: `sha256:${"e".repeat(64)}`,
            repository: "grafana/grafana",
            tag: "13.1.3",
            architecture: "amd64",
            os: "linux",
            sizeBytes: 4,
            alreadyCataloged: false,
            importable: false,
          },
          {
            reference: "redroid-cloud/redroid:14.0.0-identity-gms-r2",
            digest: `sha256:${"d".repeat(64)}`,
            repository: "redroid-cloud/redroid",
            tag: "14.0.0-identity-gms-r2",
            architecture: "amd64",
            os: "linux",
            sizeBytes: 3,
            inferredAndroidRelease: "14",
            inferredApiLevel: 34,
            alreadyCataloged: false,
            importable: true,
          },
        ],
      });
    } else if (
      url.pathname === "/api/v1/controller/catalog/redroid-images/remove"
    ) {
      const body = request.postDataJSON() as { reference: string };
      removedImageReference = body.reference;
      localImageRemoved = true;
      response = envelope({ reference: body.reference, status: "removed" });
    } else if (url.pathname === "/api/v1/controller/catalog/redroid-images") {
      response = envelope({
        images: [
          {
            reference: "redroid/redroid:14.0.0-latest",
            digest: `sha256:${"a".repeat(64)}`,
            repository: "redroid/redroid",
            tag: "14.0.0-latest",
            architecture: "amd64",
            os: "linux",
            sizeBytes: 1,
            lastUpdatedAt: "2026-08-10T00:00:00Z",
            inferredAndroidRelease: "14",
            inferredApiLevel: 34,
            downloadStatus: "downloaded",
            alreadyCataloged: true,
            importable: false,
            downloadedBytes: 1,
            totalBytes: 1,
          },
          {
            reference: "redroid/redroid:16.0.0_64only-latest",
            digest: `sha256:${"b".repeat(64)}`,
            repository: "redroid/redroid",
            tag: "16.0.0_64only-latest",
            architecture: "amd64",
            os: "linux",
            sizeBytes: 2,
            lastUpdatedAt: "2026-08-10T00:00:00Z",
            inferredAndroidRelease: "16",
            inferredApiLevel: 36,
            downloadStatus: localImageRemoved ? "not_downloaded" : "downloaded",
            alreadyCataloged: false,
            importable: true,
          },
          {
            reference: "redroid/redroid:15.0.0_64only-latest",
            digest: `sha256:${"c".repeat(64)}`,
            repository: "redroid/redroid",
            tag: "15.0.0_64only-latest",
            architecture: "amd64",
            os: "linux",
            sizeBytes: 2,
            lastUpdatedAt: "2026-08-10T00:00:00Z",
            inferredAndroidRelease: "15",
            inferredApiLevel: 35,
            downloadStatus: "pulling",
            alreadyCataloged: false,
            importable: false,
            downloadedBytes: 1,
            totalBytes: 10,
          },
        ],
      });
    } else if (url.pathname === "/api/v1/controller/operations/op-one") {
      response = envelope({
        id: "op-one",
        instanceId: "ins-one",
        type: "create",
        status: "succeeded",
        currentStep: "completed",
        stepIndex: 4,
        attempt: 1,
        maxAttempts: 3,
        createdAt: "2026-08-10T00:00:00Z",
        updatedAt: "2026-08-10T00:01:00Z",
      });
    } else if (url.pathname === "/api/v1/controller/quarantines") {
      response = envelope({
        quarantines: [
          {
            id: "q-one",
            operationId: "op-delete",
            instanceId: "ins-old",
            quarantinePath: "/srv/redroid/quarantine/q-one",
            projectId: 20001,
            status: "failed",
            retentionUntil: "2026-08-12T00:00:00Z",
            cleanupAttempt: 3,
            cleanupMaxAttempts: 3,
            lastError: "fixture cleanup failure",
          },
        ],
      });
    } else if (url.pathname === "/api/v1/controller/audit") {
      response = envelope({
        events: [
          {
            id: 1,
            actor: "fixture-operator",
            source: "controller-api",
            action: "instance.create",
            targetType: "instance",
            targetId: "ins-one",
            result: "succeeded",
            event: { operationId: "op-one" },
            createdAt: "2026-08-10T00:01:00Z",
          },
        ],
      });
    } else if (url.pathname === "/api/v1/controller/inventory") {
      response = envelope({
        runId: 7,
        generatedAt: "2026-08-10T00:00:00Z",
        reconciledAt: "2026-08-10T00:01:00Z",
        dockerVersion: "fixture",
        dockerApi: "fixture",
        counts: { managed: 1, findings: 1 },
        containers: [{ id: "container-one", instanceId: "ins-one" }],
        findings: [{ id: "finding-one", type: "orphan" }],
      });
    } else if (url.pathname === "/api/v1/controller/system") {
      response = envelope({
        liveness: { status: "healthy" },
        readiness: { status: "unavailable" },
      });
    } else {
      response = {
        data: {
          operations: [
            {
              id: "op-one",
              instanceId: "ins-one",
              type: "create",
              status: "succeeded",
              currentStep: "completed",
              stepIndex: 4,
              attempt: 1,
              maxAttempts: 3,
              createdAt: "2026-08-10T00:00:00Z",
              updatedAt: "2026-08-10T00:01:00Z",
            },
          ],
        },
        pagination: { page: 1, pageSize: 20, total: 1 },
        meta: { requestId: "req_e2e", correlationId: "cor_e2e" },
      };
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(response),
    });
  });

  await page.goto("/?preview");
  await expect(
    page.getByRole("heading", { name: "Android 管理工作台" }),
  ).toBeVisible();
  await expect(page.getByText("管理流程", { exact: true })).toBeVisible();
  await page.goto("/cloud/instances?preview");
  await expect(page.getByText("Android 14 Lab")).toBeVisible();
  await expect(page.getByRole("combobox", { name: "状态" })).toContainText(
    "运行中",
  );
  await expect(page.getByRole("columnheader", { name: "操作" })).toBeVisible();
  await page.getByRole("button", { name: "新建实例" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  const createDialog = page.getByRole("dialog");
  await expect(
    createDialog.getByRole("heading", { name: "新建 Android 实例" }),
  ).toBeVisible();
  await expect(
    createDialog.getByText("系统镜像", { exact: true }).first(),
  ).toBeVisible();
  await expect(createDialog.getByText("Android 14 Pilot")).toBeVisible();
  await createDialog.getByRole("radio").check();
  await createDialog.getByRole("button", { name: "下一步" }).click();
  await expect(
    createDialog.getByText("机型配置", { exact: true }).last(),
  ).toBeVisible();
  await createDialog.getByRole("radio").check();
  await createDialog.getByRole("button", { name: "下一步" }).click();
  await expect(
    createDialog.getByText("网络配置", { exact: true }).last(),
  ).toBeVisible();
  await expect(createDialog.getByText("启用自动回收")).toBeVisible();
  await expect(
    createDialog.getByText("Android 就绪后发布到平台"),
  ).toBeVisible();
  await createDialog.getByRole("button", { name: "下一步" }).click();
  await expect(createDialog.getByText("手工管理，不自动回收")).toBeVisible();
  await expect(
    createDialog.getByRole("button", { name: "提交创建任务" }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "取消" }).click();
  await page
    .getByRole("textbox", { name: "搜索名称、ID、序列号或镜像…" })
    .fill("missing");
  await expect(page.getByText("没有匹配的实例")).toBeVisible();
  await page.getByRole("button", { name: "重置" }).click();
  await expect(page.getByText("Android 14 Lab")).toBeVisible();
  await page.getByRole("button", { name: "编辑名称 Android 14 Lab" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "编辑实例名称" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "取消" }).click();
  await expect(
    page.getByRole("button", { name: "删除 Android 14 Lab" }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "停止 Android 14 Lab" }),
  ).toBeVisible();
  await page.getByRole("combobox", { name: "状态" }).click();
  await page.getByRole("option", { name: "已停止" }).click();
  await expect(
    page.getByRole("button", { name: "启动 Android 14 Stopped" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "删除 Android 14 Stopped" }).click();
  await expect(
    page.getByRole("alertdialog", { name: "确认删除实例" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "取消" }).click();
  // A deleted record offers purge instead of delete.
  await page.getByRole("combobox", { name: "状态" }).click();
  await page.getByRole("option", { name: "已删除记录" }).click();
  await expect(
    page.getByRole("button", { name: "删除 Android 14 Old" }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "彻底删除 Android 14 Old" }).click();
  const purgeDialog = page.getByRole("alertdialog", {
    name: "彻底删除实例记录",
  });
  await expect(purgeDialog.getByText(/操作记录/)).toBeVisible();
  await expect(
    purgeDialog.getByRole("button", { name: "彻底删除" }),
  ).toBeDisabled();
  await purgeDialog.getByLabel("输入目标 ID 以确认").fill("ins-gone");
  await purgeDialog.getByRole("button", { name: "彻底删除" }).click();
  await expect.poll(() => purgedInstanceId).toBe("ins-gone");
  await page.goto("/cloud/instances/ins-one?preview");
  await expect(
    page.getByRole("heading", { name: "Android 14 Lab" }),
  ).toBeVisible();
  await expect(page.getByText("op-one")).toBeVisible();
  // The image is named, not only identified: the id alone matches nothing an
  // operator can read on the published tab.
  await expect(page.getByText("Android 14 Pilot")).toBeVisible();
  await expect(page.getByText("android-14", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "启动" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "停止" })).toBeEnabled();
  await page.getByRole("button", { name: "停止" }).click();
  await expect(page.getByLabel("输入目标 ID 以确认")).toBeVisible();
  await page.getByRole("button", { name: "取消" }).click();
  // The detail page now shows "设备发布" twice - once on the status track and
  // once in the definition list - so this has to pick one.
  await expect(
    page.getByRole("term").filter({ hasText: "设备发布" }),
  ).toBeVisible();
  await expect(
    page.getByText("自动回收", { exact: true }).first(),
  ).toBeVisible();
  await expect(page.getByText("Control", { exact: true })).toBeHidden();
  await expect(page.getByRole("link", { name: "返回列表" })).toHaveAttribute(
    "href",
    "/cloud/instances",
  );

  await page.goto("/resources/images?preview");
  await expect(
    page.getByRole("heading", { name: "Redroid镜像", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("tab", { name: "发布镜像" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  // Tab order is the pipeline order: published, local stock, local builds, and
  // the upstream release list last.
  await expect(page.getByRole("tab")).toHaveText([
    "发布镜像",
    "原始镜像",
    "本地构建镜像",
    "Redroid版本",
  ]);
  await expect(page.getByRole("tablist")).toHaveCount(1);
  await expect(
    page.getByRole("link", { name: "Android实例", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Redroid镜像", exact: true }).first(),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "硬件配置", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "网络配置", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("standard")).toBeHidden();
  const publishedRow = page
    .getByRole("row")
    .filter({ hasText: "Android 14 Pilot" });
  await expect(
    publishedRow.getByRole("button", { name: "停用" }),
  ).toBeVisible();
  // The record is named by its id and by the tag that carries its digest,
  // not by the digest itself.
  await expect(
    page.getByRole("columnheader", { name: "镜像ID", exact: true }),
  ).toBeVisible();
  await expect(
    publishedRow.getByText("android-14", { exact: true }),
  ).toBeVisible();
  await expect(
    publishedRow.getByText("redroid/redroid:14.0.0-latest"),
  ).toBeVisible();
  await expect(publishedRow.getByText("Android 14 / API 34")).toBeVisible();
  // Delete stays clickable while instances hold the image; the dialog names
  // them and says what to do with each kind.
  await publishedRow
    .getByRole("button", { name: "删除 Android 14 Pilot" })
    .click();
  const blockedDelete = page.getByRole("alertdialog", {
    name: "该镜像仍被实例引用，无法删除",
  });
  await expect(blockedDelete.getByText("Android 14 Lab")).toBeVisible();
  await expect(blockedDelete.getByText("Android 14 Old")).toBeVisible();
  await expect(blockedDelete.getByText(/执行「彻底删除」/)).toBeVisible();
  await expect(
    blockedDelete.getByRole("button", { name: "删除镜像" }),
  ).toBeDisabled();
  await blockedDelete.getByRole("button", { name: "取消" }).click();
  // An unreferenced record is confirmed by typing its id, like every other
  // destructive action - not its free-text name.
  await page
    .getByRole("row")
    .filter({ hasText: "Android 15 Spare" })
    .getByRole("button", { name: "删除 Android 15 Spare" })
    .click();
  const spareDelete = page.getByRole("alertdialog", {
    name: "删除镜像库记录",
  });
  await expect(spareDelete.getByText("「Android 15 Spare」")).toBeVisible();
  await spareDelete.getByLabel("输入目标 ID 以确认").fill("Android 15 Spare");
  await expect(
    spareDelete.getByRole("button", { name: "删除镜像" }),
  ).toBeDisabled();
  await spareDelete
    .getByLabel("输入目标 ID 以确认")
    .fill("image-5e1f0000-0000-4000-8000-000000000001");
  await expect(
    spareDelete.getByRole("button", { name: "删除镜像" }),
  ).toBeEnabled();
  await spareDelete.getByRole("button", { name: "取消" }).click();
  await publishedRow
    .getByRole("button", { name: "编辑 Android 14 Pilot" })
    .click();
  const imageEditor = page.getByRole("dialog");
  await expect(imageEditor.getByLabel("镜像名称")).toHaveValue(
    "Android 14 Pilot",
  );
  await expect(imageEditor.getByText("镜像 ID", { exact: true })).toHaveCount(
    0,
  );
  await expect(
    imageEditor.getByText("名称可以修改；ID 用于实例关联，创建后保持不变。"),
  ).toHaveCount(0);
  await expect(imageEditor.locator('[data-slot="dialog-body"]')).toHaveCSS(
    "overflow-y",
    "auto",
  );
  await imageEditor.getByLabel("镜像名称").fill("Android 14 Release");
  await imageEditor.getByRole("button", { name: "保存" }).click();
  const imageSaveConfirmation = page.getByRole("alertdialog", {
    name: "确认保存redroid镜像",
  });
  await expect(imageSaveConfirmation).toBeVisible();
  await imageSaveConfirmation.getByRole("button", { name: "确认保存" }).click();
  await expect(imageEditor).toHaveCount(0);
  expect(savedImageBody).toMatchObject({
    id: "android-14",
    name: "Android 14 Release",
  });
  await expect(page.getByRole("button", { name: "手工添加" })).toHaveClass(
    /bg-primary/,
  );

  // Blocking a published image is a status change behind a confirmation.
  await publishedRow.getByRole("button", { name: "停用" }).click();
  const blockDialog = page.getByRole("alertdialog", { name: "停用镜像" });
  await expect(blockDialog).toBeVisible();
  await blockDialog.getByRole("button", { name: "停用" }).click();
  await expect.poll(() => savedImageBody?.status).toBe("blocked");

  await page.getByRole("tab", { name: "原始镜像" }).click();
  // Neither the self-built image nor another service's image belongs here.
  await expect(
    page.getByText("redroid-cloud/redroid:14.0.0-identity-gms-r2"),
  ).toBeHidden();
  await expect(page.getByText("grafana/grafana:13.1.3")).toBeHidden();

  // A local image a published record pins cannot be cleared - but the button is
  // still clickable, and the dialog is where the reason shows up.
  const pinnedRow = page
    .getByRole("row")
    .filter({ hasText: "redroid/redroid:14.0.0-latest" });
  await pinnedRow.getByRole("button", { name: "清除本机镜像" }).click();
  const blockedClear = page.getByRole("alertdialog", {
    name: "该镜像正被占用，无法清除",
  });
  await expect(blockedClear).toBeVisible();
  await expect(
    blockedClear.getByRole("button", { name: "清除镜像" }),
  ).toBeDisabled();
  await blockedClear.getByRole("button", { name: "取消" }).click();
  // Published records are edited and deleted on the published tab only.
  await expect(pinnedRow.getByRole("button", { name: /^编辑/ })).toHaveCount(0);
  await expect(
    pinnedRow.getByRole("button", { name: /删除镜像库记录/ }),
  ).toHaveCount(0);

  // Building runs on the host and answers immediately; the tag it will produce
  // is shown before anything is started.
  await pinnedRow.getByRole("button", { name: "构建指纹镜像" }).click();
  const buildDialog = page.getByRole("dialog");
  // The host already carries 14.0.0-identity-gms-r2, so the suggested revision
  // is one past it: reusing r2 would overwrite an image someone may be running.
  await expect(buildDialog.getByLabel("修订号")).toHaveValue("3");

  await expect(
    buildDialog.getByText("redroid-cloud/redroid:14.0.0-identity-r3"),
  ).toBeVisible();
  await buildDialog.getByLabel("修订号").fill("5");
  await expect(
    buildDialog.getByText("redroid-cloud/redroid:14.0.0-identity-r5"),
  ).toBeVisible();
  // This base is x86_64 and MindTheGapps publishes nothing for Android 14 on
  // that architecture - but the image carries NDK translation, so the arm64
  // 14.0.0 payload is a version match and needs no mismatch consent.
  await buildDialog.getByText("同时构建 GMS 镜像").click();
  await expect(buildDialog.getByText(/将使用 14\.0\.0-arm64/)).toBeVisible();
  await expect(buildDialog.getByText(/建议机型内存 ≥ 4/)).toBeVisible();
  await expect(buildDialog.getByText(/我知道这是版本错配/)).toHaveCount(0);
  await expect(
    buildDialog.getByRole("button", { name: "开始构建" }),
  ).toBeEnabled();
  await buildDialog.getByRole("button", { name: "取消" }).click();

  // reDroid 16 has no translation library, so the old rule stands: the
  // substitute needs an explicit decision.
  await page
    .getByRole("row")
    .filter({ hasText: "redroid/redroid:16.0.0_64only-latest" })
    .getByRole("button", { name: "构建指纹镜像" })
    .click();
  const substituteDialog = page.getByRole("dialog");
  await substituteDialog.getByText("同时构建 GMS 镜像").click();
  await expect(
    substituteDialog.getByText(/没有发布 Android 16 的x86_64/),
  ).toBeVisible();
  await expect(substituteDialog.getByText(/没有 ARM 转译库/)).toBeVisible();
  await expect(
    substituteDialog.getByRole("button", { name: "开始构建" }),
  ).toBeDisabled();
  await substituteDialog.getByText(/我知道这是版本错配/).click();
  await expect(
    substituteDialog.getByRole("button", { name: "开始构建" }),
  ).toBeEnabled();
  await substituteDialog.getByRole("button", { name: "取消" }).click();

  const removableVersion = page
    .getByRole("row")
    .filter({ hasText: "redroid/redroid:16.0.0_64only-latest" });
  await removableVersion.getByRole("button", { name: "导入镜像库" }).click();
  const importEditor = page.getByRole("dialog");
  await expect(importEditor.getByLabel("Android 版本")).toHaveAttribute(
    "readonly",
  );
  await expect(importEditor.getByLabel("API 等级")).toHaveAttribute("readonly");
  await expect(importEditor.getByLabel("固定镜像 digest")).toHaveAttribute(
    "readonly",
  );
  await expect(importEditor.getByLabel("最低内核版本")).toHaveAttribute(
    "readonly",
  );
  await importEditor.getByRole("button", { name: "取消" }).click();
  await removableVersion.getByRole("button", { name: "清除本机镜像" }).click();
  await page
    .getByRole("alertdialog", { name: "清除本机 Docker 镜像" })
    .getByRole("button", { name: "清除镜像" })
    .click();
  await expect
    .poll(() => removedImageReference)
    .toBe("redroid/redroid:16.0.0_64only-latest");

  // The version tab now only discovers and downloads: no local image rows, no
  // import and no clearing.
  await page.getByRole("tab", { name: "Redroid版本" }).click();
  await expect(
    page.getByRole("columnheader", { name: "下载状态", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("redroid/redroid:14.0.0-latest").first(),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "导入镜像库" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "清除本机镜像" })).toHaveCount(
    0,
  );
  await expect(
    page
      .getByRole("row")
      .filter({ hasText: "redroid/redroid:16.0.0_64only-latest" })
      .getByRole("button", { name: "下载镜像" }),
  ).toBeVisible();

  await page.getByRole("tab", { name: "本地构建镜像" }).click();
  await expect(page.getByText("grafana/grafana:13.1.3")).toBeHidden();
  await expect(page.getByText("构建任务")).toHaveCount(0);
  const selfBuiltRow = page
    .getByRole("row")
    .filter({ hasText: "redroid-cloud/redroid:14.0.0-identity-gms-r2" });
  await expect(selfBuiltRow.getByText("指纹 + GMS")).toBeVisible();
  await expect(
    selfBuiltRow.getByRole("button", { name: "导入镜像库" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /删除镜像库记录|^编辑/ }),
  ).toHaveCount(0);
  await expect(page.getByText("redroid/redroid:14.0.0-latest")).toBeHidden();

  await page.goto("/resources/versions?preview");
  await expect(page).toHaveURL(/\/resources\/images\?.*view=versions/);
  await expect(
    page.getByRole("heading", { name: "Redroid镜像", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "下载镜像", exact: true }),
  ).toHaveClass(/bg-primary/);
  await expect(page.getByRole("button", { name: "取消下载" })).toHaveClass(
    /bg-primary/,
  );
  await page.goto("/resources/specs?preview");
  await expect(page.getByRole("heading", { name: "硬件配置" })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "新建硬件配置" }),
  ).toBeVisible();
  await expect(
    page.getByText("硬件配置参照 Android Studio 机型预置"),
  ).toBeVisible();
  await expect(
    page.getByRole("columnheader", { name: "机型", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Medium Phone", { exact: true })).toBeVisible();
  await expect(page.getByText("standard", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "编辑 Medium Phone" }).click();
  const hardwareEditor = page.getByRole("dialog");
  await expect(hardwareEditor.getByLabel("机型名称")).toHaveValue(
    "Medium Phone",
  );
  await expect(
    hardwareEditor.getByText("机型 ID", { exact: true }),
  ).toHaveCount(0);
  await expect(hardwareEditor.locator('[data-slot="dialog-body"]')).toHaveCSS(
    "overflow-y",
    "auto",
  );
  const modelName = hardwareEditor.getByLabel("机型名称");
  await modelName.fill("");
  await modelName.pressSequentially("Pixel 10", { delay: 10 });
  await expect(modelName).toHaveValue("Pixel 10");
  await page.getByRole("button", { name: "取消" }).click();
  await page.goto("/resources/networks?preview");
  await expect(
    page.getByRole("heading", { name: "网络配置", exact: true }),
  ).toBeVisible();
  // The check reports on the upstream, and the reason has to be readable
  // without opening the network tab.
  const networkRow = page.getByRole("row").filter({ hasText: "office-http" });
  // 检测 is the last control on the row: its result widens the cell, and a
  // control that grows in the middle shifts every icon after it.
  const networkActions = networkRow.getByRole("button");
  await expect(networkActions.last()).toHaveText(/检测/);
  await networkRow.getByRole("button", { name: "检测" }).click();
  await expect(networkRow.getByText("不可用")).toBeVisible();
  await expect(networkRow.getByText(/连不上代理地址/)).toBeVisible();
  expect(proxyCheckBody).toMatchObject({
    mode: "http",
    host: "proxy.internal",
    port: 3128,
  });
  // A profile nothing references can be deleted; the dialog says what stops it
  // when something does.
  await networkRow.getByRole("button", { name: "删除 办公室出口" }).click();
  const networkDeleteDialog = page.getByRole("alertdialog", {
    name: "删除网络配置",
  });
  await expect(networkDeleteDialog).toBeVisible();
  await networkDeleteDialog.getByRole("button", { name: "删除配置" }).click();
  await expect.poll(() => deletedNetworkId).toBe("office-http");

  // The id is generated, never typed: it is what instances reference, so a
  // hand-written one becomes a second name that can never be corrected.
  await page.getByRole("button", { name: "新建网络配置" }).click();
  const networkEditor = page.getByRole("dialog");
  await expect(networkEditor.getByLabel("配置 ID")).toHaveAttribute("readonly");
  await expect(networkEditor.getByLabel("配置 ID")).toHaveValue(
    /^net-[0-9a-f-]{36}$/,
  );
  await expect(networkEditor.getByLabel("配置名称")).toHaveValue("");
  await networkEditor.getByRole("button", { name: "取消" }).click();

  await page.goto("/ops/tasks?preview");
  await expect(page.getByText("op-one")).toBeVisible();
  await expect(page.getByText("共 1 条，显示最近 1 条。")).toBeVisible();
  await expect(page.getByRole("button", { name: "下一页" })).toBeDisabled();
  await page.goto("/ops/tasks/op-one?preview");
  await expect(page.getByRole("heading", { name: "创建" })).toBeVisible();
  await expect(page.getByText("completed")).toBeVisible();
  await page.goto("/ops/cleanup?preview");
  await expect(page.getByText("q-one", { exact: true })).toBeVisible();
  await expect(page.getByText("fixture cleanup failure")).toBeVisible();
  await page.goto("/ops/controller-audit?preview");
  await expect(page.getByText("fixture-operator")).toBeVisible();
  await page.goto("/ops/inventory?preview");
  await expect(page.getByText("finding-one")).toBeVisible();
  await page.goto("/ops/system?preview");
  await expect(page.getByRole("heading", { name: "系统状态" })).toBeVisible();
  await expect(page.getByText("清单异常", { exact: true })).toBeVisible();
  expect(controllerMethods.length).toBeGreaterThanOrEqual(10);
  // DELETE joined the set when network profiles became deletable.
  expect(new Set(controllerMethods)).toEqual(
    new Set(["GET", "POST", "PUT", "DELETE"]),
  );
});
