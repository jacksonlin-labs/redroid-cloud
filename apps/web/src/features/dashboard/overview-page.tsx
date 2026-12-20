import { useMemo } from "react";
import {
  PERMISSIONS,
  type AuthContext,
  type ControlSession,
  type PermissionCode,
  type PoolInstance,
} from "@redroid/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowRight,
  Copy,
  Plus,
  RefreshCw,
  TriangleAlert,
  Usb,
} from "lucide-react";
import { toast } from "sonner";
import { useTranslation } from "react-i18next";

import {
  acquireControl,
  getControllerDashboard,
  getRemoteWorkspace,
  listControlSessions,
  listControllerOperations,
  listPoolInstances,
  listRemoteAdb,
  releaseControl,
} from "@/api";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatBytes } from "@/features/controller/ported/components/business";
import { capacityLabel } from "@/features/controller/ported/i18n";
import {
  poolBusinessState,
  type PoolFilterStatus,
} from "@/features/phase3/instance-pool";
import { resumeControlSession } from "@/features/phase3/control-session-resume";
import {
  adbEndpointRows,
  overviewCounts,
  overviewDevices,
  quickLinks,
} from "./overview";

const idempotencyKey = (prefix: string) => `${prefix}:${crypto.randomUUID()}`;

const toneVariant = (
  tone: string,
): "default" | "secondary" | "destructive" | "outline" =>
  tone === "active" || tone === "available"
    ? "default"
    : tone === "error"
      ? "destructive"
      : "secondary";

/**
 * The landing page answers the two questions an operator opens the console
 * with: which cloud phone can I use right now, and is anything broken. The
 * Controller's capacity and service aggregates stay, but below the devices -
 * they explain a shortage, they are not the reason anyone visits.
 */
export function OverviewPage({ context }: { context: AuthContext }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const has = (permission: PermissionCode) =>
    context.profile.permissions.includes(permission);
  const canListPool = has(PERMISSIONS.CLOUD_INSTANCE_LIST);
  const canOpenSession = has(PERMISSIONS.CONTROL_SESSION_OPEN);
  const canListSessions = has(PERMISSIONS.CONTROL_SESSION_LIST);
  const canUseAdb = has(PERMISSIONS.CONTROL_REMOTE_ADB_CREATE);
  const canCreateInstance = has(PERMISSIONS.CLOUD_INSTANCE_CREATE);
  const canListOperations = has(PERMISSIONS.OPS_OPERATION_LIST);

  const pool = useQuery({
    queryKey: ["phase3", "pool"],
    queryFn: listPoolInstances,
    enabled: canListPool,
    refetchInterval: 15_000,
  });
  const sessions = useQuery({
    queryKey: ["phase3", "sessions"],
    queryFn: listControlSessions,
    enabled: canListSessions,
    refetchInterval: 15_000,
  });
  const adb = useQuery({
    queryKey: ["phase3", "remote-adb"],
    queryFn: listRemoteAdb,
    enabled: canUseAdb,
    refetchInterval: 15_000,
  });
  const dashboard = useQuery({
    queryKey: ["controller", "dashboard"],
    queryFn: getControllerDashboard,
    refetchInterval: 30_000,
  });
  const operations = useQuery({
    queryKey: ["controller", "operations", "running"],
    queryFn: () => listControllerOperations(1, 8, { status: "running" }),
    enabled: canListOperations,
    refetchInterval: 15_000,
  });

  const ownSessions = useMemo(
    () =>
      new Map(
        (sessions.data ?? [])
          .filter(
            (item) =>
              item.status === "active" && item.userId === context.profile.id,
          )
          .map((item) => [item.instanceId, item]),
      ),
    [context.profile.id, sessions.data],
  );
  const ownInstanceIds = useMemo(
    () => new Set(ownSessions.keys()),
    [ownSessions],
  );
  const counts = useMemo(
    () => overviewCounts(pool.data ?? [], ownInstanceIds),
    [pool.data, ownInstanceIds],
  );
  const devices = useMemo(
    () => overviewDevices(pool.data ?? [], ownInstanceIds),
    [pool.data, ownInstanceIds],
  );
  const endpointsByInstance = useMemo(
    () =>
      new Map((adb.data?.endpoints ?? []).map((row) => [row.instanceId, row])),
    [adb.data],
  );
  const endpoints = useMemo(
    () => adbEndpointRows(adb.data, new Date()),
    [adb.data],
  );
  const links = useMemo(
    () => quickLinks(context.profile.permissions),
    [context.profile.permissions],
  );

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["phase3"] });
    void queryClient.invalidateQueries({ queryKey: ["controller"] });
  };

  const acquire = useMutation({
    mutationFn: (instanceId: string) =>
      acquireControl(
        instanceId,
        context.csrfToken,
        idempotencyKey("control.acquire"),
      ),
    onSuccess: (session) => {
      if (session.capabilities.dataPlane !== "redroid-control-v1") {
        toast.error(t("overview.workspaceDisabled"));
        return;
      }
      toast.success(t("overview.connecting"));
      window.location.assign(`/workspace/${session.id}`);
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const resume = useMutation({
    mutationFn: (session: ControlSession) =>
      resumeControlSession(session, {
        openWorkspace: getRemoteWorkspace,
        release: (sessionId) => releaseControl(sessionId, context.csrfToken),
        acquire: (instanceId) =>
          acquireControl(
            instanceId,
            context.csrfToken,
            idempotencyKey("control.acquire"),
          ),
      }),
    onSuccess: ({ sessionId }) =>
      window.location.assign(`/workspace/${sessionId}`),
    onError: (error: Error) => toast.error(error.message),
  });
  const release = useMutation({
    mutationFn: (sessionId: string) =>
      releaseControl(sessionId, context.csrfToken),
    onSuccess: () => {
      toast.success(t("overview.useEnded"));
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const exceptions = dashboard.data
    ? dashboard.data.exceptions.findings +
      dashboard.data.exceptions.failedOperations +
      dashboard.data.exceptions.failedQuarantines
    : 0;
  const capacityRows = Object.entries({
    ...(dashboard.data?.capacity ?? {}),
    ...(dashboard.data?.pools ?? {}),
  });
  const runningOperations =
    operations.data?.pagination.total ??
    operations.data?.operations.length ??
    0;
  const mySession = [...ownSessions.values()][0];
  const mySessionDevice = mySession
    ? (pool.data ?? []).find((item) => item.id === mySession.instanceId)
    : undefined;

  return (
    <main
      id="content"
      className="flex flex-1 flex-col gap-4 px-4 py-6 sm:gap-6 @7xl/content:mx-auto @7xl/content:w-full @7xl/content:max-w-7xl"
    >
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight">
            {t("overview.hello", {
              name: context.profile.nickname ?? context.profile.username,
            })}
          </h1>
          <p className="text-muted-foreground">
            {canListPool
              ? t("overview.summary", {
                  available: counts.available,
                  inUse: counts.inUse,
                })
              : t("overview.summaryFallback")}
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={refresh}>
            <RefreshCw className="size-4" />
            {t("overview.refresh")}
          </Button>
          {canCreateInstance ? (
            <Button
              size="sm"
              onClick={() => window.location.assign("/cloud/instances/new")}
            >
              <Plus className="size-4" />
              {t("overview.newDevice")}
            </Button>
          ) : null}
        </div>
      </div>

      {mySession ? (
        <Alert>
          <AlertTitle>{t("overview.usingTitle")}</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center gap-3">
            <span>
              {mySessionDevice?.displayName ?? mySession.instanceId}
              {endpointsByInstance.has(mySession.instanceId)
                ? t("overview.adbOpen")
                : ""}
            </span>
            <span className="flex gap-2">
              <Button
                size="sm"
                onClick={() => resume.mutate(mySession)}
                disabled={resume.isPending || release.isPending}
              >
                {t("overview.continueControl")}
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => release.mutate(mySession.id)}
                disabled={release.isPending || resume.isPending}
              >
                {t("overview.endUse")}
              </Button>
            </span>
          </AlertDescription>
        </Alert>
      ) : null}

      {exceptions > 0 ? (
        <Alert variant="destructive">
          <TriangleAlert className="size-4" />
          <AlertTitle>
            {t("overview.exceptionsTitle", { count: exceptions })}
          </AlertTitle>
          <AlertDescription>
            {t("overview.exceptionsBody", {
              findings: dashboard.data?.exceptions.findings,
              failedOperations: dashboard.data?.exceptions.failedOperations,
              failedQuarantines: dashboard.data?.exceptions.failedQuarantines,
            })}
            {canListOperations ? (
              <a
                className="font-semibold underline underline-offset-4"
                href="/ops/tasks"
              >
                {t("overview.viewTasks")}
              </a>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}

      <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Metric
          label={t("overview.available")}
          value={canListPool ? counts.available : "—"}
          detail={t("overview.availableDetail")}
        />
        <Metric
          label={t("overview.inUse")}
          value={canListPool ? counts.inUse : "—"}
          detail={t("overview.inUseDetail", { count: counts.mine })}
        />
        <Metric
          label={t("overview.adb")}
          value={canUseAdb ? endpoints.length : "—"}
          detail={
            endpoints[0]?.minutesLeft != null
              ? t("overview.adbSoon", { minutes: endpoints[0].minutesLeft })
              : t("overview.adbHint")
          }
        />
        <Metric
          label={t("overview.runningTasks")}
          value={canListOperations ? runningOperations : "—"}
          detail={
            dashboard.data
              ? t("overview.controllerVersion", {
                  version: dashboard.data.version || t("overview.unknownVersion"),
                })
              : t("overview.taskProgress")
          }
        />
      </section>

      <div className="grid gap-4 xl:grid-cols-[1.4fr_1fr] sm:gap-6">
        <Card>
          <CardHeader className="flex flex-row items-start justify-between gap-4">
            <div>
              <CardTitle>{t("overview.devicesTitle")}</CardTitle>
              <CardDescription>{t("overview.devicesFront")}</CardDescription>
            </div>
            {canListPool ? (
              <a
                className="text-sm font-semibold underline underline-offset-4"
                href="/cloud/pool"
              >
                {t("overview.viewAll")}
              </a>
            ) : null}
          </CardHeader>
          <CardContent className="p-0">
            {!canListPool ? (
              <EmptyRow>{t("overview.noPoolPermission")}</EmptyRow>
            ) : pool.isPending ? (
              <EmptyRow>{t("overview.loadingDevices")}</EmptyRow>
            ) : devices.length === 0 ? (
              <EmptyRow>
                {t("overview.noPhones")}
                {canCreateInstance ? t("overview.createFromCorner") : ""}
              </EmptyRow>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("overview.device")}</TableHead>
                    <TableHead>{t("overview.status")}</TableHead>
                    <TableHead className="text-end">
                      {t("overview.actions")}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {devices.map((item) => (
                    <DeviceRow
                      key={item.id}
                      item={item}
                      ownSession={ownSessions.get(item.id)}
                      adbEndpoint={endpointsByInstance.get(item.id)?.endpoint}
                      canOpenSession={canOpenSession}
                      busy={acquire.isPending || resume.isPending}
                      onConnect={() => acquire.mutate(item.id)}
                      onResume={(session) => resume.mutate(session)}
                    />
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>

        <div className="flex flex-col gap-4 sm:gap-6">
          <Card>
            <CardHeader className="flex flex-row items-start justify-between gap-4">
              <div>
                <CardTitle>{t("overview.adb")}</CardTitle>
                <CardDescription>{t("overview.adbExpires")}</CardDescription>
              </div>
              {canUseAdb ? (
                <a
                  className="text-sm font-semibold underline underline-offset-4"
                  href="/cloud/adb"
                >
                  {t("overview.manage")}
                </a>
              ) : null}
            </CardHeader>
            <CardContent className="space-y-3">
              {!canUseAdb ? (
                <p className="text-sm text-muted-foreground">
                  {t("overview.noAdbPermission")}
                </p>
              ) : endpoints.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  {t("overview.noEndpoints")}
                </p>
              ) : (
                endpoints.slice(0, 4).map((row) => (
                  <div
                    key={row.sessionId}
                    className="flex items-center justify-between gap-3 rounded-md border px-3 py-2"
                  >
                    <div className="min-w-0">
                      <code className="block truncate text-xs">
                        {row.endpoint}
                      </code>
                      <span className="text-xs text-muted-foreground">
                        {row.expired
                          ? t("overview.expired")
                          : row.minutesLeft === null
                            ? t("overview.noExpiry")
                            : t("overview.expiresIn", {
                                minutes: row.minutesLeft,
                              })}
                      </span>
                    </div>
                    <Button
                      variant="outline"
                      size="icon"
                      aria-label={t("overview.copyCommand", {
                        endpoint: row.endpoint,
                      })}
                      onClick={() => {
                        void navigator.clipboard
                          ?.writeText(`adb connect ${row.endpoint}`)
                          .then(() => toast.success(t("overview.copied")))
                          .catch(() => toast.error(t("overview.copyFailed")));
                      }}
                    >
                      <Copy className="size-4" />
                    </Button>
                  </div>
                ))
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>{t("overview.capacityTitle")}</CardTitle>
              <CardDescription>{t("overview.capacityHint")}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {capacityRows.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  {t("overview.noCapacity")}
                </p>
              ) : (
                capacityRows
                  .slice(0, 4)
                  .map(([name, value]) => (
                    <CapacityBar
                      key={name}
                      name={capacityLabel(name)}
                      used={value.used}
                      usable={value.usable}
                    />
                  ))
              )}
            </CardContent>
          </Card>
        </div>
      </div>

      {links.length ? (
        <section className="space-y-3">
          <h2 className="text-sm font-semibold text-muted-foreground">
            {t("overview.quickLinks")}
          </h2>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {links.map((link) => (
              <a
                key={link.path}
                href={link.path}
                className="group flex items-start justify-between gap-3 rounded-lg border bg-card px-4 py-3 transition-colors hover:bg-accent"
              >
                <span className="min-w-0">
                  <span className="block text-sm font-medium">
                    {t(link.labelKey)}
                  </span>
                  <span className="mt-1 block text-xs text-muted-foreground">
                    {t(link.descriptionKey)}
                  </span>
                </span>
                <ArrowRight className="mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
              </a>
            ))}
          </div>
        </section>
      ) : null}
    </main>
  );
}

function Metric({
  label,
  value,
  detail,
}: {
  label: string;
  value: number | string;
  detail: string;
}) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-medium text-muted-foreground">
          {label}
        </CardTitle>
      </CardHeader>
      <CardContent>
        <div className="text-2xl font-bold">{value}</div>
        <p className="mt-1 text-xs text-muted-foreground">{detail}</p>
      </CardContent>
    </Card>
  );
}

function EmptyRow({ children }: { children: React.ReactNode }) {
  return <p className="px-6 py-8 text-sm text-muted-foreground">{children}</p>;
}

function DeviceRow({
  item,
  ownSession,
  adbEndpoint,
  canOpenSession,
  busy,
  onConnect,
  onResume,
}: {
  item: PoolInstance;
  ownSession: ControlSession | undefined;
  adbEndpoint: string | undefined;
  canOpenSession: boolean;
  busy: boolean;
  onConnect: () => void;
  onResume: (session: ControlSession) => void;
}) {
  const { t } = useTranslation();
  const state = poolBusinessState(item, !!ownSession);
  const filterStatus: PoolFilterStatus = state.filterStatus;
  return (
    <TableRow>
      <TableCell>
        <div className="font-medium">{item.displayName}</div>
        <div className="text-xs text-muted-foreground">
          {item.androidRelease
            ? `Android ${item.androidRelease}`
            : t("overview.unknownAndroid")}
          {item.stf.serial ? ` · ${item.stf.serial}` : ""}
        </div>
      </TableCell>
      <TableCell>
        <Badge variant={toneVariant(state.tone)} className="font-normal">
          {state.label}
        </Badge>
        <div className="mt-1 text-xs text-muted-foreground">{state.detail}</div>
      </TableCell>
      <TableCell>
        <div className="flex items-center justify-end gap-2">
          {adbEndpoint ? (
            <Badge variant="outline" className="gap-1 font-normal">
              <Usb className="size-3" />
              ADB
            </Badge>
          ) : null}
          {ownSession ? (
            <Button
              size="sm"
              disabled={busy}
              onClick={() => onResume(ownSession)}
            >
              {t("overview.continueControl")}
            </Button>
          ) : filterStatus === "available" && canOpenSession ? (
            <Button size="sm" disabled={busy} onClick={onConnect}>
              {t("pool.connect")}
            </Button>
          ) : (
            <Button
              size="sm"
              variant="secondary"
              disabled
              title={item.access.reason ?? undefined}
            >
              {filterStatus === "occupied"
                ? t("overview.occupied")
                : t("pool.unavailable")}
            </Button>
          )}
        </div>
      </TableCell>
    </TableRow>
  );
}

function CapacityBar({
  name,
  used,
  usable,
  bytes = false,
}: {
  name: string;
  used: number;
  usable: number;
  /** Byte capacities are unreadable as raw integers; CPU and port counts are not. */
  bytes?: boolean;
}) {
  const percent = usable > 0 ? Math.min(100, (used / usable) * 100) : 0;
  const amount = (value: number) =>
    bytes ? formatBytes(value) : value.toLocaleString();
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-xs">
        <span className="text-muted-foreground">{name}</span>
        <span>
          {amount(used)} / {amount(usable)}
        </span>
      </div>
      <div className="h-2 overflow-hidden rounded-full bg-muted">
        <div
          className="h-full rounded-full bg-primary"
          style={{ width: `${percent}%` }}
        />
      </div>
    </div>
  );
}
