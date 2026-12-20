import { useEffect, useMemo, useState } from "react";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import {
  getCoreRowModel,
  useReactTable,
  type ColumnDef,
  type RowSelectionState,
  type Table,
  type VisibilityState,
} from "@tanstack/react-table";
import type { PaginatedData } from "./types";
import {
  useTableUrlState,
  type ColumnFilterConfig,
  type NavigateFn,
} from "@/hooks/use-table-url-state";

export type DataTableDensity = "default" | "compact";

export type DataTableQueryParams = {
  page: number;
  pageSize: number;
  keyword?: string;
  sortBy?: string;
  sortOrder?: "asc" | "desc";
  [key: string]: unknown;
};

export type DataTableToolbarFilter = {
  columnId: string;
  title: string;
  options: {
    label: string;
    value: string;
    icon?: React.ComponentType<{ className?: string }>;
  }[];
};

export type UseDataTableOptions<TData> = {
  columns: ColumnDef<TData, unknown>[];
  queryKey: readonly unknown[];
  queryFn: (params: DataTableQueryParams) => Promise<PaginatedData<TData>>;
  search: Record<string, unknown>;
  navigate: NavigateFn;
  defaultPageSize?: number;
  filters?: DataTableToolbarFilter[];
  /** URL + API keyword key. Default `keyword`. */
  searchKey?: string;
  /** Maps facet columnId → API query param (default: columnId). */
  facetParamKeys?: Record<string, string>;
  enableRowSelection?: boolean;
  getRowId?: (row: TData) => string;
};

export type UseDataTableResult<TData> = {
  table: Table<TData>;
  query: UseQueryResult<PaginatedData<TData>>;
  density: DataTableDensity;
  setDensity: (density: DataTableDensity) => void;
  refetch: () => void;
  filters: DataTableToolbarFilter[];
  searchKey: string;
  total: number;
};

function singleOrUndefined(value: unknown): string | undefined {
  if (typeof value === "string" && value) return value;
  if (Array.isArray(value) && typeof value[0] === "string") return value[0];
  return undefined;
}

export function useDataTable<TData>(
  opts: UseDataTableOptions<TData>,
): UseDataTableResult<TData> {
  const {
    columns,
    queryKey,
    queryFn,
    search,
    navigate,
    defaultPageSize = 10,
    filters = [],
    searchKey = "keyword",
    facetParamKeys = {},
    enableRowSelection = true,
    getRowId,
  } = opts;

  const [rowSelection, setRowSelection] = useState<RowSelectionState>({});
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({});
  const [density, setDensity] = useState<DataTableDensity>("default");

  const columnFilterConfigs: ColumnFilterConfig[] = useMemo(
    () =>
      filters.map((filter) => ({
        columnId: filter.columnId,
        searchKey: facetParamKeys[filter.columnId] ?? filter.columnId,
        type: "array" as const,
      })),
    [facetParamKeys, filters],
  );

  const {
    globalFilter,
    onGlobalFilterChange,
    columnFilters,
    onColumnFiltersChange,
    sorting,
    onSortingChange,
    pagination,
    onPaginationChange,
    ensurePageInRange,
  } = useTableUrlState({
    search,
    navigate,
    pagination: { defaultPage: 1, defaultPageSize },
    globalFilter: { enabled: true, key: searchKey },
    sorting: { enabled: true },
    columnFilters: columnFilterConfigs,
  });

  const queryParams: DataTableQueryParams = useMemo(() => {
    const params: DataTableQueryParams = {
      page: pagination.pageIndex + 1,
      pageSize: pagination.pageSize,
    };

    if (globalFilter) params.keyword = globalFilter;

    const sort = sorting[0];
    if (sort?.id) {
      params.sortBy = sort.id;
      params.sortOrder = sort.desc ? "desc" : "asc";
    }

    for (const filter of columnFilters) {
      const apiKey = facetParamKeys[filter.id] ?? filter.id;
      const value = singleOrUndefined(filter.value);
      if (value) params[apiKey] = value;
    }

    return params;
  }, [columnFilters, facetParamKeys, globalFilter, pagination, sorting]);

  const query = useQuery({
    queryKey: [...queryKey, queryParams],
    queryFn: () => queryFn(queryParams),
    placeholderData: (prev) => prev,
  });

  const data = query.data?.list ?? [];
  const total = query.data?.total ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / pagination.pageSize) || 1);

  // eslint-disable-next-line react-hooks/incompatible-library
  const table = useReactTable({
    data,
    columns,
    pageCount,
    state: {
      sorting,
      pagination,
      rowSelection,
      columnFilters,
      columnVisibility,
      globalFilter,
    },
    enableRowSelection,
    manualPagination: true,
    manualSorting: true,
    manualFiltering: true,
    onPaginationChange,
    onColumnFiltersChange,
    onSortingChange,
    onRowSelectionChange: setRowSelection,
    onColumnVisibilityChange: setColumnVisibility,
    onGlobalFilterChange,
    getCoreRowModel: getCoreRowModel(),
    getRowId,
  });

  useEffect(() => {
    ensurePageInRange(pageCount);
  }, [ensurePageInRange, pageCount]);

  return {
    table,
    query,
    density,
    setDensity,
    refetch: () => {
      void query.refetch();
    },
    filters,
    searchKey,
    total,
  };
}
