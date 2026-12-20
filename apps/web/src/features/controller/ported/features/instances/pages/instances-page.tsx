import { PERMISSIONS } from "@redroid/shared";
import {
  flexRender,
  getCoreRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type PaginationState,
  type SortingState,
} from "@tanstack/react-table";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Pencil,
  Play,
  Plus,
  Settings2,
  Square,
  Eraser,
  Trash2,
} from "lucide-react";
import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { Instance } from "@/features/controller/ported/lib/api";
import {
  Button,
  Card,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/features/controller/ported/components/ui";
import {
  ConfirmDialog,
  CollectionToolbar,
  Empty,
  ErrorState,
  PageHeader,
  Status,
  TableLoading,
  formatDate,
} from "@/features/controller/ported/components/business";
import { PaginationBar } from "@/components/data-table/pagination-bar";
import {
  defaultInstanceFilters,
  type CreateInstanceValues,
  type InstanceFilters,
  type InstanceNameValues,
  instanceStatusOptions,
} from "../schema";
import {
  useInstanceCatalogQuery,
  useInstanceDashboardQuery,
  useInstanceMutations,
  useInstancesQuery,
} from "../hooks";
import { CreateInstanceSheet } from "../components/create-instance-sheet";
import { EditInstanceSheet } from "../components/edit-instance-sheet";
import { ReconfigureInstanceSheet } from "../components/reconfigure-instance-sheet";
import {
  InstanceActionDialog,
  type InstanceAction,
} from "../components/instance-action-dialog";
import {
  canDeleteInstance,
  canPurgeInstance,
  canReconfigureInstance,
  canStartInstance,
  canStopInstance,
} from "../instance-action-policy";
import { instanceBusinessState } from "../instance-business-state";
import { usePermission } from "@/features/controller/ported/session";
import { useTranslation } from "react-i18next";

function instanceMatches(instance: Instance, filters: InstanceFilters) {
  const haystack = [
    instance.displayName,
    instance.id,
    instance.logicalSerial,
    instance.imageId,
    instance.androidRelease,
    instance.desiredState,
    instance.observedState,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  const statusMatch =
    instanceBusinessState(instance).filter === filters.status ||
    filters.status === "all";
  return (
    statusMatch &&
    (!filters.query || haystack.includes(filters.query.toLowerCase()))
  );
}

const instanceFilterKeys: Record<
  InstanceFilters["status"],
  | "instances.all"
  | "instances.available"
  | "instances.processing"
  | "instances.stopped"
  | "instances.attention"
  | "instances.deleted"
> = {
  all: "instances.all",
  available: "instances.available",
  processing: "instances.processing",
  stopped: "instances.stopped",
  attention: "instances.attention",
  deleted: "instances.deleted",
};

export function InstancesPage({
  initialCreateOpen = false,
}: {
  initialCreateOpen?: boolean;
}) {
  const { t } = useTranslation();
  const canCreate = usePermission(PERMISSIONS.CLOUD_INSTANCE_CREATE);
  const canViewDashboard = usePermission(PERMISSIONS.DASHBOARD_VIEW);
  const canRename = usePermission(PERMISSIONS.CLOUD_INSTANCE_RENAME);
  const canReconfigure = usePermission(PERMISSIONS.CLOUD_INSTANCE_RECONFIGURE);
  const canStart = usePermission(PERMISSIONS.CLOUD_INSTANCE_START);
  const canStop = usePermission(PERMISSIONS.CLOUD_INSTANCE_STOP);
  const canDelete = usePermission(PERMISSIONS.CLOUD_INSTANCE_DELETE);
  const navigate = useNavigate();
  const instances = useInstancesQuery();
  const dashboard = useInstanceDashboardQuery(
    (canCreate || canReconfigure) && canViewDashboard,
  );
  const mutations = useInstanceMutations();
  const [filters, setFilters] = useState<InstanceFilters>(
    defaultInstanceFilters,
  );
  const [createOpen, setCreateOpen] = useState(initialCreateOpen);
  const [editing, setEditing] = useState<Instance | null>(null);
  const [reconfiguring, setReconfiguring] = useState<Instance | null>(null);
  const [deleting, setDeleting] = useState<Instance | null>(null);
  const [purging, setPurging] = useState<Instance | null>(null);
  const [pendingAction, setPendingAction] = useState<{
    instance: Instance;
    action: Extract<InstanceAction, "start" | "stop">;
  } | null>(null);
  const catalogQuery = useInstanceCatalogQuery(
    createOpen || reconfiguring !== null,
  );
  const filteredInstances = useMemo(
    () =>
      (instances.data?.instances ?? [])
        .filter((instance) => instanceMatches(instance, filters))
        .sort((left, right) => {
          const rank =
            instanceBusinessState(left).rank -
            instanceBusinessState(right).rank;
          if (rank !== 0) return rank;
          return Date.parse(right.updatedAt) - Date.parse(left.updatedAt);
        }),
    [filters, instances.data, t],
  );
  const [sorting, setSorting] = useState<SortingState>([]);
  const [pagination, setPagination] = useState<PaginationState>({
    pageIndex: 0,
    pageSize: 10,
  });
  const columns = useMemo<ColumnDef<Instance, unknown>[]>(
    () => [
      {
        id: "instance",
        header: t("instanceUi.columns.instance"),
        accessorFn: (row) => row.displayName,
        size: 260,
        cell: ({ row }) => (
          <div className="min-w-52">
            <Link
              to={`/cloud/instances/${encodeURIComponent(row.original.id)}`}
              className="font-medium hover:underline"
            >
              {row.original.displayName || t("instanceUi.unnamed")}
            </Link>
            <code className="mt-1 block text-xs text-muted-foreground">
              {row.original.id}
            </code>
          </div>
        ),
      },
      {
        id: "state",
        header: t("common.status"),
        accessorFn: (row) => row.observedState,
        size: 150,
        cell: ({ row }) => (
          <div className="space-y-1">
            <Status
              value={instanceBusinessState(row.original).tone}
              label={instanceBusinessState(row.original).label}
            />
            <span className="block text-xs text-muted-foreground">
              {instanceBusinessState(row.original).detail}
            </span>
          </div>
        ),
      },
      {
        id: "android",
        header: "Android",
        accessorFn: (row) => row.apiLevel ?? 0,
        size: 120,
        cell: ({ row }) => (
          <div>
            <span className="font-medium">
              {row.original.androidRelease
                ? `Android ${row.original.androidRelease}`
                : "—"}
            </span>
            <span className="block text-xs text-muted-foreground">
              {row.original.apiLevel
                ? `API ${row.original.apiLevel}`
                : t("instanceUi.notRecorded")}
            </span>
          </div>
        ),
      },
      {
        id: "adb",
        header: "ADB",
        accessorKey: "adbPort",
        size: 90,
        cell: ({ row }) => (
          <code className="text-xs">:{row.original.adbPort}</code>
        ),
      },
      {
        id: "lease",
        header: t("instanceUi.columns.lease"),
        accessorFn: (row) => row.leaseExpiresAt ?? "",
        size: 160,
        cell: ({ row }) => (
          <div>
            {row.original.leaseStatus ? (
              <>
                <Status value={row.original.leaseStatus} />
                <span className="mt-1 block text-xs text-muted-foreground">
                  {formatDate(row.original.leaseExpiresAt)}
                </span>
              </>
            ) : (
              <Status value="manual" label={t("instanceUi.manual")} />
            )}
          </div>
        ),
      },
      {
        id: "updated",
        header: t("instanceUi.columns.updated"),
        accessorKey: "updatedAt",
        size: 150,
        cell: ({ row }) => (
          <span className="whitespace-nowrap text-xs text-muted-foreground">
            {formatDate(row.original.updatedAt)}
          </span>
        ),
      },
      {
        id: "actions",
        header: t("instanceUi.columns.actions"),
        enableSorting: false,
        size: 120,
        cell: ({ row }) => (
          <div className="flex items-center gap-1">
            {canRename ? (
              <Button
                variant="ghost"
                size="icon"
                aria-label={t("instanceUi.actions.editName", {
                  name: row.original.displayName,
                })}
                onClick={() => setEditing(row.original)}
              >
                <Pencil aria-hidden="true" className="h-4 w-4" />
              </Button>
            ) : null}
            {canReconfigure ? (
              <Button
                variant="ghost"
                size="icon"
                aria-label={t("instanceUi.actions.reconfigureName", {
                  name: row.original.displayName,
                })}
                disabled={!canReconfigureInstance(row.original)}
                title={
                  canReconfigureInstance(row.original)
                    ? t("instanceUi.actions.reconfigureHint")
                    : t("instanceUi.actions.reconfigureDisabled")
                }
                onClick={() => {
                  mutations.reconfigure.reset();
                  setReconfiguring(row.original);
                }}
              >
                <Settings2 aria-hidden="true" className="h-4 w-4" />
              </Button>
            ) : null}
            {canStart && canStartInstance(row.original) ? (
              <Button
                variant="ghost"
                size="icon"
                aria-label={t("instanceUi.actions.startName", {
                  name: row.original.displayName,
                })}
                title={t("instanceUi.actions.startTitle")}
                onClick={() => openInstanceAction(row.original, "start")}
              >
                <Play aria-hidden="true" className="h-4 w-4" />
              </Button>
            ) : null}
            {canStop && canStopInstance(row.original) ? (
              <Button
                variant="ghost"
                size="icon"
                aria-label={t("instanceUi.actions.stopName", {
                  name: row.original.displayName,
                })}
                title={t("instanceUi.actions.stopTitle")}
                onClick={() => openInstanceAction(row.original, "stop")}
              >
                <Square aria-hidden="true" className="h-4 w-4" />
              </Button>
            ) : null}
            {canDelete && canPurgeInstance(row.original) ? (
              <Button
                variant="ghost"
                size="icon"
                aria-label={t("instanceUi.actions.purgeName", {
                  name: row.original.displayName,
                })}
                className="text-destructive hover:text-destructive"
                title={t("instanceUi.actions.purgeHint")}
                onClick={() => {
                  mutations.purge.reset();
                  setPurging(row.original);
                }}
              >
                <Eraser aria-hidden="true" className="h-4 w-4" />
              </Button>
            ) : null}
            {canDelete && !canPurgeInstance(row.original) ? (
              <Button
                variant="ghost"
                size="icon"
                aria-label={t("instanceUi.actions.deleteName", {
                  name: row.original.displayName,
                })}
                className="text-destructive hover:text-destructive"
                disabled={!canDeleteInstance(row.original)}
                title={
                  canDeleteInstance(row.original)
                    ? t("instanceUi.actions.deleteTitle")
                    : t("instanceUi.actions.deleteDisabled")
                }
                onClick={() => setDeleting(row.original)}
              >
                <Trash2 aria-hidden="true" className="h-4 w-4" />
              </Button>
            ) : null}
          </div>
        ),
      },
    ],
    [canDelete, canRename, canReconfigure, canStart, canStop, mutations, t],
  );
  const table = useReactTable({
    data: filteredInstances,
    columns,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    onSortingChange: setSorting,
    onPaginationChange: setPagination,
    state: { sorting, pagination },
    getRowId: (row) => row.id,
  });
  const updateFilters = (next: InstanceFilters) => {
    setFilters(next);
    setPagination((current) => ({ ...current, pageIndex: 0 }));
  };
  const resetFilters = () => {
    updateFilters(defaultInstanceFilters);
  };
  function openInstanceAction(
    instance: Instance,
    action: Extract<InstanceAction, "start" | "stop">,
  ) {
    mutations.action.reset();
    setPendingAction({ instance, action });
  }
  const closeCreate = (open: boolean) => {
    setCreateOpen(open);
    if (!open && initialCreateOpen)
      navigate("/cloud/instances", { replace: true });
  };

  return (
    <div>
      <PageHeader
        title={t("nav.instances")}
        description={t("instanceUi.page.description")}
        breadcrumbs={[
          { label: t("common.home"), to: "/" },
          { label: t("nav.resourceManagement") },
          { label: t("nav.instances") },
        ]}
        actions={
          canCreate ? (
            <Button onClick={() => setCreateOpen(true)}>
              <Plus aria-hidden="true" className="h-4 w-4" />
              {t("instanceUi.actions.create")}
            </Button>
          ) : undefined
        }
      />
      <div className="mb-5">
        <CollectionToolbar
          ariaLabel={t("instanceUi.list.filterAria")}
          searchValue={filters.query}
          onSearchChange={(query) => updateFilters({ ...filters, query })}
          searchPlaceholder={t("instanceUi.list.search")}
          filters={[
            {
              id: "status",
              title: t("common.status"),
              value: filters.status,
              defaultValue: defaultInstanceFilters.status,
              showDefaultValue: true,
              options: [
                { value: "all", label: t(instanceFilterKeys.all) },
                ...instanceStatusOptions.map((value) => ({
                  value,
                  label: t(instanceFilterKeys[value]),
                })),
              ],
              onValueChange: (status) =>
                updateFilters({
                  ...filters,
                  status: status as InstanceFilters["status"],
                }),
            },
          ]}
          onReset={resetFilters}
        />
      </div>
      {instances.isPending ? (
        <Card>
          <TableLoading columns={7} />
        </Card>
      ) : instances.isError ? (
        <ErrorState
          error={instances.error}
          retry={() => void instances.refetch()}
        />
      ) : !filteredInstances.length ? (
        <Empty
          title={
            instances.data.instances.length
              ? t("instanceUi.empty.noMatch")
              : t("instanceUi.empty.none")
          }
          action={
            !instances.data.instances.length && canCreate ? (
              <Button onClick={() => setCreateOpen(true)}>
                <Plus aria-hidden="true" className="h-4 w-4" />
                {t("instanceUi.actions.create")}
              </Button>
            ) : undefined
          }
        >
          {instances.data.instances.length
            ? t("instanceUi.empty.clearFilters")
            : t("instanceUi.empty.createFirst")}
        </Empty>
      ) : (
        <>
          <div className="mb-3 flex items-center justify-between text-xs text-muted-foreground">
            <span>
              {t("instanceUi.list.showing", {
                from: table.getRowModel().rows.length
                  ? pagination.pageIndex * pagination.pageSize + 1
                  : 0,
                to: Math.min(
                  (pagination.pageIndex + 1) * pagination.pageSize,
                  filteredInstances.length,
                ),
                total: filteredInstances.length,
              })}
            </span>
            <span>{t("instanceUi.fromController")}</span>
          </div>
          <div
            className="overflow-x-auto rounded-lg border border-border"
            tabIndex={0}
            aria-label={t("business.scroll", {
              label: t("instanceUi.list.caption"),
            })}
          >
            <Table>
              <caption className="sr-only">
                {t("instanceUi.list.caption")}
              </caption>
              <TableHeader>
                {table.getHeaderGroups().map((headerGroup) => (
                  <TableRow
                    key={headerGroup.id}
                    className="hover:bg-transparent"
                  >
                    {headerGroup.headers.map((header) => (
                      <TableHead
                        key={header.id}
                        style={{ width: header.getSize() }}
                      >
                        {header.isPlaceholder ? null : header.column.getCanSort() ? (
                          <button
                            type="button"
                            className="inline-flex items-center gap-1 text-left text-xs font-medium text-muted-foreground hover:text-foreground"
                            onClick={header.column.getToggleSortingHandler()}
                          >
                            {flexRender(
                              header.column.columnDef.header,
                              header.getContext(),
                            )}
                            {header.column.getIsSorted() === "asc" ? (
                              <ArrowUp
                                aria-hidden="true"
                                className="h-3.5 w-3.5"
                              />
                            ) : header.column.getIsSorted() === "desc" ? (
                              <ArrowDown
                                aria-hidden="true"
                                className="h-3.5 w-3.5"
                              />
                            ) : (
                              <ArrowUpDown
                                aria-hidden="true"
                                className="h-3.5 w-3.5"
                              />
                            )}
                          </button>
                        ) : (
                          flexRender(
                            header.column.columnDef.header,
                            header.getContext(),
                          )
                        )}
                      </TableHead>
                    ))}
                  </TableRow>
                ))}
              </TableHeader>
              <TableBody>
                {table.getRowModel().rows.map((row) => (
                  <TableRow key={row.id}>
                    {row.getVisibleCells().map((cell) => (
                      <TableCell key={cell.id}>
                        {flexRender(
                          cell.column.columnDef.cell,
                          cell.getContext(),
                        )}
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <PaginationBar
            label={t("instanceUi.list.pagination")}
            className="mt-4"
            page={pagination.pageIndex + 1}
            pageSize={pagination.pageSize}
            total={filteredInstances.length}
            onPageChange={(next) => table.setPageIndex(next - 1)}
            onPageSizeChange={(size) => {
              table.setPageSize(size);
              table.setPageIndex(0);
            }}
          />
        </>
      )}
      {canCreate ? (
        <CreateInstanceSheet
          open={createOpen}
          onOpenChange={closeCreate}
          catalogQuery={catalogQuery}
          onSubmit={(values: CreateInstanceValues) => {
            mutations.create.mutate(values, {
              onSuccess: (result) => {
                setCreateOpen(false);
                navigate(`/ops/tasks/${result.operationId}`);
              },
            });
          }}
          busy={mutations.create.isPending}
          error={mutations.create.error}
          capacity={dashboard.data?.capacity}
        />
      ) : null}
      {canRename && editing && (
        <EditInstanceSheet
          instance={editing}
          open
          onOpenChange={(open) => !open && setEditing(null)}
          busy={mutations.rename.isPending}
          onSubmit={(values: InstanceNameValues) => {
            mutations.rename.mutate(
              {
                instanceId: editing.id,
                values,
                expectedUpdatedAt: editing.updatedAt,
              },
              { onSuccess: () => setEditing(null) },
            );
          }}
        />
      )}
      {canReconfigure && reconfiguring && (
        <ReconfigureInstanceSheet
          instance={reconfiguring}
          open
          onOpenChange={(open) => {
            if (!open && !mutations.reconfigure.isPending)
              setReconfiguring(null);
          }}
          busy={mutations.reconfigure.isPending}
          error={mutations.reconfigure.error}
          catalogQuery={catalogQuery}
          capacity={dashboard.data?.capacity}
          onSubmit={(patch) =>
            mutations.reconfigure.mutate(
              {
                instanceId: reconfiguring.id,
                patch,
                expectedUpdatedAt: reconfiguring.updatedAt,
              },
              {
                onSuccess: (result) => {
                  setReconfiguring(null);
                  if (result.operation)
                    navigate(`/ops/tasks/${result.operation.operationId}`);
                },
              },
            )
          }
        />
      )}
      {canDelete && deleting && (
        <ConfirmDialog
          open
          title={t("instanceUi.delete.title")}
          target={deleting.id}
          impact={
            <p>
              {t("instanceUi.delete.impact", { name: deleting.displayName })}
            </p>
          }
          confirmLabel={t("instanceUi.delete.confirm")}
          busy={mutations.remove.isPending}
          onClose={() => setDeleting(null)}
          onConfirm={() =>
            mutations.remove.mutate(
              {
                instanceId: deleting.id,
                expectedUpdatedAt: deleting.updatedAt,
              },
              {
                onSuccess: () => setDeleting(null),
              },
            )
          }
        />
      )}
      {canDelete && purging && (
        <ConfirmDialog
          open
          title={t("instanceUi.purge.title")}
          target={purging.id}
          impact={
            <div className="space-y-2">
              <p>
                {t("instanceUi.purge.impact", { name: purging.displayName })}
              </p>
              <p>
                {t("instanceUi.purge.image", { imageId: purging.imageId })}
              </p>
            </div>
          }
          confirmLabel={t("instanceUi.purge.confirm")}
          busy={mutations.purge.isPending}
          error={mutations.purge.error}
          onClose={() => setPurging(null)}
          onConfirm={() =>
            mutations.purge.mutate(
              {
                instanceId: purging.id,
                expectedUpdatedAt: purging.updatedAt,
              },
              { onSuccess: () => setPurging(null) },
            )
          }
        />
      )}
      {pendingAction && (
        <InstanceActionDialog
          action={pendingAction.action}
          instanceId={pendingAction.instance.id}
          busy={mutations.action.isPending}
          error={mutations.action.error}
          onClose={() => {
            mutations.action.reset();
            setPendingAction(null);
          }}
          onConfirm={() =>
            mutations.action.mutate(
              {
                instanceId: pendingAction.instance.id,
                selected: pendingAction.action,
                expectedUpdatedAt: pendingAction.instance.updatedAt,
              },
              {
                onSuccess: (ticket) => {
                  setPendingAction(null);
                  if (ticket && "operationId" in ticket) {
                    navigate(`/ops/tasks/${ticket.operationId}`);
                  }
                },
              },
            )
          }
        />
      )}
    </div>
  );
}
