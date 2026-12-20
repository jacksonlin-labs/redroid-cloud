import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  getCoreRowModel,
  getFilteredRowModel,
  getPaginationRowModel,
  useReactTable,
  type ColumnDef,
} from "@tanstack/react-table";
import type { AuditEventSummary, LoginEventSummary } from "@redroid/shared";
import { useTranslation } from "react-i18next";

import { DataTable } from "@/components/data-table/data-table";
import { Badge } from "@/components/ui/badge";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { listAuditEvents, listLoginEvents } from "../../api.js";

function Page({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: React.ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <main
      id="content"
      className="flex flex-1 flex-col gap-4 px-4 py-6 sm:gap-6 @7xl/content:mx-auto @7xl/content:w-full @7xl/content:max-w-7xl"
    >
      <Breadcrumb>
        <BreadcrumbList>
          <BreadcrumbItem>
            <BreadcrumbLink href="/">{t("common.home")}</BreadcrumbLink>
          </BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem>
            <BreadcrumbPage>{t("nav.system")}</BreadcrumbPage>
          </BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem>
            <BreadcrumbPage>{title}</BreadcrumbPage>
          </BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>
      <div className="space-y-1">
        <h1 className="text-2xl font-bold tracking-tight">{title}</h1>
        <p className="text-muted-foreground">{description}</p>
      </div>
      {children}
    </main>
  );
}

const time = (value: string, locale: string) =>
  new Date(value).toLocaleString(locale, { hour12: false });

export function AuditEventsPage() {
  const { t, i18n } = useTranslation();
  const query = useQuery({
    queryKey: ["system", "audit-events"],
    retry: false,
    queryFn: async () => {
      const list = await listAuditEvents();
      return { list, total: list.length };
    },
  });
  const columns = useMemo<ColumnDef<AuditEventSummary>[]>(
    () => [
      {
        accessorKey: "occurredAt",
        header: t("events.time"),
        cell: ({ row }) => (
          <span className="whitespace-nowrap text-sm">
            {time(row.original.occurredAt, i18n.language)}
          </span>
        ),
      },
      {
        accessorKey: "actorLabel",
        header: t("events.actor"),
        cell: ({ row }) => (
          <span className="font-medium">{row.original.actorLabel}</span>
        ),
      },
      {
        accessorKey: "action",
        header: t("events.action"),
        cell: ({ row }) => (
          <code className="text-xs">{row.original.action}</code>
        ),
      },
      {
        accessorKey: "targetType",
        header: t("events.target"),
        cell: ({ row }) => (
          <div>
            <Badge variant="outline">{row.original.targetType}</Badge>
            <code className="ml-2 text-xs text-muted-foreground">
              {row.original.targetId.slice(0, 12)}
            </code>
          </div>
        ),
      },
      {
        accessorKey: "result",
        filterFn: (row, id, values: string[]) =>
          !values?.length || values.includes(String(row.getValue(id))),
        header: t("events.result"),
        cell: ({ row }) => (
          <Badge
            variant={
              row.original.result === "succeeded" ? "default" : "destructive"
            }
          >
            {row.original.result === "succeeded"
              ? t("events.success")
              : row.original.result}
          </Badge>
        ),
      },
      {
        accessorKey: "correlationId",
        header: t("events.correlation"),
        cell: ({ row }) => (
          <code className="text-xs text-muted-foreground">
            {row.original.correlationId}
          </code>
        ),
      },
    ],
    [i18n.language, t],
  );
  const table = useReactTable({
    data: query.data?.list ?? [],
    columns,
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
  });
  return (
    <Page title={t("nav.audit")} description={t("events.auditDesc")}>
      {query.error ? (
        <div
          role="alert"
          className="rounded-md border p-4 text-sm text-destructive"
        >
          {t("events.loadFailed")}
        </div>
      ) : null}
      <DataTable
        table={table}
        query={query}
        searchKey="action"
        searchPlaceholder={t("events.auditSearch")}
        emptyMessage={t("events.auditEmpty")}
        entityName={t("events.entity")}
        filters={[
          {
            columnId: "result",
            title: t("events.result"),
            options: [
              { value: "succeeded", label: t("events.success") },
              { value: "failed", label: t("events.failed") },
            ],
          },
        ]}
      />
    </Page>
  );
}

export function LoginEventsPage() {
  const { t, i18n } = useTranslation();
  const query = useQuery({
    queryKey: ["system", "login-events"],
    retry: false,
    queryFn: async () => {
      const list = await listLoginEvents();
      return { list, total: list.length };
    },
  });
  const columns = useMemo<ColumnDef<LoginEventSummary>[]>(
    () => [
      {
        accessorKey: "occurredAt",
        header: t("events.time"),
        cell: ({ row }) => (
          <span className="whitespace-nowrap text-sm">
            {time(row.original.occurredAt, i18n.language)}
          </span>
        ),
      },
      {
        accessorKey: "userLabel",
        header: t("events.user"),
        cell: ({ row }) => (
          <span className="font-medium">
            {row.original.userLabel ?? t("events.unknownAccount")}
          </span>
        ),
      },
      {
        accessorKey: "result",
        filterFn: (row, id, values: string[]) =>
          !values?.length || values.includes(String(row.getValue(id))),
        header: t("events.result"),
        cell: ({ row }) => (
          <Badge
            variant={
              row.original.result === "succeeded" ? "default" : "destructive"
            }
          >
            {row.original.result === "succeeded"
              ? t("events.success")
              : t("events.failed")}
          </Badge>
        ),
      },
      {
        accessorKey: "errorCode",
        header: t("events.errorCode"),
        cell: ({ row }) => (
          <code className="text-xs text-muted-foreground">
            {row.original.errorCode ?? "—"}
          </code>
        ),
      },
      {
        accessorKey: "userAgentSummary",
        header: t("events.client"),
        cell: ({ row }) => (
          <span className="text-sm text-muted-foreground">
            {row.original.userAgentSummary ?? "—"}
          </span>
        ),
      },
      {
        accessorKey: "correlationId",
        header: t("events.correlation"),
        cell: ({ row }) => (
          <code className="text-xs text-muted-foreground">
            {row.original.correlationId}
          </code>
        ),
      },
    ],
    [i18n.language, t],
  );
  const table = useReactTable({
    data: query.data?.list ?? [],
    columns,
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
  });
  return (
    <Page title={t("nav.loginLogs")} description={t("events.loginDesc")}>
      {query.error ? (
        <div
          role="alert"
          className="rounded-md border p-4 text-sm text-destructive"
        >
          {t("events.loadFailed")}
        </div>
      ) : null}
      <DataTable
        table={table}
        query={query}
        searchKey="userLabel"
        searchPlaceholder={t("events.loginSearch")}
        emptyMessage={t("events.loginEmpty")}
        entityName={t("events.entity")}
        filters={[
          {
            columnId: "result",
            title: t("events.result"),
            options: [
              { value: "succeeded", label: t("events.success") },
              { value: "failed", label: t("events.failed") },
            ],
          },
        ]}
      />
    </Page>
  );
}
