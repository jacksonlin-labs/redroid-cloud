import { zodResolver } from "@hookform/resolvers/zod";
import type { ColumnDef } from "@tanstack/react-table";
import { Search, X } from "lucide-react";
import { useMemo, useState } from "react";
import { useForm } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import type { AuditEvent } from "@/features/controller/ported/lib/api";
import {
  Button,
  Card,
  Input,
  Label,
} from "@/features/controller/ported/components/ui";
import {
  DataTable,
  Empty,
  ErrorState,
  FieldError,
  formatDate,
  Loading,
  PageHeader,
  Status,
} from "@/features/controller/ported/components/business";
import {
  auditActionLabel,
  auditActorLabel,
  auditSourceLabel,
} from "@/features/controller/ported/i18n";
import { useAuditQuery } from "../hooks";
import {
  auditFilterSchema,
  defaultAuditFilters,
  type AuditFilterInput,
  type AuditFilters,
} from "../schema";
import i18n from "@/i18n";

export function AuditPage() {
  const { t, i18n: i18nInstance } = useTranslation();
  const audit = useAuditQuery();
  const [filters, setFilters] = useState<AuditFilters>(defaultAuditFilters);
  const filterForm = useForm<AuditFilterInput, undefined, AuditFilters>({
    resolver: zodResolver(auditFilterSchema),
    defaultValues: defaultAuditFilters,
  });
  const rows = useMemo(
    () =>
      (audit.data?.events ?? []).filter((event) =>
        [event.actor, event.source, event.action, event.targetId, event.result]
          .join(" ")
          .toLowerCase()
          .includes(filters.query.toLowerCase()),
      ),
    [audit.data, filters],
  );
  const columns = useMemo<ColumnDef<AuditEvent, unknown>[]>(
    () => [
      {
        header: t("controllerAudit.columns.time"),
        accessorKey: "createdAt",
        cell: ({ row }) => formatDate(row.original.createdAt),
      },
      {
        header: t("controllerAudit.columns.actor"),
        accessorKey: "actor",
        cell: ({ row }) => (
          <div>
            <strong>{auditActorLabel(row.original.actor)}</strong>
            <small className="mt-1 block text-xs text-muted-foreground">
              {auditSourceLabel(row.original.source)}
            </small>
          </div>
        ),
      },
      {
        header: t("controllerAudit.columns.action"),
        accessorKey: "action",
        cell: ({ row }) => auditActionLabel(row.original.action),
      },
      {
        header: t("controllerAudit.columns.target"),
        cell: ({ row }) => (
          <div>
            {auditTargetTypeLabel(row.original.targetType)}
            <small className="mt-1 block font-mono text-xs text-muted-foreground">
              {row.original.targetId}
            </small>
          </div>
        ),
      },
      {
        header: t("controllerAudit.columns.result"),
        accessorKey: "result",
        cell: ({ row }) => <Status value={row.original.result} />,
      },
      {
        header: t("controllerAudit.columns.details"),
        id: "event",
        enableSorting: false,
        cell: ({ row }) => (
          <details>
            <summary className="cursor-pointer text-sm font-semibold underline underline-offset-4">
              {t("controllerAudit.viewRaw")}
            </summary>
            <pre className="mt-2 max-w-lg overflow-auto rounded-md bg-secondary p-3 text-xs leading-5">
              {JSON.stringify(row.original.event, null, 2)}
            </pre>
          </details>
        ),
      },
    ],
    [i18nInstance.language, t],
  );
  const submitFilters = filterForm.handleSubmit((values) => setFilters(values));
  const resetFilters = () => {
    filterForm.reset(defaultAuditFilters);
    setFilters(defaultAuditFilters);
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("controllerAudit.title")}
        description={t("controllerAudit.description")}
      />
      <section
        className="grid overflow-hidden rounded-lg border border-border bg-card md:grid-cols-2 md:divide-x md:divide-border"
        aria-label={t("controllerAudit.explainAria")}
      >
        <div className="border-b border-border px-5 py-4 md:border-b-0">
          <h2 className="text-base">{t("controllerAudit.purposeTitle")}</h2>
          <p className="mt-1 text-sm leading-6 text-muted-foreground">
            {t("controllerAudit.purposeBody")}
          </p>
        </div>
        <div className="px-5 py-4">
          <h2 className="text-base">{t("controllerAudit.vsOpsTitle")}</h2>
          <p className="mt-1 text-sm leading-6 text-muted-foreground">
            {t("controllerAudit.vsOpsBody")}
            <Link
              className="ml-1 font-semibold text-foreground underline underline-offset-4"
              to="/ops/tasks"
            >
              {t("overview.viewTasks")}
            </Link>
          </p>
        </div>
      </section>
      <Card>
        <form
          className="flex flex-wrap items-end gap-3 p-4"
          onSubmit={submitFilters}
        >
          <div className="min-w-64 flex-1 space-y-2">
            <Label htmlFor="audit-filter">
              {t("controllerAudit.searchLabel")}
            </Label>
            <div className="relative">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                id="audit-filter"
                className="pl-9"
                placeholder={t("controllerAudit.searchPlaceholder")}
                {...filterForm.register("query")}
              />
            </div>
            <FieldError message={filterForm.formState.errors.query?.message} />
          </div>
          <Button type="submit">
            <Search aria-hidden="true" className="h-4 w-4" />
            {t("ops.chrome.query")}
          </Button>
          <Button type="button" variant="outline" onClick={resetFilters}>
            <X aria-hidden="true" className="h-4 w-4" />
            {t("common.reset")}
          </Button>
        </form>
      </Card>
      {audit.isPending ? (
        <Loading label={t("controllerAudit.loading")} />
      ) : audit.isError ? (
        <ErrorState error={audit.error} retry={() => void audit.refetch()} />
      ) : !rows.length ? (
        <Empty title={t("controllerAudit.emptyTitle")}>
          {t("controllerAudit.emptyBody")}
        </Empty>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            {t("controllerAudit.shown", {
              shown: rows.length,
              total: audit.data.events.length,
            })}
          </p>
          <DataTable
            label={t("controllerAudit.tableLabel")}
            data={rows}
            columns={columns}
            getRowId={(row) => String(row.id)}
          />
        </>
      )}
    </div>
  );
}

function auditTargetTypeLabel(value: string) {
  const key = `controllerAudit.targetTypes.${value}`;
  const translated = i18n.t(key);
  return translated === key ? value : translated;
}
