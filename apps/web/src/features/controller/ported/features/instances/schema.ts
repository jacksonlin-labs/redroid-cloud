import { z } from "zod";
import i18n from "@/i18n";

export const instanceStatusOptions = [
  "available",
  "processing",
  "stopped",
  "attention",
  "deleted",
] as const;

export const instanceFilterSchema = z.object({
  query: z.string().trim().max(100, i18n.t("instanceUi.validation.queryMax")),
  status: z.enum(["all", ...instanceStatusOptions]).default("all"),
});

export const instanceNameSchema = z.object({
  displayName: z
    .string({ error: i18n.t("instanceUi.validation.nameRequired") })
    .trim()
    .min(1, i18n.t("instanceUi.validation.nameRequired"))
    .max(80, i18n.t("instanceUi.validation.nameMax")),
});

export const createInstanceSchema = z
  .object({
    displayName: z
      .string({ error: i18n.t("instanceUi.validation.nameRequired") })
      .trim()
      .min(1, i18n.t("instanceUi.validation.nameRequired"))
      .max(80, i18n.t("instanceUi.validation.nameMax")),
    imageId: z.string().min(1, i18n.t("instanceUi.validation.imageRequired")),
    resourceProfileId: z
      .string()
      .min(1, i18n.t("instanceUi.validation.resourceRequired")),
    proxyProfileId: z
      .string()
      .transform((value) => value || undefined)
      .optional(),
    deviceProfileId: z
      .string()
      .transform((value) => value || undefined)
      .optional(),
    publish: z.boolean(),
    automaticReclaim: z.boolean().default(false),
    ttlSeconds: z.coerce
      .number()
      .int(i18n.t("instanceUi.validation.ttlInteger"))
      .min(1, i18n.t("instanceUi.validation.ttlMin"))
      .optional(),
  })
  .transform((values) => ({
    ...values,
    ttlSeconds: values.automaticReclaim ? values.ttlSeconds : undefined,
  }));

const gibibyte = 1024 ** 3;

// The form works in the units an operator thinks in — cores, GiB, pixels — and
// converts to the millicores and bytes the contract carries.
export const reconfigureInstanceSchema = z.object({
  cpuCores: z.coerce
    .number()
    .int(i18n.t("instanceUi.validation.cpuInteger"))
    .min(1, i18n.t("instanceUi.validation.cpuMin"))
    .max(64, i18n.t("instanceUi.validation.cpuMax")),
  memoryGiB: z.coerce
    .number()
    .min(0.5, i18n.t("instanceUi.validation.memoryMin"))
    .max(512, i18n.t("instanceUi.validation.memoryMax")),
  swapGiB: z.coerce
    .number()
    .min(0.5, i18n.t("instanceUi.validation.swapMin"))
    .max(512, i18n.t("instanceUi.validation.swapMax")),
  pidsLimit: z.coerce
    .number()
    .int(i18n.t("instanceUi.validation.pidsInteger"))
    .min(256, i18n.t("instanceUi.validation.pidsMin"))
    .max(1_000_000, i18n.t("instanceUi.validation.pidsMax")),
  diskGiB: z.coerce
    .number()
    .min(0.5, i18n.t("instanceUi.validation.diskMin"))
    .max(1024, i18n.t("instanceUi.validation.diskMax")),
  inodeLimit: z.coerce
    .number()
    .int(i18n.t("instanceUi.validation.inodesInteger"))
    .min(1024, i18n.t("instanceUi.validation.inodesMin"))
    .max(100_000_000, i18n.t("instanceUi.validation.inodesMax")),
  width: z.coerce
    .number()
    .int(i18n.t("instanceUi.validation.widthInteger"))
    .min(320, i18n.t("instanceUi.validation.widthMin"))
    .max(4096, i18n.t("instanceUi.validation.widthMax")),
  height: z.coerce
    .number()
    .int(i18n.t("instanceUi.validation.heightInteger"))
    .min(320, i18n.t("instanceUi.validation.heightMin"))
    .max(4096, i18n.t("instanceUi.validation.heightMax")),
  dpi: z.coerce
    .number()
    .int(i18n.t("instanceUi.validation.dpiInteger"))
    .min(120, i18n.t("instanceUi.validation.dpiMin"))
    .max(640, i18n.t("instanceUi.validation.dpiMax")),
  fps: z.coerce
    .number()
    .int(i18n.t("instanceUi.validation.fpsInteger"))
    .min(1, i18n.t("instanceUi.validation.fpsMin"))
    .max(120, i18n.t("instanceUi.validation.fpsMax")),
  gpuMode: z.enum(["guest", "host"]),
  proxyProfileId: z.string(),
  publish: z.boolean(),
});

export type ReconfigureInstanceValues = z.infer<
  typeof reconfigureInstanceSchema
>;
export type ReconfigureInstanceInput = z.input<
  typeof reconfigureInstanceSchema
>;

export function toBytes(gibibytes: number): number {
  return Math.round(gibibytes * gibibyte);
}

export function toGibibytes(bytes: number): number {
  return Math.round((bytes / gibibyte) * 100) / 100;
}

export type InstanceFilters = z.infer<typeof instanceFilterSchema>;
export type InstanceFilterInput = z.input<typeof instanceFilterSchema>;
export type InstanceNameValues = z.infer<typeof instanceNameSchema>;
export type CreateInstanceValues = z.infer<typeof createInstanceSchema>;
export type CreateInstanceInput = z.input<typeof createInstanceSchema>;

export const defaultInstanceFilters: InstanceFilters = {
  query: "",
  status: "available",
};
