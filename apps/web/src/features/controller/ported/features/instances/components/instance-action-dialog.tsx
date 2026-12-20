import type { ReactNode } from "react";
import { ConfirmDialog } from "@/features/controller/ported/components/business";
import i18n from "@/i18n";

export type InstanceAction =
  "start" | "stop" | "reset" | "rebuild" | "delete" | "renew";

export function InstanceActionDialog({
  action,
  instanceId,
  busy,
  error,
  onClose,
  onConfirm,
}: {
  action: InstanceAction | null;
  instanceId: string;
  busy: boolean;
  error?: unknown;
  onClose: () => void;
  onConfirm: () => void;
}) {
  if (!action) return null;
  const selected = actionInfo(action, instanceId);
  return (
    <ConfirmDialog
      open
      title={selected.title}
      target={instanceId}
      impact={selected.impact}
      confirmLabel={selected.label}
      exact={selected.exact}
      busy={busy}
      error={error}
      onClose={onClose}
      onConfirm={onConfirm}
    />
  );
}

function actionInfo(
  action: InstanceAction,
  id: string,
): { title: string; label: string; exact: boolean; impact: ReactNode } {
  const info: Record<InstanceAction, [string, string, boolean, string]> = {
    start: [
      i18n.t("instanceUi.action.start.title"),
      i18n.t("instanceUi.action.start.confirm"),
      false,
      i18n.t("instanceUi.action.start.impact"),
    ],
    stop: [
      i18n.t("instanceUi.action.stop.title"),
      i18n.t("instanceUi.action.stop.confirm"),
      true,
      i18n.t("instanceUi.action.stop.impact"),
    ],
    reset: [
      i18n.t("instanceUi.action.reset.title"),
      i18n.t("instanceUi.action.reset.confirm"),
      true,
      i18n.t("instanceUi.action.reset.impact"),
    ],
    rebuild: [
      i18n.t("instanceUi.action.rebuild.title"),
      i18n.t("instanceUi.action.rebuild.confirm"),
      true,
      i18n.t("instanceUi.action.rebuild.impact"),
    ],
    delete: [
      i18n.t("instanceUi.action.delete.title"),
      i18n.t("instanceUi.action.delete.confirm"),
      true,
      i18n.t("instanceUi.action.delete.impact"),
    ],
    renew: [
      i18n.t("instanceUi.action.renew.title"),
      i18n.t("instanceUi.action.renew.confirm"),
      false,
      i18n.t("instanceUi.action.renew.impact"),
    ],
  };
  return {
    title: info[action][0],
    label: info[action][1],
    exact: info[action][2],
    impact: (
      <p>
        <strong>{id}</strong>
        <br />
        {info[action][3]}
      </p>
    ),
  };
}
