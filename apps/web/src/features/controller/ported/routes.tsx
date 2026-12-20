import type { AuthContext } from "@redroid/shared";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";

import { AuditPage } from "./features/audit";
import { CatalogPage } from "./features/catalog";
import { InstanceDetailPage, InstancesPage } from "./features/instances";
import { OperationDetailPage, OperationsPage } from "./features/operations";
import { QuarantinesPage } from "./features/quarantines";
import { ControllerSessionProvider } from "./session";

export function ControllerRoute({ context }: { context: AuthContext }) {
  return (
    <ControllerSessionProvider
      csrfToken={context.csrfToken}
      permissions={context.profile.permissions}
    >
      <main
        id="content"
        className="flex flex-1 flex-col px-4 py-6 @7xl/content:mx-auto @7xl/content:w-full @7xl/content:max-w-7xl"
      >
        <Routes>
          <Route path="/cloud/instances" element={<InstancesPage />} />
          <Route
            path="/cloud/instances/new"
            element={<InstancesPage initialCreateOpen />}
          />
          <Route path="/cloud/instances/:id" element={<InstanceDetailPage />} />
          <Route path="/ops/tasks" element={<OperationsPage />} />
          <Route path="/ops/tasks/:id" element={<OperationDetailPage />} />
          <Route path="/resources/images" element={<CatalogPage />} />
          <Route
            path="/resources/versions"
            element={<LegacyRedroidVersionsRedirect />}
          />
          <Route path="/resources/specs" element={<CatalogPage />} />
          <Route path="/resources/networks" element={<CatalogPage />} />
          <Route path="/resources/devices" element={<CatalogPage />} />
          <Route path="/ops/cleanup" element={<QuarantinesPage />} />
          <Route path="/ops/controller-audit" element={<AuditPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
    </ControllerSessionProvider>
  );
}

function LegacyRedroidVersionsRedirect() {
  const location = useLocation();
  const search = new URLSearchParams(location.search);
  search.set("view", "versions");
  return <Navigate to={`/resources/images?${search.toString()}`} replace />;
}
