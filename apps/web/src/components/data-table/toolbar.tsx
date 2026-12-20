import { Cross2Icon } from "@radix-ui/react-icons";
import { type Table } from "@tanstack/react-table";
import { RefreshCw, Rows3 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { DataTableFacetedFilter } from "./faceted-filter";
import { DataTableViewOptions } from "./view-options";
import type {
  DataTableDensity,
  DataTableToolbarFilter,
} from "./use-data-table";

type DataTableToolbarProps<TData> = {
  table: Table<TData>;
  searchPlaceholder?: string;
  /** When set, binds to that column filter; otherwise uses globalFilter (keyword). */
  searchKey?: string;
  filters?: DataTableToolbarFilter[];
  density?: DataTableDensity;
  onDensityChange?: (density: DataTableDensity) => void;
  onRefresh?: () => void;
  isRefreshing?: boolean;
  extras?: React.ReactNode;
};

export function DataTableToolbar<TData>({
  table,
  searchPlaceholder,
  searchKey,
  filters = [],
  density = "default",
  onDensityChange,
  onRefresh,
  isRefreshing,
  extras,
}: DataTableToolbarProps<TData>) {
  const { t } = useTranslation();
  const isFiltered =
    table.getState().columnFilters.length > 0 ||
    !!table.getState().globalFilter;

  const searchValue = searchKey
    ? ((table.getColumn(searchKey)?.getFilterValue() as string) ?? "")
    : (table.getState().globalFilter ?? "");

  const onSearchChange = (value: string) => {
    if (searchKey) {
      table.getColumn(searchKey)?.setFilterValue(value);
      return;
    }
    table.setGlobalFilter(value);
  };

  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex flex-1 flex-col-reverse items-start gap-y-2 sm:flex-row sm:items-center sm:space-x-2">
        <Input
          placeholder={searchPlaceholder ?? t("common.searchPlaceholder")}
          value={searchValue}
          onChange={(event) => onSearchChange(event.target.value)}
          className="h-8 w-37.5 lg:w-62.5"
        />
        <div className="flex flex-wrap gap-x-2 gap-y-2">
          {filters.map((filter) => {
            const column = table.getColumn(filter.columnId);
            if (!column) return null;
            return (
              <DataTableFacetedFilter
                key={filter.columnId}
                column={column}
                title={filter.title}
                options={filter.options}
              />
            );
          })}
        </div>
        {isFiltered && (
          <Button
            variant="ghost"
            onClick={() => {
              table.resetColumnFilters();
              table.setGlobalFilter("");
            }}
            className="h-8 px-2 lg:px-3"
          >
            {t("common.reset")}
            <Cross2Icon className="ms-2 h-4 w-4" />
          </Button>
        )}
        {extras}
      </div>
      <div className="flex items-center gap-2">
        {onDensityChange ? (
          <Select
            value={density}
            onValueChange={(value) =>
              onDensityChange(value as DataTableDensity)
            }
          >
            <SelectTrigger
              className="h-8 w-28"
              aria-label={t("common.compact")}
            >
              <Rows3 className="me-1 size-3.5 opacity-70" />
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="default">{t("common.default")}</SelectItem>
              <SelectItem value="compact">{t("common.compact")}</SelectItem>
            </SelectContent>
          </Select>
        ) : null}
        {onRefresh ? (
          <Button
            variant="outline"
            size="sm"
            className="h-8"
            onClick={onRefresh}
            disabled={isRefreshing}
          >
            <RefreshCw
              className={`size-3.5 ${isRefreshing ? "animate-spin" : ""}`}
            />
            {t("common.refresh")}
          </Button>
        ) : null}
        <DataTableViewOptions table={table} />
      </div>
    </div>
  );
}
