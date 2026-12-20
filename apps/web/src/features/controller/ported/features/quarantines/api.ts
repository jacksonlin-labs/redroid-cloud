import {
  apiFetch,
  idempotencyKey,
  type Quarantine,
} from "@/features/controller/ported/lib/api";

export function listQuarantines(status: string) {
  return apiFetch<{ quarantines: Quarantine[] }>(
    `/api/v1/controller/quarantines${status ? `?status=${encodeURIComponent(status)}` : ""}`,
  );
}

export function requeueQuarantine(quarantineId: string, csrfToken: string) {
  return apiFetch<void>(
    `/api/v1/controller/quarantines/${encodeURIComponent(quarantineId)}/requeue`,
    {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey("web-requeue") },
      body: JSON.stringify({
        confirm: quarantineId,
        resetFailureBudget: true,
      }),
    },
    csrfToken,
  );
}
