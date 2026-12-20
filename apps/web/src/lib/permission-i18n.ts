import type { TFunction } from "i18next";
import type { PermissionCode } from "@redroid/shared";

export type PermissionParts = {
  domain: string;
  resource: string;
  action: string;
};

export function permissionParts(code: PermissionCode): PermissionParts {
  if (code === "dashboard:view")
    return { domain: "dashboard", resource: "dashboard", action: "view" };
  if (code === "agent:run")
    return { domain: "agent", resource: "run", action: "run" };
  const [domain = "other", resource = "other", action = "view"] =
    code.split(":");
  return { domain, resource, action };
}

export const translatePermissionDomain = (domain: string, t: TFunction) =>
  t(`permissions.domains.${domain}`, { defaultValue: domain });

export const translatePermissionResource = (resource: string, t: TFunction) =>
  t(`permissions.resources.${resource}`, { defaultValue: resource });

export const translatePermissionAction = (action: string, t: TFunction) =>
  t(`permissions.actions.${action}`, { defaultValue: action });

export function translatePermissionName(
  code: PermissionCode,
  t: TFunction,
): string {
  // Built-in codes carry a hand-written name; the `action + resource` pattern
  // is only the fallback for permissions an administrator created. i18next
  // treats ':' as a namespace separator, so the lookup disables it.
  const named = t(`permissions.names.${code}`, {
    defaultValue: "",
    nsSeparator: false,
  });
  if (named) return named;
  if (code === "dashboard:view") return t("permissions.dashboardView");
  const { resource, action } = permissionParts(code);
  return t("permissions.namePattern", {
    action: translatePermissionAction(action, t),
    resource: translatePermissionResource(resource, t),
  });
}
