import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

const STATUS_VARIANT: Record<
  string,
  "default" | "secondary" | "destructive" | "outline"
> = {
  active: "default",
  inactive: "secondary",
  invited: "outline",
  suspended: "destructive",
  banned: "destructive",
};

const STATUS_I18N_KEY: Record<string, string> = {
  active: "common.active",
  inactive: "common.inactive",
  banned: "common.banned",
};

type StatusBadgeProps = {
  status: string;
  className?: string;
  label?: string;
};

export function StatusBadge({ status, className, label }: StatusBadgeProps) {
  const { t } = useTranslation();
  const variant = STATUS_VARIANT[status] ?? "outline";
  const key = STATUS_I18N_KEY[status];
  return (
    <Badge variant={variant} className={cn("capitalize", className)}>
      {label ?? (key ? t(key) : status)}
    </Badge>
  );
}
