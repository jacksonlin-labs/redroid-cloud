import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { AgentModelConfig, AuthContext } from "@redroid/shared";
import { toast } from "sonner";

import {
  createAgentModelConfig,
  deleteAgentModelConfig,
  listAgentModelConfigs,
  updateAgentModelConfig,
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

import {
  createRequestFor,
  MODEL_PRESETS,
  presetById,
  presetOf,
  type ModelPresetId,
} from "./agent-models";

const page =
  "flex flex-1 flex-col gap-4 px-4 py-6 sm:gap-6 @7xl/content:mx-auto @7xl/content:w-full @7xl/content:max-w-7xl";

const dateTime = (value: string) =>
  new Date(value).toLocaleString([], { hour12: false });

export function AgentModelsPage({ context }: { context: AuthContext }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const configs = useQuery({
    queryKey: ["agent", "model-configs"],
    queryFn: listAgentModelConfigs,
  });
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: ["agent", "model-configs"] });

  const [presetId, setPresetId] = useState<ModelPresetId>("openrouter");
  const preset = presetById(presetId);
  const [name, setName] = useState("");
  const [modelId, setModelId] = useState(preset.defaultModelId);
  const [endpoint, setEndpoint] = useState("");
  // The key lives only in this field until it is sent; it is cleared on
  // success and never read back from the server.
  const [apiKey, setApiKey] = useState("");
  const [rotating, setRotating] = useState<AgentModelConfig | null>(null);
  const [rotateKey, setRotateKey] = useState("");
  const [deleting, setDeleting] = useState<AgentModelConfig | null>(null);

  const create = useMutation({
    mutationFn: () =>
      createAgentModelConfig(
        createRequestFor(presetId, { name, modelId, endpoint, apiKey }),
        context.csrfToken,
      ),
    onSuccess: async () => {
      toast.success(t("agentModels.created"));
      setApiKey("");
      setName("");
      await refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const rotate = useMutation({
    mutationFn: (id: string) =>
      updateAgentModelConfig(
        id,
        { apiKey: rotateKey.trim() },
        context.csrfToken,
      ),
    onSuccess: async () => {
      toast.success(t("agentModels.rotated"));
      setRotating(null);
      setRotateKey("");
      await refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const remove = useMutation({
    mutationFn: (id: string) => deleteAgentModelConfig(id, context.csrfToken),
    onSuccess: async () => {
      toast.success(t("agentModels.deleted"));
      setDeleting(null);
      await refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const needsEndpoint = preset.endpoint === null && preset.id !== "anthropic";
  const canCreate =
    modelId.trim() !== "" &&
    apiKey.trim().length >= 16 &&
    (!needsEndpoint || endpoint.trim() !== "") &&
    !create.isPending;

  return (
    <main id="content" className={page}>
      <div className="flex items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight">
            {t("agentModels.title")}
          </h1>
          <p className="max-w-3xl text-muted-foreground">
            {t("agentModels.description")}
          </p>
        </div>
        <Button variant="outline" onClick={() => void refresh()}>
          <RefreshCw className="size-4" />
          {t("overview.refresh")}
        </Button>
      </div>

      <div className="grid gap-4 rounded-md border bg-card p-4 md:grid-cols-2">
        <div className="space-y-1">
          <Label>{t("agentModels.provider")}</Label>
          <Select
            value={presetId}
            onValueChange={(value) => {
              const next = presetById(value as ModelPresetId);
              setPresetId(next.id);
              setModelId(next.defaultModelId);
              setEndpoint("");
            }}
          >
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {MODEL_PRESETS.map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  {t(`agentModels.presets.${item.id}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="agent-model-id">{t("agentModels.modelId")}</Label>
          <Input
            id="agent-model-id"
            list="agent-model-suggestions"
            value={modelId}
            placeholder={t("agentModels.modelIdPlaceholder")}
            onChange={(event) => setModelId(event.target.value)}
          />
          <datalist id="agent-model-suggestions">
            {preset.suggestedModelIds.map((id) => (
              <option key={id} value={id} />
            ))}
          </datalist>
        </div>
        {needsEndpoint ? (
          <div className="space-y-1">
            <Label htmlFor="agent-model-endpoint">
              {t("agentModels.endpoint")}
            </Label>
            <Input
              id="agent-model-endpoint"
              value={endpoint}
              placeholder="https://…/v1"
              onChange={(event) => setEndpoint(event.target.value)}
            />
          </div>
        ) : preset.endpoint ? (
          <div className="space-y-1">
            <Label>{t("agentModels.endpoint")}</Label>
            <p className="rounded-md border bg-muted px-3 py-2 text-sm">
              {preset.endpoint}
            </p>
          </div>
        ) : null}
        <div className="space-y-1">
          <Label htmlFor="agent-model-name">{t("agentModels.name")}</Label>
          <Input
            id="agent-model-name"
            value={name}
            maxLength={128}
            placeholder={t("agentModels.namePlaceholder")}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <div className="space-y-1 md:col-span-2">
          <Label htmlFor="agent-model-key">{t("agentModels.apiKey")}</Label>
          <Input
            id="agent-model-key"
            type="password"
            autoComplete="off"
            value={apiKey}
            placeholder={preset.keyHint}
            onChange={(event) => setApiKey(event.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            {t("agentModels.keyNotice")}
          </p>
        </div>
        <div className="md:col-span-2">
          <Button disabled={!canCreate} onClick={() => create.mutate()}>
            <KeyRound className="size-4" />
            {t("agentModels.save")}
          </Button>
        </div>
      </div>

      {configs.error ? (
        <p className="text-sm text-destructive">{configs.error.message}</p>
      ) : null}
      <div className="rounded-md border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("agentModels.name")}</TableHead>
              <TableHead>{t("agentModels.provider")}</TableHead>
              <TableHead>{t("agentModels.modelId")}</TableHead>
              <TableHead>{t("agentModels.apiKey")}</TableHead>
              <TableHead>{t("agentModels.updatedAt")}</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {(configs.data ?? []).length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} className="text-muted-foreground">
                  {configs.isLoading
                    ? t("agentModels.loading")
                    : t("agentModels.empty")}
                </TableCell>
              </TableRow>
            ) : (
              (configs.data ?? []).map((config) => (
                <TableRow key={config.id}>
                  <TableCell className="font-medium">{config.name}</TableCell>
                  <TableCell>
                    <Badge variant="secondary">
                      {t(`agentModels.presets.${presetOf(config)}`)}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    <code className="text-xs">{config.modelId}</code>
                  </TableCell>
                  <TableCell>
                    <code className="text-xs">{config.apiKeyMask}</code>
                  </TableCell>
                  <TableCell>{dateTime(config.updatedAt)}</TableCell>
                  <TableCell className="space-x-2 text-right">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setRotating(config)}
                    >
                      {t("agentModels.rotate")}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setDeleting(config)}
                    >
                      {t("agentModels.delete")}
                    </Button>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>

      <Dialog
        open={rotating !== null}
        onOpenChange={(open) => {
          if (!open) {
            setRotating(null);
            setRotateKey("");
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {t("agentModels.rotateTitle", { name: rotating?.name ?? "" })}
            </DialogTitle>
            <DialogDescription>{t("agentModels.keyNotice")}</DialogDescription>
          </DialogHeader>
          <Input
            type="password"
            autoComplete="off"
            value={rotateKey}
            onChange={(event) => setRotateKey(event.target.value)}
          />
          <DialogFooter>
            <Button
              disabled={rotateKey.trim().length < 16 || rotate.isPending}
              onClick={() => rotating && rotate.mutate(rotating.id)}
            >
              {t("agentModels.save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("agentModels.deleteTitle", { name: deleting?.name ?? "" })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("agentModels.deleteBody")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("agentModels.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              disabled={remove.isPending}
              onClick={(event) => {
                event.preventDefault();
                if (deleting) remove.mutate(deleting.id);
              }}
            >
              {t("agentModels.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </main>
  );
}
