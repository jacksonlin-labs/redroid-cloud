import { useQuery } from "@tanstack/react-query";
import { queryKeys } from "@/features/controller/ported/lib/query-keys";
import { listAuditEvents } from "./api";

export function useAuditQuery(enabled = true) {
  return useQuery({
    queryKey: queryKeys.audit,
    queryFn: listAuditEvents,
    enabled,
  });
}
