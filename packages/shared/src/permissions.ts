import { z } from "zod";

export const PERMISSIONS = {
  DASHBOARD_VIEW: "dashboard:view",

  CLOUD_INSTANCE_LIST: "cloud:instance:list",
  CLOUD_INSTANCE_VIEW: "cloud:instance:view",
  CLOUD_INSTANCE_CREATE: "cloud:instance:create",
  CLOUD_INSTANCE_RENAME: "cloud:instance:rename",
  CLOUD_INSTANCE_RECONFIGURE: "cloud:instance:reconfigure",
  CLOUD_INSTANCE_START: "cloud:instance:start",
  CLOUD_INSTANCE_STOP: "cloud:instance:stop",
  CLOUD_INSTANCE_RESET: "cloud:instance:reset",
  CLOUD_INSTANCE_REBUILD: "cloud:instance:rebuild",
  CLOUD_INSTANCE_DELETE: "cloud:instance:delete",
  CLOUD_INSTANCE_RENEW: "cloud:instance:renew",

  CLOUD_GROUP_LIST: "cloud:group:list",
  CLOUD_GROUP_VIEW: "cloud:group:view",
  CLOUD_GROUP_CREATE: "cloud:group:create",
  CLOUD_GROUP_UPDATE: "cloud:group:update",
  CLOUD_GROUP_DELETE: "cloud:group:delete",
  CLOUD_GROUP_MANAGE_DEVICES: "cloud:group:manage-devices",
  CLOUD_GROUP_MANAGE_MEMBERS: "cloud:group:manage-members",
  CLOUD_GROUP_MANAGE_SCHEDULE: "cloud:group:manage-schedule",

  CLOUD_BOOKING_LIST: "cloud:booking:list",
  CLOUD_BOOKING_CREATE: "cloud:booking:create",
  CLOUD_BOOKING_UPDATE: "cloud:booking:update",
  CLOUD_BOOKING_DELETE: "cloud:booking:delete",

  CONTROL_SESSION_LIST: "control:session:list",
  CONTROL_SESSION_OPEN: "control:session:open",
  CONTROL_SESSION_RELEASE_OWN: "control:session:release-own",
  CONTROL_SESSION_RELEASE_ANY: "control:session:release-any",
  CONTROL_SCREEN_VIEW: "control:screen:view",
  CONTROL_INPUT_SEND: "control:input:send",
  CONTROL_CLIPBOARD_READ: "control:clipboard:read",
  CONTROL_CLIPBOARD_WRITE: "control:clipboard:write",
  CONTROL_URL_NAVIGATE: "control:url:navigate",
  CONTROL_SCREENSHOT_CAPTURE: "control:screenshot:capture",
  CONTROL_SCREENSHOT_DOWNLOAD: "control:screenshot:download",
  CONTROL_APP_LIST: "control:app:list",
  CONTROL_APP_INSTALL: "control:app:install",
  CONTROL_APP_LAUNCH: "control:app:launch",
  CONTROL_APP_STOP: "control:app:stop",
  CONTROL_APP_UNINSTALL: "control:app:uninstall",
  CONTROL_APP_REVOKE_PERMISSION: "control:app:revoke-permission",
  CONTROL_APP_CLEAR_DATA: "control:app:clear-data",
  CONTROL_SHELL_USE: "control:shell:use",
  CONTROL_LOGCAT_VIEW: "control:logcat:view",
  CONTROL_LOGCAT_EXPORT: "control:logcat:export",
  CONTROL_FILE_LIST: "control:file:list",
  CONTROL_FILE_DOWNLOAD: "control:file:download",
  CONTROL_FILE_UPLOAD: "control:file:upload",
  CONTROL_REMOTE_ADB_CREATE: "control:remote-adb:create",
  CONTROL_REMOTE_ADB_REVOKE: "control:remote-adb:revoke",
  CONTROL_PORT_FORWARD_LIST: "control:port-forward:list",
  CONTROL_PORT_FORWARD_UPDATE: "control:port-forward:update",
  CONTROL_DEVICE_REBOOT: "control:device:reboot",
  CONTROL_AUTOMATION_STORE_ACCOUNT: "control:automation:store-account",
  CONTROL_AUTOMATION_DEVICE_SETTINGS: "control:automation:device-settings",
  CONTROL_INFO_VIEW: "control:info:view",

  AUTOMATION_SCRIPT_LIST: "automation:script:list",
  AUTOMATION_SCRIPT_VIEW: "automation:script:view",
  AUTOMATION_SCRIPT_CREATE: "automation:script:create",
  AUTOMATION_SCRIPT_UPDATE: "automation:script:update",
  AUTOMATION_SCRIPT_DELETE: "automation:script:delete",
  AUTOMATION_SCRIPT_PUBLISH: "automation:script:publish",
  AUTOMATION_JOB_RUN: "automation:job:run",
  AUTOMATION_JOB_VIEW: "automation:job:view",
  AUTOMATION_JOB_CANCEL: "automation:job:cancel",
  AUTOMATION_JOB_PREEMPT: "automation:job:preempt",
  AUTOMATION_ACTION_SHELL: "automation:action:shell",
  AUTOMATION_SCHEDULE_MANAGE: "automation:schedule:manage",
  AUTOMATION_ARTIFACT_DOWNLOAD: "automation:artifact:download",
  AUTOMATION_WEBHOOK_MANAGE: "automation:webhook:manage",
  AGENT_RUN: "agent:run",
  AGENT_RUN_VIEW: "agent:run:view",
  AGENT_MODEL_MANAGE: "agent:model:manage",

  CATALOG_IMAGE_LIST: "catalog:image:list",
  CATALOG_IMAGE_DISCOVER: "catalog:image:discover",
  CATALOG_IMAGE_PULL: "catalog:image:pull",
  CATALOG_IMAGE_CREATE: "catalog:image:create",
  CATALOG_IMAGE_UPDATE: "catalog:image:update",
  CATALOG_SPEC_LIST: "catalog:spec:list",
  CATALOG_SPEC_CREATE: "catalog:spec:create",
  CATALOG_SPEC_UPDATE: "catalog:spec:update",
  CATALOG_NETWORK_LIST: "catalog:network:list",
  CATALOG_NETWORK_CREATE: "catalog:network:create",
  CATALOG_NETWORK_UPDATE: "catalog:network:update",
  // Device profiles get their own codes rather than riding on catalog:spec:*.
  // Editing which phone an instance claims to be is a different decision from
  // editing how much memory it gets, and it has to be grantable separately.
  CATALOG_DEVICE_LIST: "catalog:device:list",
  CATALOG_DEVICE_UPDATE: "catalog:device:update",

  OPS_OPERATION_LIST: "ops:operation:list",
  OPS_OPERATION_VIEW: "ops:operation:view",
  OPS_OPERATION_CANCEL: "ops:operation:cancel",
  OPS_CLEANUP_LIST: "ops:cleanup:list",
  OPS_CLEANUP_REQUEUE: "ops:cleanup:requeue",
  OPS_RECONCILE_RUN: "ops:reconcile:run",

  SYSTEM_USER_LIST: "system:user:list",
  SYSTEM_USER_CREATE: "system:user:create",
  SYSTEM_USER_UPDATE: "system:user:update",
  SYSTEM_USER_DISABLE: "system:user:disable",
  SYSTEM_USER_DELETE: "system:user:delete",
  SYSTEM_USER_RESET_PASSWORD: "system:user:reset-password",
  SYSTEM_USER_ASSIGN_ROLE: "system:user:assign-role",
  SYSTEM_ROLE_LIST: "system:role:list",
  SYSTEM_ROLE_CREATE: "system:role:create",
  SYSTEM_ROLE_UPDATE: "system:role:update",
  SYSTEM_ROLE_ASSIGN_PERMISSION: "system:role:assign-permission",
  SYSTEM_MENU_LIST: "system:menu:list",
  SYSTEM_MENU_CREATE: "system:menu:create",
  SYSTEM_MENU_UPDATE: "system:menu:update",
  SYSTEM_SETTING_LIST: "system:setting:list",
  SYSTEM_SETTING_UPDATE: "system:setting:update",
  SYSTEM_API_TOKEN_LIST: "system:api-token:list",
  SYSTEM_API_TOKEN_CREATE: "system:api-token:create",
  SYSTEM_API_TOKEN_REVOKE: "system:api-token:revoke",
  SYSTEM_ADB_KEY_LIST: "system:adb-key:list",
  SYSTEM_ADB_KEY_CREATE: "system:adb-key:create",
  SYSTEM_AUDIT_LIST: "system:audit:list",
  SYSTEM_LOGIN_LOG_LIST: "system:login-log:list",
  SYSTEM_LICENSE_VIEW: "system:license:view",
  SYSTEM_LICENSE_MANAGE: "system:license:manage",
  SYSTEM_MOBILE_MANAGE: "system:mobile:manage",
} as const;

export type BuiltInPermissionCode =
  (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

export const ALL_PERMISSION_CODES = Object.freeze(
  Object.values(PERMISSIONS),
) as readonly [BuiltInPermissionCode, ...BuiltInPermissionCode[]];

export const permissionCodeSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(
    /^(dashboard:view|agent:run|[a-z][a-z0-9-]*:[a-z][a-z0-9-]*:[a-z][a-z0-9-]*)$/,
    "权限编码必须为 domain:resource:action",
  );

export type PermissionCode = z.infer<typeof permissionCodeSchema>;

/**
 * The permission catalog as an operator meets it: the console's navigation,
 * then the page each permission gates. The role editor and the menu page's
 * permission tab both render this, so a code sits next to the screen it
 * unlocks rather than under an internal `domain:resource` grouping that no
 * page shows.
 *
 * Every built-in code appears exactly once (asserted in contracts.test.ts).
 * Entries without a `path` are capabilities with no sidebar entry of their
 * own: the remote workspace is opened from the device list, and API tokens
 * are used by the CLI and MCP clients.
 */
export type PermissionCatalogPage = {
  key: string;
  nameKey: string;
  path: string | null;
  codes: readonly BuiltInPermissionCode[];
};

export type PermissionCatalogSection = {
  key: string;
  nameKey: string;
  pages: readonly PermissionCatalogPage[];
};

const P = PERMISSIONS;

export const PERMISSION_CATALOG: readonly PermissionCatalogSection[] = [
  {
    key: "dashboard",
    nameKey: "nav.dashboard",
    pages: [
      {
        key: "dashboard",
        nameKey: "nav.dashboard",
        path: "/",
        codes: [P.DASHBOARD_VIEW],
      },
    ],
  },
  {
    key: "device-use",
    nameKey: "nav.deviceUse",
    pages: [
      {
        key: "pool",
        nameKey: "nav.pool",
        path: "/cloud/pool",
        codes: [P.CONTROL_SESSION_OPEN, P.CONTROL_SESSION_RELEASE_OWN],
      },
      {
        key: "workspace",
        nameKey: "permissions.pages.workspace",
        path: null,
        codes: [
          P.CONTROL_SCREEN_VIEW,
          P.CONTROL_INPUT_SEND,
          P.CONTROL_CLIPBOARD_READ,
          P.CONTROL_CLIPBOARD_WRITE,
          P.CONTROL_URL_NAVIGATE,
          P.CONTROL_SCREENSHOT_CAPTURE,
          P.CONTROL_SCREENSHOT_DOWNLOAD,
          P.CONTROL_APP_LIST,
          P.CONTROL_APP_INSTALL,
          P.CONTROL_APP_LAUNCH,
          P.CONTROL_APP_STOP,
          P.CONTROL_APP_UNINSTALL,
          P.CONTROL_APP_REVOKE_PERMISSION,
          P.CONTROL_APP_CLEAR_DATA,
          P.CONTROL_SHELL_USE,
          P.CONTROL_LOGCAT_VIEW,
          P.CONTROL_LOGCAT_EXPORT,
          P.CONTROL_FILE_LIST,
          P.CONTROL_FILE_DOWNLOAD,
          P.CONTROL_FILE_UPLOAD,
          P.CONTROL_PORT_FORWARD_LIST,
          P.CONTROL_PORT_FORWARD_UPDATE,
          P.CONTROL_DEVICE_REBOOT,
          P.CONTROL_AUTOMATION_STORE_ACCOUNT,
          P.CONTROL_AUTOMATION_DEVICE_SETTINGS,
          P.CONTROL_INFO_VIEW,
        ],
      },
      {
        key: "adb",
        nameKey: "nav.adbConnections",
        path: "/cloud/adb",
        codes: [
          P.CONTROL_REMOTE_ADB_CREATE,
          P.CONTROL_REMOTE_ADB_REVOKE,
          P.SYSTEM_ADB_KEY_LIST,
          P.SYSTEM_ADB_KEY_CREATE,
        ],
      },
      {
        key: "groups",
        nameKey: "nav.groups",
        path: "/cloud/groups",
        codes: [
          P.CLOUD_GROUP_LIST,
          P.CLOUD_GROUP_VIEW,
          P.CLOUD_GROUP_CREATE,
          P.CLOUD_GROUP_UPDATE,
          P.CLOUD_GROUP_DELETE,
          P.CLOUD_GROUP_MANAGE_DEVICES,
          P.CLOUD_GROUP_MANAGE_MEMBERS,
          P.CLOUD_GROUP_MANAGE_SCHEDULE,
        ],
      },
      {
        key: "bookings",
        nameKey: "nav.bookings",
        path: "/cloud/bookings",
        codes: [
          P.CLOUD_BOOKING_LIST,
          P.CLOUD_BOOKING_CREATE,
          P.CLOUD_BOOKING_UPDATE,
          P.CLOUD_BOOKING_DELETE,
        ],
      },
      {
        key: "control-sessions",
        nameKey: "nav.controlSessions",
        path: "/control/sessions",
        codes: [P.CONTROL_SESSION_LIST, P.CONTROL_SESSION_RELEASE_ANY],
      },
    ],
  },
  {
    key: "automation",
    nameKey: "nav.automation",
    pages: [
      {
        key: "scripts",
        nameKey: "nav.automationScripts",
        path: "/automation/scripts",
        codes: [
          P.AUTOMATION_SCRIPT_LIST,
          P.AUTOMATION_SCRIPT_VIEW,
          P.AUTOMATION_SCRIPT_CREATE,
          P.AUTOMATION_SCRIPT_UPDATE,
          P.AUTOMATION_SCRIPT_DELETE,
          P.AUTOMATION_SCRIPT_PUBLISH,
        ],
      },
      {
        key: "jobs",
        nameKey: "nav.automationJobs",
        path: "/automation/jobs",
        codes: [
          P.AUTOMATION_JOB_RUN,
          P.AUTOMATION_JOB_VIEW,
          P.AUTOMATION_JOB_CANCEL,
          P.AUTOMATION_JOB_PREEMPT,
          P.AUTOMATION_ACTION_SHELL,
          P.AUTOMATION_ARTIFACT_DOWNLOAD,
        ],
      },
      {
        key: "schedules",
        nameKey: "nav.automationSchedules",
        path: "/automation/schedules",
        codes: [P.AUTOMATION_SCHEDULE_MANAGE],
      },
      {
        key: "webhooks",
        nameKey: "permissions.pages.automationWebhooks",
        path: null,
        codes: [P.AUTOMATION_WEBHOOK_MANAGE],
      },
      {
        key: "agent-runs",
        nameKey: "nav.agentRuns",
        path: "/automation/agent-runs",
        codes: [P.AGENT_RUN, P.AGENT_RUN_VIEW],
      },
      {
        key: "agent-models",
        nameKey: "permissions.pages.agentModels",
        path: null,
        codes: [P.AGENT_MODEL_MANAGE],
      },
    ],
  },
  {
    key: "resource-management",
    nameKey: "nav.resourceManagement",
    pages: [
      {
        key: "instances",
        nameKey: "nav.instances",
        path: "/cloud/instances",
        codes: [
          P.CLOUD_INSTANCE_LIST,
          P.CLOUD_INSTANCE_VIEW,
          P.CLOUD_INSTANCE_CREATE,
          P.CLOUD_INSTANCE_RENAME,
          P.CLOUD_INSTANCE_RECONFIGURE,
          P.CLOUD_INSTANCE_START,
          P.CLOUD_INSTANCE_STOP,
          P.CLOUD_INSTANCE_RESET,
          P.CLOUD_INSTANCE_REBUILD,
          P.CLOUD_INSTANCE_DELETE,
          P.CLOUD_INSTANCE_RENEW,
        ],
      },
      {
        key: "images",
        nameKey: "nav.images",
        path: "/resources/images",
        codes: [
          P.CATALOG_IMAGE_LIST,
          P.CATALOG_IMAGE_DISCOVER,
          P.CATALOG_IMAGE_PULL,
          P.CATALOG_IMAGE_CREATE,
          P.CATALOG_IMAGE_UPDATE,
        ],
      },
      {
        key: "specs",
        nameKey: "nav.specs",
        path: "/resources/specs",
        codes: [
          P.CATALOG_SPEC_LIST,
          P.CATALOG_SPEC_CREATE,
          P.CATALOG_SPEC_UPDATE,
        ],
      },
      {
        key: "networks",
        nameKey: "nav.networks",
        path: "/resources/networks",
        codes: [
          P.CATALOG_NETWORK_LIST,
          P.CATALOG_NETWORK_CREATE,
          P.CATALOG_NETWORK_UPDATE,
        ],
      },
      {
        key: "devices",
        nameKey: "nav.devices",
        path: "/resources/devices",
        codes: [P.CATALOG_DEVICE_LIST, P.CATALOG_DEVICE_UPDATE],
      },
      {
        key: "operations",
        nameKey: "nav.operations",
        path: "/ops/tasks",
        codes: [
          P.OPS_OPERATION_LIST,
          P.OPS_OPERATION_VIEW,
          P.OPS_OPERATION_CANCEL,
        ],
      },
      {
        key: "cleanup",
        nameKey: "nav.cleanup",
        path: "/ops/cleanup",
        codes: [P.OPS_CLEANUP_LIST, P.OPS_CLEANUP_REQUEUE, P.OPS_RECONCILE_RUN],
      },
    ],
  },
  {
    key: "system",
    nameKey: "nav.system",
    pages: [
      {
        key: "users",
        nameKey: "nav.users",
        path: "/system/users",
        codes: [
          P.SYSTEM_USER_LIST,
          P.SYSTEM_USER_CREATE,
          P.SYSTEM_USER_UPDATE,
          P.SYSTEM_USER_DISABLE,
          P.SYSTEM_USER_DELETE,
          P.SYSTEM_USER_RESET_PASSWORD,
          P.SYSTEM_USER_ASSIGN_ROLE,
        ],
      },
      {
        key: "roles",
        nameKey: "nav.roles",
        path: "/system/roles",
        codes: [
          P.SYSTEM_ROLE_LIST,
          P.SYSTEM_ROLE_CREATE,
          P.SYSTEM_ROLE_UPDATE,
          P.SYSTEM_ROLE_ASSIGN_PERMISSION,
        ],
      },
      {
        key: "menus",
        nameKey: "nav.menus",
        path: "/system/menus",
        codes: [P.SYSTEM_MENU_LIST, P.SYSTEM_MENU_CREATE, P.SYSTEM_MENU_UPDATE],
      },
      {
        key: "audit",
        nameKey: "nav.audit",
        path: "/system/audit",
        codes: [P.SYSTEM_AUDIT_LIST],
      },
      {
        key: "login-logs",
        nameKey: "nav.loginLogs",
        path: "/system/login-events",
        codes: [P.SYSTEM_LOGIN_LOG_LIST],
      },
      {
        key: "settings",
        nameKey: "permissions.pages.settings",
        path: null,
        codes: [P.SYSTEM_SETTING_LIST, P.SYSTEM_SETTING_UPDATE],
      },
      {
        key: "license",
        nameKey: "nav.license",
        path: "/system/license",
        codes: [P.SYSTEM_LICENSE_VIEW, P.SYSTEM_LICENSE_MANAGE],
      },
      {
        key: "mobile",
        nameKey: "nav.mobile",
        path: "/system/mobile",
        codes: [P.SYSTEM_MOBILE_MANAGE],
      },
      {
        key: "api-tokens",
        nameKey: "permissions.pages.apiTokens",
        path: null,
        codes: [
          P.SYSTEM_API_TOKEN_LIST,
          P.SYSTEM_API_TOKEN_CREATE,
          P.SYSTEM_API_TOKEN_REVOKE,
        ],
      },
    ],
  },
];
