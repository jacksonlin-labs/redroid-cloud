import i18n from "@/i18n";
import type { Instance } from "@/features/controller/ported/lib/api";
import type { InstanceFilters } from "./schema";

const transitionalStates = new Set([
  "requested",
  "allocated",
  "creating",
  "starting",
  "android_ready",
  "draining",
  "stopping",
  "resetting",
  "rebuilding",
  "deleting",
]);

const failureStates = new Set(["error", "unhealthy", "degraded"]);

export function instanceBusinessState(instance: Instance): {
  filter: Exclude<InstanceFilters["status"], "all">;
  label: string;
  tone: string;
  detail: string;
  rank: number;
} {
  if (
    instance.observedState === "deleted" ||
    instance.desiredState === "deleted"
  )
    return {
      filter: "deleted",
      label: i18n.t("instances.state.deleted"),
      tone: "deleted",
      detail: i18n.t("instances.state.deletedDetail"),
      rank: 5,
    };

  // A stopped container has no live health probes, so `healthState=unknown`
  // is expected and must not be presented as a fault.
  if (
    instance.observedState === "stopped" &&
    instance.desiredState === "stopped"
  )
    return {
      filter: "stopped",
      label: i18n.t("instances.state.stopped"),
      tone: "stopped",
      detail: i18n.t("instances.state.stoppedDetail"),
      rank: 2,
    };

  if (
    transitionalStates.has(instance.observedState) ||
    transitionalStates.has(instance.desiredState) ||
    (instance.desiredState === "stopped" &&
      instance.observedState !== "stopped") ||
    (instance.desiredState === "running" &&
      instance.observedState === "stopped")
  )
    return {
      filter: "processing",
      label: i18n.t("instances.state.processing"),
      tone: "running",
      detail: i18n.t("instances.state.processingDetail"),
      rank: 1,
    };

  if (
    failureStates.has(instance.observedState) ||
    failureStates.has(instance.healthState)
  )
    return {
      filter: "attention",
      label: i18n.t("instances.state.attention"),
      tone: "error",
      detail: i18n.t("instances.state.attentionDetail"),
      rank: 3,
    };

  if (
    instance.observedState === "unknown" ||
    instance.healthState === "unknown"
  )
    return {
      filter: "processing",
      label: i18n.t("instances.state.confirming"),
      tone: "running",
      detail: i18n.t("instances.state.confirmingDetail"),
      rank: 1,
    };

  return {
    filter: "available",
    label: instance.publicationState === "published"
      ? i18n.t("instances.state.running")
      : i18n.t("instances.state.runningUnpublished"),
    tone: "available",
    detail:
      instance.publicationState === "published"
        ? i18n.t("instances.state.ready")
        : i18n.t("instances.state.waitingService"),
    rank: 0,
  };
}
