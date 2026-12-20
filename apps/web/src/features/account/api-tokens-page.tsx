import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, KeyRound, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import { PERMISSIONS, type AuthContext } from "@redroid/shared";
import { toast } from "sonner";

import {
  createApiToken,
  listApiTokens,
  revokeApiToken,
  type ApiTokenCreated,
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
  cliLoginCommand,
  expiresAtFor,
  scopesForPreset,
  tokenState,
  type ExpiryChoice,
  type ScopePreset,
} from "./api-tokens";

const page =
  "flex flex-1 flex-col gap-4 px-4 py-6 sm:gap-6 @7xl/content:mx-auto @7xl/content:w-full @7xl/content:max-w-7xl";

const dateTime = (value: string | null) =>
  value ? new Date(value).toLocaleString([], { hour12: false }) : "—";

const copy = async (text: string, done: string) => {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(done);
  } catch (error) {
    toast.error(error instanceof Error ? error.message : String(error));
  }
};

export function ApiTokensPage({ context }: { context: AuthContext }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const permissions = context.profile.permissions;
  const canCreate = permissions.includes(PERMISSIONS.SYSTEM_API_TOKEN_CREATE);
  const canRevoke = permissions.includes(PERMISSIONS.SYSTEM_API_TOKEN_REVOKE);
  const tokens = useQuery({
    queryKey: ["account", "api-tokens"],
    queryFn: listApiTokens,
  });
  const [name, setName] = useState("");
  const [preset, setPreset] = useState<ScopePreset>("full");
  const [expiry, setExpiry] = useState<ExpiryChoice>("90d");
  // The raw token exists only in this state: it is not refetchable, and it is
  // dropped once the operator dismisses it.
  const [created, setCreated] = useState<ApiTokenCreated | null>(null);
  const [revoking, setRevoking] = useState<{ id: string; name: string } | null>(
    null,
  );
  const scopes = scopesForPreset(permissions, preset);
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: ["account", "api-tokens"] });
  const create = useMutation({
    mutationFn: () =>
      createApiToken(
        { name: name.trim(), scopes, expiresAt: expiresAtFor(expiry) },
        context.csrfToken,
      ),
    onSuccess: async (token) => {
      setCreated(token);
      setName("");
      await refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => revokeApiToken(id, context.csrfToken),
    onSuccess: async () => {
      toast.success(t("apiTokens.revoked"));
      setRevoking(null);
      await refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const origin = window.location.origin;
  return (
    <main id="content" className={page}>
      <div className="flex items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight">
            {t("apiTokens.title")}
          </h1>
          <p className="max-w-3xl text-muted-foreground">
            {t("apiTokens.description")}
          </p>
        </div>
        <Button variant="outline" onClick={() => void refresh()}>
          <RefreshCw className="size-4" />
          {t("overview.refresh")}
        </Button>
      </div>

      {created ? (
        <div className="space-y-3 rounded-md border border-amber-500/50 bg-amber-500/5 p-4">
          <p className="font-medium">{t("apiTokens.createdOnce")}</p>
          <div className="flex items-center gap-2">
            <code className="flex-1 overflow-x-auto rounded bg-muted px-2 py-1 text-sm">
              {created.token}
            </code>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void copy(created.token, t("apiTokens.copied"))}
            >
              <Copy className="size-4" />
              {t("apiTokens.copy")}
            </Button>
          </div>
          <p className="text-sm text-muted-foreground">
            {t("apiTokens.cliHint")}
          </p>
          <div className="flex items-center gap-2">
            <code className="flex-1 overflow-x-auto rounded bg-muted px-2 py-1 text-xs">
              {cliLoginCommand(origin, created.token)}
            </code>
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                void copy(
                  cliLoginCommand(origin, created.token),
                  t("apiTokens.copied"),
                )
              }
            >
              <Copy className="size-4" />
            </Button>
          </div>
          <Button size="sm" onClick={() => setCreated(null)}>
            {t("apiTokens.dismiss")}
          </Button>
        </div>
      ) : null}

      {canCreate ? (
        <div className="grid gap-4 rounded-md border bg-card p-4 md:grid-cols-[2fr_1fr_1fr_auto] md:items-end">
          <div className="space-y-1">
            <Label htmlFor="api-token-name">{t("apiTokens.name")}</Label>
            <Input
              id="api-token-name"
              value={name}
              maxLength={128}
              placeholder={t("apiTokens.namePlaceholder")}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label>{t("apiTokens.scope")}</Label>
            <Select
              value={preset}
              onValueChange={(value) => setPreset(value as ScopePreset)}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="full">{t("apiTokens.scopeFull")}</SelectItem>
                <SelectItem value="readonly">
                  {t("apiTokens.scopeReadonly")}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label>{t("apiTokens.expiry")}</Label>
            <Select
              value={expiry}
              onValueChange={(value) => setExpiry(value as ExpiryChoice)}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="30d">{t("apiTokens.expiry30d")}</SelectItem>
                <SelectItem value="90d">{t("apiTokens.expiry90d")}</SelectItem>
                <SelectItem value="365d">
                  {t("apiTokens.expiry365d")}
                </SelectItem>
                <SelectItem value="never">
                  {t("apiTokens.expiryNever")}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
          <Button
            disabled={
              create.isPending || name.trim() === "" || scopes.length === 0
            }
            onClick={() => create.mutate()}
          >
            <KeyRound className="size-4" />
            {t("apiTokens.create")}
          </Button>
          <p className="text-xs text-muted-foreground md:col-span-4">
            {t("apiTokens.scopeCount", { count: scopes.length })}
          </p>
        </div>
      ) : null}

      {tokens.error ? (
        <p className="text-sm text-destructive">{tokens.error.message}</p>
      ) : null}
      <div className="rounded-md border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("apiTokens.name")}</TableHead>
              <TableHead>{t("apiTokens.prefix")}</TableHead>
              <TableHead>{t("apiTokens.scope")}</TableHead>
              <TableHead>{t("apiTokens.state")}</TableHead>
              <TableHead>{t("apiTokens.expiresAt")}</TableHead>
              <TableHead>{t("apiTokens.lastUsedAt")}</TableHead>
              <TableHead>{t("apiTokens.createdAt")}</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {(tokens.data ?? []).length === 0 ? (
              <TableRow>
                <TableCell colSpan={8} className="text-muted-foreground">
                  {tokens.isLoading
                    ? t("apiTokens.loading")
                    : t("apiTokens.empty")}
                </TableCell>
              </TableRow>
            ) : (
              (tokens.data ?? []).map((token) => {
                const state = tokenState(token);
                return (
                  <TableRow key={token.id}>
                    <TableCell className="font-medium">{token.name}</TableCell>
                    <TableCell>
                      <code className="text-xs">{token.prefix}…</code>
                    </TableCell>
                    <TableCell>
                      {t("apiTokens.scopeCount", {
                        count: token.scopes.length,
                      })}
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant={state === "active" ? "default" : "secondary"}
                      >
                        {t(`apiTokens.states.${state}`)}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      {token.expiresAt
                        ? dateTime(token.expiresAt)
                        : t("apiTokens.expiryNever")}
                    </TableCell>
                    <TableCell>{dateTime(token.lastUsedAt)}</TableCell>
                    <TableCell>{dateTime(token.createdAt)}</TableCell>
                    <TableCell className="text-right">
                      {canRevoke && state === "active" ? (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            setRevoking({ id: token.id, name: token.name })
                          }
                        >
                          {t("apiTokens.revoke")}
                        </Button>
                      ) : null}
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </div>

      <AlertDialog
        open={revoking !== null}
        onOpenChange={(open) => {
          if (!open) setRevoking(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("apiTokens.revokeTitle", { name: revoking?.name ?? "" })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("apiTokens.revokeBody")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("apiTokens.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              disabled={revoke.isPending}
              onClick={(event) => {
                event.preventDefault();
                if (revoking) revoke.mutate(revoking.id);
              }}
            >
              {t("apiTokens.revoke")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </main>
  );
}
