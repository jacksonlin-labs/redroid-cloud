import { z } from "zod";

const operationStatuses = [
  "queued",
  "running",
  "retry",
  "succeeded",
  "failed",
  "canceled",
] as const;
const operationTypes = [
  "create",
  "start",
  "stop",
  "reset",
  "rebuild",
  "reconfigure",
  "delete",
  "reclaim",
] as const;

export const operationFilterSchema = z.object({
  instanceId: z.string(),
  status: z.enum(["", ...operationStatuses]),
  type: z.enum(["", ...operationTypes]),
});

export type OperationFilters = z.infer<typeof operationFilterSchema>;
export type OperationFilterInput = z.input<typeof operationFilterSchema>;

export const defaultOperationFilters: OperationFilters = {
  instanceId: "",
  status: "",
  type: "",
};
