import {
  apiFetch,
  type AuditEvent,
} from "@/features/controller/ported/lib/api";

export function listAuditEvents() {
  return apiFetch<{ events: AuditEvent[] }>(
    "/api/v1/controller/audit?limit=500",
  );
}
