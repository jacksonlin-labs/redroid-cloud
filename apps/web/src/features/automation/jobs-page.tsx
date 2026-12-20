import { useMemo } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  PERMISSIONS,
  apiErrorSchema,
  type AuthContext,
  type AutomationArtifact,
  type AutomationJobSummary,
  type AutomationJobView,
} from "@redroid/shared";
import { toast } from "sonner";

import {
  cancelAutomationJob,
  getAutomationJob,
  listAutomationJobArtifacts,
  listAutomationJobs,
  retryFailedAutomationJob,
  PlatformApiError,
} from "@/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  contentDispositionFileName,
  triggerBrowserDownload,
} from "@/features/workspace/workspace-content";

const page =
  "flex flex-1 flex-col gap-4 px-4 py-6 sm:gap-6 @7xl/content:mx-auto @7xl/content:w-full @7xl/content:max-w-7xl";

const dateTime = (value: string | null) =>
  value ? new Date(value).toLocaleString([], { hour12: false }) : "—";

const actionLabel = (job: { action: { type: string } | null }) =>
  job.action?.type ?? "—";

export function AutomationJobsPage({ context }: { context: AuthContext }) {
  const match = window.location.pathname.match(
    /^\/automation\/jobs\/([0-9a-f-]{36})$/i,
  );
  if (match?.[1])
    return <AutomationJobDetailPage context={context} jobId={match[1]} />;
  return <AutomationJobListPage context={context} />;
}

function AutomationJobListPage({ context }: { context: AuthContext }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const jobs = useQuery({
    queryKey: ["automation", "jobs"],
    queryFn: listAutomationJobs,
    refetchInterval: 5_000,
  });
  const rows: AutomationJobSummary[] = jobs.data ?? [];
  return (
    <main id="content" className={page}>
      <div className="flex items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight">
            {t("automationJobs.title")}
          </h1>
          <p className="max-w-3xl text-muted-foreground">
            {t("automationJobs.description")}
          </p>
        </div>
        <Button
          variant="outline"
          onClick={() =>
            void queryClient.invalidateQueries({ queryKey: ["automation"] })
          }
        >
          <RefreshCw className="size-4" />
          {t("overview.refresh")}
        </Button>
      </div>
      {jobs.error ? (
        <p className="text-sm text-destructive">{jobs.error.message}</p>
      ) : null}
      <div className="rounded-md border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("automationJobs.columns.job")}</TableHead>
              <TableHead>{t("automationJobs.columns.action")}</TableHead>
              <TableHead>{t("automationJobs.columns.status")}</TableHead>
              <TableHead>{t("automationJobs.columns.devices")}</TableHead>
              <TableHead>{t("automationJobs.columns.created")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((job) => (
              <TableRow key={job.id}>
                <TableCell>
                  <a
                    className="font-mono text-sm underline-offset-4 hover:underline"
                    href={`/automation/jobs/${job.id}`}
                  >
                    {job.id}
                  </a>
                </TableCell>
                <TableCell>{actionLabel(job)}</TableCell>
                <TableCell>
                  <Badge variant="secondary">{job.status}</Badge>
                </TableCell>
                <TableCell>{job.taskCount}</TableCell>
                <TableCell>{dateTime(job.createdAt)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {rows.length === 0 && !jobs.isLoading ? (
          <p className="p-6 text-sm text-muted-foreground">
            {t("automationJobs.empty")}
          </p>
        ) : null}
      </div>
      {context.profile.permissions.includes(PERMISSIONS.AUTOMATION_JOB_RUN) ? (
        <p className="text-sm text-muted-foreground">
          {t("automationJobs.poolHint")}
        </p>
      ) : null}
    </main>
  );
}

function AutomationJobDetailPage({
  context,
  jobId,
}: {
  context: AuthContext;
  jobId: string;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const job = useQuery({
    queryKey: ["automation", "jobs", jobId],
    queryFn: () => getAutomationJob(jobId),
    refetchInterval: 2_000,
  });
  const artifacts = useQuery({
    queryKey: ["automation", "jobs", jobId, "artifacts"],
    queryFn: () => listAutomationJobArtifacts(jobId),
    refetchInterval: 5_000,
  });
  const retry = useMutation({
    mutationFn: () => retryFailedAutomationJob(jobId, context.csrfToken),
    onSuccess: async () => {
      toast.success(t("automationJobs.retried"));
      await queryClient.invalidateQueries({ queryKey: ["automation"] });
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const cancel = useMutation({
    mutationFn: () => cancelAutomationJob(jobId, context.csrfToken),
    onSuccess: async () => {
      toast.success(t("automationJobs.cancelled"));
      await queryClient.invalidateQueries({ queryKey: ["automation"] });
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const view: AutomationJobView | undefined = job.data;
  const canRun = context.profile.permissions.includes(
    PERMISSIONS.AUTOMATION_JOB_RUN,
  );
  const canCancel = context.profile.permissions.includes(
    PERMISSIONS.AUTOMATION_JOB_CANCEL,
  );
  const canDownload = context.profile.permissions.includes(
    PERMISSIONS.AUTOMATION_ARTIFACT_DOWNLOAD,
  );
  const failedCount =
    view?.taskRuns.filter((task) => task.status === "failed").length ?? 0;
  const hostRunning = useMemo(
    () =>
      view
        ? Object.entries(view.queue.hostRunning)
            .map(([host, count]) => `${host}:${count}`)
            .join(" · ")
        : "",
    [view],
  );
  return (
    <main id="content" className={page}>
      <div className="flex items-end justify-between gap-4">
        <div className="space-y-1">
          <a
            className="text-sm text-muted-foreground underline-offset-4 hover:underline"
            href="/automation/jobs"
          >
            {t("automationJobs.back")}
          </a>
          <h1 className="text-2xl font-bold tracking-tight">
            {t("automationJobs.detailTitle")}
          </h1>
          <p className="font-mono text-sm text-muted-foreground">{jobId}</p>
        </div>
        <div className="flex gap-2">
          {canRun && failedCount > 0 ? (
            <Button
              variant="outline"
              onClick={() => retry.mutate()}
              disabled={retry.isPending}
            >
              {t("automationJobs.retryFailed")}
            </Button>
          ) : null}
          {canCancel &&
          (view?.status === "queued" || view?.status === "running") ? (
            <Button
              variant="outline"
              onClick={() => cancel.mutate()}
              disabled={cancel.isPending}
            >
              {t("automationJobs.cancel")}
            </Button>
          ) : null}
        </div>
      </div>
      {job.error ? (
        <p className="text-sm text-destructive">{job.error.message}</p>
      ) : null}
      {view ? (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-4">
            <Stat
              label={t("automationJobs.columns.status")}
              value={view.status}
            />
            <Stat
              label={t("automationJobs.columns.action")}
              value={actionLabel(view)}
            />
            <Stat
              label={t("automationJobs.queueDepth")}
              value={String(view.queue.depth)}
            />
            <Stat
              label={t("automationJobs.hostRunning")}
              value={hostRunning || "—"}
            />
          </div>
          <div className="rounded-md border bg-card">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("automationJobs.columns.instance")}</TableHead>
                  <TableHead>{t("automationJobs.columns.attempt")}</TableHead>
                  <TableHead>{t("automationJobs.columns.status")}</TableHead>
                  <TableHead>{t("automationJobs.columns.error")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {view.taskRuns.map((task) => (
                  <TableRow key={task.id}>
                    <TableCell className="font-mono text-xs">
                      {task.instanceId}
                    </TableCell>
                    <TableCell>{task.attempt}</TableCell>
                    <TableCell>
                      <Badge variant="secondary">{task.status}</Badge>
                    </TableCell>
                    <TableCell>
                      <div>{task.errorCode ?? "—"}</div>
                      {task.errorMessage ? (
                        <div
                          className="max-w-md truncate text-xs text-muted-foreground"
                          title={task.errorMessage}
                        >
                          {task.errorMessage}
                        </div>
                      ) : null}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <div className="space-y-2">
            <h2 className="text-lg font-semibold">
              {t("automationJobs.artifactsTitle")}
            </h2>
            {artifacts.error ? (
              <p className="text-sm text-destructive">
                {artifacts.error.message}
              </p>
            ) : null}
            <div className="rounded-md border bg-card">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("automationJobs.columns.action")}</TableHead>
                    <TableHead>{t("automationJobs.columns.status")}</TableHead>
                    <TableHead>{t("automationJobs.columns.created")}</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(artifacts.data ?? []).map((artifact) => (
                    <ArtifactRow
                      key={artifact.id}
                      artifact={artifact}
                      canDownload={canDownload}
                    />
                  ))}
                </TableBody>
              </Table>
              {(artifacts.data ?? []).length === 0 && !artifacts.isLoading ? (
                <p className="p-6 text-sm text-muted-foreground">
                  {t("automationJobs.artifactsEmpty")}
                </p>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </main>
  );
}

const ArtifactRow = ({
  artifact,
  canDownload,
}: {
  artifact: AutomationArtifact;
  canDownload: boolean;
}) => {
  const { t } = useTranslation();
  const expired = artifact.status === "expired";
  const hours = artifact.retentionMs / (60 * 60_000);
  return (
    <TableRow>
      <TableCell>
        <div className="space-y-1">
          <div>{t(`automationJobs.artifactKind.${artifact.kind}`)}</div>
          <div className="text-xs text-muted-foreground">
            {t("automationJobs.artifactRetention", {
              hours,
              expiresAt: dateTime(artifact.expiresAt),
            })}
          </div>
        </div>
      </TableCell>
      <TableCell>
        <Badge variant={expired ? "outline" : "secondary"}>
          {expired
            ? t("automationJobs.artifactExpired")
            : t("automationJobs.artifactAvailable")}
        </Badge>
      </TableCell>
      <TableCell>{dateTime(artifact.createdAt)}</TableCell>
      <TableCell>
        {canDownload && !expired ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              void downloadArtifact(artifact).catch((error: Error) =>
                toast.error(error.message),
              );
            }}
          >
            {t("automationJobs.artifactDownload")}
          </Button>
        ) : null}
      </TableCell>
    </TableRow>
  );
};

const downloadArtifact = async (artifact: AutomationArtifact) => {
  const response = await fetch(
    `/api/v1/automation/artifacts/${encodeURIComponent(artifact.id)}/content`,
    { credentials: "same-origin" },
  );
  if (!response.ok) {
    const body: unknown = await response.json();
    const parsed = apiErrorSchema.parse(body);
    throw new PlatformApiError(parsed.error.message, parsed.error.code);
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  triggerBrowserDownload(
    url,
    contentDispositionFileName(
      response.headers.get("content-disposition"),
      artifact.fileName,
    ),
  );
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
};

const Stat = ({ label, value }: { label: string; value: string }) => (
  <div className="rounded-md border bg-card p-3">
    <div className="text-xs text-muted-foreground">{label}</div>
    <div className="mt-1 text-sm font-medium">{value}</div>
  </div>
);
