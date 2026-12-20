import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { operationTerminal } from "@/features/controller/ported/lib/api";
import { queryKeys } from "@/features/controller/ported/lib/query-keys";
import { useSession } from "@/features/controller/ported/session";
import i18n from "@/i18n";
import { cancelOperation, getOperation, listOperations } from "./api";
import type { OperationFilters } from "./schema";

export function useOperationsQuery(filters: OperationFilters, offset: number) {
  return useQuery({
    queryKey: queryKeys.operations(
      filters.status,
      filters.type,
      filters.instanceId,
      offset,
    ),
    queryFn: () => listOperations(filters, offset),
    refetchInterval: (query) =>
      query.state.data?.operations.some(
        (operation) => !operationTerminal(operation.status),
      )
        ? 2_000
        : false,
  });
}

export function useOperationQuery(operationId: string) {
  return useQuery({
    queryKey: queryKeys.operation(operationId),
    queryFn: () => getOperation(operationId),
    refetchInterval: (query) =>
      query.state.data && !operationTerminal(query.state.data.status)
        ? 1_500
        : false,
  });
}

export function useCancelOperationMutation(operationId: string) {
  const session = useSession();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => cancelOperation(operationId, session.csrfToken),
    onSuccess: () => {
      toast.success(i18n.t("ops.cancelRecorded"));
      void queryClient.invalidateQueries({
        queryKey: queryKeys.operation(operationId),
      });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.operationsRoot,
      });
    },
  });
}
