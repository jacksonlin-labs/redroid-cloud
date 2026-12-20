import type {
  Instance,
  InstanceConfigurationPatch,
} from "@/features/controller/ported/lib/api";
import { toBytes, toGibibytes, type ReconfigureInstanceValues } from "./schema";

const defaultBoot = {
  width: 1080,
  height: 2400,
  dpi: 420,
  fps: 60,
  gpuMode: "guest" as const,
};

/** The configuration the instance runs today, in the units the form edits. */
export function currentConfigurationValues(
  instance: Instance,
): ReconfigureInstanceValues {
  const boot = instance.bootProfile ?? defaultBoot;
  return {
    cpuCores: Math.max(1, Math.round((instance.cpuMillicores ?? 1000) / 1000)),
    memoryGiB: toGibibytes(instance.memoryBytes ?? 0),
    swapGiB: toGibibytes(
      instance.memorySwapBytes || (instance.memoryBytes ?? 0),
    ),
    pidsLimit: instance.pidsLimit ?? 4096,
    diskGiB: toGibibytes(instance.diskBytes ?? 0),
    inodeLimit: instance.inodeLimit ?? 1_000_000,
    width: boot.width,
    height: boot.height,
    dpi: boot.dpi,
    fps: boot.fps,
    gpuMode: boot.gpuMode,
    proxyProfileId: instance.proxyProfileId ?? "",
    publish: instance.publish,
  };
}

/**
 * Only fields that actually moved are sent, so an untouched field can never be
 * rewritten by a stale form value, and the Controller sees the same change the
 * operator was shown.
 */
export function buildConfigurationPatch(
  values: ReconfigureInstanceValues,
  current: ReconfigureInstanceValues,
): InstanceConfigurationPatch {
  const patch: InstanceConfigurationPatch = {};
  if (values.cpuCores !== current.cpuCores)
    patch.cpuMillicores = values.cpuCores * 1000;
  if (values.memoryGiB !== current.memoryGiB)
    patch.memoryBytes = toBytes(values.memoryGiB);
  if (values.swapGiB !== current.swapGiB)
    patch.memorySwapBytes = toBytes(values.swapGiB);
  if (values.pidsLimit !== current.pidsLimit)
    patch.pidsLimit = values.pidsLimit;
  if (values.diskGiB !== current.diskGiB)
    patch.diskBytes = toBytes(values.diskGiB);
  if (values.inodeLimit !== current.inodeLimit)
    patch.inodeLimit = values.inodeLimit;
  if (
    values.width !== current.width ||
    values.height !== current.height ||
    values.dpi !== current.dpi ||
    values.fps !== current.fps ||
    values.gpuMode !== current.gpuMode
  ) {
    patch.bootProfile = {
      width: values.width,
      height: values.height,
      dpi: values.dpi,
      fps: values.fps,
      gpuMode: values.gpuMode,
    };
  }
  if (values.proxyProfileId !== current.proxyProfileId)
    patch.proxyProfileId = values.proxyProfileId;
  if (values.publish !== current.publish) patch.publish = values.publish;
  return patch;
}

export type ConfigurationImpact = {
  recreate: boolean;
  quota: boolean;
  publication: boolean;
};

/**
 * Mirrors how the Controller classifies a change, so the dialog states the same
 * impact the backend will act on.
 */
export function configurationImpact(
  patch: InstanceConfigurationPatch,
): ConfigurationImpact {
  return {
    recreate:
      patch.cpuMillicores !== undefined ||
      patch.memoryBytes !== undefined ||
      patch.memorySwapBytes !== undefined ||
      patch.pidsLimit !== undefined ||
      patch.bootProfile !== undefined ||
      patch.proxyProfileId !== undefined,
    quota: patch.diskBytes !== undefined || patch.inodeLimit !== undefined,
    publication: patch.publish !== undefined,
  };
}
