import { useEffect, useRef, type HTMLAttributes, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/features/controller/ported/lib/utils";

export function Sheet({
  open,
  onOpenChange,
  children,
  side = "left",
  className,
  mobileOnly = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
  side?: "left" | "right";
  className?: string;
  mobileOnly?: boolean;
}) {
  const { t } = useTranslation();
  const panelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    panelRef.current?.focus();
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onOpenChange(false);
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      previous?.focus();
    };
  }, [open, onOpenChange]);
  if (!open) return null;
  return (
    <div
      className={cn("fixed inset-0 z-50", mobileOnly && "md:hidden")}
      role="dialog"
      aria-modal="true"
    >
      <button
        type="button"
        aria-label={t("ops.chrome.closeNav")}
        className="absolute inset-0 bg-foreground/45"
        onClick={() => onOpenChange(false)}
      />
      <div
        ref={panelRef}
        tabIndex={-1}
        aria-label={t("ops.chrome.mobileNav")}
        className={cn(
          "relative h-full w-72 border-border bg-card outline-none",
          side === "left" ? "border-r" : "ml-auto border-l",
          className,
        )}
      >
        {children}
      </div>
    </div>
  );
}

export function SheetHeader({
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn("border-b border-border px-5 py-4", className)}
      {...props}
    />
  );
}

export function SheetTitle({
  className,
  ...props
}: HTMLAttributes<HTMLHeadingElement>) {
  return <h2 className={cn("text-base font-semibold", className)} {...props} />;
}

export function SheetDescription({
  className,
  ...props
}: HTMLAttributes<HTMLParagraphElement>) {
  return (
    <p
      className={cn("mt-1 text-sm leading-6 text-muted-foreground", className)}
      {...props}
    />
  );
}

export function SheetFooter({
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "flex flex-col-reverse gap-2 border-t border-border px-5 py-4 sm:flex-row sm:justify-end",
        className,
      )}
      {...props}
    />
  );
}
