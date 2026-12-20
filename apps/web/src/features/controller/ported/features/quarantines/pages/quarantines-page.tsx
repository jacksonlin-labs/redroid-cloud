import { zodResolver } from "@hookform/resolvers/zod";
import { PERMISSIONS } from "@redroid/shared";
import type { ColumnDef } from "@tanstack/react-table";
import { RotateCcw } from "lucide-react";
import { useMemo, useState } from "react";
import { useForm } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import type { Quarantine } from "@/features/controller/ported/lib/api";
import {
  Button,
  Card,
  Label,
  Select,
} from "@/features/controller/ported/components/ui";
import {
  ConfirmDialog,
  DataTable,
  Empty,
  ErrorState,
  formatDate,
  Loading,
  PageHeader,
  Status,
} from "@/features/controller/ported/components/business";
import {
  defaultQuarantineFilters,
  quarantineFilterSchema,
  type QuarantineFilterInput,
  type QuarantineFilters,
} from "../schema";
import { useQuarantinesQuery, useRequeueQuarantineMutation } from "../hooks";
import { usePermission } from "@/features/controller/ported/session";
import i18n from "@/i18n";

export function QuarantinesPage() {
  const { t, i18n: i18nInstance } = useTranslation();
  const canRequeue = usePermission(PERMISSIONS.OPS_CLEANUP_REQUEUE);
  const [filters, setFilters] = useState<QuarantineFilters>(
    defaultQuarantineFilters,
  );
  const [target, setTarget] = useState<Quarantine | null>(null);
  const quarantines = useQuarantinesQuery(filters.status);
  const requeue = useRequeueQuarantineMutation();
  const filterForm = useForm<
    QuarantineFilterInput,
    undefined,
    QuarantineFilters
  >({
    resolver: zodResolver(quarantineFilterSchema),
    defaultValues: defaultQuarantineFilters,
  });

  const columns = useMemo<ColumnDef<Quarantine, unknown>[]>(
    () => [
      {
        header: t("quarantine.columns.record"),
        accessorKey: "id",
        cell: ({ row }) => (
          <div>
            <code className="text-xs">{row.original.id}</code>
            <small className="mt-1 block text-xs text-muted-foreground">
              {t("quarantine.projectId", { id: row.original.projectId })}
            </small>
          </div>
        ),
      },
      {
        header: t("quarantine.columns.instanceOp"),
        cell: ({ row }) => (
          <div>
            <Link
              className="font-mono text-xs underline underline-offset-4"
              to={`/cloud/instances/${row.original.instanceId}`}
            >
              {row.original.instanceId}
            </Link>
            <Link
              className="mt-1 block font-mono text-xs text-muted-foreground underline underline-offset-4"
              to={`/ops/tasks/${row.original.operationId}`}
            >
              {row.original.operationId}
            </Link>
          </div>
        ),
      },
      {
        header: t("quarantine.columns.status"),
        accessorKey: "status",
        cell: ({ row }) => (
          <Status
            value={row.original.status}
            label={cleanupStatusLabel(row.original.status)}
          />
        ),
      },
      {
        header: t("quarantine.columns.retentionUntil"),
        accessorKey: "retentionUntil",
        cell: ({ row }) => formatDate(row.original.retentionUntil),
      },
      {
        header: t("quarantine.columns.attempts"),
        accessorKey: "cleanupAttempt",
        cell: ({ row }) => (
          <span className="tabular-nums">
            {row.original.cleanupAttempt} / {row.original.cleanupMaxAttempts}
          </span>
        ),
      },
      {
        header: t("quarantine.columns.error"),
        accessorKey: "lastError",
        cell: ({ row }) => (
          <span className="max-w-xs text-destructive">
            {row.original.lastError || "—"}
          </span>
        ),
      },
      {
        header: t("quarantine.columns.actions"),
        id: "actions",
        enableSorting: false,
        cell: ({ row }) =>
          row.original.status === "failed" && canRequeue ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => setTarget(row.original)}
            >
              <RotateCcw aria-hidden="true" className="h-4 w-4" />
              {t("quarantine.requeue")}
            </Button>
          ) : (
            <span className="text-muted-foreground">—</span>
          ),
      },
    ],
    [canRequeue, i18nInstance.language, t],
  );

  const submitFilters = filterForm.handleSubmit((values) => setFilters(values));
  const resetFilters = () => {
    filterForm.reset(defaultQuarantineFilters);
    setFilters(defaultQuarantineFilters);
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("quarantine.title")}
        description={t("quarantine.description")}
      />
      <section
        className="overflow-hidden rounded-lg border border-border bg-card"
        aria-labelledby="cleanup-explanation-title"
      >
        <div className="border-b border-border px-5 py-4">
          <h2 id="cleanup-explanation-title">
            {t("quarantine.notInstancesTitle")}
          </h2>
          <p className="mt-1 max-w-3xl text-sm leading-6 text-muted-foreground">
            {t("quarantine.notInstancesBody")}
          </p>
        </div>
        <dl className="grid sm:grid-cols-3 sm:divide-x sm:divide-border">
          <CleanupFact
            term={t("quarantine.whenTerm")}
            detail={t("quarantine.whenDetail")}
          />
          <CleanupFact
            term={t("quarantine.systemTerm")}
            detail={t("quarantine.systemDetail")}
          />
          <CleanupFact
            term={t("quarantine.adminTerm")}
            detail={t("quarantine.adminDetail")}
          />
        </dl>
      </section>
      <Card>
        <form
          className="flex flex-wrap items-end gap-3 p-4"
          onSubmit={submitFilters}
        >
          <div className="space-y-2">
            <Label htmlFor="quarantine-status">{t("common.status")}</Label>
            <Select
              id="quarantine-status"
              className="w-44"
              {...filterForm.register("status")}
            >
              <option value="">{t("ops.chrome.all")}</option>
              {["reserved", "moved", "cleaning", "cleaned", "failed"].map(
                (value) => (
                  <option key={value} value={value}>
                    {cleanupStatusLabel(value)}
                  </option>
                ),
              )}
            </Select>
          </div>
          <Button type="submit">{t("ops.chrome.query")}</Button>
          <Button type="button" variant="outline" onClick={resetFilters}>
            {t("common.reset")}
          </Button>
        </form>
      </Card>
      {quarantines.isPending ? (
        <Loading label={t("quarantine.loading")} />
      ) : quarantines.isError ? (
        <ErrorState
          error={quarantines.error}
          retry={() => void quarantines.refetch()}
        />
      ) : !quarantines.data.quarantines.length ? (
        <Empty title={t("quarantine.emptyTitle")}>
          {t("quarantine.emptyBody")}
        </Empty>
      ) : (
        <DataTable
          label={t("quarantine.tableLabel")}
          data={quarantines.data.quarantines}
          columns={columns}
          getRowId={(row) => row.id}
        />
      )}
      {canRequeue && target && (
        <ConfirmDialog
          open
          title={t("quarantine.requeueTitle")}
          target={target.id}
          impact={
            <p>
              <strong>{target.id}</strong>
              <br />
              {t("quarantine.requeueImpact")}
            </p>
          }
          confirmLabel={t("quarantine.confirmRequeue")}
          busy={requeue.isPending}
          onClose={() => setTarget(null)}
          onConfirm={() =>
            requeue.mutate(target.id, { onSuccess: () => setTarget(null) })
          }
        />
      )}
    </div>
  );
}

function CleanupFact({ term, detail }: { term: string; detail: string }) {
  return (
    <div className="border-b border-border px-5 py-4 last:border-b-0 sm:border-b-0">
      <dt className="text-sm font-semibold">{term}</dt>
      <dd className="mt-1 text-sm leading-6 text-muted-foreground">{detail}</dd>
    </div>
  );
}

function cleanupStatusLabel(value: string) {
  const key = `quarantine.status.${value}`;
  const translated = i18n.t(key);
  return translated === key ? value : translated;
}
