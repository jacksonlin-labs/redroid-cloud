import {
  apiFetch,
  idempotencyKey,
  type Catalog,
  type Dashboard,
  type Instance,
  type InstanceConfigurationPatch,
  type OperationPage,
  type OperationTicket,
  type ProvisionResult,
  type ReconfigureResult,
} from "@/features/controller/ported/lib/api";
import { withoutRetiredServices } from "@/features/controller/ported/lib/dashboard";
import type { CreateInstanceValues, InstanceNameValues } from "./schema";

export function listInstances() {
  return apiFetch<{ instances: Instance[] }>("/api/v1/controller/instances");
}

export function getInstance(instanceId: string) {
  return apiFetch<Instance>(
    `/api/v1/controller/instances/${encodeURIComponent(instanceId)}`,
  );
}

export function listInstanceOperations(instanceId: string) {
  return apiFetch<OperationPage>(
    `/api/v1/controller/operations?instanceId=${encodeURIComponent(instanceId)}&page=1&pageSize=20`,
  );
}

export function getDashboard() {
  return apiFetch<Dashboard>("/api/v1/controller/dashboard").then(
    withoutRetiredServices,
  );
}

export function getCatalog() {
  return apiFetch<Catalog>("/api/v1/controller/catalog");
}

export function createInstance(
  values: CreateInstanceValues,
  csrfToken: string,
) {
  return apiFetch<ProvisionResult>(
    "/api/v1/controller/instances",
    {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey("web-create") },
      body: JSON.stringify(values),
    },
    csrfToken,
  );
}

export function renameInstance(
  instanceId: string,
  values: InstanceNameValues,
  expectedUpdatedAt: string,
  csrfToken: string,
) {
  return apiFetch<Instance>(
    `/api/v1/controller/instances/${encodeURIComponent(instanceId)}`,
    {
      method: "PATCH",
      headers: { "Idempotency-Key": idempotencyKey("web-rename") },
      body: JSON.stringify({ ...values, expectedUpdatedAt }),
    },
    csrfToken,
  );
}

export function reconfigureInstance(
  instanceId: string,
  patch: InstanceConfigurationPatch,
  expectedUpdatedAt: string,
  csrfToken: string,
) {
  return apiFetch<ReconfigureResult>(
    `/api/v1/controller/instances/${encodeURIComponent(instanceId)}/configuration`,
    {
      method: "PATCH",
      headers: { "Idempotency-Key": idempotencyKey("web-reconfigure") },
      body: JSON.stringify({
        expectedUpdatedAt,
        acknowledgeImpact: true,
        patch,
      }),
    },
    csrfToken,
  );
}

export function deleteInstance(
  instanceId: string,
  expectedUpdatedAt: string,
  csrfToken: string,
) {
  return apiFetch<OperationTicket>(
    `/api/v1/controller/instances/${encodeURIComponent(instanceId)}/actions/delete`,
    {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey("web-delete") },
      body: JSON.stringify({
        expectedUpdatedAt,
        confirm: instanceId,
        acknowledgeDataLoss: true,
      }),
    },
    csrfToken,
  );
}

/**
 * Removes a deleted instance's record and its operation history, which is
 * what frees the catalog image it referenced.
 */
export function purgeInstance(
  instanceId: string,
  expectedUpdatedAt: string,
  csrfToken: string,
) {
  return apiFetch<{ instanceId: string; status: "purged" }>(
    `/api/v1/controller/instances/${encodeURIComponent(instanceId)}/purge`,
    {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey("web-purge") },
      body: JSON.stringify({ expectedUpdatedAt, confirm: instanceId }),
    },
    csrfToken,
  );
}

export type InstanceAction =
  "start" | "stop" | "reset" | "rebuild" | "delete" | "renew";

export function actionInstance(
  instanceId: string,
  action: InstanceAction,
  expectedUpdatedAt: string,
  csrfToken: string,
) {
  if (action === "renew") {
    return apiFetch<Instance>(
      `/api/v1/controller/instances/${encodeURIComponent(instanceId)}/lease/renew`,
      {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey("web-renew") },
        body: JSON.stringify({ ttlSeconds: 7200, expectedUpdatedAt }),
      },
      csrfToken,
    );
  }
  return apiFetch<OperationTicket>(
    `/api/v1/controller/instances/${encodeURIComponent(instanceId)}/actions/${action}`,
    {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey(`web-${action}`) },
      body: JSON.stringify({
        expectedUpdatedAt,
        ...(action === "start" ? {} : { confirm: instanceId }),
        ...(["reset", "rebuild", "delete"].includes(action)
          ? { acknowledgeDataLoss: true }
          : {}),
        ...(action === "rebuild" ? { resetData: false } : {}),
      }),
    },
    csrfToken,
  );
}
