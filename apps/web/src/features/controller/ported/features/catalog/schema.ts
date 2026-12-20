import { z } from "zod";
import i18n from "@/i18n";
import type { ImageCandidate } from "@/features/controller/ported/lib/api";

const msg = (key: string) => ({
  error: () => i18n.t(key),
});

export type CatalogKind =
  "images" | "resource-profiles" | "proxy-profiles" | "device-profiles";

export const imageSchema = z.object({
  id: z.string().min(1, msg("catalog.validation.imageId")),
  name: z
    .string()
    .trim()
    .min(1, msg("catalog.validation.imageName"))
    .max(80, msg("catalog.validation.imageNameMax")),
  androidRelease: z.string().min(1, msg("catalog.validation.androidRelease")),
  apiLevel: z.coerce
    .number()
    .int(msg("catalog.validation.apiInt"))
    .min(1, msg("catalog.validation.apiMin")),
  imageDigest: z
    .string()
    .regex(
      /^[A-Za-z0-9][A-Za-z0-9._/-]*@sha256:[a-f0-9]{64}$/,
      msg("catalog.validation.digest"),
    ),
  architecture: z.enum(["amd64", "arm64"]),
  minimumKernel: z.string().optional(),
  hasIdentityLayer: z.coerce.boolean().optional(),
  status: z.enum(["testing", "approved", "deprecated", "blocked"]),
});

export const resourceSchema = z
  .object({
    id: z.string().min(1, msg("catalog.validation.modelId")),
    name: z
      .string()
      .trim()
      .min(1, msg("catalog.validation.modelName"))
      .max(80, msg("catalog.validation.modelNameMax")),
    cpuCores: z.coerce
      .number()
      .int(msg("catalog.validation.cpuInt"))
      .min(1, msg("catalog.validation.cpuMin"))
      .max(256, msg("catalog.validation.cpuMax")),
    memoryGiB: z.coerce.number().min(0.25, msg("catalog.validation.memoryMin")),
    swapGiB: z.coerce.number().min(0.25, msg("catalog.validation.swapMin")),
    pidsLimit: z.coerce
      .number()
      .int(msg("catalog.validation.pidsInt"))
      .min(1, msg("catalog.validation.pidsMin")),
    diskGiB: z.coerce.number().min(0.25, msg("catalog.validation.diskMin")),
    inodeLimit: z.coerce
      .number()
      .int(msg("catalog.validation.inodeInt"))
      .min(1, msg("catalog.validation.inodeMin")),
    width: z.coerce
      .number()
      .int(msg("catalog.validation.widthInt"))
      .min(1, msg("catalog.validation.widthMin")),
    height: z.coerce
      .number()
      .int(msg("catalog.validation.heightInt"))
      .min(1, msg("catalog.validation.heightMin")),
    dpi: z.coerce
      .number()
      .int(msg("catalog.validation.dpiInt"))
      .min(1, msg("catalog.validation.dpiMin")),
    fps: z.coerce
      .number()
      .int(msg("catalog.validation.fpsInt"))
      .min(1, msg("catalog.validation.fpsMin")),
    gpuMode: z.enum(["guest", "host"]),
    status: z.enum(["approved", "deprecated", "blocked"]),
  })
  .superRefine((value, context) => {
    if (value.swapGiB < value.memoryGiB)
      context.addIssue({
        code: "custom",
        path: ["swapGiB"],
        message: i18n.t("catalog.validation.swapLessThanMemory"),
      });
  });

export const proxySchema = z
  .object({
    id: z.string().min(1, msg("catalog.validation.profileId")),
    name: z
      .string()
      .trim()
      .min(1, msg("catalog.validation.profileName"))
      .max(80, msg("catalog.validation.nameMax")),
    mode: z.enum(["none", "http", "socks5"]),
    host: z.string().optional(),
    port: z.coerce.number().int(msg("catalog.validation.portInt")).optional(),
    bypassHosts: z.string().optional(),
    status: z.enum(["enabled", "disabled"]),
  })
  .superRefine((value, context) => {
    // http and socks5 are the same shape - an upstream address the host router
    // dials - and differ only in the protocol spoken to it.
    if (value.mode === "http" || value.mode === "socks5") {
      if (!value.host?.trim()) {
        context.addIssue({
          code: "custom",
          path: ["host"],
          message: i18n.t("catalog.validation.proxyHost"),
        });
      }
      if (!value.port || value.port < 1 || value.port > 65535) {
        context.addIssue({
          code: "custom",
          path: ["port"],
          message: i18n.t("catalog.validation.portRange"),
        });
      }
    }
  });

/**
 * Printable ASCII. An interior space is allowed now - the identity layer
 * carries such values through resetprop - but anything outside ASCII is not,
 * which is what keeps U+00A0 out: it survives reDroid's parser and looks like a
 * space while equalling nothing it imitates.
 */
const devicePropValue = (labelKey: string) =>
  z
    .string()
    .trim()
    .min(1, {
      error: () =>
        i18n.t("catalog.validation.enterField", { label: i18n.t(labelKey) }),
    })
    .max(255, {
      error: () =>
        i18n.t("catalog.validation.maxChars", {
          label: i18n.t(labelKey),
          count: 255,
        }),
    })
    .regex(/^[\x21-\x7e]([\x20-\x7e]*[\x21-\x7e])?$/, {
      error: () =>
        i18n.t("catalog.validation.ascii", { label: i18n.t(labelKey) }),
    });

const optionalDevicePropValue = (labelKey: string) =>
  z
    .string()
    .trim()
    .max(255, {
      error: () =>
        i18n.t("catalog.validation.maxChars", {
          label: i18n.t(labelKey),
          count: 255,
        }),
    })
    .regex(/^([\x21-\x7e]([\x20-\x7e]*[\x21-\x7e])?)?$/, {
      error: () =>
        i18n.t("catalog.validation.ascii", { label: i18n.t(labelKey) }),
    })
    .optional();

const noFingerprintSeparators = (labelKey: string) =>
  devicePropValue(labelKey).refine((value) => !/[/:]/.test(value), {
    error: () =>
      i18n.t("catalog.validation.fingerprintSep", { label: i18n.t(labelKey) }),
  });

export const deviceSchema = z.object({
  id: z.string().min(1, msg("catalog.validation.deviceId")),
  name: z
    .string()
    .trim()
    .min(1, msg("catalog.validation.deviceName"))
    .max(80, msg("catalog.validation.deviceNameMax")),
  brand: noFingerprintSeparators("catalog.device.brand"),
  manufacturer: devicePropValue("catalog.device.manufacturer"),
  model: devicePropValue("catalog.device.model"),
  device: noFingerprintSeparators("catalog.device.device"),
  productName: noFingerprintSeparators("catalog.device.productName"),
  androidRelease: z
    .string()
    .trim()
    .regex(
      /^[0-9]+(\.[0-9]+){0,2}$/,
      msg("catalog.validation.androidReleaseFormat"),
    ),
  buildId: noFingerprintSeparators("catalog.device.buildId"),
  incremental: noFingerprintSeparators("catalog.device.incremental"),
  securityPatch: z
    .string()
    .trim()
    .regex(
      /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/,
      msg("catalog.validation.securityPatchFormat"),
    ),
  socManufacturer: optionalDevicePropValue("catalog.device.socManufacturer"),
  socModel: optionalDevicePropValue("catalog.device.socModel"),
  board: optionalDevicePropValue("catalog.device.board"),
  platform: optionalDevicePropValue("catalog.device.platform"),
  hardware: optionalDevicePropValue("catalog.device.hardware"),
  serialCharset: z.enum(["hex-upper", "alnum-upper", "digits"]),
  serialLength: z.coerce
    .number()
    .int(msg("catalog.validation.serialInt"))
    .min(6, msg("catalog.validation.serialMin"))
    .max(24, msg("catalog.validation.serialMax")),
  macPrefix: z
    .string()
    .trim()
    .regex(
      /^([0-9a-f]{2}(:[0-9a-f]{2}){2})?$/,
      msg("catalog.validation.macPrefix"),
    )
    .optional(),
  status: z.enum(["approved", "deprecated", "blocked"]),
});

/** Assembled from the other fields, exactly as the Controller assembles it. */
export function deviceFingerprint(fields: Record<string, unknown>) {
  return `${String(fields.brand ?? "")}/${String(fields.productName ?? "")}/${String(fields.device ?? "")}:${String(fields.androidRelease ?? "")}/${String(fields.buildId ?? "")}/${String(fields.incremental ?? "")}:user/release-keys`;
}

export type FormValues = Record<
  string,
  string | number | boolean | undefined
> & {
  bypassHosts?: string;
};
export type CatalogPayload =
  | ReturnType<typeof catalogPayloadForImage>
  | ReturnType<typeof catalogPayloadForResource>
  | ReturnType<typeof catalogPayloadForProxy>
  | ReturnType<typeof catalogPayloadForDevice>;

export function flattenValue(
  kind: CatalogKind,
  value: Record<string, unknown>,
): Record<string, unknown> {
  if (kind === "images")
    return {
      ...value,
      hasIdentityLayer: Boolean(value.hasIdentityLayer),
      name:
        value.name ??
        (value.androidRelease
          ? `Android ${value.androidRelease}`
          : i18n.t("catalog.unnamedImage")),
    };
  if (kind === "resource-profiles") {
    const {
      cpuMillicores,
      memoryBytes,
      memorySwapBytes,
      diskBytes,
      bootProfile,
      ...rest
    } = value;
    const boot = (bootProfile ?? defaultBootProfile) as Record<string, unknown>;
    return {
      ...rest,
      name: rest.name ?? legacyResourceName(rest.id),
      ...boot,
      cpuCores: Number(cpuMillicores ?? 0) / 1000,
      memoryGiB: bytesToGiB(memoryBytes),
      swapGiB: bytesToGiB(memorySwapBytes),
      diskGiB: bytesToGiB(diskBytes),
    };
  }
  if (kind === "device-profiles") {
    const spec = (value.spec ?? {}) as Record<string, unknown>;
    return {
      id: value.id,
      name: value.name ?? i18n.t("catalog.unnamedDevice"),
      status: value.status ?? "blocked",
      ...spec,
      serialCharset: spec.serialCharset ?? "alnum-upper",
      serialLength: spec.serialLength ?? 11,
      socManufacturer: spec.socManufacturer ?? "",
      socModel: spec.socModel ?? "",
      board: spec.board ?? "",
      platform: spec.platform ?? "",
      hardware: spec.hardware ?? "",
      macPrefix: spec.macPrefix ?? "",
    };
  }
  if (kind === "proxy-profiles") {
    const config = (value.config ?? {}) as Record<string, unknown>;
    return {
      ...value,
      // Profiles created before the name column carry the id as their name, so
      // the field is never blank in the form.
      name: value.name || value.id || "",
      mode: value.mode ?? "none",
      status: value.status ?? "enabled",
      host: config.host ?? "",
      port: config.port ?? undefined,
      bypassHosts: Array.isArray(config.bypassHosts)
        ? config.bypassHosts.join(", ")
        : "",
    };
  }
  return value;
}

function legacyResourceName(id: unknown) {
  const value = String(id || "");
  return (
    {
      "pilot-mini": "Small Phone",
      "pilot-small": "Medium Phone",
      "small-phone": "Small Phone",
      "medium-phone": "Medium Phone",
      "pixel-10": "Pixel 10",
      "pixel-10-pro": "Pixel 10 Pro",
      "pixel-fold": "Pixel Fold",
    }[value] ?? i18n.t("catalog.unnamedModel")
  );
}

export function cloneCatalogValue(
  kind: CatalogKind,
  value: Record<string, unknown>,
): Record<string, unknown> {
  const flattened = flattenValue(kind, value);
  const clone: Record<string, unknown> = {
    ...flattened,
    id: "",
    ...(kind !== "proxy-profiles"
      ? {
          name: i18n.t("catalog.cloneName", {
            name: String(flattened.name || flattened.id),
          }),
        }
      : {}),
  };
  delete clone.__candidate;
  return clone;
}

export function prepareCatalogEditorValue(
  kind: CatalogKind,
  mode: "create" | "edit" | "clone",
  value: Record<string, unknown>,
  createId: () => string = () => generateCatalogId(kind),
): Record<string, unknown> {
  const prepared =
    mode === "clone"
      ? cloneCatalogValue(kind, value)
      : flattenValue(kind, value);
  // Every kind gets a generated id on create, network profiles included. Their
  // id used to be typed by hand, which made it a second name that could never
  // be corrected: instances reference it, so it cannot move once saved.
  if (mode !== "edit") {
    prepared.id = createId();
  }
  return prepared;
}

export function generateCatalogId(kind: CatalogKind) {
  const prefix =
    kind === "images"
      ? "image"
      : kind === "device-profiles"
        ? "device"
        : kind === "proxy-profiles"
          ? "net"
          : "model";
  return `${prefix}-${crypto.randomUUID()}`;
}

export function catalogPayload(kind: CatalogKind, fields: FormValues) {
  if (kind === "images") return catalogPayloadForImage(fields);
  if (kind === "resource-profiles") return catalogPayloadForResource(fields);
  if (kind === "device-profiles") return catalogPayloadForDevice(fields);
  return catalogPayloadForProxy(fields);
}

function catalogPayloadForDevice(fields: FormValues) {
  const optional = (value: unknown) => {
    const text = String(value ?? "").trim();
    return text === "" ? undefined : text;
  };
  return {
    id: fields.id,
    name: fields.name,
    status: fields.status,
    spec: {
      brand: String(fields.brand ?? "").trim(),
      manufacturer: String(fields.manufacturer ?? "").trim(),
      model: String(fields.model ?? "").trim(),
      device: String(fields.device ?? "").trim(),
      productName: String(fields.productName ?? "").trim(),
      androidRelease: String(fields.androidRelease ?? "").trim(),
      buildId: String(fields.buildId ?? "").trim(),
      incremental: String(fields.incremental ?? "").trim(),
      securityPatch: String(fields.securityPatch ?? "").trim(),
      socManufacturer: optional(fields.socManufacturer),
      socModel: optional(fields.socModel),
      board: optional(fields.board),
      platform: optional(fields.platform),
      hardware: optional(fields.hardware),
      serialCharset: String(fields.serialCharset ?? "alnum-upper"),
      serialLength: Number(fields.serialLength),
      macPrefix: optional(fields.macPrefix),
    },
  };
}

function catalogPayloadForImage(fields: FormValues) {
  return {
    id: fields.id,
    name: fields.name,
    androidRelease: fields.androidRelease,
    apiLevel: Number(fields.apiLevel),
    imageDigest: fields.imageDigest,
    architecture: fields.architecture,
    minimumKernel: fields.minimumKernel || undefined,
    hasIdentityLayer: Boolean(fields.hasIdentityLayer),
    status: fields.status,
  };
}

function catalogPayloadForResource(fields: FormValues) {
  return {
    id: fields.id,
    name: fields.name,
    status: fields.status,
    cpuMillicores: Math.round(Number(fields.cpuCores) * 1000),
    memoryBytes: gibToBytes(fields.memoryGiB),
    memorySwapBytes: gibToBytes(fields.swapGiB),
    pidsLimit: Number(fields.pidsLimit),
    diskBytes: gibToBytes(fields.diskGiB),
    inodeLimit: Number(fields.inodeLimit),
    bootProfile: {
      width: Number(fields.width),
      height: Number(fields.height),
      dpi: Number(fields.dpi),
      fps: Number(fields.fps),
      gpuMode: fields.gpuMode,
    },
  };
}

function catalogPayloadForProxy(fields: FormValues) {
  const mode = String(fields.mode || "none");
  const config =
    mode === "http" || mode === "socks5"
      ? {
          host: String(fields.host || "").trim(),
          port: Number(fields.port),
          bypassHosts: String(fields.bypassHosts || "")
            .split(",")
            .map((host) => host.trim())
            .filter(Boolean),
        }
      : {};
  return {
    id: fields.id,
    name: String(fields.name ?? "").trim(),
    mode,
    status: fields.status,
    config,
  };
}

/**
 * The import form for a local image. The id is generated on save; the name
 * defaults to the tag, which is what tells two imports of the same Android
 * release apart. A self-built tag also says whether the identity layer is in.
 */
export function candidateToImageForm(candidate: ImageCandidate) {
  return {
    __candidate: true,
    id: "",
    name: candidate.reference,
    hasIdentityLayer: /-identity(-gms)?-r[0-9]+$/.test(candidate.reference),
    androidRelease: candidate.inferredAndroidRelease || "",
    apiLevel: candidate.inferredApiLevel || 0,
    imageDigest: candidate.digest,
    architecture: candidate.architecture === "arm64" ? "arm64" : "amd64",
    minimumKernel: "6.1",
    status: "testing",
  };
}

export function formatImageSize(bytes: number) {
  return bytes
    ? `${(bytes / 2 ** 30).toFixed(2)} GiB`
    : i18n.t("catalog.sizeUnknown");
}

export function resourceFieldLabel(value: string) {
  const key = `catalog.fields.${value}`;
  const translated = i18n.t(key);
  return translated === key ? value : translated;
}

export const defaultBootProfile = {
  width: 1080,
  height: 2400,
  dpi: 420,
  fps: 60,
  gpuMode: "guest",
} as const;

function bytesToGiB(value: unknown) {
  return Number((Number(value ?? 0) / 2 ** 30).toFixed(2));
}

function gibToBytes(value: unknown) {
  return Math.round(Number(value) * 2 ** 30);
}
