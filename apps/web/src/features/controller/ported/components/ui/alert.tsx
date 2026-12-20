import { type HTMLAttributes } from "react";
import { cn } from "@/features/controller/ported/lib/utils";

export function Alert({
  className,
  variant = "default",
  ...props
}: HTMLAttributes<HTMLDivElement> & {
  variant?: "default" | "destructive" | "warning";
}) {
  return (
    <div
      role={variant === "default" ? undefined : "alert"}
      className={cn(
        "rounded-md border px-4 py-3 text-sm",
        variant === "default" && "border-border bg-background text-foreground",
        variant === "destructive" &&
          "border-destructive/40 bg-destructive/10 text-destructive",
        variant === "warning" &&
          "border-warning/40 bg-warning/10 text-warning-foreground",
        className,
      )}
      {...props}
    />
  );
}
