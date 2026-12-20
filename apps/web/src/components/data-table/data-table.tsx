import { flexRender, type Table as TanstackTable } from "@tanstack/react-table";
import type { UseQueryResult } from "@tanstack/react-query";
import type { PaginatedData } from "./types";
import { cn } from "@/lib/utils";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { DataTableBulkActions } from "./bulk-actions";
import { DataTablePagination } from "./pagination";
import { DataTableToolbar } from "./toolbar";
import type {
  DataTableDensity,
  DataTableToolbarFilter,
} from "./use-data-table";

type DataTableProps<TData> = {
  table: TanstackTable<TData>;
  query: UseQueryResult<PaginatedData<TData>>;
  density?: DataTableDensity;
  onDensityChange?: (density: DataTableDensity) => void;
  onRefresh?: () => void;
  filters?: DataTableToolbarFilter[];
  searchKey?: string;
  searchPlaceholder?: string;
  emptyMessage?: string;
  entityName?: string;
  bulkActions?: React.ReactNode;
  toolbarExtras?: React.ReactNode;
  className?: string;
};

export function DataTable<TData>({
  table,
  query,
  density = "default",
  onDensityChange,
  onRefresh,
  filters = [],
  searchKey,
  searchPlaceholder,
  emptyMessage = "No results.",
  entityName = "row",
  bulkActions,
  toolbarExtras,
  className,
}: DataTableProps<TData>) {
  const isLoading = query.isLoading;
  const isFetching = query.isFetching;
  const columnCount = table.getAllLeafColumns().length;
  const rows = table.getRowModel().rows;
  const compact = density === "compact";

  return (
    <div
      className={cn(
        'max-sm:has-[div[role="toolbar"]]:mb-16',
        "flex flex-1 flex-col gap-4",
        className,
      )}
    >
      <DataTableToolbar
        table={table}
        searchPlaceholder={searchPlaceholder}
        searchKey={searchKey}
        filters={filters}
        density={density}
        onDensityChange={onDensityChange}
        onRefresh={onRefresh}
        isRefreshing={isFetching}
        extras={toolbarExtras}
      />

      <div className="overflow-hidden rounded-md border">
        <Table>
          <TableHeader>
            {table.getHeaderGroups().map((headerGroup) => (
              <TableRow key={headerGroup.id}>
                {headerGroup.headers.map((header) => (
                  <TableHead
                    key={header.id}
                    colSpan={header.colSpan}
                    className={cn(compact && "h-9 px-2")}
                  >
                    {header.isPlaceholder
                      ? null
                      : flexRender(
                          header.column.columnDef.header,
                          header.getContext(),
                        )}
                  </TableHead>
                ))}
              </TableRow>
            ))}
          </TableHeader>
          <TableBody>
            {isLoading ? (
              Array.from({ length: 5 }).map((_, index) => (
                <TableRow key={`skeleton-${index}`}>
                  {Array.from({ length: columnCount }).map((__, cellIndex) => (
                    <TableCell
                      key={`skeleton-${index}-${cellIndex}`}
                      className={cn(compact && "p-2")}
                    >
                      <Skeleton className="h-4 w-full" />
                    </TableCell>
                  ))}
                </TableRow>
              ))
            ) : rows.length ? (
              rows.map((row) => (
                <TableRow
                  key={row.id}
                  data-state={row.getIsSelected() && "selected"}
                >
                  {row.getVisibleCells().map((cell) => (
                    <TableCell
                      key={cell.id}
                      className={cn(compact && "p-2 text-sm")}
                    >
                      {flexRender(
                        cell.column.columnDef.cell,
                        cell.getContext(),
                      )}
                    </TableCell>
                  ))}
                </TableRow>
              ))
            ) : (
              <TableRow>
                <TableCell
                  colSpan={columnCount}
                  className="h-24 text-center text-muted-foreground"
                >
                  {emptyMessage}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>

      <DataTablePagination table={table} />

      {bulkActions ? (
        <DataTableBulkActions table={table} entityName={entityName}>
          {bulkActions}
        </DataTableBulkActions>
      ) : null}
    </div>
  );
}
