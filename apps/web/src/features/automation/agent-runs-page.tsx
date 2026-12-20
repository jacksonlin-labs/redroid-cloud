import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  PERMISSIONS,
  type AgentRunSummary,
  type AgentRunView,
  type AuthContext,
} from "@redroid/shared";
import { toast } from "sonner";

import {
  cancelAgentRun,
  getAgentRun,
  listAgentRuns,
  materializeAgentRun,
  takeoverAgentRun,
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

const page =
  "flex flex-1 flex-col gap-4 px-4 py-6 sm:gap-6 @7xl/content:mx-auto @7xl/content:w-full @7xl/content:max-w-7xl";

const dateTime = (value: string | null) =>
  value ? new Date(value).toLocaleString([], { hour12: false }) : "—";

const live = (status: string) =>
  status === "queued" || status === "running" || status === "paused";

export function AgentRunsPage({ context }: { context: AuthContext }) {
  const match = window.location.pathname.match(
    /^\/automation\/agent-runs\/([0-9a-f-]{36})$/i,
  );
  if (match?.[1])
    return <AgentRunDetailPage context={context} runId={match[1]} />;
  return <AgentRunListPage />;
}

function AgentRunListPage() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const runs = useQuery({
    queryKey: ["agent", "runs"],
    queryFn: listAgentRuns,
    refetchInterval: 5_000,
  });
  const rows: AgentRunSummary[] = runs.data ?? [];
  return (
    <main id="content" className={page}>
      <div className="flex items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight">
            {t("agentRuns.title")}
          </h1>
          <p className="max-w-3xl text-muted-foreground">
            {t("agentRuns.description")}
          </p>
        </div>
        <Button
          variant="outline"
          onClick={() =>
            void queryClient.invalidateQueries({ queryKey: ["agent"] })
          }
        >
          <RefreshCw className="size-4" />
          {t("overview.refresh")}
        </Button>
      </div>
      {runs.error ? (
        <p className="text-sm text-destructive">{runs.error.message}</p>
      ) : null}
      <div className="rounded-md border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("agentRuns.columns.run")}</TableHead>
              <TableHead>{t("agentRuns.columns.instance")}</TableHead>
              <TableHead>{t("agentRuns.columns.status")}</TableHead>
              <TableHead>{t("agentRuns.columns.goal")}</TableHead>
              <TableHead>{t("agentRuns.columns.created")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((run) => (
              <TableRow key={run.id}>
                <TableCell>
                  <a
                    className="font-mono text-sm underline-offset-4 hover:underline"
                    href={`/automation/agent-runs/${run.id}`}
                  >
                    {run.id}
                  </a>
                </TableCell>
                <TableCell className="font-mono text-xs">
                  {run.instanceId}
                </TableCell>
                <TableCell>
                  <Badge variant="secondary">{run.status}</Badge>
                </TableCell>
                <TableCell className="max-w-md truncate">{run.goal}</TableCell>
                <TableCell>{dateTime(run.createdAt)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {rows.length === 0 && !runs.isLoading ? (
          <p className="p-6 text-sm text-muted-foreground">
            {t("agentRuns.empty")}
          </p>
        ) : null}
      </div>
    </main>
  );
}

function AgentRunDetailPage({
  context,
  runId,
}: {
  context: AuthContext;
  runId: string;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const run = useQuery({
    queryKey: ["agent", "runs", runId],
    queryFn: () => getAgentRun(runId),
    refetchInterval: 2_000,
  });
  const cancel = useMutation({
    mutationFn: () => cancelAgentRun(runId, context.csrfToken),
    onSuccess: async () => {
      toast.success(t("agentRuns.cancelled"));
      await queryClient.invalidateQueries({ queryKey: ["agent"] });
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const takeover = useMutation({
    mutationFn: () => takeoverAgentRun(runId, context.csrfToken),
    onSuccess: async () => {
      toast.success(t("agentRuns.tookOver"));
      await queryClient.invalidateQueries({ queryKey: ["agent"] });
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const materialize = useMutation({
    mutationFn: () => materializeAgentRun(runId, context.csrfToken),
    onSuccess: async (result) => {
      toast.success(t("agentRuns.materialized"));
      window.location.assign(`/automation/scripts/${result.script.id}`);
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const view: AgentRunView | undefined = run.data;
  const canRun = context.profile.permissions.includes(PERMISSIONS.AGENT_RUN);
  const canMaterialize =
    canRun &&
    context.profile.permissions.includes(PERMISSIONS.AUTOMATION_SCRIPT_CREATE);
  return (
    <main id="content" className={page}>
      <div className="flex items-end justify-between gap-4">
        <div className="space-y-1">
          <a
            className="text-sm text-muted-foreground underline-offset-4 hover:underline"
            href="/automation/agent-runs"
          >
            {t("agentRuns.back")}
          </a>
          <h1 className="text-2xl font-bold tracking-tight">
            {t("agentRuns.detailTitle")}
          </h1>
          <p className="font-mono text-sm text-muted-foreground">{runId}</p>
        </div>
        <div className="flex gap-2">
          {canMaterialize && view?.status === "succeeded" ? (
            <Button
              variant="outline"
              onClick={() => materialize.mutate()}
              disabled={materialize.isPending}
            >
              {t("agentRuns.materialize")}
            </Button>
          ) : null}
          {canRun && view && live(view.status) && view.status !== "paused" ? (
            <Button
              variant="outline"
              onClick={() => takeover.mutate()}
              disabled={takeover.isPending}
            >
              {t("agentRuns.takeover")}
            </Button>
          ) : null}
          {canRun && view && live(view.status) ? (
            <Button
              variant="outline"
              onClick={() => cancel.mutate()}
              disabled={cancel.isPending}
            >
              {t("agentRuns.cancel")}
            </Button>
          ) : null}
        </div>
      </div>
      {run.error ? (
        <p className="text-sm text-destructive">{run.error.message}</p>
      ) : null}
      {view ? (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-4">
            <Stat label={t("agentRuns.columns.status")} value={view.status} />
            <Stat
              label={t("agentRuns.columns.instance")}
              value={view.instanceId}
            />
            <Stat
              label={t("agentRuns.tokens")}
              value={String(view.tokenUsed)}
            />
            <Stat label={t("agentRuns.goal")} value={view.goal} />
          </div>
          <div className="rounded-md border bg-card">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("agentRuns.columns.sequence")}</TableHead>
                  <TableHead>{t("agentRuns.columns.thinking")}</TableHead>
                  <TableHead>{t("agentRuns.columns.tool")}</TableHead>
                  <TableHead>{t("agentRuns.columns.input")}</TableHead>
                  <TableHead>{t("agentRuns.columns.result")}</TableHead>
                  <TableHead>{t("agentRuns.columns.screenshot")}</TableHead>
                  <TableHead>{t("agentRuns.columns.status")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {view.steps.map((step) => (
                  <TableRow key={step.sequence}>
                    <TableCell>{step.sequence}</TableCell>
                    <TableCell className="max-w-xs whitespace-pre-wrap text-xs">
                      {step.thinkingSummary ?? "—"}
                    </TableCell>
                    <TableCell className="font-mono text-xs">
                      {step.toolName ?? "—"}
                    </TableCell>
                    <TableCell className="max-w-xs truncate font-mono text-xs">
                      {step.input === null ? "—" : JSON.stringify(step.input)}
                    </TableCell>
                    <TableCell className="max-w-sm whitespace-pre-wrap text-xs">
                      {step.resultSummary ?? "—"}
                    </TableCell>
                    <TableCell>
                      {step.screenshotRef ? (
                        <a
                          className="text-xs underline-offset-4 hover:underline"
                          href={step.screenshotRef}
                          rel="noreferrer"
                          target="_blank"
                        >
                          {step.screenshotRef}
                        </a>
                      ) : (
                        "—"
                      )}
                    </TableCell>
                    <TableCell>
                      <Badge variant="secondary">{step.status}</Badge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </div>
      ) : null}
    </main>
  );
}

const Stat = ({ label, value }: { label: string; value: string }) => (
  <div className="rounded-md border bg-card p-3">
    <div className="text-xs text-muted-foreground">{label}</div>
    <div className="mt-1 text-sm font-medium">{value}</div>
  </div>
);
