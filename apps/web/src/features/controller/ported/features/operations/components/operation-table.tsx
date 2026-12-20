import type { ColumnDef } from "@tanstack/react-table";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import {
  DataTable,
  formatDate,
  Status,
} from "@/features/controller/ported/components/business";
import type { Operation } from "@/features/controller/ported/lib/api";
import {
  operationStepLabel,
  operationTypeLabel,
} from "@/features/controller/ported/i18n";
import i18n from "@/i18n";

export function operationColumns(
  instanceNames?: ReadonlyMap<string, string>,
): ColumnDef<Operation, unknown>[] {
  return [
    {
      header: i18n.t("ops.columns.id"),
      accessorKey: "id",
      cell: ({ row }) => (
        <Link
          className="font-mono text-xs underline underline-offset-4"
          to={`/ops/tasks/${row.original.id}`}
        >
          {row.original.id}
        </Link>
      ),
    },
    {
      header: i18n.t("ops.columns.instance"),
      accessorKey: "instanceId",
      cell: ({ row }) => {
        const instanceId = row.original.instanceId;
        const instanceName = instanceNames?.get(instanceId);
        return (
          <Link
            className="block underline underline-offset-4"
            to={`/cloud/instances/${instanceId}`}
          >
            <strong className="block text-sm">
              {instanceName || i18n.t("ops.unnamedInstance")}
            </strong>
            <code className="mt-1 block text-xs text-muted-foreground">
              {instanceId}
            </code>
          </Link>
        );
      },
    },
    {
      header: i18n.t("ops.columns.type"),
      accessorKey: "type",
      cell: ({ row }) => operationTypeLabel(row.original.type),
    },
    {
      header: i18n.t("ops.columns.status"),
      accessorKey: "status",
      cell: ({ row }) => <Status value={row.original.status} />,
    },
    {
      header: i18n.t("ops.columns.currentStep"),
      accessorKey: "currentStep",
      cell: ({ row }) => operationStepLabel(row.original.currentStep),
    },
    {
      header: i18n.t("ops.columns.attempt"),
      accessorKey: "attempt",
      cell: ({ row }) => (
        <span className="tabular-nums">
          {row.original.attempt} / {row.original.maxAttempts}
        </span>
      ),
    },
    {
      header: i18n.t("ops.columns.updatedAt"),
      accessorKey: "updatedAt",
      cell: ({ row }) => formatDate(row.original.updatedAt),
    },
  ];
}

export function OperationTable({
  data,
  instanceNames,
}: {
  data: Operation[];
  instanceNames?: ReadonlyMap<string, string>;
}) {
  const { t, i18n: i18nInstance } = useTranslation();
  const columns = useMemo(
    () => operationColumns(instanceNames),
    [instanceNames, i18nInstance.language],
  );
  return (
    <DataTable
      label={t("ops.tableLabel")}
      data={data}
      columns={columns}
      getRowId={(row) => row.id}
    />
  );
}
