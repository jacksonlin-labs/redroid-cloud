import { useMemo, useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import {
  getCoreRowModel,
  getFilteredRowModel,
  getPaginationRowModel,
  useReactTable,
  type ColumnDef,
} from "@tanstack/react-table";
import {
  Eye,
  EyeOff,
  KeyRound,
  Plus,
  Power,
  RefreshCw,
  ShieldCheck,
  Trash2,
  UserCog,
  UserRound,
} from "lucide-react";
import {
  PERMISSIONS,
  type AuthContext,
  type MenuSummary,
  type PermissionCode,
  type PermissionSummary,
  type RoleSummary,
  type UserSummary,
} from "@redroid/shared";

import { DataTable } from "@/components/data-table/data-table";
import { RowActions } from "@/components/data-table/cells/row-actions";
import {
  PermissionCatalogTable,
  PermissionTreePicker,
} from "@/components/permission-tree";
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
import { Checkbox } from "@/components/ui/checkbox";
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
import { PasswordInput } from "@/components/password-input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { translatePermissionName } from "@/lib/permission-i18n";

import {
  disableUser,
  enableUser,
  createMenu,
  createPermission as createPlatformPermission,
  createRole,
  createUser,
  deleteUser,
  assignUserRoles,
  listMenus,
  listPermissions,
  listRoles,
  listUsers,
  PlatformApiError,
  resetUserPassword,
  updateMenu,
  updateRole,
} from "../../api.js";

function PageHeader({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <>
      <Breadcrumb>
        <BreadcrumbList>
          <BreadcrumbItem>
            <BreadcrumbLink href="/">{t("common.home")}</BreadcrumbLink>
          </BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem>
            <BreadcrumbPage>{t("nav.system")}</BreadcrumbPage>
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
          <p className="text-muted-foreground">{description}</p>
        </div>
        {action}
      </div>
    </>
  );
}

function Page({ children }: { children: React.ReactNode }) {
  return (
    <main
      id="content"
      className="flex flex-1 flex-col gap-4 px-4 py-6 sm:gap-6 @7xl/content:mx-auto @7xl/content:w-full @7xl/content:max-w-7xl"
    >
      {children}
    </main>
  );
}

function ErrorPanel({ message }: { message: string }) {
  return (
    <div
      className="rounded-md border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive"
      role="alert"
    >
      {message}
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  const { t } = useTranslation();
  const variant =
    status === "active"
      ? "default"
      : status === "disabled" || status === "deleted"
        ? "destructive"
        : "secondary";
  return (
    <Badge variant={variant}>
      {t(`common.${status}`, { defaultValue: status })}
    </Badge>
  );
}

function RoleChecklist({
  roles,
  value,
  onChange,
}: {
  roles: RoleSummary[];
  value: string[];
  onChange: (value: string[]) => void;
}) {
  return (
    <div className="space-y-1 rounded-md border p-2">
      {roles
        .filter((role) => role.status === "active")
        .map((role) => (
          <label
            key={role.id}
            className="flex items-center gap-3 rounded-md p-2 hover:bg-accent"
          >
            <Checkbox
              checked={value.includes(role.id)}
              onCheckedChange={(checked) =>
                onChange(
                  checked
                    ? [...value, role.id]
                    : value.filter((id) => id !== role.id),
                )
              }
            />
            <span>
              <span className="block text-sm font-medium">{role.name}</span>
              <code className="text-xs text-muted-foreground">{role.code}</code>
            </span>
          </label>
        ))}
    </div>
  );
}

export function ForbiddenPage() {
  const { t } = useTranslation();
  return (
    <Page>
      <div className="mx-auto flex max-w-md flex-col items-center gap-3 py-24 text-center">
        <ShieldCheck className="size-10 text-muted-foreground" />
        <h1 className="text-xl font-semibold">{t("common.noPermission")}</h1>
        <p className="text-sm text-muted-foreground">
          {t("common.noPermissionHint")}
        </p>
      </div>
    </Page>
  );
}

export function UsersPage({ context }: { context: AuthContext }) {
  const { t } = useTranslation();
  const query = useQuery({
    queryKey: ["system", "users"],
    queryFn: async () => {
      const list = await listUsers();
      return { list, total: list.length };
    },
  });
  const rolesQuery = useQuery({
    queryKey: ["system", "roles", "for-users"],
    queryFn: listRoles,
  });
  const [selected, setSelected] = useState<UserSummary | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [createRoleIds, setCreateRoleIds] = useState<string[]>([]);
  const [mode, setMode] = useState<
    "reset" | "disable" | "enable" | "delete" | null
  >(null);
  const [roleEditing, setRoleEditing] = useState<UserSummary | null>(null);
  const [selectedRoleIds, setSelectedRoleIds] = useState<string[]>([]);
  const [pending, setPending] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [temporaryPassword, setTemporaryPassword] = useState<string | null>(
    null,
  );
  const canReset = context.profile.permissions.includes(
    PERMISSIONS.SYSTEM_USER_RESET_PASSWORD,
  );
  const canCreate = context.profile.permissions.includes(
    PERMISSIONS.SYSTEM_USER_CREATE,
  );
  const canDisable = context.profile.permissions.includes(
    PERMISSIONS.SYSTEM_USER_DISABLE,
  );
  const canUpdate = context.profile.permissions.includes(
    PERMISSIONS.SYSTEM_USER_UPDATE,
  );
  const canDelete = context.profile.permissions.includes(
    PERMISSIONS.SYSTEM_USER_DELETE,
  );
  const canAssignRoles = context.profile.permissions.includes(
    PERMISSIONS.SYSTEM_USER_ASSIGN_ROLE,
  );

  const openAction = (
    user: UserSummary,
    nextMode: "reset" | "disable" | "enable" | "delete",
  ) => {
    setSelected(user);
    setMode(nextMode);
    setActionError(null);
    setTemporaryPassword(null);
  };
  const openRoles = (user: UserSummary) => {
    setRoleEditing(user);
    setSelectedRoleIds(
      (rolesQuery.data ?? [])
        .filter((role) => user.roles.includes(role.code))
        .map((role) => role.id),
    );
    setActionError(null);
  };

  const columns = useMemo<ColumnDef<UserSummary>[]>(
    () => [
      {
        accessorKey: "username",
        header: t("users.columnUser"),
        cell: ({ row }) => (
          <div className="flex items-center gap-3">
            <span className="grid size-9 place-items-center rounded-full bg-muted text-muted-foreground">
              <UserRound className="size-4" />
            </span>
            <div>
              <div className="font-medium">
                {row.original.nickname ?? row.original.username}
              </div>
              <div className="text-xs text-muted-foreground">
                {row.original.username} · {row.original.email}
              </div>
            </div>
          </div>
        ),
      },
      {
        accessorKey: "roles",
        filterFn: (row, id, values: string[]) =>
          !values?.length ||
          values.some((value) =>
            (row.getValue(id) as string[]).includes(value),
          ),
        header: t("common.roles"),
        cell: ({ row }) => (
          <div className="flex flex-wrap gap-1">
            {row.original.roles.length ? (
              row.original.roles.map((role) => (
                <Badge key={role} variant="secondary">
                  {role}
                </Badge>
              ))
            ) : (
              <span className="text-muted-foreground">
                {t("users.unassigned")}
              </span>
            )}
          </div>
        ),
      },
      {
        accessorKey: "status",
        filterFn: (row, id, values: string[]) =>
          !values?.length || values.includes(String(row.getValue(id))),
        header: t("common.status"),
        cell: ({ row }) => <StatusBadge status={row.original.status} />,
      },
      {
        accessorKey: "authzVersion",
        header: t("users.authzVersion"),
        cell: ({ row }) => (
          <span className="font-mono text-xs">
            v{row.original.authzVersion}
          </span>
        ),
      },
      {
        id: "actions",
        header: "",
        cell: ({ row }) => (
          <RowActions
            actions={[
              ...(canReset
                ? [
                    {
                      label: t("users.resetPassword"),
                      icon: <KeyRound className="size-4" />,
                      onClick: () => openAction(row.original, "reset"),
                    },
                  ]
                : []),
              ...(canAssignRoles && row.original.status !== "deleted"
                ? [
                    {
                      label: t("users.assignRoles"),
                      icon: <UserCog className="size-4" />,
                      onClick: () => openRoles(row.original),
                    },
                  ]
                : []),
              ...(canDisable &&
              row.original.status === "active" &&
              row.original.id !== context.profile.id
                ? [
                    {
                      label: t("users.disable"),
                      icon: <Power className="size-4" />,
                      destructive: true,
                      separatorBefore: canReset,
                      onClick: () => openAction(row.original, "disable"),
                    },
                  ]
                : []),
              ...(canUpdate &&
              (row.original.status === "disabled" ||
                row.original.status === "locked")
                ? [
                    {
                      label: t("users.enable"),
                      icon: <Power className="size-4" />,
                      onClick: () => openAction(row.original, "enable"),
                    },
                  ]
                : []),
              ...(canDelete &&
              row.original.status !== "deleted" &&
              row.original.id !== context.profile.id
                ? [
                    {
                      label: t("users.delete"),
                      icon: <Trash2 className="size-4" />,
                      destructive: true,
                      separatorBefore: true,
                      onClick: () => openAction(row.original, "delete"),
                    },
                  ]
                : []),
            ]}
          />
        ),
      },
    ],
    [
      canAssignRoles,
      canDelete,
      canDisable,
      canReset,
      canUpdate,
      context.profile.id,
      rolesQuery.data,
      t,
    ],
  );

  const table = useReactTable({
    data: query.data?.list ?? [],
    columns,
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    initialState: { pagination: { pageIndex: 0, pageSize: 10 } },
  });

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selected || !mode) return;
    const reason = String(
      new FormData(event.currentTarget).get("reason") ?? "",
    );
    setPending(true);
    setActionError(null);
    setTemporaryPassword(null);
    try {
      if (mode === "reset")
        setTemporaryPassword(
          await resetUserPassword(selected.id, reason, context.csrfToken),
        );
      else if (mode === "disable")
        await disableUser(selected.id, reason, context.csrfToken);
      else if (mode === "enable")
        await enableUser(selected.id, reason, context.csrfToken);
      else await deleteUser(selected.id, reason, context.csrfToken);
      await query.refetch();
      if (mode !== "reset") {
        setSelected(null);
        setMode(null);
      }
    } catch (cause) {
      setActionError(
        cause instanceof PlatformApiError
          ? cause.message
          : t("users.actionFailed"),
      );
    } finally {
      setPending(false);
    }
  };
  const saveRoles = async () => {
    if (!roleEditing) return;
    setPending(true);
    setActionError(null);
    try {
      await assignUserRoles(roleEditing.id, selectedRoleIds, context.csrfToken);
      await query.refetch();
      setRoleEditing(null);
    } catch (cause) {
      setActionError(
        cause instanceof PlatformApiError
          ? cause.message
          : t("users.assignFailed"),
      );
    } finally {
      setPending(false);
    }
  };
  const submitCreate = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setPending(true);
    setActionError(null);
    try {
      await createUser(
        {
          username: String(form.get("username") ?? ""),
          email: String(form.get("email") ?? ""),
          nickname: String(form.get("nickname") ?? "").trim() || null,
          password: String(form.get("password") ?? ""),
          roleIds: createRoleIds,
        },
        context.csrfToken,
      );
      await query.refetch();
      setCreateOpen(false);
      setCreateRoleIds([]);
    } catch (cause) {
      setActionError(
        cause instanceof PlatformApiError
          ? cause.message
          : t("users.createFailed"),
      );
    } finally {
      setPending(false);
    }
  };

  return (
    <Page>
      <PageHeader
        title={t("users.title")}
        description={t("users.description")}
        action={
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => void query.refetch()}
            >
              <RefreshCw />
              {t("common.refresh")}
            </Button>
            {canCreate ? (
              <Button size="sm" onClick={() => setCreateOpen(true)}>
                <Plus />
                {t("users.new")}
              </Button>
            ) : null}
          </div>
        }
      />
      {query.error ? (
        <ErrorPanel
          message={
            query.error instanceof PlatformApiError
              ? query.error.message
              : t("users.loadFailed")
          }
        />
      ) : null}
      <DataTable
        table={table}
        query={query}
        searchKey="username"
        searchPlaceholder={t("users.search")}
        emptyMessage={t("users.empty")}
        entityName={t("users.entity")}
        filters={[
          {
            columnId: "status",
            title: t("common.status"),
            options: ["active", "disabled", "locked", "deleted"].map(
              (status) => ({
                value: status,
                label: t(`common.${status}`),
              }),
            ),
          },
          {
            columnId: "roles",
            title: t("common.roles"),
            options: (rolesQuery.data ?? []).map((role) => ({
              value: role.code,
              label: role.name,
            })),
          },
        ]}
      />
      <Dialog
        open={createOpen}
        onOpenChange={(open) => {
          setCreateOpen(open);
          if (!open) {
            setCreateRoleIds([]);
            setActionError(null);
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("users.createTitle")}</DialogTitle>
            <DialogDescription>{t("users.createDesc")}</DialogDescription>
          </DialogHeader>
          <form onSubmit={submitCreate} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="create-username">{t("users.username")}</Label>
                <Input
                  id="create-username"
                  name="username"
                  minLength={3}
                  maxLength={64}
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="create-nickname">{t("users.nickname")}</Label>
                <Input id="create-nickname" name="nickname" maxLength={64} />
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="create-email">{t("users.email")}</Label>
              <Input
                id="create-email"
                name="email"
                type="email"
                maxLength={255}
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="create-password">
                {t("users.initialPassword")}
              </Label>
              <PasswordInput
                id="create-password"
                name="password"
                minLength={8}
                maxLength={256}
                autoComplete="new-password"
                required
              />
              <p className="text-xs text-muted-foreground">
                {t("users.passwordHint")}
              </p>
            </div>
            <div className="space-y-2">
              <Label>{t("common.roles")}</Label>
              <RoleChecklist
                roles={rolesQuery.data ?? []}
                value={createRoleIds}
                onChange={setCreateRoleIds}
              />
            </div>
            {actionError ? <ErrorPanel message={actionError} /> : null}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setCreateOpen(false)}
              >
                {t("common.cancel")}
              </Button>
              <Button type="submit" disabled={pending}>
                {pending ? t("common.creating") : t("users.createAction")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog
        open={Boolean(selected && mode)}
        onOpenChange={(open) => {
          if (!open) {
            setSelected(null);
            setMode(null);
            setTemporaryPassword(null);
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {
                {
                  reset: t("users.resetPassword"),
                  disable: t("users.disable"),
                  enable: t("users.enable"),
                  delete: t("users.delete"),
                }[mode ?? "disable"]
              }
            </DialogTitle>
            <DialogDescription>
              {t("users.targetUser", {
                name: selected?.nickname ?? selected?.username,
              })}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={submit} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="reason">{t("users.reason")}</Label>
              <Input
                id="reason"
                name="reason"
                minLength={3}
                maxLength={255}
                required
                placeholder={t("users.reasonPlaceholder")}
              />
            </div>
            {actionError ? <ErrorPanel message={actionError} /> : null}
            {temporaryPassword ? (
              <div className="rounded-md border bg-muted/40 p-3">
                <p className="text-sm font-medium">
                  {t("users.temporaryPassword")}
                </p>
                <code className="mt-2 block break-all text-sm">
                  {temporaryPassword}
                </code>
              </div>
            ) : null}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setSelected(null);
                  setMode(null);
                }}
              >
                {t("common.cancel")}
              </Button>
              <Button
                type="submit"
                variant={
                  mode === "disable" || mode === "delete"
                    ? "destructive"
                    : "default"
                }
                disabled={pending}
              >
                {pending
                  ? t("business.submitting")
                  : mode === "reset"
                    ? t("users.confirmReset")
                    : mode === "disable"
                      ? t("users.confirmDisable")
                      : mode === "enable"
                        ? t("users.confirmEnable")
                        : t("users.confirmDelete")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog
        open={Boolean(roleEditing)}
        onOpenChange={(open) => {
          if (!open) setRoleEditing(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("users.assignRoles")}</DialogTitle>
            <DialogDescription>
              {roleEditing?.nickname ?? roleEditing?.username} ·
              {t("users.assignRolesDesc")}
            </DialogDescription>
          </DialogHeader>
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto">
            <RoleChecklist
              roles={rolesQuery.data ?? []}
              value={selectedRoleIds}
              onChange={setSelectedRoleIds}
            />
            {actionError ? <ErrorPanel message={actionError} /> : null}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRoleEditing(null)}>
              {t("common.cancel")}
            </Button>
            <Button onClick={() => void saveRoles()} disabled={pending}>
              {pending ? t("common.saving") : t("users.saveRoles")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Page>
  );
}

export function RolesPage({ context }: { context: AuthContext }) {
  const { t } = useTranslation();
  const query = useQuery({
    queryKey: ["system", "roles"],
    queryFn: async () => {
      const list = await listRoles();
      return { list, total: list.length };
    },
  });
  const permissionsQuery = useQuery({
    queryKey: ["system", "permissions"],
    queryFn: listPermissions,
  });
  const [actionError, setActionError] = useState<string | null>(null);
  const [editing, setEditing] = useState<RoleSummary | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [createPermissions, setCreatePermissions] = useState<PermissionCode[]>(
    [],
  );
  const [editName, setEditName] = useState("");
  const [editDescription, setEditDescription] = useState("");
  const [editStatus, setEditStatus] = useState<"active" | "disabled">("active");
  const [selectedPermissions, setSelectedPermissions] = useState<
    PermissionCode[]
  >([]);
  const [saving, setSaving] = useState(false);
  const canUpdate = context.profile.permissions.includes(
    PERMISSIONS.SYSTEM_ROLE_UPDATE,
  );
  const canCreate = context.profile.permissions.includes(
    PERMISSIONS.SYSTEM_ROLE_CREATE,
  );
  const canAssign = context.profile.permissions.includes(
    PERMISSIONS.SYSTEM_ROLE_ASSIGN_PERMISSION,
  );
  const toggle = async (role: RoleSummary) => {
    setActionError(null);
    try {
      await updateRole(
        role.id,
        { status: role.status === "active" ? "disabled" : "active" },
        context.csrfToken,
      );
      await query.refetch();
    } catch (cause) {
      setActionError(
        cause instanceof PlatformApiError
          ? cause.message
          : t("roles.updateFailed"),
      );
    }
  };
  const openEditor = (role: RoleSummary) => {
    setEditing(role);
    setEditName(role.name);
    setEditDescription(role.description ?? "");
    setEditStatus(role.status);
    setSelectedPermissions([...role.permissionCodes]);
    setActionError(null);
  };
  const saveRole = async () => {
    if (!editing) return;
    setSaving(true);
    setActionError(null);
    try {
      await updateRole(
        editing.id,
        {
          name: editName,
          description: editDescription.trim() || null,
          ...(editing.protected
            ? {}
            : { status: editStatus, permissionCodes: selectedPermissions }),
        },
        context.csrfToken,
      );
      await query.refetch();
      setEditing(null);
    } catch (cause) {
      setActionError(
        cause instanceof PlatformApiError
          ? cause.message
          : t("roles.permissionUpdateFailed"),
      );
    } finally {
      setSaving(false);
    }
  };
  const submitCreate = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setSaving(true);
    setActionError(null);
    try {
      await createRole(
        {
          code: String(form.get("code") ?? ""),
          name: String(form.get("name") ?? ""),
          description: String(form.get("description") ?? "").trim() || null,
          permissionCodes: createPermissions,
        },
        context.csrfToken,
      );
      await query.refetch();
      setCreateOpen(false);
      setCreatePermissions([]);
    } catch (cause) {
      setActionError(
        cause instanceof PlatformApiError
          ? cause.message
          : t("roles.createFailed"),
      );
    } finally {
      setSaving(false);
    }
  };
  const columns = useMemo<ColumnDef<RoleSummary>[]>(
    () => [
      {
        accessorKey: "name",
        header: t("common.roles"),
        cell: ({ row }) => (
          <div>
            <div className="font-medium">{row.original.name}</div>
            <code className="text-xs text-muted-foreground">
              {row.original.code}
            </code>
          </div>
        ),
      },
      {
        accessorKey: "description",
        header: t("common.description"),
        cell: ({ row }) => (
          <span className="text-sm text-muted-foreground">
            {row.original.description || "—"}
          </span>
        ),
      },
      {
        accessorKey: "status",
        filterFn: (row, id, values: string[]) =>
          !values?.length || values.includes(String(row.getValue(id))),
        header: t("common.status"),
        cell: ({ row }) => <StatusBadge status={row.original.status} />,
      },
      {
        id: "permissions",
        header: t("common.permissions"),
        cell: ({ row }) => (
          <Badge variant="secondary">
            {t("roles.permissionCount", {
              count: row.original.permissionCodes.length,
            })}
          </Badge>
        ),
      },
      {
        accessorKey: "protected",
        filterFn: (row, id, values: string[]) =>
          !values?.length || values.includes(String(row.getValue(id))),
        header: t("common.type"),
        cell: ({ row }) =>
          row.original.protected ? (
            <Badge variant="outline">{t("roles.builtIn")}</Badge>
          ) : (
            <span className="text-sm">{t("roles.custom")}</span>
          ),
      },
      {
        id: "actions",
        header: "",
        cell: ({ row }) =>
          canUpdate ? (
            <RowActions
              actions={[
                {
                  label: t("roles.editAction"),
                  icon: <ShieldCheck className="size-4" />,
                  onClick: () => openEditor(row.original),
                },
                ...(!row.original.protected
                  ? [
                      {
                        label:
                          row.original.status === "active"
                            ? t("roles.disableAction")
                            : t("roles.enableAction"),
                        icon: <Power className="size-4" />,
                        destructive: row.original.status === "active",
                        separatorBefore: true,
                        onClick: () => void toggle(row.original),
                      },
                    ]
                  : []),
              ]}
            />
          ) : null,
      },
    ],
    [canUpdate, permissionsQuery.data, t],
  );
  const table = useReactTable({
    data: query.data?.list ?? [],
    columns,
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
  });
  return (
    <Page>
      <PageHeader
        title={t("roles.title")}
        description={t("roles.description")}
        action={
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => void query.refetch()}
            >
              <RefreshCw />
              {t("common.refresh")}
            </Button>
            {canCreate ? (
              <Button size="sm" onClick={() => setCreateOpen(true)}>
                <Plus />
                {t("roles.new")}
              </Button>
            ) : null}
          </div>
        }
      />
      {actionError ? <ErrorPanel message={actionError} /> : null}
      <DataTable
        table={table}
        query={query}
        searchKey="name"
        searchPlaceholder={t("roles.search")}
        emptyMessage={t("roles.empty")}
        entityName={t("roles.entity")}
        filters={[
          {
            columnId: "status",
            title: t("common.status"),
            options: [
              { value: "active", label: t("common.active") },
              { value: "disabled", label: t("common.disabled") },
            ],
          },
          {
            columnId: "protected",
            title: t("common.type"),
            options: [
              { value: "true", label: t("roles.builtIn") },
              { value: "false", label: t("roles.custom") },
            ],
          },
        ]}
      />
      <Dialog
        open={createOpen}
        onOpenChange={(open) => {
          setCreateOpen(open);
          if (!open) {
            setCreatePermissions([]);
            setActionError(null);
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("roles.createTitle")}</DialogTitle>
            <DialogDescription>{t("roles.createDesc")}</DialogDescription>
          </DialogHeader>
          <form onSubmit={submitCreate} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="create-role-code">{t("common.code")}</Label>
                <Input
                  id="create-role-code"
                  name="code"
                  placeholder={t("roles.codePlaceholder")}
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="create-role-name">{t("common.name")}</Label>
                <Input id="create-role-name" name="name" required />
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="create-role-description">
                {t("common.description")}
              </Label>
              <Textarea
                id="create-role-description"
                name="description"
                rows={3}
              />
            </div>
            <div className="space-y-2">
              <Label>{t("common.permissions")}</Label>
              <PermissionTreePicker
                permissions={permissionsQuery.data ?? []}
                value={createPermissions}
                onChange={setCreatePermissions}
                disabled={!canAssign}
              />
            </div>
            {actionError ? <ErrorPanel message={actionError} /> : null}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setCreateOpen(false)}
              >
                {t("common.cancel")}
              </Button>
              <Button type="submit" disabled={saving}>
                {saving ? t("common.creating") : t("roles.createAction")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <Sheet
        open={Boolean(editing)}
        onOpenChange={(open) => {
          if (!open) setEditing(null);
        }}
      >
        <SheetContent className="w-full sm:max-w-md">
          <SheetHeader>
            <SheetTitle>{t("roles.editTitle")}</SheetTitle>
            <SheetDescription>
              {t("roles.editDesc", {
                name: editing?.name ?? t("roles.entity"),
              })}
            </SheetDescription>
          </SheetHeader>
          <div className="flex-1 space-y-5 overflow-y-auto px-4">
            <div className="space-y-2">
              <Label htmlFor="edit-role-name">{t("common.name")}</Label>
              <Input
                id="edit-role-name"
                value={editName}
                onChange={(event) => setEditName(event.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="edit-role-description">
                {t("common.description")}
              </Label>
              <Textarea
                id="edit-role-description"
                rows={3}
                value={editDescription}
                onChange={(event) => setEditDescription(event.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label>{t("common.status")}</Label>
              <Select
                value={editStatus}
                onValueChange={(value) =>
                  setEditStatus(value as "active" | "disabled")
                }
                disabled={editing?.protected}
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="active">{t("common.active")}</SelectItem>
                  <SelectItem value="disabled">
                    {t("common.disabled")}
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>{t("common.permissions")}</Label>
              <PermissionTreePicker
                permissions={permissionsQuery.data ?? []}
                value={selectedPermissions}
                onChange={setSelectedPermissions}
                disabled={!canAssign || editing?.protected}
              />
              {editing?.protected ? (
                <p className="text-xs text-muted-foreground">
                  {t("roles.protectedHint")}
                </p>
              ) : null}
            </div>
            {actionError ? <ErrorPanel message={actionError} /> : null}
          </div>
          <SheetFooter>
            <Button variant="outline" onClick={() => setEditing(null)}>
              {t("common.cancel")}
            </Button>
            <Button
              onClick={() => void saveRole()}
              disabled={saving || !editName.trim()}
            >
              {saving ? t("common.saving") : t("common.save")}
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>
    </Page>
  );
}

type MenuTableRow = MenuSummary & { depth: number };

function flattenMenuRows(menus: MenuSummary[]): MenuTableRow[] {
  const byParent = new Map<string | null, MenuSummary[]>();
  for (const menu of menus) {
    const siblings = byParent.get(menu.parentId) ?? [];
    siblings.push(menu);
    byParent.set(menu.parentId, siblings);
  }
  for (const siblings of byParent.values())
    siblings.sort((left, right) => left.sort - right.sort);
  const rows: MenuTableRow[] = [];
  const visited = new Set<string>();
  const append = (parentId: string | null, depth: number) => {
    for (const menu of byParent.get(parentId) ?? []) {
      if (visited.has(menu.id)) continue;
      visited.add(menu.id);
      rows.push({ ...menu, depth });
      append(menu.id, depth + 1);
    }
  };
  append(null, 0);
  for (const menu of menus) {
    if (!visited.has(menu.id)) rows.push({ ...menu, depth: 0 });
  }
  return rows;
}

export function MenusPage({ context }: { context: AuthContext }) {
  const { t } = useTranslation();
  const query = useQuery({
    queryKey: ["system", "menus"],
    queryFn: async () => {
      const list = flattenMenuRows(await listMenus());
      return { list, total: list.length };
    },
  });
  const permissionsQuery = useQuery({
    queryKey: ["system", "permissions", "for-menus"],
    queryFn: listPermissions,
  });
  const [actionError, setActionError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [createType, setCreateType] = useState<"group" | "page" | "external">(
    "page",
  );
  const [createParentId, setCreateParentId] = useState("root");
  const [createPermissionCode, setCreatePermissionCode] = useState("none");
  const [permissionCreateOpen, setPermissionCreateOpen] = useState(false);
  const [editingMenu, setEditingMenu] = useState<MenuSummary | null>(null);
  const [editType, setEditType] = useState<"group" | "page" | "external">(
    "page",
  );
  const [editParentId, setEditParentId] = useState("root");
  const [editNameKey, setEditNameKey] = useState("");
  const [editPath, setEditPath] = useState("");
  const [editPermission, setEditPermission] = useState("none");
  const [editSort, setEditSort] = useState(0);
  const [editVisible, setEditVisible] = useState(true);
  const [saving, setSaving] = useState(false);
  const canUpdate = context.profile.permissions.includes(
    PERMISSIONS.SYSTEM_MENU_UPDATE,
  );
  const canCreate = context.profile.permissions.includes(
    PERMISSIONS.SYSTEM_MENU_CREATE,
  );
  const permissionLabel = (permission: PermissionSummary) =>
    permission.name !== permission.code
      ? permission.name
      : translatePermissionName(permission.code, t);
  const permissionLabelForCode = (code: PermissionCode) => {
    const permission = permissionsQuery.data?.find(
      (candidate) => candidate.code === code,
    );
    return permission
      ? permissionLabel(permission)
      : translatePermissionName(code, t);
  };
  const toggle = async (menu: MenuSummary) => {
    setActionError(null);
    try {
      await updateMenu(menu.id, { visible: !menu.visible }, context.csrfToken);
      await query.refetch();
    } catch (cause) {
      setActionError(
        cause instanceof PlatformApiError
          ? cause.message
          : t("menus.updateFailed"),
      );
    }
  };
  const openMenuEditor = (menu: MenuSummary) => {
    setEditingMenu(menu);
    setEditType(menu.type);
    setEditParentId(menu.parentId ?? "root");
    setEditNameKey(menu.nameKey);
    setEditPath(menu.path ?? "");
    setEditPermission(menu.permissionCode ?? "none");
    setEditSort(menu.sort);
    setEditVisible(menu.visible);
    setActionError(null);
  };
  const saveMenu = async () => {
    if (!editingMenu) return;
    setSaving(true);
    setActionError(null);
    try {
      await updateMenu(
        editingMenu.id,
        {
          parentId: editParentId === "root" ? null : editParentId,
          type: editType,
          nameKey: editNameKey,
          path: editType === "group" ? null : editPath,
          permissionCode:
            editPermission === "none"
              ? null
              : (editPermission as PermissionCode),
          sort: editSort,
          visible: editVisible,
        },
        context.csrfToken,
      );
      await query.refetch();
      setEditingMenu(null);
    } catch (cause) {
      setActionError(
        cause instanceof PlatformApiError
          ? cause.message
          : t("menus.updateFailed"),
      );
    } finally {
      setSaving(false);
    }
  };
  const submitCreate = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setActionError(null);
    try {
      const common = {
        parentId: createParentId === "root" ? null : createParentId,
        nameKey: String(form.get("nameKey") ?? ""),
        permissionCode:
          createPermissionCode === "none"
            ? null
            : (createPermissionCode as PermissionCode),
        sort: Number(form.get("sort") ?? 0),
        visible: true,
      };
      const input =
        createType === "group"
          ? ({ ...common, type: "group", path: null } as const)
          : ({
              ...common,
              type: createType,
              path: String(form.get("path") ?? "").trim(),
            } as const);
      await createMenu(input, context.csrfToken);
      await query.refetch();
      setCreateOpen(false);
      setCreateType("page");
      setCreateParentId("root");
      setCreatePermissionCode("none");
    } catch (cause) {
      setActionError(
        cause instanceof PlatformApiError
          ? cause.message
          : t("menus.createFailed"),
      );
    }
  };
  const submitPermissionCreate = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setSaving(true);
    setActionError(null);
    try {
      await createPlatformPermission(
        {
          code: String(form.get("code") ?? ""),
          name: String(form.get("name") ?? ""),
          description: String(form.get("description") ?? "").trim() || null,
        },
        context.csrfToken,
      );
      await permissionsQuery.refetch();
      setPermissionCreateOpen(false);
    } catch (cause) {
      setActionError(
        cause instanceof PlatformApiError
          ? cause.message
          : t("permissions.createFailed"),
      );
    } finally {
      setSaving(false);
    }
  };
  const columns = useMemo<ColumnDef<MenuTableRow>[]>(
    () => [
      {
        accessorKey: "nameKey",
        header: t("menus.menuColumn"),
        cell: ({ row }) => (
          <div style={{ paddingInlineStart: row.original.depth * 16 }}>
            <div className="font-medium">
              {t(row.original.nameKey, { defaultValue: row.original.nameKey })}
            </div>
            <code className="text-xs text-muted-foreground">
              {row.original.nameKey}
            </code>
          </div>
        ),
      },
      {
        accessorKey: "type",
        filterFn: (row, id, values: string[]) =>
          !values?.length || values.includes(String(row.getValue(id))),
        header: t("common.type"),
        cell: ({ row }) => (
          <Badge variant="outline">
            {
              {
                group: t("menus.group"),
                page: t("menus.page"),
                external: t("menus.external"),
              }[row.original.type]
            }
          </Badge>
        ),
      },
      {
        accessorKey: "path",
        header: t("common.path"),
        cell: ({ row }) => (
          <code className="text-xs">{row.original.path ?? "—"}</code>
        ),
      },
      {
        accessorKey: "permissionCode",
        header: t("menus.requiredPermission"),
        cell: ({ row }) =>
          row.original.permissionCode ? (
            <div>
              <div className="text-sm">
                {permissionLabelForCode(row.original.permissionCode)}
              </div>
              <code className="text-xs text-muted-foreground">
                {row.original.permissionCode}
              </code>
            </div>
          ) : (
            <span className="text-muted-foreground">—</span>
          ),
      },
      { accessorKey: "sort", header: t("common.sort") },
      {
        accessorKey: "visible",
        filterFn: (row, id, values: string[]) =>
          !values?.length || values.includes(String(row.getValue(id))),
        header: t("menus.visibility"),
        cell: ({ row }) => (
          <Badge variant={row.original.visible ? "default" : "secondary"}>
            {row.original.visible ? t("common.visible") : t("common.hidden")}
          </Badge>
        ),
      },
      {
        id: "actions",
        header: "",
        cell: ({ row }) =>
          canUpdate ? (
            <RowActions
              actions={[
                {
                  label: t("menus.editAction"),
                  icon: <ShieldCheck className="size-4" />,
                  onClick: () => openMenuEditor(row.original),
                },
                {
                  label: row.original.visible
                    ? t("menus.hideAction")
                    : t("menus.showAction"),
                  icon: row.original.visible ? (
                    <EyeOff className="size-4" />
                  ) : (
                    <Eye className="size-4" />
                  ),
                  separatorBefore: true,
                  onClick: () => void toggle(row.original),
                },
              ]}
            />
          ) : null,
      },
    ],
    [canUpdate, permissionsQuery.data, t],
  );
  const table = useReactTable({
    data: query.data?.list ?? [],
    columns,
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
  });
  return (
    <Page>
      <PageHeader
        title={t("menus.title")}
        description={t("menus.description")}
        action={
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => void query.refetch()}
            >
              <RefreshCw />
              {t("common.refresh")}
            </Button>
            {canCreate ? (
              <Button size="sm" onClick={() => setCreateOpen(true)}>
                <Plus />
                {t("menus.new")}
              </Button>
            ) : null}
          </div>
        }
      />
      {actionError ? <ErrorPanel message={actionError} /> : null}
      <Tabs defaultValue="menus" className="space-y-4">
        <TabsList>
          <TabsTrigger value="menus">{t("menus.tabMenus")}</TabsTrigger>
          <TabsTrigger value="permissions">
            {t("menus.tabPermissions")}
          </TabsTrigger>
        </TabsList>
        <TabsContent value="menus">
          <DataTable
            table={table}
            query={query}
            searchKey="nameKey"
            searchPlaceholder={t("menus.search")}
            emptyMessage={t("menus.empty")}
            entityName={t("menus.entity")}
            filters={[
              {
                columnId: "type",
                title: t("common.type"),
                options: [
                  { label: t("menus.group"), value: "group" },
                  { label: t("menus.page"), value: "page" },
                  { label: t("menus.external"), value: "external" },
                ],
              },
              {
                columnId: "visible",
                title: t("menus.visibility"),
                options: [
                  { label: t("common.visible"), value: "true" },
                  { label: t("common.hidden"), value: "false" },
                ],
              },
            ]}
          />
        </TabsContent>
        <TabsContent value="permissions" className="space-y-3">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm text-muted-foreground">
              {t("permissions.description")}
            </p>
            {canCreate ? (
              <Button size="sm" onClick={() => setPermissionCreateOpen(true)}>
                <Plus />
                {t("permissions.new")}
              </Button>
            ) : null}
          </div>
          <PermissionCatalogTable permissions={permissionsQuery.data ?? []} />
        </TabsContent>
      </Tabs>
      <Dialog
        open={permissionCreateOpen}
        onOpenChange={(open) => {
          setPermissionCreateOpen(open);
          if (!open) setActionError(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("permissions.createTitle")}</DialogTitle>
            <DialogDescription>{t("permissions.createDesc")}</DialogDescription>
          </DialogHeader>
          <form onSubmit={submitPermissionCreate} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="create-permission-code">
                {t("permissions.codeLabel")}
              </Label>
              <Input
                id="create-permission-code"
                name="code"
                placeholder="system:report:export"
                required
              />
              <p className="text-xs text-muted-foreground">
                {t("permissions.codeHint")}
              </p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="create-permission-name">{t("common.name")}</Label>
              <Input id="create-permission-name" name="name" required />
            </div>
            <div className="space-y-2">
              <Label htmlFor="create-permission-description">
                {t("common.description")}
              </Label>
              <Textarea
                id="create-permission-description"
                name="description"
                rows={3}
              />
            </div>
            {actionError ? <ErrorPanel message={actionError} /> : null}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setPermissionCreateOpen(false)}
              >
                {t("common.cancel")}
              </Button>
              <Button type="submit" disabled={saving}>
                {saving ? t("common.creating") : t("permissions.createAction")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog
        open={createOpen}
        onOpenChange={(open) => {
          setCreateOpen(open);
          if (!open) setActionError(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("menus.createTitle")}</DialogTitle>
            <DialogDescription>{t("menus.createDesc")}</DialogDescription>
          </DialogHeader>
          <form onSubmit={submitCreate} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label>{t("common.type")}</Label>
                <Select
                  value={createType}
                  onValueChange={(value) =>
                    setCreateType(value as typeof createType)
                  }
                >
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="group">{t("menus.group")}</SelectItem>
                    <SelectItem value="page">{t("menus.page")}</SelectItem>
                    <SelectItem value="external">
                      {t("menus.external")}
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>{t("menus.parent")}</Label>
                <Select
                  value={createParentId}
                  onValueChange={setCreateParentId}
                >
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="root">{t("menus.root")}</SelectItem>
                    {(query.data?.list ?? [])
                      .filter((menu) => menu.type === "group")
                      .map((menu) => (
                        <SelectItem key={menu.id} value={menu.id}>
                          {t(menu.nameKey, { defaultValue: menu.nameKey })}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="create-menu-name">{t("menus.nameKey")}</Label>
              <Input
                id="create-menu-name"
                name="nameKey"
                placeholder="nav.example"
                required
              />
            </div>
            {createType !== "group" ? (
              <div className="space-y-2">
                <Label htmlFor="create-menu-path">{t("common.path")}</Label>
                <Input
                  id="create-menu-path"
                  name="path"
                  placeholder="/example"
                  required
                />
              </div>
            ) : null}
            <div className="space-y-2">
              <Label>{t("menus.requiredPermission")}</Label>
              <Select
                value={createPermissionCode}
                onValueChange={setCreatePermissionCode}
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">{t("menus.none")}</SelectItem>
                  {(permissionsQuery.data ?? []).map((permission) => (
                    <SelectItem key={permission.code} value={permission.code}>
                      <span>{permissionLabel(permission)}</span>
                      <code className="ms-2 text-xs text-muted-foreground">
                        {permission.code}
                      </code>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="create-menu-sort">{t("common.sort")}</Label>
              <Input
                id="create-menu-sort"
                name="sort"
                type="number"
                defaultValue="0"
                min={-10000}
                max={10000}
              />
            </div>
            {actionError ? <ErrorPanel message={actionError} /> : null}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setCreateOpen(false)}
              >
                {t("common.cancel")}
              </Button>
              <Button type="submit">{t("menus.createAction")}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <Sheet
        open={Boolean(editingMenu)}
        onOpenChange={(open) => {
          if (!open) {
            setEditingMenu(null);
            setActionError(null);
          }
        }}
      >
        <SheetContent className="w-full sm:max-w-md">
          <SheetHeader>
            <SheetTitle>{t("menus.editTitle")}</SheetTitle>
            <SheetDescription>
              {t("menus.editDesc", {
                name: editingMenu
                  ? t(editingMenu.nameKey, {
                      defaultValue: editingMenu.nameKey,
                    })
                  : t("menus.entity"),
              })}
            </SheetDescription>
          </SheetHeader>
          <div className="flex-1 space-y-5 overflow-y-auto px-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label>{t("common.type")}</Label>
                <Select
                  value={editType}
                  onValueChange={(value) =>
                    setEditType(value as typeof editType)
                  }
                >
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="group">{t("menus.group")}</SelectItem>
                    <SelectItem value="page">{t("menus.page")}</SelectItem>
                    <SelectItem value="external">
                      {t("menus.external")}
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>{t("menus.parent")}</Label>
                <Select value={editParentId} onValueChange={setEditParentId}>
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="root">{t("menus.root")}</SelectItem>
                    {(query.data?.list ?? [])
                      .filter(
                        (menu) =>
                          menu.type === "group" && menu.id !== editingMenu?.id,
                      )
                      .map((menu) => (
                        <SelectItem key={menu.id} value={menu.id}>
                          {t(menu.nameKey, { defaultValue: menu.nameKey })}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="edit-menu-name">{t("menus.nameKey")}</Label>
              <Input
                id="edit-menu-name"
                value={editNameKey}
                onChange={(event) => setEditNameKey(event.target.value)}
              />
            </div>
            {editType !== "group" ? (
              <div className="space-y-2">
                <Label htmlFor="edit-menu-path">{t("common.path")}</Label>
                <Input
                  id="edit-menu-path"
                  value={editPath}
                  onChange={(event) => setEditPath(event.target.value)}
                />
              </div>
            ) : null}
            <div className="space-y-2">
              <Label>{t("menus.requiredPermission")}</Label>
              <Select value={editPermission} onValueChange={setEditPermission}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">{t("menus.none")}</SelectItem>
                  {(permissionsQuery.data ?? []).map((permission) => (
                    <SelectItem key={permission.code} value={permission.code}>
                      <span>{permissionLabel(permission)}</span>
                      <code className="ms-2 text-xs text-muted-foreground">
                        {permission.code}
                      </code>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="edit-menu-sort">{t("common.sort")}</Label>
              <Input
                id="edit-menu-sort"
                type="number"
                min={-10000}
                max={10000}
                value={editSort}
                onChange={(event) => setEditSort(Number(event.target.value))}
              />
            </div>
            <div className="flex items-center justify-between rounded-md border px-3 py-2">
              <Label htmlFor="edit-menu-visible">{t("common.visible")}</Label>
              <Switch
                id="edit-menu-visible"
                checked={editVisible}
                onCheckedChange={setEditVisible}
              />
            </div>
            {actionError ? <ErrorPanel message={actionError} /> : null}
          </div>
          <SheetFooter>
            <Button variant="outline" onClick={() => setEditingMenu(null)}>
              {t("common.cancel")}
            </Button>
            <Button
              onClick={() => void saveMenu()}
              disabled={
                saving ||
                !editNameKey.trim() ||
                (editType !== "group" && !editPath.trim())
              }
            >
              {saving ? t("common.saving") : t("common.save")}
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>
    </Page>
  );
}

export const permissionForPath = (path: string): PermissionCode | null => {
  if (path === "/") return PERMISSIONS.DASHBOARD_VIEW;
  if (path === "/cloud/instances/new") return PERMISSIONS.CLOUD_INSTANCE_CREATE;
  if (path === "/cloud/instances") return PERMISSIONS.CLOUD_INSTANCE_LIST;
  if (path.startsWith("/cloud/instances/"))
    return PERMISSIONS.CLOUD_INSTANCE_VIEW;
  if (path === "/cloud/pool") return PERMISSIONS.CLOUD_INSTANCE_LIST;
  if (path === "/cloud/groups") return PERMISSIONS.CLOUD_GROUP_LIST;
  if (path.startsWith("/cloud/groups/")) return PERMISSIONS.CLOUD_GROUP_VIEW;
  if (path === "/cloud/bookings") return PERMISSIONS.CLOUD_BOOKING_LIST;
  if (path === "/control/sessions") return PERMISSIONS.CONTROL_SESSION_LIST;
  if (path.startsWith("/workspace/")) return PERMISSIONS.CONTROL_SESSION_OPEN;
  if (path === "/cloud/adb") return PERMISSIONS.CONTROL_REMOTE_ADB_CREATE;
  if (path === "/account/api-tokens") return PERMISSIONS.SYSTEM_API_TOKEN_LIST;
  if (path === "/automation/jobs" || path.startsWith("/automation/jobs/"))
    return PERMISSIONS.AUTOMATION_JOB_VIEW;
  if (path === "/automation/scripts") return PERMISSIONS.AUTOMATION_SCRIPT_LIST;
  if (path.startsWith("/automation/scripts/"))
    return PERMISSIONS.AUTOMATION_SCRIPT_VIEW;
  if (path === "/automation/schedules")
    return PERMISSIONS.AUTOMATION_SCHEDULE_MANAGE;
  if (path === "/automation/agent-models")
    return PERMISSIONS.AGENT_MODEL_MANAGE;
  if (
    path === "/automation/agent-runs" ||
    path.startsWith("/automation/agent-runs/")
  )
    return PERMISSIONS.AGENT_RUN_VIEW;
  if (path === "/resources/versions") return PERMISSIONS.CATALOG_IMAGE_LIST;
  if (path === "/resources/images") return PERMISSIONS.CATALOG_IMAGE_LIST;
  if (path === "/resources/specs") return PERMISSIONS.CATALOG_SPEC_LIST;
  if (path === "/resources/networks") return PERMISSIONS.CATALOG_NETWORK_LIST;
  if (path === "/resources/devices") return PERMISSIONS.CATALOG_DEVICE_LIST;
  if (path === "/ops/tasks") return PERMISSIONS.OPS_OPERATION_LIST;
  if (path.startsWith("/ops/tasks/")) return PERMISSIONS.OPS_OPERATION_VIEW;
  if (path === "/ops/cleanup") return PERMISSIONS.OPS_CLEANUP_LIST;
  if (path === "/ops/controller-audit") return PERMISSIONS.SYSTEM_AUDIT_LIST;
  if (path === "/system/users") return PERMISSIONS.SYSTEM_USER_LIST;
  if (path === "/system/roles") return PERMISSIONS.SYSTEM_ROLE_LIST;
  if (path === "/system/menus") return PERMISSIONS.SYSTEM_MENU_LIST;
  if (path === "/system/audit") return PERMISSIONS.SYSTEM_AUDIT_LIST;
  if (path === "/system/login-events") return PERMISSIONS.SYSTEM_LOGIN_LOG_LIST;
  if (path === "/system/license") return PERMISSIONS.SYSTEM_LICENSE_VIEW;
  if (path === "/system/mobile") return PERMISSIONS.SYSTEM_MOBILE_MANAGE;
  return null;
};
