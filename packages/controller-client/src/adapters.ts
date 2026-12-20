import type { OperationPage } from "./schemas.js";

export interface PageRequest {
  page: number;
  pageSize: number;
}
export interface OffsetPageRequest {
  limit: number;
  offset: number;
}
export const toOffsetPage = ({
  page,
  pageSize,
}: PageRequest): OffsetPageRequest => ({
  limit: pageSize,
  offset: Math.max(0, page - 1) * pageSize,
});
export const fromOperationPage = (value: OperationPage) => ({
  data: value.operations,
  pagination: {
    page: Math.floor(value.offset / value.limit) + 1,
    pageSize: value.limit,
    total: value.total,
  },
});

export const operationTerminal = (status: string): boolean =>
  ["succeeded", "failed", "canceled"].includes(status);

export const CONTROLLER_ERROR_MAP: Readonly<Record<string, string>> =
  Object.freeze({
    INSTANCE_NOT_FOUND: "INSTANCE_NOT_FOUND",
    CAPACITY_EXHAUSTED: "CAPACITY_EXHAUSTED",
    CATALOG_IN_USE: "CATALOG_IN_USE",
    CATALOG_NOT_FOUND: "CATALOG_NOT_FOUND",
    IMAGE_ALREADY_CATALOGED: "IMAGE_ALREADY_CATALOGED",
    IMAGE_REMOVE_CONFLICT: "IMAGE_REMOVE_CONFLICT",
    IMAGE_PULL_NOT_RUNNING: "IMAGE_PULL_NOT_RUNNING",
    INSTANCE_BUSY: "INSTANCE_BUSY",
    INSTANCE_CLEANUP_PENDING: "INSTANCE_CLEANUP_PENDING",
    STATE_CONFLICT: "LIFECYCLE_CONFLICT",
    IDEMPOTENCY_CONFLICT: "IDEMPOTENCY_CONFLICT",
    OPERATION_NOT_FOUND: "CONTROLLER_OPERATION_FAILED",
  });
export const mapControllerErrorCode = (code: string): string =>
  CONTROLLER_ERROR_MAP[code] ?? "CONTROLLER_OPERATION_FAILED";
