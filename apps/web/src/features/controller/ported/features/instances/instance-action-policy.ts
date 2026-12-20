import type { Instance } from "@/features/controller/ported/lib/api";

export function canStartInstance(instance: Instance) {
  return (
    instance.observedState === "stopped" && instance.desiredState === "stopped"
  );
}

export function canStopInstance(instance: Instance) {
  return (
    instance.observedState === "available" &&
    instance.desiredState === "running"
  );
}

export function canDeleteInstance(instance: Instance) {
  return canStartInstance(instance);
}

// Purging is for what a delete left behind: the record of an instance that is
// already gone.
export function canPurgeInstance(instance: Instance) {
  return (
    instance.observedState === "deleted" && instance.desiredState === "deleted"
  );
}

// A configuration change needs an instance that is settled: the Controller
// rejects one that is mid-lifecycle or already gone.
export function canReconfigureInstance(instance: Instance) {
  return (
    instance.observedState === "available" ||
    instance.observedState === "stopped" ||
    instance.observedState === "error"
  );
}
