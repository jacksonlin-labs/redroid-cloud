import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { queryKeys } from "@/features/controller/ported/lib/query-keys";
import { useSession } from "@/features/controller/ported/session";
import i18n from "@/i18n";
import { listQuarantines, requeueQuarantine } from "./api";

export function useQuarantinesQuery(status: string, enabled = true) {
  return useQuery({
    queryKey: queryKeys.quarantines(status),
    queryFn: () => listQuarantines(status),
    refetchInterval: 10_000,
    enabled,
  });
}

export function useRequeueQuarantineMutation() {
  const session = useSession();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (quarantineId: string) =>
      requeueQuarantine(quarantineId, session.csrfToken),
    onSuccess: () => {
      toast.success(i18n.t("quarantine.requeued"));
      void queryClient.invalidateQueries({
        queryKey: queryKeys.quarantinesRoot,
      });
    },
  });
}
