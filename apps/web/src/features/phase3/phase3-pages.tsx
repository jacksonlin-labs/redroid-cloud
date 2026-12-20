import { useMemo, useState, type ReactNode } from "react";
import {
  PERMISSIONS,
  type AuthContext,
  type AdbLeaseSettings,
  type ControlSession,
  type GroupSummary,
  type GroupWriteRequest,
  type PoolInstance,
} from "@redroid/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Copy,
  Infinity as InfinityIcon,
  Plus,
  RefreshCw,
  Settings,
  ShieldAlert,
} from "lucide-react";
import { toast } from "sonner";
import { useTranslation } from "react-i18next";

import {
  acquireControl,
  addAdbPublicKey,
  closeRemoteAdb,
  deleteAdbPublicKey,
  createGroup,
  deleteGroup,
  forceReleaseControl,
  getRemoteWorkspace,
  heartbeatControl,
  listAdbPublicKeys,
  listBookings,
  listControlSessions,
  listGroups,
  listPoolInstances,
  listRemoteAdb,
  listUsers,
  openRemoteAdb,
  readSystemSettings,
  releaseControl,
  setRemoteAdbPermanent,
  updateGroup,
  writeSystemSettings,
} from "@/api";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  clampPage,
  PaginationBar,
  pageSlice,
} from "@/components/data-table/pagination-bar";
import { Badge } from "@/components/ui/badge";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { CollectionToolbar } from "@/features/controller/ported/components/business";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  adbKeyStatusLabel,
  filterAdbPublicKeys,
  type AdbKeyFilterStatus,
} from "./adb-public-keys.js";
import { resumeControlSession } from "./control-session-resume.js";
import {
  comparePoolInstances,
  filterPoolInstances,
  poolBusinessState,
  poolGroupOptions,
  setPoolSelection,
  togglePoolSelection,
  type PoolFilterStatus,
} from "./instance-pool.js";
import { BatchJobDialog } from "@/features/automation/batch-dialog";

const page =
  "flex flex-1 flex-col gap-4 px-4 py-6 sm:gap-6 @7xl/content:mx-auto @7xl/content:w-full @7xl/content:max-w-7xl";
const dateTime = (value: string | null) =>
  value ? new Date(value).toLocaleString([], { hour12: false }) : "—";
const dateTimeLocalValue = (value: string | null) => {
  if (!value) return "";
  const date = new Date(value);
  const part = (number: number) => String(number).padStart(2, "0");
  return `${date.getFullYear()}-${part(date.getMonth() + 1)}-${part(date.getDate())}T${part(date.getHours())}:${part(date.getMinutes())}`;
};
const idempotencyKey = (prefix: string) => `${prefix}:${crypto.randomUUID()}`;

const Status = ({
  value,
  unknown = false,
  label: contextLabel,
}: {
  value: string | boolean | null;
  unknown?: boolean;
  label?: string;
}) => {
  const label =
    value === null || unknown
      ? "unknown"
      : typeof value === "boolean"
        ? value
          ? "yes"
          : "no"
        : value;
  const normalized = String(label).toLowerCase();
  const variant =
    normalized === "healthy" ||
    normalized === "ready" ||
    normalized === "active" ||
    normalized === "available" ||
    normalized === "yes" ||
    normalized === "fresh"
      ? "default"
      : normalized === "error" ||
          normalized === "failed" ||
          normalized === "stale"
        ? "destructive"
        : "secondary";
  return (
    <Badge variant={variant} className="font-normal">
      {contextLabel ? `${contextLabel} · ${label}` : label}
    </Badge>
  );
};

const Header = ({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) => {
  const { t } = useTranslation();
  return (
    <>
      <Breadcrumb>
        <BreadcrumbList>
          <BreadcrumbItem>
            <BreadcrumbLink href="/">{t("phase3.home")}</BreadcrumbLink>
          </BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem>
            <BreadcrumbPage>{t("phase3.cloud")}</BreadcrumbPage>
          </BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem>
            <BreadcrumbPage>{title}</BreadcrumbPage>
          </BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight">{title}</h1>
          <p className="max-w-3xl text-muted-foreground">{description}</p>
        </div>
        {action}
      </div>
    </>
  );
};

const QueryState = ({
  loading,
  error,
  empty,
  noun,
}: {
  loading: boolean;
  error: Error | null;
  empty: boolean;
  noun: string;
}) => {
  const { t } = useTranslation();
  if (loading)
    return (
      <div
        className="space-y-3 rounded-md border p-6"
        aria-label={t("phase3.loadingNoun", { noun })}
        aria-live="polite"
      >
        <Skeleton className="h-4 w-2/5" />
        <Skeleton className="h-4 w-4/5" />
        <Skeleton className="h-4 w-3/5" />
      </div>
    );
  if (error)
    return (
      <Alert variant="destructive">
        <ShieldAlert className="size-4" />
        <AlertTitle>{t("phase3.nounUnavailable", { noun })}</AlertTitle>
        <AlertDescription>{error.message}</AlertDescription>
      </Alert>
    );
  if (empty)
    return (
      <div className="rounded-md border border-dashed p-8 text-center text-sm text-muted-foreground">
        {t("phase3.nounEmpty", { noun })}
      </div>
    );
  return null;
};

export function InstancePoolPage({ context }: { context: AuthContext }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<PoolFilterStatus>("all");
  const [groupFilter, setGroupFilter] = useState("all");
  const pool = useQuery({
    queryKey: ["phase3", "pool"],
    queryFn: listPoolInstances,
    refetchInterval: 15_000,
  });
  const sessions = useQuery({
    queryKey: ["phase3", "sessions"],
    queryFn: listControlSessions,
    refetchInterval: 15_000,
  });
  const acquire = useMutation({
    mutationFn: (instanceId: string) =>
      acquireControl(
        instanceId,
        context.csrfToken,
        idempotencyKey("control.acquire"),
      ),
    onSuccess: async (session) => {
      await queryClient.invalidateQueries({ queryKey: ["phase3"] });
      if (session.capabilities.dataPlane !== "redroid-control-v1") {
        toast.error(t("overview.workspaceDisabled"));
        return;
      }
      toast.success(t("overview.connecting"));
      window.location.assign(`/workspace/${session.id}`);
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const release = useMutation({
    mutationFn: (sessionId: string) =>
      releaseControl(sessionId, context.csrfToken),
    onSuccess: async () => {
      toast.success(t("overview.useEnded"));
      await queryClient.invalidateQueries({ queryKey: ["phase3"] });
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
    onSuccess: async ({ sessionId, tookOver }) => {
      if (tookOver) {
        await queryClient.invalidateQueries({ queryKey: ["phase3"] });
        toast.success(t("overview.reconnected"));
      }
      window.location.assign(`/workspace/${sessionId}`);
    },
    onError: (error: Error) => toast.error(error.message),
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
  const availablePool = useMemo(
    () =>
      (pool.data ?? [])
        .filter(
          (item) =>
            item.controller.desired === "running" &&
            item.controller.observed === "available" &&
            item.controller.publication === "published",
        )
        .sort(comparePoolInstances),
    [pool.data],
  );
  const groupOptions = useMemo(
    () => poolGroupOptions(availablePool),
    [availablePool],
  );
  const filteredPool = useMemo(
    () =>
      filterPoolInstances(availablePool, ownInstanceIds, {
        query: searchQuery,
        status: statusFilter,
        groupId: groupFilter,
      }),
    [availablePool, groupFilter, ownInstanceIds, searchQuery, statusFilter],
  );
  const [poolPage, setPoolPage] = useState(1);
  const [poolPageSize, setPoolPageSize] = useState(10);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [batchOpen, setBatchOpen] = useState(false);
  // Filtering can shorten the list under the page being viewed; clamping keeps
  // the table on a page that still has rows instead of showing an empty one.
  const poolCurrentPage = clampPage(
    poolPage,
    filteredPool.length,
    poolPageSize,
  );
  const pagedPool = useMemo(
    () => pageSlice(filteredPool, poolCurrentPage, poolPageSize),
    [filteredPool, poolCurrentPage, poolPageSize],
  );
  const refresh = () =>
    void queryClient.invalidateQueries({ queryKey: ["phase3"] });
  const availableCount = availablePool.filter(
    (item) => item.access.controllable && !item.activeControlSessionId,
  ).length;
  const ownSessionCount = availablePool.filter((item) =>
    ownSessions.has(item.id),
  ).length;
  const hasFilters =
    searchQuery.trim().length > 0 ||
    statusFilter !== "all" ||
    groupFilter !== "all";
  const clearFilters = () => {
    setSearchQuery("");
    setStatusFilter("all");
    setGroupFilter("all");
  };
  return (
    <main id="content" className={page}>
      <Header
        title={t("pool.title")}
        description={t("pool.description")}
        action={
          <div className="flex gap-2">
            {context.profile.permissions.includes(
              PERMISSIONS.AUTOMATION_JOB_RUN,
            ) ? (
              <Button
                onClick={() => setBatchOpen(true)}
                disabled={selectedIds.size === 0}
              >
                {t("pool.batch")}
              </Button>
            ) : null}
            <Button variant="outline" onClick={refresh}>
              <RefreshCw className="size-4" />
              {t("overview.refresh")}
            </Button>
          </div>
        }
      />
      <QueryState
        loading={pool.isLoading}
        error={pool.error}
        empty={availablePool.length === 0}
        noun={t("pool.noun")}
      />
      {availablePool.length ? (
        <div className="space-y-3">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="min-w-0 flex-1">
              <CollectionToolbar
                ariaLabel={t("pool.filter")}
                searchValue={searchQuery}
                onSearchChange={setSearchQuery}
                searchPlaceholder={t("pool.search")}
                filters={[
                  {
                    id: "status",
                    title: t("pool.status"),
                    value: statusFilter,
                    defaultValue: "all",
                    showDefaultValue: true,
                    options: [
                      { value: "all", label: t("pool.all") },
                      { value: "available", label: t("pool.available") },
                      { value: "active", label: t("pool.active") },
                      { value: "occupied", label: t("pool.occupied") },
                      { value: "unavailable", label: t("pool.unavailable") },
                    ],
                    onValueChange: (value) =>
                      setStatusFilter(value as PoolFilterStatus),
                  },
                  {
                    id: "group",
                    title: t("pool.group"),
                    value: groupFilter,
                    defaultValue: "all",
                    showDefaultValue: true,
                    options: [
                      { value: "all", label: t("pool.all") },
                      { value: "ungrouped", label: t("pool.ungrouped") },
                      ...groupOptions.map((group) => ({
                        value: group.id,
                        label: group.name,
                      })),
                    ],
                    onValueChange: setGroupFilter,
                  },
                ]}
                onReset={clearFilters}
              />
            </div>
            <p
              className="shrink-0 text-sm text-muted-foreground"
              aria-live="polite"
            >
              {t("pool.summary", {
                total: availablePool.length,
                available: availableCount,
              })}
              {ownSessionCount
                ? t("pool.summaryMine", { count: ownSessionCount })
                : ""}
              {hasFilters
                ? t("pool.summaryFiltered", { count: filteredPool.length })
                : ""}
            </p>
          </div>
          <div className="rounded-md border bg-card">
            <div className="overflow-x-auto">
              <Table className="min-w-[1060px]">
                <TableHeader>
                  <TableRow>
                    {context.profile.permissions.includes(
                      PERMISSIONS.AUTOMATION_JOB_RUN,
                    ) ? (
                      <TableHead className="w-10">
                        <Checkbox
                          checked={
                            pagedPool.length > 0 &&
                            pagedPool.every((item) => selectedIds.has(item.id))
                          }
                          onCheckedChange={(value) =>
                            setSelectedIds(
                              setPoolSelection(
                                pagedPool.map((item) => item.id),
                                value === true,
                              ),
                            )
                          }
                          aria-label={t("pool.selectPage")}
                        />
                      </TableHead>
                    ) : null}
                    <TableHead>{t("pool.columns.device")}</TableHead>
                    <TableHead>{t("pool.columns.android")}</TableHead>
                    <TableHead>{t("pool.columns.status")}</TableHead>
                    <TableHead>{t("pool.columns.connection")}</TableHead>
                    <TableHead>{t("pool.columns.groups")}</TableHead>
                    <TableHead className="w-64 text-right">
                      {t("pool.columns.actions")}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {pagedPool.map((item) => {
                    const ownSession = ownSessions.get(item.id);
                    const businessState = poolBusinessState(item, !!ownSession);
                    return (
                      <TableRow key={item.id} className="align-middle">
                        {context.profile.permissions.includes(
                          PERMISSIONS.AUTOMATION_JOB_RUN,
                        ) ? (
                          <TableCell>
                            <Checkbox
                              checked={selectedIds.has(item.id)}
                              onCheckedChange={() =>
                                setSelectedIds(
                                  togglePoolSelection(selectedIds, item.id),
                                )
                              }
                              aria-label={item.displayName}
                            />
                          </TableCell>
                        ) : null}
                        <TableCell>
                          <strong className="font-medium">
                            {item.displayName}
                          </strong>
                          {/* The instance id is what an operator pastes into a
                              ticket or a controller call, so it is shown whole
                              rather than cut off at a fixed width. */}
                          <div className="mt-1 font-mono text-xs break-all text-muted-foreground">
                            {item.id}
                          </div>
                        </TableCell>
                        <TableCell>
                          <div className="text-sm font-medium">
                            {item.androidRelease
                              ? `Android ${item.androidRelease}`
                              : t("pool.unknownVersion")}
                          </div>
                          <div className="mt-1 text-xs text-muted-foreground">
                            {item.apiLevel === null
                              ? t("pool.apiUnknown")
                              : `API ${item.apiLevel}`}
                          </div>
                        </TableCell>
                        <TableCell className="space-y-2">
                          <Status
                            value={businessState.tone}
                            label={businessState.label}
                          />
                          <div className="text-xs text-muted-foreground">
                            {businessState.detail}
                          </div>
                        </TableCell>
                        <TableCell>
                          <div className="font-mono text-xs">
                            {item.stf.serial ?? t("pool.unbound")}
                          </div>
                          <div className="mt-1 text-xs text-muted-foreground">
                            {item.stf.ready
                              ? t("pool.ready")
                              : t("pool.waiting")}
                          </div>
                        </TableCell>
                        <TableCell>
                          <div className="text-sm">
                            {item.groups
                              .map((group) => group.name)
                              .join(", ") || t("pool.noGroup")}
                          </div>
                          <div className="mt-1 text-xs text-muted-foreground">
                            {item.bookings.length
                              ? t("pool.bookings", {
                                  count: item.bookings.length,
                                })
                              : t("pool.noBookings")}
                          </div>
                        </TableCell>
                        <TableCell>
                          <div className="flex justify-end gap-2">
                            {ownSession ? (
                              <>
                                <Button
                                  onClick={() => resume.mutate(ownSession)}
                                  disabled={
                                    resume.isPending || release.isPending
                                  }
                                >
                                  {t("pool.resume")}
                                </Button>
                                <Button
                                  variant="outline"
                                  onClick={() => release.mutate(ownSession.id)}
                                  disabled={
                                    release.isPending || resume.isPending
                                  }
                                >
                                  {t("pool.end")}
                                </Button>
                              </>
                            ) : item.access.controllable ? (
                              <Button
                                onClick={() => acquire.mutate(item.id)}
                                disabled={acquire.isPending}
                              >
                                {t("pool.connect")}
                              </Button>
                            ) : (
                              <Button
                                variant="secondary"
                                disabled
                                title={item.access.reason ?? undefined}
                              >
                                {t("pool.unavailable")}
                              </Button>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                  {filteredPool.length === 0 ? (
                    <TableRow>
                      <TableCell
                        colSpan={
                          context.profile.permissions.includes(
                            PERMISSIONS.AUTOMATION_JOB_RUN,
                          )
                            ? 7
                            : 6
                        }
                        className="h-32 text-center"
                      >
                        <div className="space-y-2">
                          <p className="text-sm font-medium">
                            {t("pool.emptyFiltered")}
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {t("pool.emptyHint")}
                          </p>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={clearFilters}
                          >
                            {t("common.clearFilters")}
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ) : null}
                </TableBody>
              </Table>
            </div>
            {filteredPool.length ? (
              <PaginationBar
                label={t("pool.pagination")}
                className="border-t px-4 py-3"
                page={poolCurrentPage}
                pageSize={poolPageSize}
                total={filteredPool.length}
                onPageChange={setPoolPage}
                onPageSizeChange={(next) => {
                  setPoolPageSize(next);
                  setPoolPage(1);
                }}
              />
            ) : null}
          </div>
        </div>
      ) : null}
      <BatchJobDialog
        open={batchOpen}
        onOpenChange={setBatchOpen}
        instanceIds={[...selectedIds]}
        csrfToken={context.csrfToken}
      />
    </main>
  );
}

const emptyForm = (): GroupWriteRequest => ({
  name: "",
  class: "once",
  state: "pending",
  schedule: {
    startAt: null,
    stopAt: null,
    repetitions: 0,
    displayTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  },
  instanceIds: [],
  memberUserIds: [],
});

function GroupEditor({
  context,
  current,
  trigger,
}: {
  context: AuthContext;
  current?: GroupSummary;
  trigger: ReactNode;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<GroupWriteRequest>(() =>
    current
      ? {
          name: current.name,
          class: current.class,
          state: current.state === "unknown" ? "pending" : current.state,
          schedule: current.schedule,
          instanceIds: current.instanceIds,
          memberUserIds: current.memberUserIds,
        }
      : emptyForm(),
  );
  const pool = useQuery({
    queryKey: ["phase3", "pool", "editor"],
    queryFn: listPoolInstances,
    enabled: open,
  });
  const users = useQuery({
    queryKey: ["system", "users", "group-editor"],
    queryFn: listUsers,
    enabled:
      open &&
      context.profile.permissions.includes(PERMISSIONS.SYSTEM_USER_LIST),
  });
  const save = useMutation({
    mutationFn: () =>
      current
        ? updateGroup(
            current.id,
            form,
            current.version,
            context.csrfToken,
            idempotencyKey("group.update"),
          )
        : createGroup(form, context.csrfToken, idempotencyKey("group.create")),
    onSuccess: async () => {
      setOpen(false);
      toast.success(current ? t("groups.updated") : t("groups.created"));
      await queryClient.invalidateQueries({ queryKey: ["phase3"] });
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const toggle = (
    field: "instanceIds" | "memberUserIds",
    value: string,
    checked: boolean,
  ) =>
    setForm((old) => ({
      ...old,
      [field]: checked
        ? [...old[field], value]
        : old[field].filter((id) => id !== value),
    }));
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {current ? t("groups.edit") : t("groups.new")}
          </DialogTitle>
          <DialogDescription>{t("groups.editorDesc")}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2 sm:col-span-2">
            <Label htmlFor="group-name">{t("groups.name")}</Label>
            <Input
              id="group-name"
              value={form.name}
              onChange={(event) =>
                setForm({ ...form, name: event.target.value })
              }
            />
          </div>
          <div className="space-y-2">
            <Label>Class</Label>
            <Select
              value={form.class}
              onValueChange={(value) =>
                setForm({ ...form, class: value as GroupWriteRequest["class"] })
              }
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {[
                  "once",
                  "bookable",
                  "hourly",
                  "daily",
                  "weekly",
                  "monthly",
                  "quaterly",
                  "halfyearly",
                  "yearly",
                  "debug",
                  "standard",
                ].map((value) => (
                  <SelectItem key={value} value={value}>
                    {value}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label>State</Label>
            <Select
              value={form.state}
              onValueChange={(value) =>
                setForm({ ...form, state: value as "pending" | "ready" })
              }
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="pending">pending</SelectItem>
                <SelectItem value="ready">ready</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label>{t("groups.startLocal")}</Label>
            <Input
              type="datetime-local"
              value={dateTimeLocalValue(form.schedule.startAt)}
              onChange={(event) =>
                setForm({
                  ...form,
                  schedule: {
                    ...form.schedule,
                    startAt: event.target.value
                      ? new Date(event.target.value).toISOString()
                      : null,
                  },
                })
              }
            />
          </div>
          <div className="space-y-2">
            <Label>{t("groups.stopLocal")}</Label>
            <Input
              type="datetime-local"
              value={dateTimeLocalValue(form.schedule.stopAt)}
              onChange={(event) =>
                setForm({
                  ...form,
                  schedule: {
                    ...form.schedule,
                    stopAt: event.target.value
                      ? new Date(event.target.value).toISOString()
                      : null,
                  },
                })
              }
            />
          </div>
          <div className="space-y-2">
            <Label>Repetitions</Label>
            <Input
              type="number"
              min={0}
              value={form.schedule.repetitions}
              onChange={(event) =>
                setForm({
                  ...form,
                  schedule: {
                    ...form.schedule,
                    repetitions: Number(event.target.value),
                  },
                })
              }
            />
          </div>
          <div className="space-y-2">
            <Label>{t("groups.displayTimeZone")}</Label>
            <Input value={form.schedule.displayTimeZone} readOnly />
          </div>
        </div>
        <fieldset className="rounded-md border p-3">
          <legend className="px-1 text-sm font-medium">
            {t("groups.devices")}
          </legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {pool.data?.map((item) => (
              <label key={item.id} className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={form.instanceIds.includes(item.id)}
                  onCheckedChange={(checked) =>
                    toggle("instanceIds", item.id, checked === true)
                  }
                />
                {item.displayName}
              </label>
            )) ?? (
              <span className="text-sm text-muted-foreground">
                {t("groups.loadingPool")}
              </span>
            )}
          </div>
        </fieldset>
        <fieldset className="rounded-md border p-3">
          <legend className="px-1 text-sm font-medium">
            {t("groups.members")}
          </legend>
          {users.data ? (
            <div className="grid gap-2 sm:grid-cols-2">
              {users.data
                .filter((user) => user.status === "active")
                .map((user) => (
                  <label
                    key={user.id}
                    className="flex items-center gap-2 text-sm"
                  >
                    <Checkbox
                      checked={form.memberUserIds.includes(user.id)}
                      onCheckedChange={(checked) =>
                        toggle("memberUserIds", user.id, checked === true)
                      }
                    />
                    {user.username}
                  </label>
                ))}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              {t("groups.membersHint")}
            </p>
          )}
        </fieldset>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            {t("common.cancel")}
          </Button>
          <Button
            onClick={() => save.mutate()}
            disabled={save.isPending || !form.name}
          >
            {save.isPending ? t("common.saving") : t("common.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function GroupsPage({ context }: { context: AuthContext }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [deleteTarget, setDeleteTarget] = useState<GroupSummary | null>(null);
  const groups = useQuery({
    queryKey: ["phase3", "groups"],
    queryFn: listGroups,
  });
  const remove = useMutation({
    mutationFn: (id: string) =>
      deleteGroup(id, context.csrfToken, idempotencyKey("group.delete")),
    onSuccess: async () => {
      toast.success(t("groups.deleted"));
      await queryClient.invalidateQueries({ queryKey: ["phase3"] });
    },
    onError: (error: Error) => toast.error(error.message),
  });
  return (
    <main id="content" className={page}>
      <Header
        title={t("groups.title")}
        description={t("groups.description")}
        action={
          context.profile.permissions.includes(
            PERMISSIONS.CLOUD_GROUP_CREATE,
          ) ? (
            <GroupEditor
              context={context}
              trigger={<Button>{t("groups.new")}</Button>}
            />
          ) : undefined
        }
      />
      <QueryState
        loading={groups.isLoading}
        error={groups.error}
        empty={(groups.data?.length ?? 0) === 0}
        noun={t("groups.noun")}
      />
      {groups.data?.length ? (
        <div className="overflow-hidden rounded-md border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("groups.columns.group")}</TableHead>
                <TableHead>{t("groups.columns.status")}</TableHead>
                <TableHead>{t("groups.columns.schedule")}</TableHead>
                <TableHead>{t("groups.columns.devicesMembers")}</TableHead>
                <TableHead>{t("groups.columns.freshness")}</TableHead>
                <TableHead className="text-right">
                  {t("groups.columns.actions")}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {groups.data.map((group) => (
                <TableRow key={group.id}>
                  <TableCell>
                    <div className="font-medium">{group.name}</div>
                    <div className="mt-1 font-mono text-xs text-muted-foreground">
                      {group.id} · {group.class}
                    </div>
                  </TableCell>
                  <TableCell>
                    <Status value={group.state} />
                  </TableCell>
                  <TableCell className="text-xs tabular-nums">
                    {dateTime(group.schedule.startAt)}
                    <br />
                    <span className="text-muted-foreground">
                      {t("groups.scheduleTo", {
                        stop: dateTime(group.schedule.stopAt),
                        repetitions: group.schedule.repetitions,
                      })}
                    </span>
                  </TableCell>
                  <TableCell>
                    {t("groups.counts", {
                      devices: group.instanceIds.length,
                      members: group.memberUserIds.length,
                    })}
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground">
                    {group.freshness}
                    <br />
                    {dateTime(group.observedAt)}
                  </TableCell>
                  <TableCell className="space-x-2 text-right">
                    {context.profile.permissions.includes(
                      PERMISSIONS.CLOUD_GROUP_UPDATE,
                    ) ? (
                      <GroupEditor
                        context={context}
                        current={group}
                        trigger={
                          <Button variant="outline" size="sm">
                            {t("groups.editAction")}
                          </Button>
                        }
                      />
                    ) : null}
                    {context.profile.permissions.includes(
                      PERMISSIONS.CLOUD_GROUP_DELETE,
                    ) ? (
                      <Button
                        variant="destructive"
                        size="sm"
                        onClick={() => setDeleteTarget(group)}
                      >
                        {t("groups.delete")}
                      </Button>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : null}
      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => !open && setDeleteTarget(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("groups.deleteTitle", { name: deleteTarget?.name ?? "" })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("groups.deleteDesc")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-white hover:bg-destructive/90"
              onClick={() => deleteTarget && remove.mutate(deleteTarget.id)}
            >
              {t("groups.confirmDelete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </main>
  );
}

export function BookingsPage() {
  const { t } = useTranslation();
  const bookings = useQuery({
    queryKey: ["phase3", "bookings"],
    queryFn: listBookings,
  });
  const sorted = useMemo(
    () =>
      [...(bookings.data ?? [])].sort((a, b) =>
        (a.startAt ?? "").localeCompare(b.startAt ?? ""),
      ),
    [bookings.data],
  );
  return (
    <main id="content" className={page}>
      <Header
        title={t("bookings.title")}
        description={t("bookings.description")}
      />
      <QueryState
        loading={bookings.isLoading}
        error={bookings.error}
        empty={sorted.length === 0}
        noun={t("bookings.noun")}
      />
      {sorted.length ? (
        <div className="overflow-hidden rounded-md border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("bookings.columns.booking")}</TableHead>
                <TableHead>{t("bookings.columns.start")}</TableHead>
                <TableHead>{t("bookings.columns.stop")}</TableHead>
                <TableHead>{t("bookings.columns.devices")}</TableHead>
                <TableHead>{t("bookings.columns.repetitions")}</TableHead>
                <TableHead>{t("bookings.columns.status")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sorted.map((booking) => (
                <TableRow key={booking.id}>
                  <TableCell>
                    <div className="font-medium">{booking.name}</div>
                    <div className="mt-1 font-mono text-xs text-muted-foreground">
                      {booking.id} · {booking.class}
                    </div>
                  </TableCell>
                  <TableCell className="text-xs tabular-nums">
                    {dateTime(booking.startAt)}
                  </TableCell>
                  <TableCell className="text-xs tabular-nums">
                    {dateTime(booking.stopAt)}
                  </TableCell>
                  <TableCell>
                    {t("bookings.deviceCount", {
                      count: booking.instanceIds.length,
                    })}
                  </TableCell>
                  <TableCell>{booking.repetitions}</TableCell>
                  <TableCell>
                    <Status value={booking.state} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : null}
    </main>
  );
}

export function ControlSessionsPage({ context }: { context: AuthContext }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [forceTarget, setForceTarget] = useState<string | null>(null);
  const sessions = useQuery({
    queryKey: ["phase3", "sessions"],
    queryFn: listControlSessions,
    refetchInterval: 10_000,
  });
  const action = useMutation({
    mutationFn: async ({
      id,
      type,
    }: {
      id: string;
      type: "heartbeat" | "release" | "force";
    }) => {
      if (type === "heartbeat") return heartbeatControl(id, context.csrfToken);
      if (type === "release") return releaseControl(id, context.csrfToken);
      if (type === "force")
        return forceReleaseControl(
          id,
          t("sessions.forceReason"),
          context.csrfToken,
        );
      return undefined;
    },
    onSuccess: async () => {
      toast.success(t("sessions.updated"));
      await queryClient.invalidateQueries({ queryKey: ["phase3"] });
    },
    onError: (error: Error) => toast.error(error.message),
  });
  return (
    <main id="content" className={page}>
      <Header
        title={t("sessions.title")}
        description={t("sessions.description")}
      />
      <QueryState
        loading={sessions.isLoading}
        error={sessions.error}
        empty={(sessions.data?.length ?? 0) === 0}
        noun={t("sessions.noun")}
      />
      {sessions.data?.length ? (
        <div className="overflow-hidden rounded-md border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("sessions.columns.session")}</TableHead>
                <TableHead>{t("sessions.columns.instance")}</TableHead>
                <TableHead>{t("sessions.columns.status")}</TableHead>
                <TableHead>{t("sessions.columns.heartbeat")}</TableHead>
                <TableHead className="text-right">
                  {t("sessions.columns.actions")}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sessions.data.map((session) => (
                <TableRow key={session.id}>
                  <TableCell className="font-mono text-xs">
                    {session.id}
                  </TableCell>
                  <TableCell className="font-mono text-xs">
                    {session.instanceId}
                  </TableCell>
                  <TableCell>
                    <Status value={session.status} />
                    {session.capabilities.dataPlane === "redroid-control-v1" ? (
                      <div className="mt-1 text-xs text-muted-foreground">
                        {t("sessions.dataPlane")}
                      </div>
                    ) : null}
                  </TableCell>
                  <TableCell className="text-xs tabular-nums">
                    {dateTime(session.lastHeartbeatAt)}
                  </TableCell>
                  <TableCell className="space-x-2 text-right">
                    {session.status === "active" ? (
                      <>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() =>
                            action.mutate({ id: session.id, type: "heartbeat" })
                          }
                        >
                          <RefreshCw className="size-3" />
                          {t("sessions.heartbeat")}
                        </Button>
                        {session.capabilities.dataPlane ===
                        "redroid-control-v1" ? (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() =>
                              window.location.assign(`/workspace/${session.id}`)
                            }
                          >
                            {t("sessions.openWorkspace")}
                          </Button>
                        ) : null}
                        <Button
                          size="sm"
                          onClick={() =>
                            action.mutate({ id: session.id, type: "release" })
                          }
                        >
                          {t("sessions.release")}
                        </Button>
                        {context.profile.permissions.includes(
                          PERMISSIONS.CONTROL_SESSION_RELEASE_ANY,
                        ) ? (
                          <Button
                            variant="destructive"
                            size="sm"
                            onClick={() => setForceTarget(session.id)}
                          >
                            {t("sessions.forceRelease")}
                          </Button>
                        ) : null}
                      </>
                    ) : (
                      "—"
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : null}
      <AlertDialog
        open={forceTarget !== null}
        onOpenChange={(open) => !open && setForceTarget(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("sessions.forceTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("sessions.forceDesc", { id: forceTarget })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-white hover:bg-destructive/90"
              onClick={() =>
                forceTarget && action.mutate({ id: forceTarget, type: "force" })
              }
            >
              {t("sessions.confirmForce")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </main>
  );
}

/**
 * The settings that govern the endpoint, as a dialog on the page that uses
 * them. A whole route for two fields was a longer trip than the thing it
 * configured.
 */
function AdbSettingsDialog({ context }: { context: AuthContext }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<AdbLeaseSettings | null>(null);
  const queryClient = useQueryClient();
  const settings = useQuery({
    queryKey: ["phase3", "adb-settings"],
    queryFn: readSystemSettings,
    enabled: open,
  });
  const canUpdate = context.profile.permissions.includes(
    PERMISSIONS.SYSTEM_SETTING_UPDATE,
  );
  const current = draft ?? settings.data?.adbLease ?? null;
  const save = useMutation({
    mutationFn: () =>
      writeSystemSettings({ adbLease: current! }, context.csrfToken),
    onSuccess: async () => {
      toast.success(t("adb.settingsSaved"));
      setDraft(null);
      setOpen(false);
      await queryClient.invalidateQueries({ queryKey: ["phase3"] });
    },
    onError: (error: Error) => toast.error(error.message),
  });
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setDraft(null);
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline">
          <Settings className="size-4" />
          {t("adb.settings")}
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("adb.settingsTitle")}</DialogTitle>
          <DialogDescription>{t("adb.settingsDesc")}</DialogDescription>
        </DialogHeader>
        {current === null ? (
          <p className="text-sm text-muted-foreground">
            {t("adb.loadingSettings")}
          </p>
        ) : (
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="adb-ttl">{t("adb.ttlHours")}</Label>
              <Input
                id="adb-ttl"
                type="number"
                min={1}
                max={24}
                className="max-w-32"
                disabled={!canUpdate}
                value={Math.round(current.maxTtlSeconds / 3600)}
                onChange={(event) =>
                  setDraft({
                    ...current,
                    maxTtlSeconds:
                      Math.min(
                        24,
                        Math.max(1, Number(event.target.value) || 1),
                      ) * 3600,
                  })
                }
              />
              {/* The platform enforces this deadline itself now; the legacy
                  device backend's timer is only a backstop far beyond it. */}
              <p className="text-xs text-muted-foreground">
                {t("adb.ttlHint")}
              </p>
            </div>
            <div className="flex items-center justify-between gap-4 border-t pt-4">
              <div className="space-y-0.5">
                <Label htmlFor="adb-renew">{t("adb.allowRenew")}</Label>
                <p className="text-xs text-muted-foreground">
                  {t("adb.allowRenewHint")}
                </p>
              </div>
              <Switch
                id="adb-renew"
                disabled={!canUpdate}
                checked={current.allowRenew}
                onCheckedChange={(allowRenew) =>
                  setDraft({ ...current, allowRenew })
                }
              />
            </div>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            {t("common.cancel")}
          </Button>
          <Button
            disabled={!canUpdate || current === null || save.isPending}
            onClick={() => save.mutate()}
          >
            {save.isPending ? t("common.saving") : t("common.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AdbKeysPanel({ context }: { context: AuthContext }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const keys = useQuery({
    queryKey: ["phase3", "adb-keys"],
    queryFn: listAdbPublicKeys,
  });
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<AdbKeyFilterStatus>("all");
  const [addOpen, setAddOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [publicKey, setPublicKey] = useState("");
  const canCreate = context.profile.permissions.includes(
    PERMISSIONS.SYSTEM_ADB_KEY_CREATE,
  );
  const [deleteTarget, setDeleteTarget] = useState<{
    id: string;
    title: string;
  } | null>(null);
  const remove = useMutation({
    mutationFn: (id: string) => deleteAdbPublicKey(id, context.csrfToken),
    onSuccess: async () => {
      setDeleteTarget(null);
      toast.success(t("adb.keyDeleted"));
      await queryClient.invalidateQueries({ queryKey: ["phase3", "adb-keys"] });
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const add = useMutation({
    mutationFn: () => addAdbPublicKey({ title, publicKey }, context.csrfToken),
    onSuccess: async () => {
      setTitle("");
      setPublicKey("");
      setAddOpen(false);
      toast.success(t("adb.keySynced"));
      await queryClient.invalidateQueries({ queryKey: ["phase3", "adb-keys"] });
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const all = keys.data ?? [];
  const filtered = useMemo(
    () =>
      filterAdbPublicKeys(all, { query: searchQuery, status: statusFilter }),
    [all, searchQuery, statusFilter],
  );
  const hasFilters = searchQuery.trim().length > 0 || statusFilter !== "all";
  const clearFilters = () => {
    setSearchQuery("");
    setStatusFilter("all");
  };
  const syncedCount = all.filter((key) => key.syncStatus === "synced").length;
  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <p className="max-w-3xl text-sm text-muted-foreground">
          {t("adb.keysHint")}
        </p>
        {canCreate ? (
          <div className="shrink-0">
            <Dialog open={addOpen} onOpenChange={setAddOpen}>
              <DialogTrigger asChild>
                <Button>
                  <Plus className="size-4" />
                  {t("adb.addKey")}
                </Button>
              </DialogTrigger>
              <DialogContent className="flex max-h-[90svh] flex-col sm:max-w-lg">
                <DialogHeader className="shrink-0">
                  <DialogTitle>{t("adb.syncNewKey")}</DialogTitle>
                  <DialogDescription>
                    {t("adb.syncNewKeyDesc")}
                  </DialogDescription>
                </DialogHeader>
                <div className="min-h-0 flex-1 space-y-4 overflow-y-auto">
                  <div className="space-y-2">
                    <Label htmlFor="key-title">{t("adb.keyTitle")}</Label>
                    <Input
                      id="key-title"
                      placeholder={t("adb.keyTitlePlaceholder")}
                      value={title}
                      onChange={(event) => setTitle(event.target.value)}
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="public-key">
                      {t("adb.publicKeyLabel")}
                    </Label>
                    <Textarea
                      id="public-key"
                      rows={5}
                      autoCapitalize="off"
                      autoCorrect="off"
                      spellCheck={false}
                      value={publicKey}
                      onChange={(event) => setPublicKey(event.target.value)}
                      placeholder={t("adb.publicKeyPlaceholder")}
                    />
                  </div>
                </div>
                <DialogFooter className="shrink-0">
                  <Button
                    variant="outline"
                    onClick={() => setAddOpen(false)}
                    disabled={add.isPending}
                  >
                    {t("common.cancel")}
                  </Button>
                  <Button
                    onClick={() => add.mutate()}
                    disabled={add.isPending || !title || !publicKey}
                  >
                    {add.isPending ? t("adb.syncing") : t("adb.sync")}
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </div>
        ) : null}
      </div>
      <QueryState
        loading={keys.isLoading}
        error={keys.error}
        empty={all.length === 0}
        noun={t("adb.keysNoun")}
      />
      {all.length ? (
        <div className="space-y-3">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="min-w-0 flex-1">
              <CollectionToolbar
                ariaLabel={t("adb.keysFilter")}
                searchValue={searchQuery}
                onSearchChange={setSearchQuery}
                searchPlaceholder={t("adb.keysSearch")}
                filters={[
                  {
                    id: "status",
                    title: t("adb.syncStatus"),
                    value: statusFilter,
                    defaultValue: "all",
                    showDefaultValue: true,
                    options: [
                      { value: "all", label: t("adb.all") },
                      {
                        value: "synced",
                        label: t("adb.keyStatus.synced"),
                      },
                      {
                        value: "pending",
                        label: t("adb.keyStatus.pending"),
                      },
                      { value: "error", label: t("adb.keyStatus.error") },
                    ],
                    onValueChange: (value) =>
                      setStatusFilter(value as AdbKeyFilterStatus),
                  },
                ]}
                onReset={clearFilters}
              />
            </div>
            <p
              className="shrink-0 text-sm text-muted-foreground"
              aria-live="polite"
            >
              {t("adb.keysSummary", { total: all.length, synced: syncedCount })}
              {hasFilters
                ? t("adb.keysSummaryFiltered", { count: filtered.length })
                : ""}
            </p>
          </div>
          <div className="overflow-hidden rounded-md border bg-card">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("adb.columns.title")}</TableHead>
                  <TableHead>{t("adb.columns.fingerprint")}</TableHead>
                  <TableHead>{t("adb.columns.syncStatus")}</TableHead>
                  <TableHead>{t("adb.columns.createdAt")}</TableHead>
                  <TableHead className="text-right">
                    {t("adb.columns.delete")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filtered.map((key) => (
                  <TableRow key={key.id}>
                    <TableCell className="font-medium">{key.title}</TableCell>
                    <TableCell className="max-w-xl break-all font-mono text-xs text-muted-foreground">
                      {key.fingerprint}
                    </TableCell>
                    <TableCell>
                      <Status
                        value={key.syncStatus}
                        label={adbKeyStatusLabel(key.syncStatus)}
                      />
                      {key.lastErrorCode ? (
                        <div className="mt-1 font-mono text-[11px] text-muted-foreground">
                          {key.lastErrorCode}
                        </div>
                      ) : null}
                    </TableCell>
                    <TableCell className="text-xs tabular-nums">
                      {dateTime(key.createdAt)}
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={!canCreate || remove.isPending}
                        title={
                          canCreate
                            ? t("adb.deleteKeyHint")
                            : t("adb.noKeyPermission")
                        }
                        onClick={() =>
                          setDeleteTarget({ id: key.id, title: key.title })
                        }
                      >
                        {t("adb.delete")}
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
                {filtered.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={5} className="h-32 text-center">
                      <div className="space-y-2">
                        <p className="text-sm font-medium">
                          {t("adb.emptyFilteredKeys")}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {t("adb.emptyKeysHint")}
                        </p>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={clearFilters}
                        >
                          {t("common.clearFilters")}
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ) : null}
              </TableBody>
            </Table>
          </div>
        </div>
      ) : null}
      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => !open && setDeleteTarget(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("adb.deleteKeyConfirm", { title: deleteTarget?.title ?? "" })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("adb.deleteKeyDesc")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-white hover:bg-destructive/90"
              onClick={() => deleteTarget && remove.mutate(deleteTarget.id)}
            >
              {t("adb.confirmDelete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/**
 * The device list, seen through the one question this page exists to answer:
 * is ADB reachable on it right now, and can I change that?
 *
 * Opening an endpoint needs a control session, because the endpoint stops the
 * moment the device's control session ends. So "开启" acquires the device when
 * the operator does not already hold it, and says so — an endpoint that
 * outlived its ownership is not something the platform can offer.
 */
function AdbConnectionsPanel({ context }: { context: AuthContext }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "open" | "closed">(
    "all",
  );
  const [busy, setBusy] = useState<string | null>(null);
  const pool = useQuery({
    queryKey: ["phase3", "pool"],
    queryFn: listPoolInstances,
    refetchInterval: 15_000,
  });
  const sessions = useQuery({
    queryKey: ["phase3", "sessions"],
    queryFn: listControlSessions,
    refetchInterval: 15_000,
  });
  const adb = useQuery({
    queryKey: ["phase3", "remote-adb"],
    queryFn: listRemoteAdb,
    refetchInterval: 15_000,
  });
  const refresh = () =>
    void queryClient.invalidateQueries({ queryKey: ["phase3"] });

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
  const endpoints = useMemo(
    () =>
      new Map((adb.data?.endpoints ?? []).map((row) => [row.instanceId, row])),
    [adb.data],
  );
  const instances = useMemo(
    () =>
      (pool.data ?? [])
        .filter(
          (item) =>
            item.controller.desired === "running" &&
            item.controller.publication === "published",
        )
        // Same order as 设备管理: this list had none, so the two pages showed
        // the same devices in different orders.
        .sort(comparePoolInstances),
    [pool.data],
  );
  const filtered = useMemo(
    () =>
      instances.filter((item) => {
        const open = endpoints.has(item.id);
        if (statusFilter === "open" && !open) return false;
        if (statusFilter === "closed" && open) return false;
        const needle = searchQuery.trim().toLowerCase();
        if (!needle) return true;
        return [
          item.displayName,
          item.id,
          item.stf.serial ?? "",
          endpoints.get(item.id)?.endpoint ?? "",
        ].some((field) => field.toLowerCase().includes(needle));
      }),
    [endpoints, instances, searchQuery, statusFilter],
  );

  const open = async (instanceId: string) => {
    setBusy(instanceId);
    try {
      // Acquire only when the operator is not already holding the device, so
      // this never steals a session the console has open.
      const session =
        ownSessions.get(instanceId) ??
        (await acquireControl(
          instanceId,
          context.csrfToken,
          idempotencyKey("control.acquire"),
        ));
      const endpoint = await openRemoteAdb(session.id, context.csrfToken);
      await navigator.clipboard
        ?.writeText(`adb connect ${endpoint.endpoint}`)
        .catch(() => undefined);
      toast.success(t("adb.opened", { endpoint: endpoint.endpoint }));
      refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("adb.openFailed"));
    } finally {
      setBusy(null);
    }
  };

  const togglePermanent = async (
    instanceId: string,
    sessionId: string,
    permanent: boolean,
  ) => {
    setBusy(instanceId);
    try {
      await setRemoteAdbPermanent(sessionId, permanent, context.csrfToken);
      toast.success(permanent ? t("adb.permanentOn") : t("adb.permanentOff"));
      refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("adb.setFailed"));
    } finally {
      setBusy(null);
    }
  };

  const revoke = async (instanceId: string, sessionId: string) => {
    setBusy(instanceId);
    try {
      await closeRemoteAdb(sessionId, context.csrfToken);
      toast.success(t("adb.revoked"));
      refresh();
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : t("adb.revokeFailed"),
      );
    } finally {
      setBusy(null);
    }
  };

  const openCount = endpoints.size;
  return (
    <div className="space-y-4">
      <QueryState
        loading={pool.isLoading}
        error={pool.error}
        empty={instances.length === 0}
        noun={t("adb.devicesNoun")}
      />
      {instances.length ? (
        <div className="space-y-3">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="min-w-0 flex-1">
              <CollectionToolbar
                ariaLabel={t("adb.filter")}
                searchValue={searchQuery}
                onSearchChange={setSearchQuery}
                searchPlaceholder={t("adb.search")}
                filters={[
                  {
                    id: "status",
                    title: t("adb.portStatus"),
                    value: statusFilter,
                    defaultValue: "all",
                    showDefaultValue: true,
                    options: [
                      { value: "all", label: t("adb.all") },
                      { value: "open", label: t("adb.open") },
                      { value: "closed", label: t("adb.closed") },
                    ],
                    onValueChange: (value) =>
                      setStatusFilter(value as "all" | "open" | "closed"),
                  },
                ]}
                onReset={() => {
                  setSearchQuery("");
                  setStatusFilter("all");
                }}
              />
            </div>
            <p
              className="shrink-0 text-sm text-muted-foreground"
              aria-live="polite"
            >
              {t("adb.summary", { total: instances.length, open: openCount })}
            </p>
          </div>
          <div className="rounded-md border bg-card">
            <div className="overflow-x-auto">
              <Table className="min-w-[1100px]">
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("adb.connectionColumns.device")}</TableHead>
                    <TableHead>
                      {t("adb.connectionColumns.portStatus")}
                    </TableHead>
                    <TableHead>{t("adb.connectionColumns.endpoint")}</TableHead>
                    <TableHead>{t("adb.connectionColumns.expires")}</TableHead>
                    <TableHead className="text-right">
                      {t("adb.connectionColumns.actions")}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filtered.map((item) => {
                    const endpoint = endpoints.get(item.id);
                    const ownSession = ownSessions.get(item.id);
                    const heldByOther =
                      item.activeControlSessionId !== null && !ownSession;
                    return (
                      <TableRow key={item.id}>
                        <TableCell>
                          <div className="font-medium">{item.displayName}</div>
                          <div className="font-mono text-xs text-muted-foreground">
                            {item.id}
                          </div>
                        </TableCell>
                        <TableCell>
                          {/* A plain badge rather than `Status`: that helper
                              renders "label · value" from an English state
                              vocabulary, which is where 「在线 · available」
                              came from. The device being online also says
                              nothing about whether ADB is reachable, which is
                              the only state this page is about. */}
                          <Badge
                            variant={endpoint ? "default" : "secondary"}
                            className="font-normal"
                          >
                            {endpoint ? t("adb.open") : t("adb.closed")}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          {endpoint ? (
                            <code className="font-mono text-xs">
                              adb connect {endpoint.endpoint}
                            </code>
                          ) : (
                            <span className="text-xs text-muted-foreground">
                              —
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="text-xs tabular-nums">
                          {endpoint?.permanent ? (
                            <Badge variant="outline" className="font-normal">
                              <InfinityIcon className="size-3" />
                              {t("adb.permanent")}
                            </Badge>
                          ) : endpoint?.expiresAt ? (
                            dateTime(endpoint.expiresAt)
                          ) : (
                            <span
                              className="text-muted-foreground"
                              title={
                                endpoint ? t("adb.noExpiryHint") : undefined
                              }
                            >
                              —
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="flex justify-end gap-2">
                            {endpoint ? (
                              <>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() =>
                                    void navigator.clipboard
                                      ?.writeText(
                                        `adb connect ${endpoint.endpoint}`,
                                      )
                                      .then(() =>
                                        toast.success(t("adb.copied")),
                                      )
                                      .catch(() =>
                                        toast.error(t("adb.copyFailed")),
                                      )
                                  }
                                >
                                  <Copy className="size-4" />
                                  {t("adb.copy")}
                                </Button>
                                <span
                                  className="max-w-48 text-left text-[10px] leading-4 text-muted-foreground"
                                  title={t("adb.agentPromptHint")}
                                >
                                  {t("adb.agentPromptHint")}
                                  <code className="mt-0.5 block truncate font-mono">
                                    prompts/get operate-device
                                  </code>
                                </span>
                                <Button
                                  size="sm"
                                  variant={
                                    endpoint.permanent ? "secondary" : "outline"
                                  }
                                  aria-pressed={endpoint.permanent}
                                  disabled={
                                    busy === item.id ||
                                    // Only the holder can pin: the server
                                    // checks ownership the same way revoke does.
                                    ownSession?.id !== endpoint.sessionId
                                  }
                                  title={
                                    ownSession?.id !== endpoint.sessionId
                                      ? t("adb.permanentOwnerOnly")
                                      : endpoint.permanent
                                        ? t("adb.unpermanentHint")
                                        : t("adb.permanentHint")
                                  }
                                  onClick={() =>
                                    void togglePermanent(
                                      item.id,
                                      endpoint.sessionId,
                                      !endpoint.permanent,
                                    )
                                  }
                                >
                                  <InfinityIcon className="size-4" />
                                  {endpoint.permanent
                                    ? t("adb.unpermanent")
                                    : t("adb.permanent")}
                                </Button>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  disabled={busy === item.id}
                                  onClick={() =>
                                    void revoke(item.id, endpoint.sessionId)
                                  }
                                >
                                  {t("adb.revoke")}
                                </Button>
                              </>
                            ) : (
                              <Button
                                size="sm"
                                disabled={
                                  busy === item.id ||
                                  heldByOther ||
                                  item.controller.observed !== "available" ||
                                  // `access.controllable` answers "can you
                                  // acquire this device", and it turns false
                                  // the moment anyone holds it — including
                                  // you. Gating on it left the button dead
                                  // after revoking your own port, because the
                                  // session you would have reused was still
                                  // yours. Only the acquire path needs it.
                                  (!ownSession && !item.access.controllable)
                                }
                                title={
                                  heldByOther ? t("adb.heldByOther") : undefined
                                }
                                onClick={() => void open(item.id)}
                              >
                                {busy === item.id
                                  ? t("adb.opening")
                                  : t("adb.openAdb")}
                              </Button>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                  {filtered.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={5} className="h-32 text-center">
                        <p className="text-sm text-muted-foreground">
                          {t("adb.emptyFiltered")}
                        </p>
                      </TableCell>
                    </TableRow>
                  ) : null}
                </TableBody>
              </Table>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function AdbConnectionsPage({ context }: { context: AuthContext }) {
  const { t } = useTranslation();
  const [view, setView] = useState<"connections" | "keys">("connections");
  const queryClient = useQueryClient();
  return (
    <main id="content" className={page}>
      <Header
        title={t("adb.title")}
        description={t("adb.description")}
        action={
          <div className="flex gap-2">
            <AdbSettingsDialog context={context} />
            <Button
              variant="outline"
              onClick={() =>
                void queryClient.invalidateQueries({ queryKey: ["phase3"] })
              }
            >
              <RefreshCw className="size-4" />
              {t("overview.refresh")}
            </Button>
          </div>
        }
      />
      <Tabs
        value={view}
        onValueChange={(next) => setView(next as "connections" | "keys")}
      >
        <TabsList aria-label={t("adb.tabs")}>
          <TabsTrigger value="connections">
            {t("adb.tabConnections")}
          </TabsTrigger>
          <TabsTrigger value="keys">{t("adb.tabKeys")}</TabsTrigger>
        </TabsList>
        <TabsContent value="connections">
          <AdbConnectionsPanel context={context} />
        </TabsContent>
        <TabsContent value="keys">
          <AdbKeysPanel context={context} />
        </TabsContent>
      </Tabs>
    </main>
  );
}
