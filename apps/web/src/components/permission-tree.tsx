import { useMemo, useState } from "react";
import {
  PERMISSION_CATALOG,
  type PermissionCode,
  type PermissionSummary,
} from "@redroid/shared";
import { ChevronDown, ChevronRight, ShieldCheck } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  permissionParts,
  translatePermissionDomain,
  translatePermissionName,
  translatePermissionResource,
} from "@/lib/permission-i18n";

type PermissionResourceNode = {
  key: string;
  label: string;
  path: string | null;
  permissions: PermissionSummary[];
};

type PermissionDomainNode = {
  key: string;
  label: string;
  permissions: PermissionSummary[];
  resources: PermissionResourceNode[];
};

type Translate = ReturnType<typeof useTranslation>["t"];

/**
 * Groups permissions the way the console is laid out: navigation section,
 * then page. Codes the catalog does not know - permissions an administrator
 * created by hand - collect in a trailing section by their resource, so they
 * stay assignable without pretending to belong to a page.
 */
function buildTree(
  permissions: PermissionSummary[],
  t: Translate,
): PermissionDomainNode[] {
  const byCode = new Map(
    permissions.map((permission) => [permission.code, permission]),
  );
  const placed = new Set<string>();
  const tree: PermissionDomainNode[] = [];
  for (const section of PERMISSION_CATALOG) {
    const resources = section.pages.flatMap((page) => {
      const pagePermissions = page.codes.flatMap((code) => {
        const permission = byCode.get(code);
        if (!permission) return [];
        placed.add(code);
        return [permission];
      });
      if (!pagePermissions.length) return [];
      return [
        {
          key: `${section.key}:${page.key}`,
          label: t(page.nameKey, { defaultValue: page.key }),
          path: page.path,
          permissions: pagePermissions,
        },
      ];
    });
    if (!resources.length) continue;
    tree.push({
      key: section.key,
      label: t(section.nameKey, { defaultValue: section.key }),
      permissions: resources.flatMap((resource) => resource.permissions),
      resources,
    });
  }
  const custom = new Map<string, PermissionSummary[]>();
  for (const permission of permissions) {
    if (placed.has(permission.code)) continue;
    const { domain, resource } = permissionParts(permission.code);
    const key = `${domain}:${resource}`;
    custom.set(key, [...(custom.get(key) ?? []), permission]);
  }
  if (custom.size) {
    const resources = [...custom].map(([key, resourcePermissions]) => {
      const { domain, resource } = permissionParts(
        resourcePermissions[0]!.code,
      );
      return {
        key: `custom:${key}`,
        label: `${translatePermissionDomain(domain, t)} · ${translatePermissionResource(resource, t)}`,
        path: null,
        permissions: resourcePermissions,
      };
    });
    tree.push({
      key: "custom",
      label: t("permissions.customSection"),
      permissions: resources.flatMap((resource) => resource.permissions),
      resources,
    });
  }
  return tree;
}

const displayName = (permission: PermissionSummary, t: Translate) =>
  permission.name !== permission.code
    ? permission.name
    : translatePermissionName(permission.code, t);

const selectionState = (codes: PermissionCode[], selected: Set<string>) => {
  const count = codes.filter((code) => selected.has(code)).length;
  return count === 0 ? false : count === codes.length ? true : "indeterminate";
};

export function PermissionTreePicker({
  permissions,
  value,
  onChange,
  disabled = false,
}: {
  permissions: PermissionSummary[];
  value: PermissionCode[];
  onChange: (value: PermissionCode[]) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const tree = useMemo(() => buildTree(permissions, t), [permissions, t]);
  const allCodes = useMemo(
    () => permissions.map(({ code }) => code),
    [permissions],
  );
  const selected = useMemo(() => new Set(value), [value]);

  const toggleCodes = (codes: PermissionCode[], checked: boolean) => {
    const next = new Set(value);
    for (const code of codes) {
      if (checked) next.add(code);
      else next.delete(code);
    }
    onChange(allCodes.filter((code) => next.has(code)));
  };

  return (
    <Popover modal>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          className="w-full justify-between font-normal"
          disabled={disabled}
        >
          <span className="truncate">
            {value.length
              ? t("roles.selectedPermissions", { count: value.length })
              : t("roles.selectPermissions")}
          </span>
          <ShieldCheck className="text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-[min(34rem,calc(100vw-2rem))] p-0"
      >
        <div className="flex items-center justify-between border-b px-3 py-2">
          <span className="text-sm font-medium">{t("common.permissions")}</span>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() =>
              onChange(value.length === allCodes.length ? [] : allCodes)
            }
          >
            {value.length === allCodes.length
              ? t("roles.clearAll")
              : t("roles.selectAll")}
          </Button>
        </div>
        <ScrollArea className="h-96">
          <div className="space-y-4 p-3">
            {tree.map((domain) => (
              <section key={domain.key} className="space-y-2">
                <label className="flex items-center gap-2 rounded-md bg-muted/60 px-2 py-2">
                  <Checkbox
                    checked={selectionState(
                      domain.permissions.map(({ code }) => code),
                      selected,
                    )}
                    onCheckedChange={(checked) =>
                      toggleCodes(
                        domain.permissions.map(({ code }) => code),
                        checked === true,
                      )
                    }
                  />
                  <span className="text-sm font-semibold">{domain.label}</span>
                  <Badge variant="secondary" className="ms-auto">
                    {domain.permissions.length}
                  </Badge>
                </label>
                <div className="space-y-2 ps-4">
                  {domain.resources.map((resource) => (
                    <div key={resource.key} className="space-y-1">
                      <label className="flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-accent">
                        <Checkbox
                          checked={selectionState(
                            resource.permissions.map(({ code }) => code),
                            selected,
                          )}
                          onCheckedChange={(checked) =>
                            toggleCodes(
                              resource.permissions.map(({ code }) => code),
                              checked === true,
                            )
                          }
                        />
                        <span className="text-sm font-medium">
                          {resource.label}
                        </span>
                      </label>
                      <div className="grid gap-1 ps-6 sm:grid-cols-2">
                        {resource.permissions.map((permission) => (
                          <label
                            key={permission.code}
                            className="flex items-start gap-2 rounded-md p-2 hover:bg-accent"
                          >
                            <Checkbox
                              className="mt-0.5"
                              checked={selected.has(permission.code)}
                              onCheckedChange={(checked) =>
                                toggleCodes([permission.code], checked === true)
                              }
                            />
                            <span className="min-w-0">
                              <span className="block text-sm">
                                {displayName(permission, t)}
                              </span>
                              <code className="block truncate text-xs text-muted-foreground">
                                {permission.code}
                              </code>
                            </span>
                          </label>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            ))}
          </div>
        </ScrollArea>
      </PopoverContent>
    </Popover>
  );
}

export function PermissionCatalogTable({
  permissions,
}: {
  permissions: PermissionSummary[];
}) {
  const { t } = useTranslation();
  const tree = useMemo(() => buildTree(permissions, t), [permissions, t]);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const toggle = (key: string) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const expander = (key: string) => {
    const open = !collapsed.has(key);
    return (
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-7"
        onClick={() => toggle(key)}
        aria-label={t(open ? "permissions.collapse" : "permissions.expand")}
      >
        {open ? <ChevronDown /> : <ChevronRight />}
      </Button>
    );
  };

  return (
    <div className="overflow-hidden rounded-md border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t("common.name")}</TableHead>
            <TableHead>{t("common.code")}</TableHead>
            <TableHead className="w-28">{t("common.type")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {tree.flatMap((domain) => {
            const domainKey = `domain:${domain.key}`;
            const rows = [
              <TableRow key={domainKey} className="bg-muted/40">
                <TableCell>
                  <div className="flex items-center gap-1 font-semibold">
                    {expander(domainKey)}
                    {domain.label}
                  </div>
                </TableCell>
                <TableCell className="text-muted-foreground">—</TableCell>
                <TableCell>
                  <Badge variant="secondary">
                    {t("permissions.domainType")}
                  </Badge>
                </TableCell>
              </TableRow>,
            ];
            if (collapsed.has(domainKey)) return rows;
            for (const resource of domain.resources) {
              const resourceKey = `${domainKey}:resource:${resource.key}`;
              rows.push(
                <TableRow key={resourceKey}>
                  <TableCell>
                    <div className="flex items-center gap-1 ps-6 font-medium">
                      {expander(resourceKey)}
                      {resource.label}
                    </div>
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {resource.path ? (
                      <code className="text-xs">{resource.path}</code>
                    ) : (
                      "—"
                    )}
                  </TableCell>
                  <TableCell>
                    <Badge variant="outline">
                      {t("permissions.resourceType")}
                    </Badge>
                  </TableCell>
                </TableRow>,
              );
              if (collapsed.has(resourceKey)) continue;
              for (const permission of resource.permissions) {
                rows.push(
                  <TableRow key={permission.code}>
                    <TableCell>
                      <span className="block ps-16 text-sm">
                        {displayName(permission, t)}
                      </span>
                    </TableCell>
                    <TableCell>
                      <code className="text-xs text-muted-foreground">
                        {permission.code}
                      </code>
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline">
                        {t("permissions.permissionType")}
                      </Badge>
                    </TableCell>
                  </TableRow>,
                );
              }
            }
            return rows;
          })}
        </TableBody>
      </Table>
    </div>
  );
}
