import { Ban } from "lucide-react";
import { PERMISSIONS } from "@redroid/shared";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useParams } from "react-router-dom";
import {
  Alert,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/features/controller/ported/components/ui";
import {
  ConfirmDialog,
  ErrorState,
  formatDate,
  KeyValue,
  Loading,
  PageHeader,
  Status,
} from "@/features/controller/ported/components/business";
import {
  operationStepLabel,
  operationTypeLabel,
} from "@/features/controller/ported/i18n";
import { useCancelOperationMutation, useOperationQuery } from "../hooks";
import { usePermission } from "@/features/controller/ported/session";

export function OperationDetailPage() {
  const { t } = useTranslation();
  const canCancel = usePermission(PERMISSIONS.OPS_OPERATION_CANCEL);
  const { id = "" } = useParams();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const operation = useOperationQuery(id);
  const cancel = useCancelOperationMutation(id);

  if (operation.isPending) return <Loading label={t("ops.detail.loading")} />;
  if (operation.isError)
    return (
      <ErrorState
        error={operation.error}
        retry={() => void operation.refetch()}
      />
    );
  const data = operation.data;
  const cancelable =
    data.status === "queued" &&
    data.stepIndex === 0 &&
    ["scheduled", "reserved"].includes(data.currentStep);

  return (
    <div className="space-y-6">
      <PageHeader
        title={operationTypeLabel(data.type)}
        description={data.id}
        actions={<Status value={data.status} />}
      />
      <Card>
        <CardContent
          className="flex items-center gap-5 py-7"
          aria-live="polite"
        >
          <div className="grid h-16 w-16 shrink-0 place-items-center border border-foreground/50 text-xl font-bold tabular-nums">
            {data.stepIndex + 1}
          </div>
          <div>
            <span className="text-sm text-muted-foreground">
              {t("ops.detail.checkpoint")}
            </span>
            <h2 className="mt-1 text-2xl">
              {operationStepLabel(data.currentStep)}
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              {t("ops.detail.attempts", {
                attempt: data.attempt,
                max: data.maxAttempts,
              })}
            </p>
          </div>
        </CardContent>
      </Card>
      <div className="grid gap-6 xl:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>{t("ops.detail.info")}</CardTitle>
          </CardHeader>
          <CardContent>
            <dl>
              <KeyValue label={t("ops.detail.instance")}>
                <Link
                  className="font-mono text-xs underline underline-offset-4"
                  to={`/cloud/instances/${data.instanceId}`}
                >
                  {data.instanceId}
                </Link>
              </KeyValue>
              <KeyValue label={t("ops.detail.created")}>
                {formatDate(data.createdAt)}
              </KeyValue>
              <KeyValue label={t("ops.detail.updated")}>
                {formatDate(data.updatedAt)}
              </KeyValue>
              <KeyValue label={t("ops.detail.status")}>
                <Status value={data.status} />
              </KeyValue>
            </dl>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>{t("ops.detail.terminalTitle")}</CardTitle>
            <CardDescription>{t("ops.detail.terminalDesc")}</CardDescription>
          </CardHeader>
          <CardContent>
            {data.lastErrorCode || data.lastErrorDetail ? (
              <Alert variant="destructive">
                <strong>{data.lastErrorCode || "OPERATION_FAILED"}</strong>
                <p className="mt-2">
                  {data.lastErrorDetail || t("ops.detail.noErrorDetail")}
                </p>
              </Alert>
            ) : (
              <p className="text-sm leading-6 text-muted-foreground">
                {t("ops.detail.noError")}
              </p>
            )}
          </CardContent>
        </Card>
      </div>
      {cancel.isError && <ErrorState error={cancel.error} />}
      {canCancel ? (
        <div className="flex flex-wrap items-center gap-3">
          <Button
            variant="destructive-outline"
            disabled={!cancelable || cancel.isPending}
            onClick={() => setConfirmOpen(true)}
          >
            <Ban aria-hidden="true" className="h-4 w-4" />
            {cancel.isPending
              ? t("ops.detail.canceling")
              : t("ops.detail.cancel")}
          </Button>
          <span className="text-sm text-muted-foreground">
            {t("ops.detail.cancelHint")}
          </span>
        </div>
      ) : null}
      {canCancel ? (
        <ConfirmDialog
          open={confirmOpen}
          title={t("ops.detail.cancelTitle")}
          target={data.id}
          impact={<p>{t("ops.detail.cancelImpact")}</p>}
          confirmLabel={t("ops.detail.confirmCancel")}
          exact={false}
          busy={cancel.isPending}
          onClose={() => setConfirmOpen(false)}
          onConfirm={() =>
            cancel.mutate(undefined, { onSuccess: () => setConfirmOpen(false) })
          }
        />
      ) : null}
    </div>
  );
}
