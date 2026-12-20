import { zodResolver } from "@hookform/resolvers/zod";
import { PERMISSIONS } from "@redroid/shared";
import { RotateCcw, Search, X } from "lucide-react";
import { useMemo, useState } from "react";
import { useForm } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import {
  Button,
  Card,
  Label,
  Select,
} from "@/features/controller/ported/components/ui";
import {
  Empty,
  ErrorState,
  FieldError,
  Loading,
  PageHeader,
} from "@/features/controller/ported/components/business";
import {
  operationTypeLabel,
  statusLabel,
} from "@/features/controller/ported/i18n";
import {
  defaultOperationFilters,
  operationFilterSchema,
  type OperationFilterInput,
  type OperationFilters,
} from "../schema";
import { useOperationsQuery } from "../hooks";
import { useInstancesQuery } from "../../instances/hooks";
import { OperationTable } from "../components/operation-table";
import { usePermission } from "@/features/controller/ported/session";

export function OperationsPage() {
  const { t } = useTranslation();
  const canListInstances = usePermission(PERMISSIONS.CLOUD_INSTANCE_LIST);
  const [filters, setFilters] = useState<OperationFilters>(
    defaultOperationFilters,
  );
  const [offset, setOffset] = useState(0);
  const operations = useOperationsQuery(filters, offset);
  const instances = useInstancesQuery(canListInstances);
  const instanceNames = useMemo(
    () =>
      new Map(
        (instances.data?.instances ?? []).map((instance) => [
          instance.id,
          instance.displayName || instance.logicalSerial || instance.id,
        ]),
      ),
    [instances.data],
  );
  const filterForm = useForm<OperationFilterInput, undefined, OperationFilters>(
    {
      resolver: zodResolver(operationFilterSchema),
      defaultValues: defaultOperationFilters,
    },
  );
  const submitFilters = filterForm.handleSubmit((values) => {
    setFilters(values);
    setOffset(0);
  });
  const resetFilters = () => {
    filterForm.reset(defaultOperationFilters);
    setFilters(defaultOperationFilters);
    setOffset(0);
  };

  return (
    <div className="space-y-6">
      <PageHeader title={t("ops.title")} description={t("ops.description")} />
      <div className="flex flex-col gap-2 border-y border-border py-3 text-sm text-muted-foreground sm:flex-row sm:items-center sm:justify-between">
        <p>{t("ops.auditHint")}</p>
        <Link
          className="shrink-0 font-semibold text-foreground underline underline-offset-4"
          to="/ops/controller-audit"
        >
          {t("ops.viewAudit")}
        </Link>
      </div>
      <Card>
        <form
          className="grid gap-3 p-4 md:grid-cols-2 xl:grid-cols-[minmax(220px,1fr)_180px_180px_auto_auto] xl:items-end"
          onSubmit={submitFilters}
        >
          <div className="space-y-2">
            <Label htmlFor="operation-instance">{t("ops.instance")}</Label>
            <Select
              id="operation-instance"
              disabled={instances.isPending}
              {...filterForm.register("instanceId")}
            >
              <option value="">{t("instances.all")}</option>
              {[...(instances.data?.instances ?? [])]
                .sort((left, right) =>
                  (
                    left.displayName ||
                    left.logicalSerial ||
                    left.id
                  ).localeCompare(
                    right.displayName || right.logicalSerial || right.id,
                  ),
                )
                .map((instance) => (
                  <option key={instance.id} value={instance.id}>
                    {t("ops.instanceOption", {
                      name:
                        instance.displayName ||
                        instance.logicalSerial ||
                        t("ops.unnamedInstance"),
                      id: instance.id,
                    })}
                  </option>
                ))}
            </Select>
            <FieldError
              message={filterForm.formState.errors.instanceId?.message}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="operation-status">{t("common.status")}</Label>
            <Select id="operation-status" {...filterForm.register("status")}>
              <option value="">{t("ops.chrome.all")}</option>
              {[
                "queued",
                "running",
                "retry",
                "succeeded",
                "failed",
                "canceled",
              ].map((value) => (
                <option key={value} value={value}>
                  {statusLabel(value)}
                </option>
              ))}
            </Select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="operation-type">{t("common.type")}</Label>
            <Select id="operation-type" {...filterForm.register("type")}>
              <option value="">{t("ops.chrome.all")}</option>
              {[
                "create",
                "start",
                "stop",
                "reset",
                "rebuild",
                "reconfigure",
                "delete",
                "reclaim",
              ].map((value) => (
                <option key={value} value={value}>
                  {operationTypeLabel(value)}
                </option>
              ))}
            </Select>
          </div>
          <Button type="submit">
            <Search aria-hidden="true" className="h-4 w-4" />
            {t("ops.chrome.query")}
          </Button>
          <Button type="button" variant="outline" onClick={resetFilters}>
            <X aria-hidden="true" className="h-4 w-4" />
            {t("common.reset")}
          </Button>
        </form>
      </Card>
      {operations.isPending ? (
        <Loading label={t("ops.loading")} />
      ) : operations.isError ? (
        <ErrorState
          error={operations.error}
          retry={() => void operations.refetch()}
        />
      ) : !operations.data.operations.length ? (
        <Empty title={t("ops.emptyTitle")}>{t("ops.emptyBody")}</Empty>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            {t("ops.totalShown", {
              total: operations.data.total,
              shown: operations.data.operations.length,
            })}
          </p>
          <OperationTable
            data={operations.data.operations}
            instanceNames={instanceNames}
          />
          <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-muted-foreground">
            <span>
              {t("common.rowRange", {
                first: offset + 1,
                last: offset + operations.data.operations.length,
                total: operations.data.total,
              })}
            </span>
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={offset === 0 || operations.isFetching}
                onClick={() => setOffset((value) => Math.max(0, value - 100))}
              >
                <RotateCcw aria-hidden="true" className="h-4 w-4 rotate-180" />
                {t("common.goToPreviousPage")}
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={
                  offset + operations.data.operations.length >=
                    operations.data.total || operations.isFetching
                }
                onClick={() => setOffset((value) => value + 100)}
              >
                {t("common.goToNextPage")}
                <RotateCcw aria-hidden="true" className="h-4 w-4" />
              </Button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
