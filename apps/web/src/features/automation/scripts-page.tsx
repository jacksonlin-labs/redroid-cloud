import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  PERMISSIONS,
  parseScriptDefinition,
  scriptRequiresShellPermission,
  type AuthContext,
  type AutomationScriptSummary,
  type AutomationScriptView,
} from "@redroid/shared";
import { toast } from "sonner";

import {
  createAutomationScript,
  createAutomationScriptVersion,
  deleteAutomationScript,
  getAutomationScript,
  listAutomationScripts,
  publishAutomationScript,
  runAutomationScript,
} from "@/api";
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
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

const starter = `{
  "name": "wait-ready",
  "params": [],
  "steps": [{ "id": "ready", "type": "wait.ready" }]
}`;

const dateTime = (value: string | null) =>
  value ? new Date(value).toLocaleString([], { hour12: false }) : "—";

const instanceIdsFrom = (text: string) =>
  text
    .split(/[\s,]+/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);

const idempotencyKey = (prefix: string) => `${prefix}:${crypto.randomUUID()}`;

const parseJsonDefinition = (text: string) => {
  let raw: unknown;
  try {
    raw = JSON.parse(text) as unknown;
  } catch {
    throw new Error("JSON");
  }
  return parseScriptDefinition(raw);
};

export function AutomationScriptsPage({ context }: { context: AuthContext }) {
  const match = window.location.pathname.match(
    /^\/automation\/scripts\/([0-9a-f-]{36})$/i,
  );
  if (match?.[1])
    return <AutomationScriptDetailPage context={context} scriptId={match[1]} />;
  return <AutomationScriptListPage context={context} />;
}

function AutomationScriptListPage({ context }: { context: AuthContext }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const scripts = useQuery({
    queryKey: ["automation", "scripts"],
    queryFn: listAutomationScripts,
  });
  const [draft, setDraft] = useState(starter);
  const [shellConfirmed, setShellConfirmed] = useState(false);
  const canCreate = context.profile.permissions.includes(
    PERMISSIONS.AUTOMATION_SCRIPT_CREATE,
  );
  const create = useMutation({
    mutationFn: async () => {
      const definition = parseJsonDefinition(draft);
      if (scriptRequiresShellPermission(definition) && !shellConfirmed)
        throw new Error(t("automationScripts.shellConfirmRequired"));
      return createAutomationScript(definition, context.csrfToken);
    },
    onSuccess: async (script) => {
      toast.success(t("automationScripts.created"));
      await queryClient.invalidateQueries({ queryKey: ["automation"] });
      window.location.assign(`/automation/scripts/${script.id}`);
    },
    onError: (error: Error) =>
      toast.error(
        error.message === "JSON"
          ? t("automationScripts.invalidJson")
          : error.message,
      ),
  });
  const rows: AutomationScriptSummary[] = scripts.data ?? [];
  return (
    <main id="content" className={page}>
      <div className="flex items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight">
            {t("automationScripts.title")}
          </h1>
          <p className="max-w-3xl text-muted-foreground">
            {t("automationScripts.description")}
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
      {scripts.error ? (
        <p className="text-sm text-destructive">{scripts.error.message}</p>
      ) : null}
      <div className="rounded-md border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("automationScripts.columns.name")}</TableHead>
              <TableHead>{t("automationScripts.columns.status")}</TableHead>
              <TableHead>{t("automationScripts.columns.latest")}</TableHead>
              <TableHead>{t("automationScripts.columns.published")}</TableHead>
              <TableHead>{t("automationScripts.columns.updated")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((script) => (
              <TableRow key={script.id}>
                <TableCell>
                  <a
                    className="underline-offset-4 hover:underline"
                    href={`/automation/scripts/${script.id}`}
                  >
                    {script.name}
                  </a>
                </TableCell>
                <TableCell>
                  <Badge variant="secondary">{script.status}</Badge>
                </TableCell>
                <TableCell>{script.latestVersion}</TableCell>
                <TableCell>{script.publishedVersion ?? "—"}</TableCell>
                <TableCell>{dateTime(script.updatedAt)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {rows.length === 0 && !scripts.isLoading ? (
          <p className="p-6 text-sm text-muted-foreground">
            {t("automationScripts.empty")}
          </p>
        ) : null}
      </div>
      {canCreate ? (
        <div className="space-y-3 rounded-md border bg-card p-4">
          <h2 className="text-sm font-medium">
            {t("automationScripts.createTitle")}
          </h2>
          <Textarea
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            rows={10}
            className="font-mono text-xs"
          />
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={shellConfirmed}
              onChange={(event) => setShellConfirmed(event.target.checked)}
            />
            {t("automationScripts.shellConfirm")}
          </label>
          <Button onClick={() => create.mutate()} disabled={create.isPending}>
            {t("automationScripts.create")}
          </Button>
        </div>
      ) : null}
    </main>
  );
}

function AutomationScriptDetailPage({
  context,
  scriptId,
}: {
  context: AuthContext;
  scriptId: string;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const script = useQuery({
    queryKey: ["automation", "scripts", scriptId],
    queryFn: () => getAutomationScript(scriptId),
  });
  const view: AutomationScriptView | undefined = script.data;
  const latest = view?.versions[view.versions.length - 1];
  const [draft, setDraft] = useState("");
  const [shellConfirmed, setShellConfirmed] = useState(false);
  const definitionText =
    draft || (latest ? JSON.stringify(latest.definition, null, 2) : starter);
  const canUpdate = context.profile.permissions.includes(
    PERMISSIONS.AUTOMATION_SCRIPT_UPDATE,
  );
  const canPublish = context.profile.permissions.includes(
    PERMISSIONS.AUTOMATION_SCRIPT_PUBLISH,
  );
  const canRun = context.profile.permissions.includes(
    PERMISSIONS.AUTOMATION_JOB_RUN,
  );
  const canDelete = context.profile.permissions.includes(
    PERMISSIONS.AUTOMATION_SCRIPT_DELETE,
  );
  const [confirmDelete, setConfirmDelete] = useState(false);
  const remove = useMutation({
    mutationFn: () => deleteAutomationScript(scriptId, context.csrfToken),
    onSuccess: async () => {
      toast.success(t("automationScripts.deleted"));
      await queryClient.invalidateQueries({ queryKey: ["automation"] });
      window.location.assign("/automation/scripts");
    },
    onError: (error: Error) => {
      setConfirmDelete(false);
      toast.error(error.message);
    },
  });
  const [instanceIds, setInstanceIds] = useState("");
  const addVersion = useMutation({
    mutationFn: async () => {
      const definition = parseJsonDefinition(definitionText);
      if (scriptRequiresShellPermission(definition) && !shellConfirmed)
        throw new Error(t("automationScripts.shellConfirmRequired"));
      return createAutomationScriptVersion(
        scriptId,
        definition,
        context.csrfToken,
      );
    },
    onSuccess: async () => {
      toast.success(t("automationScripts.versionCreated"));
      setDraft("");
      await queryClient.invalidateQueries({ queryKey: ["automation"] });
    },
    onError: (error: Error) =>
      toast.error(
        error.message === "JSON"
          ? t("automationScripts.invalidJson")
          : error.message,
      ),
  });
  const publish = useMutation({
    mutationFn: (version: number) =>
      publishAutomationScript(scriptId, version, context.csrfToken),
    onSuccess: async () => {
      toast.success(t("automationScripts.published"));
      await queryClient.invalidateQueries({ queryKey: ["automation"] });
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const run = useMutation({
    mutationFn: () =>
      runAutomationScript(
        scriptId,
        instanceIdsFrom(instanceIds),
        context.csrfToken,
        idempotencyKey("script.run"),
      ),
    onSuccess: (job) => {
      toast.success(t("automationScripts.ran"));
      window.location.assign(`/automation/jobs/${job.id}`);
    },
    onError: (error: Error) => toast.error(error.message),
  });
  return (
    <main id="content" className={page}>
      <div className="space-y-1">
        <a
          className="text-sm text-muted-foreground underline-offset-4 hover:underline"
          href="/automation/scripts"
        >
          {t("automationScripts.back")}
        </a>
        <h1 className="text-2xl font-bold tracking-tight">
          {view?.name ?? t("automationScripts.detailTitle")}
        </h1>
        <p className="font-mono text-sm text-muted-foreground">{scriptId}</p>
      </div>
      {script.error ? (
        <p className="text-sm text-destructive">{script.error.message}</p>
      ) : null}
      {view ? (
        <div className="space-y-4">
          <div className="flex items-center gap-2">
            <Badge variant="secondary">{view.status}</Badge>
            <span className="text-sm text-muted-foreground">
              {view.description ?? "—"}
            </span>
            {canDelete ? (
              <Button
                variant="outline"
                size="sm"
                className="ml-auto"
                onClick={() => setConfirmDelete(true)}
              >
                {t("automationScripts.delete")}
              </Button>
            ) : null}
          </div>
          <AlertDialog
            open={confirmDelete}
            onOpenChange={(open) => {
              if (!open) setConfirmDelete(false);
            }}
          >
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>
                  {t("automationScripts.deleteTitle", { name: view.name })}
                </AlertDialogTitle>
                <AlertDialogDescription>
                  {t("automationScripts.deleteBody")}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>
                  {t("automationScripts.deleteCancel")}
                </AlertDialogCancel>
                <AlertDialogAction
                  disabled={remove.isPending}
                  onClick={(event) => {
                    event.preventDefault();
                    remove.mutate();
                  }}
                >
                  {t("automationScripts.delete")}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
          <div className="rounded-md border bg-card">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>
                    {t("automationScripts.columns.version")}
                  </TableHead>
                  <TableHead>{t("automationScripts.columns.status")}</TableHead>
                  <TableHead>
                    {t("automationScripts.columns.created")}
                  </TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {view.versions.map((version) => (
                  <TableRow key={version.id}>
                    <TableCell>{version.version}</TableCell>
                    <TableCell>
                      <Badge variant="secondary">{version.status}</Badge>
                    </TableCell>
                    <TableCell>{dateTime(version.createdAt)}</TableCell>
                    <TableCell>
                      {canPublish && version.status === "draft" ? (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => publish.mutate(version.version)}
                          disabled={publish.isPending}
                        >
                          {t("automationScripts.publish")}
                        </Button>
                      ) : version.publishedAt ? (
                        dateTime(version.publishedAt)
                      ) : (
                        "—"
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          {canRun && view.status === "published" ? (
            <div className="space-y-3 rounded-md border bg-card p-4">
              <h2 className="text-sm font-medium">
                {t("automationScripts.runTitle")}
              </h2>
              <Label htmlFor="script-run-instances">
                {t("automationScripts.instances")}
              </Label>
              <Input
                id="script-run-instances"
                value={instanceIds}
                onChange={(event) => setInstanceIds(event.target.value)}
                placeholder={t("automationScripts.instancesHint")}
              />
              <Button
                onClick={() => run.mutate()}
                disabled={
                  run.isPending || instanceIdsFrom(instanceIds).length === 0
                }
              >
                {t("automationScripts.run")}
              </Button>
            </div>
          ) : null}
          {canUpdate ? (
            <div className="space-y-3 rounded-md border bg-card p-4">
              <Label htmlFor="script-definition">
                {t("automationScripts.newVersion")}
              </Label>
              <Textarea
                id="script-definition"
                value={definitionText}
                onChange={(event) => setDraft(event.target.value)}
                rows={12}
                className="font-mono text-xs"
              />
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={shellConfirmed}
                  onChange={(event) => setShellConfirmed(event.target.checked)}
                />
                {t("automationScripts.shellConfirm")}
              </label>
              <Button
                onClick={() => addVersion.mutate()}
                disabled={addVersion.isPending}
              >
                {t("automationScripts.addVersion")}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </main>
  );
}
