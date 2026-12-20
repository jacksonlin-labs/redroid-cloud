import { LoaderCircle, PlugZap } from "lucide-react";
import { useTranslation } from "react-i18next";
import i18n from "@/i18n";
import { Badge, Button } from "@/features/controller/ported/components/ui";
import type { ProxyCheckInput, ProxyCheckResult, ProxyEgress } from "../api";
import { useProxyCheckMutation } from "../hooks";

/**
 * Runs the connectivity probe for one network profile and shows what came back.
 *
 * It takes the values rather than a profile id so the same button works in the
 * list, where they are saved, and in the create and edit forms, where they are
 * not. The probe runs from the Controller host - the host the proxy router runs
 * on - so it says whether the upstream carries traffic, not whether any
 * instance is using it yet; an instance only picks up a profile change on
 * rebuild.
 *
 * `showEgress` adds the exit address the upstream lands on (what
 * `curl ipinfo.io` prints) below the button. The forms have room for it; a
 * table row does not, so there the address only joins the one-line summary.
 */
export function ProxyCheckButton({
  input,
  label,
  showEgress = false,
}: {
  input: ProxyCheckInput;
  label?: string;
  showEgress?: boolean;
}) {
  const { t } = useTranslation();
  const check = useProxyCheckMutation();
  const ready = proxyCheckReady(input);
  const button = (
    <span className="inline-flex flex-wrap items-center gap-2">
      <Button
        variant="outline"
        size="sm"
        disabled={!ready || check.isPending}
        title={
          ready
            ? t("catalog.proxy.readyHint")
            : t("catalog.proxy.notReadyHint")
        }
        onClick={() => check.mutate(input)}
      >
        {check.isPending ? (
          <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" />
        ) : (
          <PlugZap aria-hidden="true" className="h-4 w-4" />
        )}
        {label ?? t("catalog.proxy.check")}
      </Button>
      {check.data ? <ProxyCheckSummary result={check.data} /> : null}
    </span>
  );
  if (!showEgress) return button;
  return (
    <div className="space-y-2">
      {button}
      {check.data?.reachable ? (
        <ProxyEgressDetails result={check.data} />
      ) : null}
    </div>
  );
}

function ProxyEgressDetails({ result }: { result: ProxyCheckResult }) {
  const { t } = useTranslation();
  if (!result.egress) {
    return (
      <p className="text-xs text-muted-foreground">
        {result.egressDetail ?? t("catalog.proxy.egressMissing")}
      </p>
    );
  }
  return (
    <dl
      aria-label={t("catalog.proxy.egressAria")}
      className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs"
    >
      {proxyEgressRows(result.egress).map(([name, value]) => (
        <div key={name} className="contents">
          <dt className="text-muted-foreground">{name}</dt>
          <dd className="min-w-0 break-all font-mono">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The egress fields worth showing, labelled, in reading order; blanks dropped. */
export function proxyEgressRows(egress: ProxyEgress): [string, string][] {
  const rows: [string, string | undefined][] = [
    [i18n.t("catalog.proxy.ip"), egress.ip],
    [i18n.t("catalog.proxy.hostname"), egress.hostname],
    [i18n.t("catalog.proxy.city"), egress.city],
    [i18n.t("catalog.proxy.region"), egress.region],
    [i18n.t("catalog.proxy.country"), egress.country],
    [i18n.t("catalog.proxy.loc"), egress.loc],
    [i18n.t("catalog.proxy.org"), egress.org],
    [i18n.t("catalog.proxy.postal"), egress.postal],
    [i18n.t("catalog.proxy.timezone"), egress.timezone],
  ];
  return rows.filter((row): row is [string, string] => !!row[1]?.trim());
}

function ProxyCheckSummary({ result }: { result: ProxyCheckResult }) {
  const { t } = useTranslation();
  const detail = proxyCheckDetail(result);
  return (
    <span className="inline-flex items-center gap-2">
      <Badge variant={result.reachable ? "success" : "danger"}>
        {result.reachable
          ? t("catalog.proxy.reachable", { ms: result.latencyMs })
          : t("catalog.proxy.unreachable")}
      </Badge>
      {detail ? (
        <span
          className="max-w-64 truncate text-xs text-muted-foreground"
          title={detail}
        >
          {detail}
        </span>
      ) : null}
    </span>
  );
}

export function proxyCheckReady(input: ProxyCheckInput) {
  if (input.mode === "none") return true;
  return !!input.host?.trim() && !!input.port;
}

/**
 * The Controller returns a closed set of failure codes plus a raw detail. The
 * code is what gets translated; the detail is only appended when it adds
 * something, so an operator does not read a Go dial error as the explanation.
 */
export function proxyCheckDetail(result: ProxyCheckResult) {
  if (result.reachable)
    return result.egress
      ? i18n.t("catalog.proxy.egressSummary", {
          ip: result.egress.ip,
          country: result.egress.country ? ` · ${result.egress.country}` : "",
        })
      : i18n.t("catalog.proxy.via", { target: result.target });
  const reason = proxyCheckFailureLabel(result.failure);
  return result.detail
    ? i18n.t("catalog.proxy.detail", { reason, detail: result.detail })
    : reason;
}

export function proxyCheckFailureLabel(failure?: string) {
  switch (failure) {
    case "PROXY_UNREACHABLE":
      return i18n.t("catalog.proxy.failureUnreachable");
    case "PROXY_REJECTED":
      return i18n.t("catalog.proxy.failureRejected");
    case "TARGET_UNREACHABLE":
      return i18n.t("catalog.proxy.failureTarget");
    case "HANDSHAKE_FAILED":
      return i18n.t("catalog.proxy.failureHandshake");
    case "TIMED_OUT":
      return i18n.t("catalog.proxy.failureTimeout");
    case "INVALID_REQUEST":
      return i18n.t("catalog.proxy.failureInvalid");
    default:
      return i18n.t("catalog.proxy.failureGeneric");
  }
}
