import type { NavigationItem } from "@redroid/shared";

const hiddenNavigationPaths = new Set([
  "/account/api-tokens",
  "/account/adb-keys",
  "/system/settings",
  "/help",
  "/ops/tasks",
  "/ops/cleanup",
  "/ops/controller-audit",
  "/control/sessions",
  "/resources/versions",
]);

const groupDefinitions = [
  {
    id: "10000000-0000-4000-8000-000000000001",
    nameKey: "nav.deviceUse",
    icon: "smartphone",
    // ADB public keys sit here rather than under the account menu: the only
    // reason to register one is to reach a cloud phone over remote debugging,
    // and a key that is not registered is the usual cause of an `adb connect`
    // failing to authenticate.
    // ADB connections sit here rather than under the account menu: the only
    // reason to register a key or open an endpoint is to reach a cloud phone.
    // The endpoint list, the keys and the settings that govern them are one
    // page now, so this is the single entry for all three.
    paths: ["/cloud/pool", "/cloud/adb", "/cloud/groups", "/cloud/bookings"],
  },
  {
    id: "10000000-0000-4000-8000-000000000004",
    nameKey: "nav.automation",
    icon: "bot",
    paths: [
      "/automation/scripts",
      "/automation/jobs",
      "/automation/schedules",
      "/automation/agent-runs",
      "/automation/agent-models",
    ],
  },
  {
    id: "10000000-0000-4000-8000-000000000002",
    nameKey: "nav.resourceManagement",
    icon: "layers",
    paths: [
      "/cloud/instances",
      "/resources/images",
      "/resources/specs",
      "/resources/networks",
      "/resources/devices",
    ],
  },
] as const;

function flattenNavigation(navigation: NavigationItem[]): NavigationItem[] {
  return navigation.flatMap((item) => [
    item,
    ...flattenNavigation(item.children),
  ]);
}

function projectedItem(item: NavigationItem): NavigationItem {
  return { ...item, children: [] };
}

/**
 * The API navigation remains the permission-filtered source of truth. This
 * projection only reorganizes authorized pages around the two actual jobs:
 * using a cloud phone and maintaining the resources behind it.
 *
 * Task history, cleanup records and control-session ledgers stay reachable
 * from their related instance/workspace screens, but are intentionally not
 * first-level destinations.
 */
export function projectNavigation(
  navigation: NavigationItem[],
): NavigationItem[] {
  const flat = flattenNavigation(navigation);
  const byPath = new Map(
    flat
      .filter((item): item is NavigationItem & { path: string } => !!item.path)
      .map((item) => [item.path, item]),
  );
  const consumed = new Set<string>();
  const dashboard = byPath.get("/");
  if (dashboard) consumed.add("/");

  const businessGroups = groupDefinitions.flatMap((definition) => {
    const children = definition.paths.flatMap((path) => {
      const item = byPath.get(path);
      if (!item) return [];
      consumed.add(path);
      return [projectedItem(item)];
    });
    if (!children.length) return [];
    return [
      {
        id: definition.id,
        type: "group" as const,
        nameKey: definition.nameKey,
        path: null,
        icon: definition.icon,
        permissionCode: null,
        activeMatch: null,
        children,
      },
    ];
  });

  const systemSource = flat.find(
    (item) => item.type === "group" && item.nameKey === "nav.system",
  );
  const systemPaths = [
    "/system/users",
    "/system/roles",
    "/system/menus",
    "/system/audit",
    "/system/login-events",
    "/system/license",
    "/system/mobile",
  ];
  const systemChildren = systemPaths.flatMap((path) => {
    const item = byPath.get(path);
    if (!item) return [];
    consumed.add(path);
    return [projectedItem(item)];
  });
  const systemGroup = systemChildren.length
    ? ({
        id: systemSource?.id ?? "10000000-0000-4000-8000-000000000003",
        type: "group",
        nameKey: "nav.system",
        path: null,
        icon: systemSource?.icon ?? "settings",
        permissionCode: null,
        activeMatch: null,
        children: systemChildren,
      } satisfies NavigationItem)
    : null;

  const remaining = flat
    .filter(
      (item) =>
        item.type !== "group" &&
        item.path &&
        !consumed.has(item.path) &&
        !hiddenNavigationPaths.has(item.path),
    )
    .map(projectedItem);

  return [
    ...(dashboard ? [projectedItem(dashboard)] : []),
    ...businessGroups,
    ...remaining,
    ...(systemGroup ? [systemGroup] : []),
  ];
}
