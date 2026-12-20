import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { type AuthContext } from "@redroid/shared";

import { getSession, logout } from "./api.js";
import { AppShell } from "./components/layout/app-shell.js";
import { ChangePasswordForm } from "./features/auth/change-password-form.js";
import { LoginForm } from "./features/auth/login-form.js";
import {
  ForbiddenPage,
  MenusPage,
  permissionForPath,
  RolesPage,
  UsersPage,
} from "./features/system/system-pages.js";
import {
  AuditEventsPage,
  LoginEventsPage,
} from "./features/system/event-pages.js";
import { ControllerRoute } from "./features/controller/ported/routes.js";
import { OverviewPage } from "./features/dashboard/overview-page.js";
import {
  AdbConnectionsPage,
  BookingsPage,
  ControlSessionsPage,
  GroupsPage,
  InstancePoolPage,
} from "./features/phase3/phase3-pages.js";
import { ControlSessionKeepalive } from "./features/phase3/control-session-keepalive.js";
import { AutomationJobsPage } from "./features/automation/jobs-page.js";
import { AgentRunsPage } from "./features/automation/agent-runs-page.js";
import { AgentModelsPage } from "./features/automation/agent-models-page.js";
import { ApiTokensPage } from "./features/account/api-tokens-page.js";
import { AutomationSchedulesPage } from "./features/automation/schedules-page.js";
import { AutomationScriptsPage } from "./features/automation/scripts-page.js";
import { RemoteWorkspace } from "./features/workspace/remote-workspace.js";
import { LicensePage } from "./features/license/license-page.js";
import { MobileAccessPage } from "./features/mobile-access/mobile-access-page.js";

const CurrentPage = ({ context }: { context: AuthContext }) => {
  const path = window.location.pathname;
  if (path === "/account/password")
    return (
      <ChangePasswordForm
        context={context}
        onChanged={() => window.location.assign("/")}
      />
    );
  const requiredPermission = permissionForPath(path);
  if (
    !requiredPermission ||
    !context.profile.permissions.includes(requiredPermission)
  )
    return <ForbiddenPage />;
  if (path === "/") return <OverviewPage context={context} />;
  if (path === "/system/users") return <UsersPage context={context} />;
  if (path === "/system/roles") return <RolesPage context={context} />;
  if (path === "/system/menus") return <MenusPage context={context} />;
  if (path === "/system/audit") return <AuditEventsPage />;
  if (path === "/system/login-events") return <LoginEventsPage />;
  if (path === "/system/license") return <LicensePage context={context} />;
  if (path === "/system/mobile") return <MobileAccessPage context={context} />;
  if (path === "/cloud/pool") return <InstancePoolPage context={context} />;
  if (path === "/cloud/groups") return <GroupsPage context={context} />;
  if (path === "/cloud/bookings") return <BookingsPage />;
  if (path === "/control/sessions")
    return <ControlSessionsPage context={context} />;
  const workspaceMatch = path.match(/^\/workspace\/([0-9a-f-]{36})$/i);
  if (workspaceMatch?.[1])
    return <RemoteWorkspace context={context} sessionId={workspaceMatch[1]} />;
  if (path === "/cloud/adb") return <AdbConnectionsPage context={context} />;
  if (path === "/account/api-tokens")
    return <ApiTokensPage context={context} />;
  if (path === "/automation/jobs" || path.startsWith("/automation/jobs/"))
    return <AutomationJobsPage context={context} />;
  if (
    path === "/automation/agent-runs" ||
    path.startsWith("/automation/agent-runs/")
  )
    return <AgentRunsPage context={context} />;
  if (path === "/automation/scripts" || path.startsWith("/automation/scripts/"))
    return <AutomationScriptsPage context={context} />;
  if (path === "/automation/schedules")
    return <AutomationSchedulesPage context={context} />;
  if (path === "/automation/agent-models")
    return <AgentModelsPage context={context} />;
  if (
    path.startsWith("/cloud/instances") ||
    path.startsWith("/resources/") ||
    path.startsWith("/ops/")
  )
    return <ControllerRoute context={context} />;
  return <ForbiddenPage />;
};

export function App() {
  const { t } = useTranslation();
  const [context, setContext] = useState<AuthContext | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    void getSession()
      .then(setContext)
      .catch(() => setContext(null))
      .finally(() => setLoading(false));
  }, []);

  if (loading)
    return (
      <main
        className="grid min-h-svh place-items-center text-sm text-muted-foreground"
        aria-live="polite"
      >
        {t("common.loadingApp")}
      </main>
    );
  if (!context) return <LoginForm onAuthenticated={setContext} />;
  if (context.session.passwordChangeRequired)
    return (
      <ChangePasswordForm
        context={context}
        onChanged={() => setContext(null)}
      />
    );
  return (
    <AppShell
      context={context}
      onLogout={async () => {
        await logout(context.csrfToken);
        setContext(null);
      }}
    >
      <ControlSessionKeepalive context={context} />
      <CurrentPage context={context} />
    </AppShell>
  );
}
