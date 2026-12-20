import i18n from "@/i18n";

export function statusLabel(value?: string): string {
  if (!value) return i18n.t("status.unknown");
  const key = `status.${value}`;
  const translated = i18n.t(key);
  return translated === key ? value : translated;
}

export function operationTypeLabel(value?: string): string {
  if (!value) return i18n.t("operation.unknown");
  const key = `operation.${value}`;
  const translated = i18n.t(key);
  return translated === key ? value : translated;
}

export function operationStepLabel(value?: string): string {
  if (!value) return i18n.t("operation.unknownStep");
  const key = `operation.steps.${value}`;
  const translated = i18n.t(key);
  return translated === key ? value : translated;
}

export function serviceLabel(value: string): string {
  const key = `service.${value}`;
  const translated = i18n.t(key);
  return translated === key ? value : translated;
}

export function capacityLabel(value: string): string {
  const key = `capacity.${value}`;
  const translated = i18n.t(key);
  return translated === key ? value : translated;
}

const auditActors: Record<string, string> = {
  "web-admin": "auditMeta.webAdmin",
  "api-token": "auditMeta.apiToken",
};

export function auditActorLabel(value: string): string {
  const key = auditActors[value];
  return key ? i18n.t(key) : value;
}

const auditSources: Record<string, string> = {
  web: "auditMeta.web",
  api: "auditMeta.api",
  worker: "auditMeta.worker",
};

export function auditSourceLabel(value: string): string {
  const key = auditSources[value];
  return key ? i18n.t(key) : value;
}

export function actionLabel(value: string): string {
  if (value === "reconfigure") return i18n.t("operation.reconfigureShort");
  return operationTypeLabel(value);
}

export function auditActionLabel(value: string): string {
  const key = `auditMeta.${value}`;
  const translated = i18n.t(key);
  return translated === key ? value : translated;
}
