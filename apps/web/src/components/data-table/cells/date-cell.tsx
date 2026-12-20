import { format, formatDistanceToNow } from "date-fns";
import { zhCN } from "date-fns/locale";
import { cn } from "@/lib/utils";

type DateCellProps = {
  value: string | Date | null | undefined;
  relative?: boolean;
  className?: string;
  fallback?: string;
};

export function DateCell({
  value,
  relative = false,
  className,
  fallback = "—",
}: DateCellProps) {
  if (!value) {
    return (
      <span className={cn("text-muted-foreground", className)}>{fallback}</span>
    );
  }

  const date = typeof value === "string" ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) {
    return (
      <span className={cn("text-muted-foreground", className)}>{fallback}</span>
    );
  }

  const locale = zhCN;
  const label = relative
    ? formatDistanceToNow(date, { addSuffix: true, locale })
    : format(date, "yyyy-MM-dd HH:mm", { locale });

  return (
    <time
      dateTime={date.toISOString()}
      className={cn("text-muted-foreground", className)}
      title={date.toLocaleString()}
    >
      {label}
    </time>
  );
}
