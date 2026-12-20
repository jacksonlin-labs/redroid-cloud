import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import i18n from "@/i18n";
import { queryKeys } from "@/features/controller/ported/lib/query-keys";
import { useSession } from "@/features/controller/ported/session";
import {
  createInstance,
  deleteInstance,
  purgeInstance,
  actionInstance,
  getDashboard,
  getInstance,
  listInstanceOperations,
  getCatalog,
  listInstances,
  reconfigureInstance,
  renameInstance,
} from "./api";

export function useInstancesQuery(enabled = true) {
  return useQuery({
    queryKey: queryKeys.instances,
    queryFn: listInstances,
    enabled,
    staleTime: 10_000,
  });
}

export function useInstanceCatalogQuery(open: boolean) {
  return useQuery({
    queryKey: queryKeys.catalog,
    queryFn: getCatalog,
    enabled: open,
    staleTime: 60_000,
  });
}

export function useInstanceQuery(instanceId: string) {
  return useQuery({
    queryKey: queryKeys.instance(instanceId),
    queryFn: () => getInstance(instanceId),
    refetchInterval: 5_000,
  });
}

export function useInstanceOperationsQuery(instanceId: string, enabled = true) {
  return useQuery({
    queryKey: queryKeys.operationsForInstance(instanceId),
    queryFn: () => listInstanceOperations(instanceId),
    enabled,
    refetchInterval: 3_000,
  });
}

export function useInstanceDashboardQuery(enabled = true) {
  return useQuery({
    queryKey: queryKeys.dashboard,
    queryFn: getDashboard,
    enabled,
    staleTime: 30_000,
  });
}

export function useInstanceMutations() {
  const session = useSession();
  const queryClient = useQueryClient();
  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: queryKeys.instances });
  const create = useMutation({
    mutationFn: (values: Parameters<typeof createInstance>[0]) =>
      createInstance(values, session.csrfToken),
    onSuccess: (result) => {
      toast.success(i18n.t("instanceUi.toast.created", { id: result.instanceId }));
      void invalidate();
    },
  });
  const rename = useMutation({
    mutationFn: ({
      instanceId,
      values,
      expectedUpdatedAt,
    }: {
      instanceId: string;
      values: Parameters<typeof renameInstance>[1];
      expectedUpdatedAt: string;
    }) =>
      renameInstance(instanceId, values, expectedUpdatedAt, session.csrfToken),
    onSuccess: (_result, variables) => {
      toast.success(
        i18n.t("instanceUi.toast.renamed", {
          name: variables.values.displayName,
        }),
      );
      void Promise.all([
        invalidate(),
        queryClient.invalidateQueries({
          queryKey: queryKeys.instance(variables.instanceId),
        }),
      ]);
    },
  });
  const reconfigure = useMutation({
    mutationFn: ({
      instanceId,
      patch,
      expectedUpdatedAt,
    }: {
      instanceId: string;
      patch: Parameters<typeof reconfigureInstance>[1];
      expectedUpdatedAt: string;
    }) =>
      reconfigureInstance(
        instanceId,
        patch,
        expectedUpdatedAt,
        session.csrfToken,
      ),
    onSuccess: (result, variables) => {
      toast.success(
        result.operation
          ? i18n.t("instanceUi.toast.reconfiguredApply")
          : i18n.t("instanceUi.toast.reconfiguredSaved"),
      );
      void Promise.all([
        invalidate(),
        queryClient.invalidateQueries({
          queryKey: queryKeys.instance(variables.instanceId),
        }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.operationsForInstance(variables.instanceId),
        }),
      ]);
    },
  });
  const remove = useMutation({
    mutationFn: ({
      instanceId,
      expectedUpdatedAt,
    }: {
      instanceId: string;
      expectedUpdatedAt: string;
    }) => deleteInstance(instanceId, expectedUpdatedAt, session.csrfToken),
    onSuccess: (result) => {
      toast.success(i18n.t("instanceUi.toast.deleted", { id: result.operationId }));
      void invalidate();
    },
  });
  const purge = useMutation({
    mutationFn: ({
      instanceId,
      expectedUpdatedAt,
    }: {
      instanceId: string;
      expectedUpdatedAt: string;
    }) => purgeInstance(instanceId, expectedUpdatedAt, session.csrfToken),
    onSuccess: () => {
      toast.success(i18n.t("instanceUi.toast.purged"));
      void queryClient.invalidateQueries({ queryKey: queryKeys.catalog });
      void invalidate();
    },
  });
  const action = useMutation<
    Awaited<ReturnType<typeof actionInstance>>,
    Error,
    {
      instanceId: string;
      selected: Parameters<typeof actionInstance>[1];
      expectedUpdatedAt: string;
    }
  >({
    mutationFn: ({
      instanceId,
      selected,
      expectedUpdatedAt,
    }: {
      instanceId: string;
      selected: Parameters<typeof actionInstance>[1];
      expectedUpdatedAt: string;
    }) =>
      actionInstance(
        instanceId,
        selected,
        expectedUpdatedAt,
        session.csrfToken,
      ),
    onSuccess: (_result, variables) => {
      toast.success(
        variables.selected === "renew"
          ? i18n.t("instanceUi.toast.renewed")
          : i18n.t("instanceUi.toast.actionSubmitted"),
      );
      void Promise.all([
        invalidate(),
        queryClient.invalidateQueries({
          queryKey: queryKeys.instance(variables.instanceId),
        }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.operationsForInstance(variables.instanceId),
        }),
      ]);
    },
  });
  return { create, rename, reconfigure, remove, purge, action };
}
