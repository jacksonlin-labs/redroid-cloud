import { type HTMLAttributes, type ReactNode } from "react";
import { cn } from "@/features/controller/ported/lib/utils";

export function Badge({
  className,
  variant = "neutral",
  children,
  ...props
}: HTMLAttributes<HTMLSpanElement> & {
  variant?: "neutral" | "success" | "warning" | "danger" | "accent";
  children: ReactNode;
}) {
  const variants = {
    neutral: "border-border bg-secondary text-muted-foreground",
    success: "border-success/30 bg-success/10 text-success",
    warning: "border-warning/30 bg-warning/10 text-warning-foreground",
    danger: "border-destructive/30 bg-destructive/10 text-destructive",
    accent: "border-primary/30 bg-primary/10 text-primary",
  };
  return (
    <span
      className={cn(
        "inline-flex min-h-5 items-center gap-1.5 whitespace-nowrap rounded-md border px-2 py-0.5 text-xs font-medium leading-4",
        variants[variant],
        className,
      )}
      {...props}
    >
      {children}
    </span>
  );
}
