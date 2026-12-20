import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { BatchAction } from "@redroid/shared";
import { toast } from "sonner";

import {
  createAutomationJob,
  dryRunAutomationJob,
  uploadAutomationContent,
} from "@/api";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { AutomationDryRunResult } from "@redroid/shared";

const ACTION_TYPES = [
  "app.install",
  "app.uninstall",
  "app.launch",
  "app.stop",
  "file.push",
  "settings.set",
  "screenshot.capture",
  "device.reboot",
] as const;

type ActionType = (typeof ACTION_TYPES)[number];

const idempotencyKey = (prefix: string) => `${prefix}:${crypto.randomUUID()}`;

const buildAction = (
  type: ActionType,
  fields: {
    contentId: string;
    packageName: string;
    remotePath: string;
    namespace: "system" | "secure" | "global";
    key: string;
    value: string;
    label: string;
  },
): BatchAction => {
  switch (type) {
    case "app.install":
      return { type, contentId: fields.contentId };
    case "app.uninstall":
    case "app.launch":
    case "app.stop":
      return { type, packageName: fields.packageName };
    case "file.push":
      return {
        type,
        contentId: fields.contentId,
        remotePath: fields.remotePath,
      };
    case "settings.set":
      return {
        type,
        namespace: fields.namespace,
        key: fields.key,
        value: fields.value,
      };
    case "screenshot.capture":
      return fields.label ? { type, label: fields.label } : { type };
    case "device.reboot":
      return { type };
  }
};

export function BatchJobDialog({
  open,
  onOpenChange,
  instanceIds,
  csrfToken,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  instanceIds: readonly string[];
  csrfToken: string;
}) {
  const { t } = useTranslation();
  const [type, setType] = useState<ActionType>("app.install");
  const [contentId, setContentId] = useState("");
  const [packageName, setPackageName] = useState("");
  const [remotePath, setRemotePath] = useState("");
  const [namespace, setNamespace] = useState<"system" | "secure" | "global">(
    "system",
  );
  const [key, setKey] = useState("");
  const [value, setValue] = useState("");
  const [label, setLabel] = useState("");
  const [includeUnknown, setIncludeUnknown] = useState(false);
  const [preview, setPreview] = useState<AutomationDryRunResult | null>(null);
  const needsContent =
    (type === "app.install" || type === "file.push") && contentId === "";
  const action = () =>
    buildAction(type, {
      contentId,
      packageName,
      remotePath,
      namespace,
      key,
      value,
      label,
    });
  const dryRun = useMutation({
    mutationFn: () =>
      dryRunAutomationJob(
        { instanceIds: [...instanceIds], action: action() },
        csrfToken,
      ),
    onSuccess: setPreview,
    onError: (error: Error) => toast.error(error.message),
  });
  const submit = useMutation({
    mutationFn: () =>
      createAutomationJob(
        {
          instanceIds: [...instanceIds],
          action: action(),
          includeUnknown,
        },
        csrfToken,
        idempotencyKey("automation.job"),
      ),
    onSuccess: (job) => {
      toast.success(t("automationJobs.submitted"));
      onOpenChange(false);
      window.location.assign(`/automation/jobs/${job.id}`);
    },
    onError: (error: Error) => toast.error(error.message),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("pool.batchTitle")}</DialogTitle>
          <DialogDescription>
            {t("pool.batchDesc", { count: instanceIds.length })}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1">
            <Label>{t("pool.batchAction")}</Label>
            <Select
              value={type}
              onValueChange={(value) => {
                setType(value as ActionType);
                setPreview(null);
                setContentId("");
              }}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ACTION_TYPES.map((item) => (
                  <SelectItem key={item} value={item}>
                    {item}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {type === "app.install" || type === "file.push" ? (
            <ContentUpload
              kind={type === "app.install" ? "apk" : "file"}
              csrfToken={csrfToken}
              onUploaded={setContentId}
            />
          ) : null}
          {type === "file.push" ? (
            <Field
              label="remotePath"
              value={remotePath}
              onChange={setRemotePath}
            />
          ) : null}
          {type === "app.uninstall" ||
          type === "app.launch" ||
          type === "app.stop" ? (
            <Field
              label="packageName"
              value={packageName}
              onChange={setPackageName}
            />
          ) : null}
          {type === "settings.set" ? (
            <>
              <div className="space-y-1">
                <Label>namespace</Label>
                <Select
                  value={namespace}
                  onValueChange={(value) =>
                    setNamespace(value as "system" | "secure" | "global")
                  }
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="system">system</SelectItem>
                    <SelectItem value="secure">secure</SelectItem>
                    <SelectItem value="global">global</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <Field label="key" value={key} onChange={setKey} />
              <Field label="value" value={value} onChange={setValue} />
            </>
          ) : null}
          {type === "screenshot.capture" ? (
            <Field label="label" value={label} onChange={setLabel} />
          ) : null}
          {preview ? (
            <div className="space-y-1 text-sm">
              <p>
                {t("pool.dryRunExecutable")}: {preview.executable.length}
              </p>
              <p>
                {t("pool.dryRunInapplicable")}: {preview.inapplicable.length}
              </p>
              <p>
                {t("pool.dryRunUnknown")}: {preview.unknown.length}
              </p>
            </div>
          ) : null}
          {preview && preview.unknown.length > 0 ? (
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={includeUnknown}
                onCheckedChange={(value) => setIncludeUnknown(value === true)}
              />
              {t("pool.includeUnknown")}
            </label>
          ) : null}
        </div>
        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => dryRun.mutate()}
            disabled={dryRun.isPending || needsContent}
          >
            {t("pool.dryRun")}
          </Button>
          <Button
            onClick={() => submit.mutate()}
            disabled={
              submit.isPending || instanceIds.length === 0 || needsContent
            }
          >
            {t("pool.batchSubmit")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const formatBytes = (bytes: number) =>
  bytes >= 1024 * 1024
    ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;

/**
 * Uploads the file to the platform, not to one device's workspace, so the
 * resulting content can be installed on every selected instance.
 */
const ContentUpload = ({
  kind,
  csrfToken,
  onUploaded,
}: {
  kind: "apk" | "file";
  csrfToken: string;
  onUploaded: (contentId: string) => void;
}) => {
  const { t } = useTranslation();
  const upload = useMutation({
    mutationFn: (file: File) => uploadAutomationContent(file, kind, csrfToken),
    onSuccess: (content) => onUploaded(content.id),
    onError: () => onUploaded(""),
  });
  return (
    <div className="space-y-1">
      <Label htmlFor="automation-content-file">{t("pool.contentFile")}</Label>
      <Input
        id="automation-content-file"
        type="file"
        accept={
          kind === "apk"
            ? ".apk,application/vnd.android.package-archive"
            : undefined
        }
        disabled={upload.isPending}
        onChange={(event) => {
          const file = event.target.files?.[0];
          onUploaded("");
          if (file) upload.mutate(file);
        }}
      />
      <p className="text-muted-foreground text-xs">
        {upload.isPending
          ? t("pool.contentUploading")
          : upload.isError
            ? t("pool.contentUploadFailed", {
                message:
                  upload.error instanceof Error
                    ? upload.error.message
                    : String(upload.error),
              })
            : upload.data
              ? t("pool.contentUploaded", {
                  name: upload.data.fileName,
                  size: formatBytes(upload.data.sizeBytes),
                })
              : t(
                  kind === "apk"
                    ? "pool.contentApkHint"
                    : "pool.contentFileHint",
                )}
      </p>
    </div>
  );
};

const Field = ({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) => (
  <div className="space-y-1">
    <Label>{label}</Label>
    <Input value={value} onChange={(event) => onChange(event.target.value)} />
  </div>
);
