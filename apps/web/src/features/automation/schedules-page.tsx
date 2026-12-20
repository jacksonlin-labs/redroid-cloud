import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  PERMISSIONS,
  type AuthContext,
  type AutomationSchedule,
  type AutomationScriptSummary,
} from "@redroid/shared";
import { toast } from "sonner";

import {
  createAutomationSchedule,
  deleteAutomationSchedule,
  listAutomationSchedules,
  listAutomationScripts,
} from "@/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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

const parseTrigger = (value: string): "cron" | "instance.ready" =>
  value === "instance.ready" ? "instance.ready" : "cron";

const instanceIdsFrom = (text: string) =>
  text
    .split(/[\s,]+/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);

export function AutomationSchedulesPage({ context }: { context: AuthContext }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const schedules = useQuery({
    queryKey: ["automation", "schedules"],
    queryFn: listAutomationSchedules,
    refetchInterval: 15_000,
  });
  const scripts = useQuery({
    queryKey: ["automation", "scripts"],
    queryFn: listAutomationScripts,
  });
  const published = (scripts.data ?? []).filter(
    (script: AutomationScriptSummary) => script.publishedVersion !== null,
  );
  const canManage = context.profile.permissions.includes(
    PERMISSIONS.AUTOMATION_SCHEDULE_MANAGE,
  );
  const [scriptId, setScriptId] = useState("");
  const [trigger, setTrigger] = useState<"cron" | "instance.ready">("cron");
  const [cron, setCron] = useState("0 12 * * *");
  const [timeZone, setTimeZone] = useState("Asia/Shanghai");
  const [instanceIds, setInstanceIds] = useState("");
  const create = useMutation({
    mutationFn: () =>
      createAutomationSchedule(
        {
          scriptId,
          trigger,
          timeZone,
          ...(trigger === "cron"
            ? { cron, instanceIds: instanceIdsFrom(instanceIds) }
            : {}),
        },
        context.csrfToken,
      ),
    onSuccess: async () => {
      toast.success(t("automationSchedules.created"));
      setInstanceIds("");
      await queryClient.invalidateQueries({ queryKey: ["automation"] });
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const remove = useMutation({
    mutationFn: (id: string) => deleteAutomationSchedule(id, context.csrfToken),
    onSuccess: async () => {
      toast.success(t("automationSchedules.deleted"));
      await queryClient.invalidateQueries({ queryKey: ["automation"] });
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const rows: AutomationSchedule[] = schedules.data ?? [];
  return (
    <main id="content" className={page}>
      <div className="flex items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight">
            {t("automationSchedules.title")}
          </h1>
          <p className="max-w-3xl text-muted-foreground">
            {t("automationSchedules.description")}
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
      {schedules.error ? (
        <p className="text-sm text-destructive">{schedules.error.message}</p>
      ) : null}
      <div className="rounded-md border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("automationSchedules.columns.trigger")}</TableHead>
              <TableHead>{t("automationSchedules.columns.script")}</TableHead>
              <TableHead>{t("automationSchedules.columns.cron")}</TableHead>
              <TableHead>{t("automationSchedules.columns.status")}</TableHead>
              <TableHead>{t("automationSchedules.columns.next")}</TableHead>
              <TableHead>
                {t("automationSchedules.columns.instances")}
              </TableHead>
              {canManage ? <TableHead /> : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((schedule) => (
              <TableRow key={schedule.id}>
                <TableCell>{schedule.trigger}</TableCell>
                <TableCell>
                  <a
                    className="font-mono text-xs underline-offset-4 hover:underline"
                    href={`/automation/scripts/${schedule.scriptId}`}
                  >
                    {schedule.scriptId}
                  </a>
                </TableCell>
                <TableCell className="font-mono text-xs">
                  {schedule.trigger === "cron"
                    ? `${schedule.cron} (${schedule.timeZone})`
                    : "—"}
                </TableCell>
                <TableCell>
                  <Badge variant="secondary">{schedule.status}</Badge>
                </TableCell>
                <TableCell>{dateTime(schedule.nextRunAt)}</TableCell>
                <TableCell className="font-mono text-xs">
                  {schedule.instanceIds.join(", ") || "—"}
                </TableCell>
                {canManage ? (
                  <TableCell>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => remove.mutate(schedule.id)}
                      disabled={remove.isPending}
                    >
                      {t("automationSchedules.delete")}
                    </Button>
                  </TableCell>
                ) : null}
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {rows.length === 0 && !schedules.isLoading ? (
          <p className="p-6 text-sm text-muted-foreground">
            {t("automationSchedules.empty")}
          </p>
        ) : null}
      </div>
      {canManage ? (
        <div className="space-y-3 rounded-md border bg-card p-4">
          <h2 className="text-sm font-medium">
            {t("automationSchedules.createTitle")}
          </h2>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="schedule-script">
                {t("automationSchedules.script")}
              </Label>
              <select
                id="schedule-script"
                className="h-9 w-full rounded-md border bg-background px-3 text-sm"
                value={scriptId}
                onChange={(event) => setScriptId(event.target.value)}
              >
                <option value="">
                  {t("automationSchedules.scriptPlaceholder")}
                </option>
                {published.map((script) => (
                  <option key={script.id} value={script.id}>
                    {script.name} (v{script.publishedVersion})
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="schedule-trigger">
                {t("automationSchedules.trigger")}
              </Label>
              <select
                id="schedule-trigger"
                className="h-9 w-full rounded-md border bg-background px-3 text-sm"
                value={trigger}
                onChange={(event) =>
                  setTrigger(parseTrigger(event.target.value))
                }
              >
                <option value="cron">cron</option>
                <option value="instance.ready">instance.ready</option>
              </select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="schedule-timezone">
                {t("automationSchedules.timeZone")}
              </Label>
              <Input
                id="schedule-timezone"
                value={timeZone}
                onChange={(event) => setTimeZone(event.target.value)}
              />
            </div>
            {trigger === "cron" ? (
              <>
                <div className="space-y-1">
                  <Label htmlFor="schedule-cron">
                    {t("automationSchedules.cron")}
                  </Label>
                  <Input
                    id="schedule-cron"
                    value={cron}
                    onChange={(event) => setCron(event.target.value)}
                    className="font-mono"
                  />
                </div>
                <div className="space-y-1 sm:col-span-2">
                  <Label htmlFor="schedule-instances">
                    {t("automationSchedules.instances")}
                  </Label>
                  <Input
                    id="schedule-instances"
                    value={instanceIds}
                    onChange={(event) => setInstanceIds(event.target.value)}
                    className="font-mono"
                    placeholder={t("automationSchedules.instancesHint")}
                  />
                </div>
              </>
            ) : null}
          </div>
          <Button
            onClick={() => create.mutate()}
            disabled={create.isPending || !scriptId}
          >
            {t("automationSchedules.create")}
          </Button>
        </div>
      ) : null}
    </main>
  );
}
