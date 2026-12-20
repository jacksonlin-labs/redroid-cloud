import { useTranslation } from "react-i18next";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  DoubleArrowLeftIcon,
  DoubleArrowRightIcon,
} from "@radix-ui/react-icons";

import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn, getPageNumbers } from "@/lib/utils";

export const PAGE_SIZES = [10, 20, 30, 50] as const;

/**
 * The page a list should show after its data or page size changed.
 *
 * Filtering a list down while on page 4 used to leave an operator looking at
 * an empty table with no hint that the rows were elsewhere; clamping keeps the
 * view on the last page that has rows.
 */
export function clampPage(page: number, total: number, pageSize: number) {
  const pages = Math.max(1, Math.ceil(total / Math.max(1, pageSize)));
  return Math.min(Math.max(1, page), pages);
}

export function pageSlice<T>(
  rows: readonly T[],
  page: number,
  pageSize: number,
): T[] {
  const start = (clampPage(page, rows.length, pageSize) - 1) * pageSize;
  return rows.slice(start, start + pageSize);
}

/**
 * Pagination for a table this codebase renders by hand rather than through
 * TanStack's row model. `DataTablePagination` covers the TanStack tables; this
 * one takes the same controls to a plain `page` / `pageSize` pair so both
 * kinds of list page the same way.
 */
export function PaginationBar({
  page,
  pageSize,
  total,
  onPageChange,
  onPageSizeChange,
  className,
  label,
}: {
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
  className?: string;
  /** Screen-reader name, so several lists on one screen stay distinguishable. */
  label?: string;
}) {
  const { t } = useTranslation();
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const current = clampPage(page, total, pageSize);
  const first = total === 0 ? 0 : (current - 1) * pageSize + 1;
  const last = Math.min(current * pageSize, total);

  return (
    <nav
      aria-label={label ?? t("common.pagination")}
      className={cn(
        "flex flex-wrap items-center justify-between gap-3 px-2 py-1",
        className,
      )}
    >
      <div className="flex items-center gap-3">
        <span className="text-sm text-muted-foreground">
          {t("common.rowRange", { first, last, total })}
        </span>
        <div className="flex items-center gap-2">
          <Select
            value={String(pageSize)}
            onValueChange={(value) => onPageSizeChange(Number(value))}
          >
            <SelectTrigger
              className="h-8 w-17.5"
              aria-label={t("common.rowsPerPage")}
            >
              <SelectValue placeholder={pageSize} />
            </SelectTrigger>
            <SelectContent side="top">
              {PAGE_SIZES.map((size) => (
                <SelectItem key={size} value={String(size)}>
                  {size}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="hidden text-sm font-medium sm:block">
            {t("common.rowsPerPage")}
          </p>
        </div>
      </div>
      <div className="flex items-center gap-2">
        <span className="text-sm font-medium">
          {t("common.pageOf", { current, total: totalPages })}
        </span>
        <Button
          variant="outline"
          className="size-8 p-0 @max-md/content:hidden"
          disabled={current <= 1}
          onClick={() => onPageChange(1)}
        >
          <span className="sr-only">{t("common.goToFirstPage")}</span>
          <DoubleArrowLeftIcon className="h-4 w-4" />
        </Button>
        <Button
          variant="outline"
          className="size-8 p-0"
          disabled={current <= 1}
          onClick={() => onPageChange(current - 1)}
        >
          <span className="sr-only">{t("common.goToPreviousPage")}</span>
          <ChevronLeftIcon className="h-4 w-4" />
        </Button>
        {getPageNumbers(current, totalPages).map((pageNumber, index) => (
          <div key={`${pageNumber}-${index}`} className="flex items-center">
            {pageNumber === "..." ? (
              <span className="px-1 text-sm text-muted-foreground">...</span>
            ) : (
              <Button
                variant={pageNumber === current ? "default" : "outline"}
                className="h-8 min-w-8 px-2"
                onClick={() => onPageChange(pageNumber as number)}
              >
                <span className="sr-only">
                  {t("common.goToPage", { page: pageNumber })}
                </span>
                {pageNumber}
              </Button>
            )}
          </div>
        ))}
        <Button
          variant="outline"
          className="size-8 p-0"
          disabled={current >= totalPages}
          onClick={() => onPageChange(current + 1)}
        >
          <span className="sr-only">{t("common.goToNextPage")}</span>
          <ChevronRightIcon className="h-4 w-4" />
        </Button>
        <Button
          variant="outline"
          className="size-8 p-0 @max-md/content:hidden"
          disabled={current >= totalPages}
          onClick={() => onPageChange(totalPages)}
        >
          <span className="sr-only">{t("common.goToLastPage")}</span>
          <DoubleArrowRightIcon className="h-4 w-4" />
        </Button>
      </div>
    </nav>
  );
}
