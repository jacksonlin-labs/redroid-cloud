import { useMemo, useState } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { useQuery } from "@tanstack/react-query";
import { PERMISSIONS } from "@redroid/shared";
import {
  ArrowLeft,
  Play,
  RefreshCcw,
  Settings2,
  Square,
  Trash2,
} from "lucide-react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/features/controller/ported/components/ui";
import {
  DataTable,
  ErrorState,
  formatBytes,
  formatDate,
  KeyValue,
  Loading,
  PageHeader,
  Status,
} from "@/features/controller/ported/components/business";
import {
  auditActionLabel,
  operationStepLabel,
  operationTypeLabel,
} from "@/features/controller/ported/i18n";
import {
  idempotencyKey,
  type Operation,
} from "@/features/controller/ported/lib/api";
import {
  useInstanceCatalogQuery,
  useInstanceDashboardQuery,
  useInstanceMutations,
  useInstanceOperationsQuery,
  useInstanceQuery,
} from "../hooks";
import {
  InstanceActionDialog,
  type InstanceAction,
} from "../components/instance-action-dialog";
import { ReconfigureInstanceSheet } from "../components/reconfigure-instance-sheet";
import {
  usePermission,
  useSession,
} from "@/features/controller/ported/session";
import {
  acquireControl,
  getInstanceReadyRun,
  listControlSessions,
} from "@/api";
import { toast } from "sonner";
import { useTranslation } from "react-i18next";
import { useQuarantinesQuery } from "../../quarantines/hooks";
import { useAuditQuery } from "../../audit/hooks";
import {
  canDeleteInstance,
  canReconfigureInstance,
  canStartInstance,
  canStopInstance,
} from "../instance-action-policy";
import { proxyProfileLabelById } from "../proxy-profile-label";

export function InstanceDetailPage() {
  const { t } = useTranslation();
  const canStart = usePermission(PERMISSIONS.CLOUD_INSTANCE_START);
  const canStop = usePermission(PERMISSIONS.CLOUD_INSTANCE_STOP);
  const canReset = usePermission(PERMISSIONS.CLOUD_INSTANCE_RESET);
  const canRebuild = usePermission(PERMISSIONS.CLOUD_INSTANCE_REBUILD);
  const canReconfigure = usePermission(PERMISSIONS.CLOUD_INSTANCE_RECONFIGURE);
  const canRenew = usePermission(PERMISSIONS.CLOUD_INSTANCE_RENEW);
  const canDelete = usePermission(PERMISSIONS.CLOUD_INSTANCE_DELETE);
  const canViewDashboard = usePermission(PERMISSIONS.DASHBOARD_VIEW);
  const canListOperations = usePermission(PERMISSIONS.OPS_OPERATION_LIST);
  const canViewCleanup = usePermission(PERMISSIONS.OPS_CLEANUP_LIST);
  const canViewAudit = usePermission(PERMISSIONS.SYSTEM_AUDIT_LIST);
  // Every hook has to run before the `instance.isPending` early return below.
  // Declaring these three after it changed the hook count between the loading
  // render and the loaded one, which React answers by throwing — a blank page.
  const canControl = usePermission(PERMISSIONS.CONTROL_SESSION_OPEN);
  const canViewReadyRun = usePermission(PERMISSIONS.AUTOMATION_JOB_VIEW);
  const { csrfToken } = useSession();
  const [opening, setOpening] = useState(false);
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const mutations = useInstanceMutations();
  const [action, setAction] = useState<InstanceAction | null>(null);
  const [reconfiguring, setReconfiguring] = useState(false);
  const instance = useInstanceQuery(id);
  const operations = useInstanceOperationsQuery(id, canListOperations);
  const quarantines = useQuarantinesQuery("", canViewCleanup);
  const audit = useAuditQuery(canViewAudit);
  const dashboard = useInstanceDashboardQuery(canViewDashboard);
  const catalogQuery = useInstanceCatalogQuery(reconfiguring);
  // Load the catalog whenever this instance carries a device profile so the
  // detail view can show the identity it claims (model/brand/fingerprint) next
  // to the generated serial/MAC/ID — the same values getprop reports on device.
  // Shares the catalog query cache with the reconfigure sheet above.
  // The catalog also names the image: an id alone is not something an operator
  // can match against the published list.
  const deviceCatalogQuery = useInstanceCatalogQuery(Boolean(instance.data));
  const readyRun = useQuery({
    queryKey: ["automation", "ready-run", id],
    queryFn: () => getInstanceReadyRun(id),
    enabled: canViewReadyRun && id.length > 0,
    refetchInterval: 5_000,
  });
  const operationColumns = useMemo<ColumnDef<Operation, unknown>[]>(
    () => [
      {
        header: t("instanceUi.detail.opsId"),
        cell: ({ row }) => (
          <Link
            className="font-mono text-xs underline underline-offset-4"
            to={`/ops/tasks/${row.original.id}`}
          >
            {row.original.id}
          </Link>
        ),
      },
      {
        header: t("common.type"),
        accessorKey: "type",
        cell: ({ row }) => operationTypeLabel(row.original.type),
      },
      {
        header: t("common.status"),
        accessorKey: "status",
        cell: ({ row }) => <Status value={row.original.status} />,
      },
      {
        header: t("instanceUi.detail.opsStep"),
        accessorKey: "currentStep",
        cell: ({ row }) => operationStepLabel(row.original.currentStep),
      },
      {
        header: t("instanceUi.detail.opsAttempts"),
        accessorKey: "attempt",
        cell: ({ row }) => (
          <span className="tabular-nums">
            {row.original.attempt} / {row.original.maxAttempts}
          </span>
        ),
      },
      {
        header: t("instanceUi.columns.updated"),
        accessorKey: "updatedAt",
        cell: ({ row }) => formatDate(row.original.updatedAt),
      },
    ],
    [t],
  );

  if (instance.isPending) return <Loading />;
  if (instance.isError)
    return (
      <ErrorState
        error={instance.error}
        retry={() => void instance.refetch()}
      />
    );

  const data = instance.data;
  const deviceProfile = data.deviceProfileId
    ? deviceCatalogQuery.data?.deviceProfiles.find(
        (profile) => profile.id === data.deviceProfileId,
      )
    : undefined;
  const healthLabel =
    (
      {
        healthy: t("status.healthy"),
        unknown: t("status.unknown"),
        error: t("instanceUi.abnormal"),
      } as Record<string, string>
    )[data.healthState] ?? data.healthState;
  const publicationLabel =
    (
      {
        published: t("status.published"),
        publishing: t("status.publishing"),
        unpublished: t("status.unpublished"),
      } as Record<string, string>
    )[data.publicationState] ?? data.publicationState;
  const instanceQuarantines = (quarantines.data?.quarantines ?? []).filter(
    (item) => item.instanceId === id,
  );
  const instanceAudit = (audit.data?.events ?? []).filter(
    (item) => item.targetId === id,
  );
  const available = data.observedState === "available";
  const stopped = canStartInstance(data);
  const canOpen =
    available &&
    data.healthState === "healthy" &&
    data.publicationState === "published";

  /*
   * "打开设备" used to link to the legacy device backend's own web UI on port
   * 7100, which the `redroid_legacy_ports` nftables table has dropped for
   * non-loopback ingress since 2026-08-24 — the link could not open for anyone
   * on the LAN. It now does what the device pool does: take the control session
   * and go to this platform's workspace.
   */
  const openWorkspace = async () => {
    setOpening(true);
    try {
      // Reuse a session already held for this instance rather than acquiring a
      // second one, which the platform would refuse anyway.
      const existing = (await listControlSessions()).find(
        (session) => session.instanceId === id && session.status === "active",
      );
      const session =
        existing ??
        (await acquireControl(
          id,
          csrfToken,
          idempotencyKey("control.acquire"),
        ));
      if (session.capabilities.dataPlane !== "redroid-control-v1") {
        toast.error(t("overview.workspaceDisabled"));
        return;
      }
      window.location.assign(`/workspace/${session.id}`);
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : t("instanceUi.detail.openFailed"),
      );
    } finally {
      setOpening(false);
    }
  };

  const openAction = (selected: InstanceAction) => {
    mutations.action.reset();
    setAction(selected);
  };

  const runAction = (selected: InstanceAction) => {
    mutations.action.mutate(
      { instanceId: id, selected, expectedUpdatedAt: data.updatedAt },
      {
        onSuccess: (ticket) => {
          setAction(null);
          if (ticket && "operationId" in ticket) {
            navigate(`/ops/tasks/${ticket.operationId}`);
          }
        },
      },
    );
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title={data.displayName || data.logicalSerial}
        description={`${data.id} · ${data.logicalSerial}`}
        actions={
          <Link to="/cloud/instances">
            <Button variant="outline">
              <ArrowLeft aria-hidden="true" className="h-4 w-4" />
              {t("instanceUi.detail.back")}
            </Button>
          </Link>
        }
      />
      <section
        className="grid border-y border-foreground/30 sm:grid-cols-2 lg:grid-cols-5"
        aria-label={t("instanceUi.detail.trackAria")}
      >
        {[
          [t("instanceUi.detail.desired"), data.desiredState],
          [t("instanceUi.detail.observed"), data.observedState],
          [t("instanceUi.detail.health"), data.healthState],
          [t("instanceUi.detail.publish"), data.publicationState],
          [t("instanceUi.detail.reclaim"), data.leaseStatus || "manual"],
        ].map(([label, value]) => (
          <div
            key={label}
            className="border-b border-border px-4 py-4 first:pl-0 last:border-b-0 lg:border-b-0 lg:border-r lg:last:border-r-0"
          >
            <span className="block text-xs text-muted-foreground">{label}</span>
            <div className="mt-2">
              <Status
                value={value}
                label={value === "manual" ? t("instanceUi.manual") : undefined}
              />
            </div>
          </div>
        ))}
      </section>
      <div className="flex flex-wrap gap-2">
        {canStart ? (
          <Button
            variant="outline"
            disabled={!stopped}
            onClick={() => openAction("start")}
          >
            <Play aria-hidden="true" className="h-4 w-4" />
            {t("operation.start")}
          </Button>
        ) : null}
        {canStop ? (
          <Button
            variant="outline"
            disabled={!canStopInstance(data)}
            onClick={() => openAction("stop")}
          >
            <Square aria-hidden="true" className="h-4 w-4" />
            {t("operation.stop")}
          </Button>
        ) : null}
        {canReset ? (
          <Button
            variant="outline"
            disabled={!available && !stopped}
            onClick={() => openAction("reset")}
          >
            <RefreshCcw aria-hidden="true" className="h-4 w-4" />
            {t("operation.reset")}
          </Button>
        ) : null}
        {canRebuild ? (
          <Button
            variant="outline"
            disabled={!available && !stopped}
            onClick={() => openAction("rebuild")}
          >
            <RefreshCcw aria-hidden="true" className="h-4 w-4" />
            {t("operation.rebuild")}
          </Button>
        ) : null}
        {canReconfigure ? (
          <Button
            variant="outline"
            disabled={!canReconfigureInstance(data)}
            title={
              canReconfigureInstance(data)
                ? t("instanceUi.actions.reconfigureHint")
                : t("instanceUi.actions.reconfigureDisabled")
            }
            onClick={() => {
              mutations.reconfigure.reset();
              setReconfiguring(true);
            }}
          >
            <Settings2 aria-hidden="true" className="h-4 w-4" />
            {t("operation.reconfigureShort")}
          </Button>
        ) : null}
        {canRenew ? (
          <Button
            variant="outline"
            disabled={data.leaseStatus !== "active"}
            onClick={() => openAction("renew")}
          >
            {t("instanceUi.detail.renewTwoHours")}
          </Button>
        ) : null}
        {canDelete ? (
          <Button
            variant="destructive-outline"
            disabled={!canDeleteInstance(data)}
            title={
              canDeleteInstance(data)
                ? t("instanceUi.actions.deleteTitle")
                : t("instanceUi.actions.deleteDisabled")
            }
            onClick={() => openAction("delete")}
          >
            <Trash2 aria-hidden="true" className="h-4 w-4" />
            {t("operation.delete")}
          </Button>
        ) : null}
        {canOpen && canControl && (
          <Button disabled={opening} onClick={() => void openWorkspace()}>
            {opening
              ? t("instanceUi.connecting")
              : t("instanceUi.detail.openDevice")}
          </Button>
        )}
      </div>
      {mutations.action.isError && (
        <ErrorState error={mutations.action.error} />
      )}
      {canRebuild ? (
        <p className="text-xs leading-6 text-muted-foreground">
          {t("instanceUi.detail.rebuildHint")}
        </p>
      ) : null}
      {canReconfigure && (
        <ReconfigureInstanceSheet
          instance={data}
          open={reconfiguring}
          onOpenChange={(next) => {
            if (!mutations.reconfigure.isPending) setReconfiguring(next);
          }}
          busy={mutations.reconfigure.isPending}
          error={mutations.reconfigure.error}
          catalogQuery={catalogQuery}
          capacity={dashboard.data?.capacity}
          onSubmit={(patch) =>
            mutations.reconfigure.mutate(
              {
                instanceId: id,
                patch,
                expectedUpdatedAt: data.updatedAt,
              },
              {
                onSuccess: (result) => {
                  setReconfiguring(false);
                  if (result.operation)
                    navigate(`/ops/tasks/${result.operation.operationId}`);
                },
              },
            )
          }
        />
      )}
      <div className="grid gap-6 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>{t("instanceUi.detail.runtimeTitle")}</CardTitle>
            <CardDescription>
              {t("instanceUi.detail.runtimeDesc")}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <dl>
              <KeyValue label={t("instanceUi.detail.healthState")}>
                {healthLabel}
              </KeyValue>
              <KeyValue label={t("instanceUi.detail.publicationState")}>
                {publicationLabel}
              </KeyValue>
              <KeyValue label={t("instanceUi.detail.adbAddress")}>
                <code>127.0.0.1:{data.adbPort}</code>
              </KeyValue>
              <KeyValue label={t("instanceUi.detail.publish")}>
                {data.publish ? t("instanceUi.yes") : t("instanceUi.no")}
              </KeyValue>
              <KeyValue label={t("instanceUi.detail.lastUpdated")}>
                {formatDate(data.updatedAt)}
              </KeyValue>
            </dl>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t("instanceUi.detail.specTitle")}</CardTitle>
            <CardDescription>{t("instanceUi.detail.specDesc")}</CardDescription>
          </CardHeader>
          <CardContent>
            <dl>
              <KeyValue label="Android">
                {data.androidRelease || "—"} / API {data.apiLevel || "—"}
              </KeyValue>
              <KeyValue label={t("instanceUi.detail.image")}>
                {(() => {
                  const image = deviceCatalogQuery.data?.images.find(
                    (entry) => entry.id === data.imageId,
                  );
                  return (
                    <span>
                      {image ? (
                        <span className="block font-medium">
                          {image.name || t("instanceUi.unnamedImage")}
                        </span>
                      ) : null}
                      <code className="block text-xs text-muted-foreground">
                        {data.imageId || "—"}
                      </code>
                    </span>
                  );
                })()}
              </KeyValue>
              <KeyValue label={t("instanceUi.detail.resource")}>
                <code>{data.resourceProfileId || "—"}</code>
                {data.hardwareCustomized ? (
                  <span className="ml-2 text-xs text-muted-foreground">
                    {t("instanceUi.customized")}
                  </span>
                ) : null}
              </KeyValue>
              <KeyValue label={t("instanceUi.detail.network")}>
                {data.proxyProfileId ? (
                  <span title={data.proxyProfileId}>
                    {proxyProfileLabelById(
                      data.proxyProfileId,
                      deviceCatalogQuery.data?.proxyProfiles ?? [],
                    )}
                  </span>
                ) : (
                  <code>{t("instanceUi.none")}</code>
                )}
              </KeyValue>
              <KeyValue label={t("instanceUi.detail.cpuMemory")}>
                {data.cpuMillicores
                  ? t("instanceUi.format.cores", {
                      count: (data.cpuMillicores / 1000).toLocaleString(),
                    })
                  : "—"}{" "}
                / {data.memoryBytes ? formatBytes(data.memoryBytes) : "—"}
              </KeyValue>
              <KeyValue label={t("instanceUi.detail.diskInodes")}>
                {data.diskBytes ? formatBytes(data.diskBytes) : "—"} /{" "}
                {data.inodeLimit?.toLocaleString() || "—"}
              </KeyValue>
              <KeyValue label={t("instanceUi.detail.screen")}>
                {data.bootProfile
                  ? t("instanceUi.format.screen", {
                      width: data.bootProfile.width,
                      height: data.bootProfile.height,
                      dpi: data.bootProfile.dpi,
                      fps: data.bootProfile.fps,
                    })
                  : "—"}
              </KeyValue>
              <KeyValue label={t("instanceUi.detail.gpuPids")}>
                {data.bootProfile
                  ? data.bootProfile.gpuMode === "host"
                    ? t("instanceUi.gpu.host")
                    : t("instanceUi.gpu.guest")
                  : "—"}{" "}
                / {data.pidsLimit?.toLocaleString() || "—"} PID
              </KeyValue>
            </dl>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t("instanceUi.detail.identityTitle")}</CardTitle>
            <CardDescription>
              {t("instanceUi.detail.identityDesc")}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <dl>
              <KeyValue label={t("instanceUi.detail.profile")}>
                <code>
                  {data.deviceProfileId || t("instanceUi.notConfigured")}
                </code>
                {deviceProfile ? (
                  <span className="ml-2 text-xs text-muted-foreground">
                    {deviceProfile.name}
                  </span>
                ) : data.deviceProfileId ? null : (
                  <span className="ml-2 text-xs text-muted-foreground">
                    {t("instanceUi.defaultIdentity")}
                  </span>
                )}
              </KeyValue>
              {deviceProfile ? (
                <>
                  <KeyValue label={t("instanceUi.detail.brand")}>
                    <code>{deviceProfile.spec.brand}</code> /{" "}
                    <code>{deviceProfile.spec.manufacturer}</code>
                  </KeyValue>
                  <KeyValue label={t("instanceUi.detail.model")}>
                    <code>{deviceProfile.spec.model}</code>
                  </KeyValue>
                  <KeyValue label={t("instanceUi.detail.deviceProduct")}>
                    <code>{deviceProfile.spec.device}</code> /{" "}
                    <code>{deviceProfile.spec.productName}</code>
                  </KeyValue>
                  {deviceProfile.spec.board || deviceProfile.spec.platform ? (
                    <KeyValue label={t("instanceUi.detail.board")}>
                      <code>{deviceProfile.spec.board || "—"}</code> /{" "}
                      <code>{deviceProfile.spec.platform || "—"}</code>
                    </KeyValue>
                  ) : null}
                  <KeyValue label={t("instanceUi.detail.buildId")}>
                    <code>{deviceProfile.spec.buildId}</code> /{" "}
                    <code>{deviceProfile.spec.securityPatch}</code>
                  </KeyValue>
                  <KeyValue label={t("instanceUi.detail.fingerprint")}>
                    <code className="break-all">
                      {deviceProfile.spec.brand}/
                      {deviceProfile.spec.productName}/
                      {deviceProfile.spec.device}:
                      {deviceProfile.spec.androidRelease}/
                      {deviceProfile.spec.buildId}/
                      {deviceProfile.spec.incremental}:user/release-keys
                    </code>
                  </KeyValue>
                </>
              ) : null}
              {data.deviceIdentity ? (
                <>
                  <KeyValue label={t("instanceUi.detail.serial")}>
                    <code>{data.deviceIdentity.serial}</code>
                  </KeyValue>
                  <KeyValue label={t("instanceUi.detail.mac")}>
                    <code>{data.deviceIdentity.wifiMac}</code> /{" "}
                    <code>{data.deviceIdentity.bluetoothMac}</code>
                  </KeyValue>
                  <KeyValue label={t("instanceUi.detail.androidId")}>
                    <code>{data.deviceIdentity.androidId}</code> /{" "}
                    <code>{data.deviceIdentity.advertisingId}</code>
                  </KeyValue>
                </>
              ) : null}
              {!data.deviceProfileId && !data.deviceIdentity ? (
                <p className="border-t border-border py-3 text-sm text-muted-foreground">
                  {t("instanceUi.detail.noIdentity")}
                </p>
              ) : null}
            </dl>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t("instanceUi.detail.leaseTitle")}</CardTitle>
            <CardDescription>
              {t("instanceUi.detail.leaseDesc")}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <dl>
              <KeyValue label={t("instanceUi.detail.reclaim")}>
                {data.leaseStatus
                  ? t("instanceUi.format.expiresAt", {
                      date: formatDate(data.leaseExpiresAt),
                    })
                  : t("instanceUi.detail.leaseOff")}
              </KeyValue>
              {data.leaseStatus && (
                <KeyValue label={t("instanceUi.detail.leaseMax")}>
                  {formatDate(data.leaseMaxAt)}
                </KeyValue>
              )}
              {data.configuredAt ? (
                <KeyValue label={t("instanceUi.detail.configuredAt")}>
                  {formatDate(data.configuredAt)}
                </KeyValue>
              ) : null}
              <KeyValue label="Project ID">{data.projectId}</KeyValue>
              <KeyValue label={t("instanceUi.detail.dataPath")}>
                <code>{data.dataPath}</code>
              </KeyValue>
            </dl>
          </CardContent>
        </Card>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>{t("instanceUi.detail.readyRunTitle")}</CardTitle>
          <CardDescription>
            {t("instanceUi.detail.readyRunDesc")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {!canViewReadyRun ? (
            <p className="text-sm text-muted-foreground">
              {t("instanceUi.detail.readyRunNoPermission")}
            </p>
          ) : readyRun.isPending ? (
            <Loading label={t("instanceUi.detail.readyRunTitle")} />
          ) : readyRun.isError ? (
            <ErrorState
              error={readyRun.error}
              retry={() => void readyRun.refetch()}
            />
          ) : readyRun.data ? (
            <dl>
              <KeyValue label={t("instanceUi.detail.readyRunJob")}>
                <a
                  className="font-mono text-xs underline underline-offset-4"
                  href={`/automation/jobs/${readyRun.data.jobId}`}
                >
                  {readyRun.data.jobId}
                </a>
              </KeyValue>
              <KeyValue label={t("common.status")}>
                <Status value={readyRun.data.jobStatus} />
              </KeyValue>
              <KeyValue label={t("instanceUi.detail.readyRunScript")}>
                <a
                  className="font-mono text-xs underline underline-offset-4"
                  href={`/automation/scripts/${readyRun.data.scriptId}`}
                >
                  {readyRun.data.scriptId}
                </a>
              </KeyValue>
              <KeyValue label={t("common.status")}>
                <Status value={readyRun.data.jobStatus} />
              </KeyValue>
              <KeyValue label={t("instanceUi.detail.readyRunCreated")}>
                {formatDate(readyRun.data.createdAt)}
              </KeyValue>
            </dl>
          ) : (
            <p className="text-sm text-muted-foreground">
              {t("instanceUi.detail.readyRunEmpty")}
            </p>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>{t("instanceUi.detail.opsTitle")}</CardTitle>
          <CardDescription>{t("instanceUi.detail.opsDesc")}</CardDescription>
        </CardHeader>
        <CardContent>
          {!canListOperations ? (
            <p className="text-sm text-muted-foreground">
              {t("instanceUi.detail.opsNoPermission")}
            </p>
          ) : operations.isPending ? (
            <Loading label={t("instanceUi.detail.opsLoading")} />
          ) : operations.isError ? (
            <ErrorState
              error={operations.error}
              retry={() => void operations.refetch()}
            />
          ) : (
            <DataTable
              label={t("instanceUi.detail.opsLabel", { id: data.id })}
              data={operations.data?.operations ?? []}
              columns={operationColumns}
              getRowId={(row) => row.id}
            />
          )}
        </CardContent>
      </Card>
      <div className="grid gap-6 xl:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>{t("instanceUi.detail.cleanupTitle")}</CardTitle>
            <CardDescription>
              {t("instanceUi.detail.cleanupDesc")}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {!canViewCleanup ? (
              <p className="text-sm text-muted-foreground">
                {t("instanceUi.detail.cleanupNoPermission")}
              </p>
            ) : quarantines.isPending ? (
              <Loading label={t("instanceUi.detail.cleanupLoading")} />
            ) : quarantines.isError ? (
              <ErrorState
                error={quarantines.error}
                retry={() => void quarantines.refetch()}
              />
            ) : instanceQuarantines.length ? (
              <div className="divide-y divide-border">
                {instanceQuarantines.slice(0, 5).map((item) => (
                  <div
                    key={item.id}
                    className="flex items-start justify-between gap-4 py-3"
                  >
                    <div className="min-w-0">
                      <code className="block truncate text-xs">{item.id}</code>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {t("instanceUi.detail.retainUntil", {
                          date: formatDate(item.retentionUntil),
                        })}
                      </p>
                    </div>
                    <Status value={item.status} />
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">
                {t("instanceUi.detail.cleanupEmpty")}
              </p>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>{t("instanceUi.detail.auditTitle")}</CardTitle>
            <CardDescription>
              {t("instanceUi.detail.auditDesc")}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {!canViewAudit ? (
              <p className="text-sm text-muted-foreground">
                {t("instanceUi.detail.auditNoPermission")}
              </p>
            ) : audit.isPending ? (
              <Loading label={t("instanceUi.detail.auditLoading")} />
            ) : audit.isError ? (
              <ErrorState
                error={audit.error}
                retry={() => void audit.refetch()}
              />
            ) : instanceAudit.length ? (
              <div className="divide-y divide-border">
                {instanceAudit.slice(0, 8).map((item) => (
                  <div key={item.id} className="py-3">
                    <div className="flex items-center justify-between gap-4">
                      <strong className="text-sm">
                        {auditActionLabel(item.action)}
                      </strong>
                      <Status value={item.result} />
                    </div>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {item.actor} · {formatDate(item.createdAt)}
                    </p>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">
                {t("instanceUi.detail.auditEmpty")}
              </p>
            )}
          </CardContent>
        </Card>
      </div>
      <InstanceActionDialog
        action={action}
        instanceId={data.id}
        busy={mutations.action.isPending}
        error={mutations.action.error}
        onClose={() => {
          mutations.action.reset();
          setAction(null);
        }}
        onConfirm={() => action && runAction(action)}
      />
    </div>
  );
}
