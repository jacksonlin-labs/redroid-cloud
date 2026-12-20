import { useEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "./button";

export function AlertDialog({
  open,
  onOpenChange,
  title,
  description,
  target,
  confirmLabel,
  busy = false,
  onConfirm,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: ReactNode;
  target?: string;
  confirmLabel?: string;
  busy?: boolean;
  onConfirm: () => void;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const resolvedConfirm = confirmLabel ?? t("ops.chrome.confirmDelete");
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
  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="alert-dialog-title"
    >
      <button
        type="button"
        aria-label={t("business.closeConfirm")}
        className="absolute inset-0 bg-foreground/50"
        onClick={() => onOpenChange(false)}
      />
      <div
        ref={panelRef}
        tabIndex={-1}
        className="relative z-50 flex max-h-[calc(100vh-2rem)] w-full max-w-md flex-col overflow-hidden rounded-lg border border-border bg-card outline-none"
      >
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
          <div className="flex items-start gap-3">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-md bg-destructive/10 text-destructive">
              <AlertTriangle aria-hidden="true" className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <h2 id="alert-dialog-title" className="text-base font-semibold">
                {title}
              </h2>
              {target && (
                <code className="mt-1 block break-all text-xs text-muted-foreground">
                  {target}
                </code>
              )}
            </div>
          </div>
          <div className="mt-4 text-sm leading-6 text-muted-foreground">
            {description}
          </div>
          {children}
        </div>
        <div className="shrink-0 flex flex-col-reverse gap-2 border-t border-border px-5 py-4 sm:flex-row sm:justify-end">
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={busy}
          >
            {t("common.cancel")}
          </Button>
          <Button variant="destructive" onClick={onConfirm} disabled={busy}>
            {busy ? t("business.submitting") : resolvedConfirm}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
