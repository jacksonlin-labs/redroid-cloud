import { DropdownMenuTrigger } from "@radix-ui/react-dropdown-menu";
import { MixerHorizontalIcon } from "@radix-ui/react-icons";
import { type Column, type Table } from "@tanstack/react-table";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";

type DataTableViewOptionsProps<TData> = {
  table: Table<TData>;
};

/** Fallback when column.meta.label is not set — map common accessor ids to i18n keys. */
const COLUMN_ID_I18N_KEY: Record<string, string> = {
  code: "common.code",
  name: "common.name",
  status: "common.status",
  email: "common.email",
  username: "common.username",
  nickname: "common.nickname",
  role: "common.role",
  roles: "common.roles",
  permissions: "common.permissions",
  userCount: "common.users",
  createdAt: "common.createdAt",
  updatedAt: "common.updatedAt",
  label: "common.label",
  value: "common.value",
  sort: "common.sort",
  path: "common.path",
  module: "common.module",
  method: "common.method",
  action: "common.action",
  operator: "common.operator",
  durationMs: "auditLogs.columnDuration",
};

function columnLabel<TData>(
  column: Column<TData, unknown>,
  t: TFunction,
): string {
  const metaLabel = column.columnDef.meta?.label;
  if (typeof metaLabel === "string" && metaLabel.trim()) return metaLabel;

  const header = column.columnDef.header;
  if (typeof header === "string" && header.trim()) return header;

  const key = COLUMN_ID_I18N_KEY[column.id];
  if (key) return t(key);

  return column.id;
}

export function DataTableViewOptions<TData>({
  table,
}: DataTableViewOptionsProps<TData>) {
  const { t } = useTranslation();
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="ms-auto hidden h-8 lg:flex"
        >
          <MixerHorizontalIcon className="size-4" />
          {t("common.view")}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-37.5">
        <DropdownMenuLabel>{t("common.toggleColumns")}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {table
          .getAllColumns()
          .filter(
            (column) =>
              column.getCanHide() &&
              column.id !== "select" &&
              column.id !== "actions" &&
              (typeof column.accessorFn !== "undefined" ||
                Boolean(column.columnDef.meta?.label)),
          )
          .map((column) => {
            return (
              <DropdownMenuCheckboxItem
                key={column.id}
                checked={column.getIsVisible()}
                onCheckedChange={(value) => column.toggleVisibility(!!value)}
              >
                {columnLabel(column, t)}
              </DropdownMenuCheckboxItem>
            );
          })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
