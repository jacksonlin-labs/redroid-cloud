import {
  apiFetch,
  idempotencyKey,
  operationQuery,
  type Operation,
  type OperationPage,
} from "@/features/controller/ported/lib/api";
import type { OperationFilters } from "./schema";

export function listOperations(filters: OperationFilters, offset: number) {
  const pageSize = 100;
  return apiFetch<OperationPage>(
    `/api/v1/controller/operations${operationQuery({
      status: filters.status,
      type: filters.type,
      instanceId: filters.instanceId,
      page: Math.floor(offset / pageSize) + 1,
      pageSize,
    })}`,
  );
}

export function getOperation(operationId: string) {
  return apiFetch<Operation>(
    `/api/v1/controller/operations/${encodeURIComponent(operationId)}`,
  );
}

export function cancelOperation(operationId: string, csrfToken: string) {
  return apiFetch<void>(
    `/api/v1/controller/operations/${encodeURIComponent(operationId)}/cancel`,
    {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey("web-cancel") },
    },
    csrfToken,
  );
}
