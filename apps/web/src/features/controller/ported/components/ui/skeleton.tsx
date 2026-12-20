import { cn } from "@/features/controller/ported/lib/utils";

export function Skeleton({ className }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={cn("animate-pulse rounded bg-secondary", className)}
    />
  );
}
