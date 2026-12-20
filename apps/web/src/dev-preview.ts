import {
  ALL_PERMISSION_CODES,
  PERMISSIONS,
  type AuthContext,
} from "@redroid/shared";

const ids = {
  admin: "00000000-0000-4000-8000-000000000001",
  operator: "00000000-0000-4000-8000-000000000002",
  viewer: "00000000-0000-4000-8000-000000000003",
  session: "00000000-0000-4000-8000-000000000010",
  dashboard: "00000000-0000-4000-8000-000000000101",
  system: "00000000-0000-4000-8000-000000000102",
  users: "00000000-0000-4000-8000-000000000103",
  roles: "00000000-0000-4000-8000-000000000104",
  menus: "00000000-0000-4000-8000-000000000105",
  audit: "00000000-0000-4000-8000-000000000106",
  loginLogs: "00000000-0000-4000-8000-000000000107",
  license: "00000000-0000-4000-8000-000000000121",
  mobile: "00000000-0000-4000-8000-000000000122",
  pool: "00000000-0000-4000-8000-000000000108",
  groups: "00000000-0000-4000-8000-000000000109",
  bookings: "00000000-0000-4000-8000-000000000110",
  instances: "00000000-0000-4000-8000-000000000111",
  images: "00000000-0000-4000-8000-000000000112",
  specs: "00000000-0000-4000-8000-000000000118",
  networks: "00000000-0000-4000-8000-000000000119",
  devices: "00000000-0000-4000-8000-000000000120",
  sessions: "00000000-0000-4000-8000-000000000114",
  tasks: "00000000-0000-4000-8000-000000000115",
  cleanup: "00000000-0000-4000-8000-000000000116",
  superRole: "00000000-0000-4000-8000-000000000201",
  operatorRole: "00000000-0000-4000-8000-000000000202",
};

const navigation = [
  {
    id: ids.dashboard,
    type: "page" as const,
    nameKey: "nav.dashboard",
    path: "/",
    icon: "dashboard",
    permissionCode: PERMISSIONS.DASHBOARD_VIEW,
    activeMatch: null,
    children: [],
  },
  {
    id: ids.pool,
    type: "page" as const,
    nameKey: "nav.pool",
    path: "/cloud/pool",
    icon: "smartphone",
    permissionCode: PERMISSIONS.CLOUD_INSTANCE_LIST,
    activeMatch: "/cloud/pool",
    children: [],
  },
  {
    id: ids.groups,
    type: "page" as const,
    nameKey: "nav.groups",
    path: "/cloud/groups",
    icon: "layers",
    permissionCode: PERMISSIONS.CLOUD_GROUP_LIST,
    activeMatch: "/cloud/groups",
    children: [],
  },
  {
    id: ids.bookings,
    type: "page" as const,
    nameKey: "nav.bookings",
    path: "/cloud/bookings",
    icon: "calendar",
    permissionCode: PERMISSIONS.CLOUD_BOOKING_LIST,
    activeMatch: "/cloud/bookings",
    children: [],
  },
  {
    id: ids.instances,
    type: "page" as const,
    nameKey: "nav.instances",
    path: "/cloud/instances",
    icon: "smartphone",
    permissionCode: PERMISSIONS.CLOUD_INSTANCE_LIST,
    activeMatch: "/cloud/instances",
    children: [],
  },
  {
    id: ids.images,
    type: "page" as const,
    nameKey: "nav.images",
    path: "/resources/images",
    icon: "layers",
    permissionCode: PERMISSIONS.CATALOG_IMAGE_LIST,
    activeMatch: "/resources/images",
    children: [],
  },
  {
    id: ids.specs,
    type: "page" as const,
    nameKey: "nav.specs",
    path: "/resources/specs",
    icon: "cpu",
    permissionCode: PERMISSIONS.CATALOG_SPEC_LIST,
    activeMatch: "/resources/specs",
    children: [],
  },
  {
    id: ids.networks,
    type: "page" as const,
    nameKey: "nav.networks",
    path: "/resources/networks",
    icon: "network",
    permissionCode: PERMISSIONS.CATALOG_NETWORK_LIST,
    activeMatch: "/resources/networks",
    children: [],
  },
  {
    id: ids.devices,
    type: "page" as const,
    nameKey: "nav.devices",
    path: "/resources/devices",
    icon: "fingerprint",
    permissionCode: PERMISSIONS.CATALOG_DEVICE_LIST,
    activeMatch: "/resources/devices",
    children: [],
  },
  {
    id: ids.sessions,
    type: "page" as const,
    nameKey: "nav.controlSessions",
    path: "/control/sessions",
    icon: "radio",
    permissionCode: PERMISSIONS.CONTROL_SESSION_LIST,
    activeMatch: "/control/sessions",
    children: [],
  },
  {
    id: ids.tasks,
    type: "page" as const,
    nameKey: "nav.operations",
    path: "/ops/tasks",
    icon: "tasks",
    permissionCode: PERMISSIONS.OPS_OPERATION_LIST,
    activeMatch: "/ops/tasks",
    children: [],
  },
  {
    id: ids.cleanup,
    type: "page" as const,
    nameKey: "nav.cleanup",
    path: "/ops/cleanup",
    icon: "cleanup",
    permissionCode: PERMISSIONS.OPS_CLEANUP_LIST,
    activeMatch: "/ops/cleanup",
    children: [],
  },
  {
    id: ids.system,
    type: "group" as const,
    nameKey: "nav.system",
    path: null,
    icon: null,
    permissionCode: null,
    activeMatch: null,
    children: [
      {
        id: ids.users,
        type: "page" as const,
        nameKey: "nav.users",
        path: "/system/users",
        icon: "users",
        permissionCode: PERMISSIONS.SYSTEM_USER_LIST,
        activeMatch: "/system/users",
        children: [],
      },
      {
        id: ids.roles,
        type: "page" as const,
        nameKey: "nav.roles",
        path: "/system/roles",
        icon: "roles",
        permissionCode: PERMISSIONS.SYSTEM_ROLE_LIST,
        activeMatch: "/system/roles",
        children: [],
      },
      {
        id: ids.menus,
        type: "page" as const,
        nameKey: "nav.menus",
        path: "/system/menus",
        icon: "menus",
        permissionCode: PERMISSIONS.SYSTEM_MENU_LIST,
        activeMatch: "/system/menus",
        children: [],
      },
      {
        id: ids.audit,
        type: "page" as const,
        nameKey: "nav.audit",
        path: "/system/audit",
        icon: "audit",
        permissionCode: PERMISSIONS.SYSTEM_AUDIT_LIST,
        activeMatch: "/system/audit",
        children: [],
      },
      {
        id: ids.loginLogs,
        type: "page" as const,
        nameKey: "nav.loginLogs",
        path: "/system/login-events",
        icon: "login",
        permissionCode: PERMISSIONS.SYSTEM_LOGIN_LOG_LIST,
        activeMatch: "/system/login-events",
        children: [],
      },
      {
        id: ids.license,
        type: "page" as const,
        nameKey: "nav.license",
        path: "/system/license",
        icon: "license",
        permissionCode: PERMISSIONS.SYSTEM_LICENSE_VIEW,
        activeMatch: "/system/license",
        children: [],
      },
      {
        id: ids.mobile,
        type: "page" as const,
        nameKey: "nav.mobile",
        path: "/system/mobile",
        icon: "smartphone",
        permissionCode: PERMISSIONS.SYSTEM_MOBILE_MANAGE,
        activeMatch: "/system/mobile",
        children: [],
      },
    ],
  },
];

const context: AuthContext = {
  profile: {
    id: ids.admin,
    username: "admin",
    email: "admin@local.invalid",
    nickname: "平台管理员",
    status: "active",
    roles: ["super_admin"],
    permissions: [...ALL_PERMISSION_CODES],
    authzVersion: 3,
  },
  session: {
    id: ids.session,
    state: "active",
    createdAt: "2026-08-09T09:00:00.000Z",
    lastSeenAt: "2026-08-09T13:00:00.000Z",
    idleExpiresAt: "2030-08-09T14:00:00.000Z",
    absoluteExpiresAt: "2030-08-09T17:00:00.000Z",
    authzVersion: 3,
    recentAuthenticationAt: "2026-08-09T09:00:00.000Z",
    passwordChangeRequired: false,
  },
  csrfToken: "preview-csrf-token-preview-csrf-token-preview-0000",
  navigation,
};

const users = [
  {
    id: ids.admin,
    username: "admin",
    email: "admin@local.invalid",
    nickname: "平台管理员",
    status: "active",
    authzVersion: 3,
    passwordChangeRequired: false,
    roles: ["super_admin"],
  },
  {
    id: ids.operator,
    username: "operator",
    email: "operator@local.invalid",
    nickname: "设备运营",
    status: "active",
    authzVersion: 2,
    passwordChangeRequired: false,
    roles: ["operator"],
  },
  {
    id: ids.viewer,
    username: "viewer",
    email: "viewer@local.invalid",
    nickname: "只读成员",
    status: "disabled",
    authzVersion: 1,
    passwordChangeRequired: false,
    roles: [],
  },
];

const roles = [
  {
    id: ids.superRole,
    code: "super_admin",
    name: "超级管理员",
    description: "拥有统一平台全部权限",
    status: "active",
    protected: true,
    permissionCodes: [...ALL_PERMISSION_CODES],
  },
  {
    id: ids.operatorRole,
    code: "operator",
    name: "设备运营",
    description: "负责日常设备和任务运营",
    status: "active",
    protected: false,
    permissionCodes: [PERMISSIONS.DASHBOARD_VIEW, PERMISSIONS.SYSTEM_USER_LIST],
  },
];

const menus = navigation
  .flatMap((item) => [item, ...item.children])
  .map((item, sort) => ({
    id: item.id,
    parentId: navigation.some((parent) =>
      parent.children.some((child) => child.id === item.id),
    )
      ? ids.system
      : null,
    type: item.type,
    nameKey: item.nameKey,
    path: item.path,
    permissionCode: item.permissionCode,
    sort,
    visible: true,
  }));

export function devPreviewResponse(
  path: string,
  init?: RequestInit,
): unknown | undefined {
  if (
    !import.meta.env.DEV ||
    typeof window === "undefined" ||
    !new URLSearchParams(window.location.search).has("preview")
  )
    return undefined;
  if (path === "/api/v1/auth/session") return { data: context };
  const method = init?.method ?? "GET";
  if (path === "/api/v1/users" && method === "POST") {
    const input = JSON.parse(String(init?.body ?? "{}")) as Record<
      string,
      unknown
    >;
    return {
      data: {
        id: "00000000-0000-4000-8000-000000000011",
        username: input.username,
        email: input.email,
        nickname: input.nickname ?? null,
        status: "active",
        authzVersion: 1,
        passwordChangeRequired: false,
        roles: [],
      },
    };
  }
  if (path === "/api/v1/users") return { data: { users } };
  if (path === "/api/v1/roles" && method === "POST") {
    const input = JSON.parse(String(init?.body ?? "{}")) as Record<
      string,
      unknown
    >;
    return {
      data: {
        id: "00000000-0000-4000-8000-000000000211",
        code: input.code,
        name: input.name,
        description: input.description ?? null,
        status: "active",
        protected: false,
        permissionCodes: input.permissionCodes ?? [],
      },
    };
  }
  if (path === "/api/v1/roles") return { data: { roles } };
  if (path === "/api/v1/permissions" && method === "POST") {
    const input = JSON.parse(String(init?.body ?? "{}")) as Record<
      string,
      unknown
    >;
    return {
      data: {
        id: "00000000-0000-4000-8000-000000000411",
        code: input.code,
        name: input.name,
        description: input.description ?? null,
        protected: false,
      },
    };
  }
  if (path === "/api/v1/permissions")
    return {
      data: {
        permissions: ALL_PERMISSION_CODES.map((code, index) => ({
          id: `00000000-0000-4000-8000-${String(500000000000 + index)}`,
          code,
          name: code,
          description: null,
          protected: true,
        })),
      },
    };
  if (path === "/api/v1/menus" && method === "POST") {
    const input = JSON.parse(String(init?.body ?? "{}")) as Record<
      string,
      unknown
    >;
    return {
      data: {
        id: "00000000-0000-4000-8000-000000000111",
        parentId: input.parentId ?? null,
        type: input.type,
        nameKey: input.nameKey,
        path: input.path ?? null,
        permissionCode: input.permissionCode ?? null,
        sort: input.sort ?? 0,
        visible: input.visible ?? true,
      },
    };
  }
  if (path === "/api/v1/menus") return { data: { menus } };
  if (path === "/api/v1/audit-events")
    return {
      data: {
        events: [
          {
            id: "00000000-0000-4000-8000-000000000301",
            occurredAt: "2026-08-09T13:02:00.000Z",
            actorLabel: "admin",
            source: "web",
            action: "system.role.updated",
            targetType: "role",
            targetId: ids.operatorRole,
            result: "succeeded",
            correlationId: "cor_preview_role",
            metadata: { changedFields: ["permissionCodes"], affectedUsers: 1 },
          },
          {
            id: "00000000-0000-4000-8000-000000000302",
            occurredAt: "2026-08-09T12:58:00.000Z",
            actorLabel: "admin",
            source: "web",
            action: "auth.login",
            targetType: "session",
            targetId: ids.session,
            result: "succeeded",
            correlationId: "cor_preview_login",
            metadata: {},
          },
        ],
      },
    };
  if (path === "/api/v1/login-events")
    return {
      data: {
        events: [
          {
            id: 2,
            occurredAt: "2026-08-09T12:58:00.000Z",
            userLabel: "admin",
            result: "succeeded",
            errorCode: null,
            requestId: "req_preview_ok",
            correlationId: "cor_preview_ok",
            userAgentSummary: "Chrome / macOS",
          },
          {
            id: 1,
            occurredAt: "2026-08-09T12:54:00.000Z",
            userLabel: null,
            result: "failed",
            errorCode: "INVALID_CREDENTIALS",
            requestId: "req_preview_fail",
            correlationId: "cor_preview_fail",
            userAgentSummary: "Chrome / macOS",
          },
        ],
      },
    };
  return undefined;
}
