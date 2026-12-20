import { AlertTriangle, LoaderCircle, RotateCcw, X } from "lucide-react";
import {
  Component,
  useEffect,
  useId,
  useRef,
  useState,
  type ErrorInfo,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { errorMessage } from "@/features/controller/ported/lib/api";
import { statusLabel } from "@/features/controller/ported/i18n";
import i18n from "@/i18n";
import {
  Alert,
  Badge,
  Button,
  Input,
  Label,
  Skeleton,
} from "@/features/controller/ported/components/ui";

type ErrorBoundaryState = { error: Error | null };

export class ErrorBoundary extends Component<
  { children: ReactNode },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Admin UI rendering error", error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <main className="grid min-h-screen place-items-center bg-background px-6 py-12">
        <Alert variant="destructive" className="w-full max-w-xl space-y-3">
          <h1 className="text-lg">{i18n.t("business.crashTitle")}</h1>
          <p>{i18n.t("business.crashBody")}</p>
          <Button variant="outline" onClick={() => window.location.reload()}>
            {i18n.t("business.crashReload")}
          </Button>
        </Alert>
      </main>
    );
  }
}

export function Status({ value, label }: { value?: string; label?: string }) {
  const normalized = value || "unknown";
  const tone = [
    "healthy",
    "available",
    "published",
    "succeeded",
    "active",
    "ready",
    "approved",
    "enabled",
    "cleaned",
    "reclaimed",
  ].includes(normalized)
    ? "success"
    : [
          "failed",
          "error",
          "unhealthy",
          "unavailable",
          "deleted",
          "blocked",
        ].includes(normalized)
      ? "danger"
      : [
            "degraded",
            "retry",
            "grace",
            "reclaiming",
            "requested",
            "allocated",
            "creating",
            "starting",
            "draining",
            "stopping",
            "resetting",
            "rebuilding",
            "deleting",
            "publishing",
            "queued",
            "running",
            "reserved",
            "moved",
            "cleaning",
            "testing",
            "deprecated",
            "canceled",
          ].includes(normalized)
        ? "warning"
        : "neutral";
  return (
    <Badge variant={tone}>
      <span
        aria-hidden="true"
        className="h-1.5 w-1.5 rounded-full bg-current"
      />
      {label ?? statusLabel(normalized)}
    </Badge>
  );
}

export function Loading({
  label,
}: {
  label?: string;
}) {
  const text = label ?? i18n.t("business.loadingController");
  return (
    <div
      className="flex min-h-64 flex-col items-center justify-center gap-4 text-muted-foreground"
      role="status"
      aria-live="polite"
    >
      <LoaderCircle aria-hidden="true" className="h-5 w-5 animate-spin" />
      <span>{text}</span>
      <div className="w-full max-w-md space-y-2" aria-hidden="true">
        <Skeleton className="h-3 w-full" />
        <Skeleton className="h-3 w-4/5" />
        <Skeleton className="h-3 w-11/12" />
      </div>
    </div>
  );
}

export function TableLoading({
  columns = 5,
  rows = 5,
}: {
  columns?: number;
  rows?: number;
}) {
  return (
    <div className="space-y-3 p-4" role="status" aria-label={i18n.t("business.loadingData")}>
      {Array.from({ length: rows }).map((_, row) => (
        <div
          key={row}
          className="grid gap-3"
          style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
        >
          {Array.from({ length: columns }).map((__, column) => (
            <Skeleton key={column} className="h-5" />
          ))}
        </div>
      ))}
    </div>
  );
}

export function Empty({
  title,
  children,
  action,
}: {
  title: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex min-h-56 flex-col items-center justify-center border-y border-border px-6 py-12 text-center">
      <h2>{title}</h2>
      <p className="mt-2 max-w-xl text-sm leading-6 text-muted-foreground">
        {children}
      </p>
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

export function ErrorState({
  error,
  retry,
}: {
  error: unknown;
  retry?: () => void;
}) {
  return (
    <Alert variant="destructive" className="flex flex-wrap items-start gap-3">
      <AlertTriangle aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0" />
      <div className="min-w-0 flex-1">
        <h2 className="text-base">{i18n.t("business.loadFailed")}</h2>
        <p className="mt-1">{errorMessage(error)}</p>
      </div>
      {retry && (
        <Button variant="outline" size="sm" onClick={retry}>
          <RotateCcw aria-hidden="true" className="h-4 w-4" />
          {i18n.t("business.retry")}
        </Button>
      )}
    </Alert>
  );
}

const confirmationSchema = z.object({ confirmation: z.string() });

export function ConfirmDialog({
  open,
  title,
  target,
  impact,
  confirmLabel,
  exact = true,
  busy,
  confirmDisabled,
  error,
  onClose,
  onConfirm,
}: {
  open: boolean;
  title: string;
  target: string;
  impact: ReactNode;
  confirmLabel: string;
  exact?: boolean;
  busy?: boolean;
  /**
   * The action cannot be carried out right now and `impact` says why. The
   * dialog still opens - an operator who clicks a button deserves the reason,
   * not a greyed-out control with no explanation.
   */
  confirmDisabled?: boolean;
  error?: unknown;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const inputId = useId();
  const titleId = `${inputId}-title`;
  const [confirmation, setConfirmation] = useState("");
  const { register, handleSubmit, reset } = useForm<
    z.infer<typeof confirmationSchema>
  >({
    resolver: zodResolver(confirmationSchema),
    defaultValues: { confirmation: "" },
  });
  useEffect(() => {
    if (!open) return;
    reset({ confirmation: "" });
    setConfirmation("");
    const previous = document.activeElement as HTMLElement | null;
    panelRef.current?.focus();
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onCloseRef.current();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      previous?.focus();
    };
  }, [open, reset]);
  return open
    ? createPortal(
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby={titleId}
        >
          <button
            type="button"
            aria-label={i18n.t("business.closeConfirm")}
            className="absolute inset-0 bg-foreground/50"
            onClick={onClose}
          />
          <div
            ref={panelRef}
            tabIndex={-1}
            className="relative z-50 flex max-h-[calc(100vh-2rem)] w-full max-w-xl flex-col overflow-hidden rounded-lg border border-border bg-card text-card-foreground shadow-lg outline-none"
          >
            <form
              className="flex min-h-0 flex-1 flex-col"
              onSubmit={handleSubmit(onConfirm)}
            >
              <div className="flex shrink-0 items-start justify-between gap-4 border-b border-border px-5 py-4">
                <div>
                  <h2 id={titleId}>{title}</h2>
                  <p className="mt-1 font-mono text-xs text-muted-foreground">
                    {target}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={i18n.t("business.closeConfirm")}
                  onClick={onClose}
                >
                  <X aria-hidden="true" className="h-4 w-4" />
                </Button>
              </div>
              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-5">
                <Alert variant="destructive">{impact}</Alert>
                {error !== undefined && error !== null ? (
                  <Alert variant="destructive" role="alert">
                    <div className="flex items-start gap-3">
                      <AlertTriangle
                        aria-hidden="true"
                        className="mt-0.5 h-5 w-5 shrink-0"
                      />
                      <div>
                        <p className="font-medium">{i18n.t("business.notSubmitted")}</p>
                        <p className="mt-1">{errorMessage(error)}</p>
                      </div>
                    </div>
                  </Alert>
                ) : null}
                {exact && (
                  <div className="space-y-2">
                    <Label htmlFor={inputId}>{i18n.t("business.confirmId")}</Label>
                    <Input
                      id={inputId}
                      autoComplete="off"
                      {...register("confirmation", {
                        onChange: (event) =>
                          setConfirmation(event.target.value),
                      })}
                    />
                    <p className="font-mono text-xs text-muted-foreground">
                      {i18n.t("business.target", { target })}
                    </p>
                  </div>
                )}
              </div>
              <div className="flex shrink-0 justify-end gap-2 border-t border-border px-5 py-4">
                <Button type="button" variant="outline" onClick={onClose}>
                  {i18n.t("common.cancel")}
                </Button>
                <Button
                  type="submit"
                  variant="destructive"
                  disabled={
                    busy ||
                    confirmDisabled ||
                    (exact && confirmation !== target)
                  }
                >
                  {busy ? i18n.t("business.submitting") : confirmLabel}
                </Button>
              </div>
            </form>
          </div>
        </div>,
        document.body,
      )
    : null;
}

export function FieldError({ message }: { message?: string }) {
  return message ? <p className="text-xs text-destructive">{message}</p> : null;
}
