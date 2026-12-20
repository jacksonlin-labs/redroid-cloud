import { zodResolver } from "@hookform/resolvers/zod";
import { ArrowLeft, ArrowRight, Check, Rocket } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { useTranslation } from "react-i18next";
import i18n from "@/i18n";
import {
  APIError,
  errorMessage,
  type Catalog,
  type Dashboard,
  type ResourceProfile,
} from "@/features/controller/ported/lib/api";
import {
  Alert,
  Button,
  Checkbox,
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  Radio,
  Select,
} from "@/features/controller/ported/components/ui";
import {
  Empty,
  FieldError,
} from "@/features/controller/ported/components/business";
import {
  createInstanceSchema,
  type CreateInstanceInput,
  type CreateInstanceValues,
} from "../schema";
import { defaultInstanceName } from "../instance-name";
import {
  proxyProfileLabelById,
  proxyProfileOptionLabel,
} from "../proxy-profile-label";

export function CreateInstanceSheet({
  open,
  onOpenChange,
  catalogQuery,
  onSubmit,
  busy,
  error,
  capacity,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  catalogQuery: {
    data?: Catalog;
    isPending: boolean;
    isError: boolean;
  };
  onSubmit: (values: CreateInstanceValues) => void;
  busy: boolean;
  error: unknown;
  capacity?: Dashboard["capacity"];
}) {
  const { t } = useTranslation();
  const steps = [
    t("instanceUi.create.steps.image"),
    t("instanceUi.create.steps.resource"),
    t("instanceUi.create.steps.network"),
    t("instanceUi.create.steps.review"),
  ];
  const stepHints = [
    t("instanceUi.create.stepHint.image"),
    t("instanceUi.create.stepHint.resource"),
    t("instanceUi.create.stepHint.network"),
    t("instanceUi.create.stepHint.review"),
  ];
  const form = useForm<CreateInstanceInput, undefined, CreateInstanceValues>({
    resolver: zodResolver(createInstanceSchema),
    mode: "onChange",
    defaultValues: {
      displayName: "",
      imageId: "",
      resourceProfileId: "",
      proxyProfileId: "",
      deviceProfileId: "",
      ttlSeconds: 7200,
      automaticReclaim: false,
      publish: true,
    },
  });
  const [step, setStep] = useState(0);
  const nameEditedRef = useRef(false);
  useEffect(() => {
    if (open) {
      setStep(0);
      nameEditedRef.current = false;
      form.reset({
        displayName: "",
        imageId: "",
        resourceProfileId: "",
        proxyProfileId: "",
        deviceProfileId: "",
        ttlSeconds: 7200,
        automaticReclaim: false,
        publish: true,
      });
    }
  }, [form, open]);
  const catalog = catalogQuery.data;
  const images =
    catalog?.images.filter((item) => item.status === "approved") ?? [];
  const resources =
    catalog?.resourceProfiles.filter((item) => item.status === "approved") ??
    [];
  const proxies =
    catalog?.proxyProfiles.filter((item) => item.status === "enabled") ?? [];
  const selectedResource = resources.find(
    (resource) => resource.id === form.watch("resourceProfileId"),
  );
  const selectedImage = images.find(
    (image) => image.id === form.watch("imageId"),
  );
  // Two combinations the Controller refuses outright, so they are not offered
  // here either: a profile claiming a different Android than the image, which
  // would leave the instance telling two stories about itself; and a profile
  // whose values the container command line cannot carry on an image without
  // the identity layer, which would boot it as half the device it claims.
  const devices = (catalog?.deviceProfiles ?? []).filter((item) => {
    if (item.status !== "approved") return false;
    if (!selectedImage) return true;
    if (
      majorRelease(item.spec.androidRelease) !==
      majorRelease(selectedImage.androidRelease)
    )
      return false;
    return selectedImage.hasIdentityLayer || !needsIdentityLayer(item.spec);
  });
  const chosenDevice = form.watch("deviceProfileId");
  useEffect(() => {
    if (!chosenDevice) return;
    if (!devices.some((item) => item.id === chosenDevice))
      form.setValue("deviceProfileId", "");
  }, [chosenDevice, devices, form]);
  useEffect(() => {
    if (!selectedImage || !selectedResource || nameEditedRef.current) return;
    form.setValue(
      "displayName",
      defaultInstanceName(selectedImage, selectedResource),
      { shouldDirty: false, shouldValidate: step === 3 },
    );
  }, [form, selectedImage, selectedResource, step]);

  const next = async () => {
    const fields: (keyof CreateInstanceInput)[][] = [
      ["imageId"],
      ["resourceProfileId", "deviceProfileId"],
      ["proxyProfileId", "automaticReclaim", "ttlSeconds"],
      ["displayName"],
    ];
    const valid = await form.trigger(fields[step]);
    if (valid) setStep((value) => value + 1);
  };

  const close = () => {
    if (!busy) onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange} className="max-w-2xl">
      <DialogContent className="p-0">
        <DialogHeader className="flex flex-row items-start justify-between gap-4">
          <div>
            <DialogTitle>{t("instanceUi.create.title")}</DialogTitle>
            <DialogDescription>
              {t("instanceUi.create.description")}
            </DialogDescription>
          </div>
          <DialogClose />
        </DialogHeader>
        <ol
          className="grid shrink-0 grid-cols-2 gap-2 border-b border-border px-5 py-4 sm:grid-cols-4"
          aria-label={t("instanceUi.create.stepsAria")}
        >
          {steps.map((label, index) => (
            <li
              key={label}
              className={`flex items-center gap-2 text-sm ${index === step ? "font-semibold text-foreground" : index < step ? "text-success" : "text-muted-foreground"}`}
            >
              <span
                className={`grid h-8 w-8 shrink-0 place-items-center rounded-full border ${index === step ? "border-primary bg-primary text-primary-foreground" : index < step ? "border-success text-success" : "border-border"}`}
              >
                {index < step ? (
                  <Check aria-hidden="true" className="h-4 w-4" />
                ) : (
                  index + 1
                )}
              </span>
              {label}
            </li>
          ))}
        </ol>
        <DialogBody>
          <form
            id="create-instance-form"
            className="space-y-5 px-5 py-5"
            onSubmit={form.handleSubmit(onSubmit)}
          >
            <div>
              <h2 className="text-lg">{steps[step]}</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                {stepHints[step]}
              </p>
            </div>
            {step === 0 && (
              <div className="space-y-3">
                {images.length ? (
                  images.map((image) => (
                    <label
                      key={image.id}
                      className={`flex cursor-pointer gap-3 rounded-md border p-4 transition-colors ${form.watch("imageId") === image.id ? "border-primary bg-primary/5" : "border-border hover:bg-secondary"}`}
                    >
                      <Radio value={image.id} {...form.register("imageId")} />
                      <span className="min-w-0">
                        <strong className="block">
                          {image.name || `Android ${image.androidRelease}`}
                        </strong>
                        <small className="mt-1 block text-sm text-muted-foreground">
                          Android {image.androidRelease} · API {image.apiLevel}{" "}
                          · {image.architecture}
                        </small>
                        <code className="mt-2 block break-all text-xs text-muted-foreground">
                          {image.imageDigest}
                        </code>
                      </span>
                    </label>
                  ))
                ) : (
                  <Empty title={t("instanceUi.create.noImagesTitle")}>
                    {t("instanceUi.create.noImagesBody")}
                  </Empty>
                )}
                <FieldError message={form.formState.errors.imageId?.message} />
              </div>
            )}
            {step === 1 && (
              <div className="space-y-3">
                {resources.length ? (
                  resources.map((resource) => (
                    <label
                      key={resource.id}
                      className={`flex cursor-pointer gap-3 rounded-md border p-4 transition-colors ${form.watch("resourceProfileId") === resource.id ? "border-primary bg-primary/5" : "border-border hover:bg-secondary"}`}
                    >
                      <Radio
                        value={resource.id}
                        {...form.register("resourceProfileId")}
                      />
                      <span>
                        <strong className="block">
                          {resource.name || resource.id}
                        </strong>
                        <small className="mt-1 block text-sm text-muted-foreground">
                          {resource.bootProfile?.width ?? 1080} ×{" "}
                          {resource.bootProfile?.height ?? 2400} ·{" "}
                          {resource.bootProfile?.dpi ?? 420} DPI ·{" "}
                          {resource.bootProfile?.fps ?? 60} FPS
                        </small>
                        <small className="mt-1 block text-sm text-muted-foreground">
                          {t("instanceUi.format.cpuMemDisk", {
                            cpu: (
                              resource.cpuMillicores / 1000
                            ).toLocaleString(),
                            memory: (resource.memoryBytes / 2 ** 30).toFixed(1),
                            disk: (resource.diskBytes / 2 ** 30).toFixed(1),
                          })}
                        </small>
                      </span>
                    </label>
                  ))
                ) : (
                  <Empty title={t("instanceUi.create.noResourcesTitle")}>
                    {t("instanceUi.create.noResourcesBody")}
                  </Empty>
                )}
                <FieldError
                  message={form.formState.errors.resourceProfileId?.message}
                />
                {selectedImage && selectedResource ? (
                  <DeviceConfiguration resource={selectedResource} />
                ) : null}
                {capacity && selectedResource && (
                  <CapacityPreview
                    capacity={capacity}
                    profile={selectedResource}
                  />
                )}
                <div className="space-y-2">
                  <Label htmlFor="create-device-profile">
                    {t("instanceUi.create.deviceOptional")}
                  </Label>
                  <Select
                    id="create-device-profile"
                    {...form.register("deviceProfileId")}
                  >
                    <option value="">
                      {t("instanceUi.create.keepIdentity")}
                    </option>
                    {devices.map((device) => (
                      <option key={device.id} value={device.id}>
                        {t("instanceUi.create.deviceOption", {
                          name: device.name,
                          manufacturer: device.spec.manufacturer,
                          model: device.spec.model,
                        })}
                      </option>
                    ))}
                  </Select>
                  <p className="text-xs leading-5 text-muted-foreground">
                    {t("instanceUi.create.deviceHint")}
                  </p>
                  <FieldError
                    message={form.formState.errors.deviceProfileId?.message}
                  />
                </div>
              </div>
            )}
            {step === 2 && (
              <div className="grid gap-5 sm:grid-cols-2">
                <div className="space-y-2 sm:col-span-2">
                  <Label htmlFor="create-proxy-profile">
                    {t("instanceUi.create.networkOptional")}
                  </Label>
                  <Select
                    id="create-proxy-profile"
                    {...form.register("proxyProfileId")}
                  >
                    <option value="">{t("instanceUi.create.noProxy")}</option>
                    {proxies.map((proxy) => (
                      <option key={proxy.id} value={proxy.id}>
                        {proxyProfileOptionLabel(proxy)}
                      </option>
                    ))}
                  </Select>
                  <p className="text-xs leading-5 text-muted-foreground">
                    {t("instanceUi.create.networkHint")}
                  </p>
                  <FieldError
                    message={form.formState.errors.proxyProfileId?.message}
                  />
                </div>
                <label className="flex items-start gap-3 rounded-md border border-border px-4 py-3 text-sm sm:col-span-2">
                  <Checkbox {...form.register("automaticReclaim")} />
                  <span>
                    <strong className="block font-medium">
                      {t("instanceUi.create.enableReclaim")}
                    </strong>
                    <span className="mt-1 block text-xs leading-5 text-muted-foreground">
                      {t("instanceUi.create.reclaimHint")}
                    </span>
                  </span>
                </label>
                {form.watch("automaticReclaim") && (
                  <div className="space-y-2 sm:col-span-2">
                    <Label htmlFor="create-ttl">
                      {t("instanceUi.create.ttl")}
                    </Label>
                    <Select id="create-ttl" {...form.register("ttlSeconds")}>
                      <option value={3600}>
                        {t("instanceUi.create.ttlOption.3600")}
                      </option>
                      <option value={7200}>
                        {t("instanceUi.create.ttlOption.7200")}
                      </option>
                      <option value={28800}>
                        {t("instanceUi.create.ttlOption.28800")}
                      </option>
                      <option value={86400}>
                        {t("instanceUi.create.ttlOption.86400")}
                      </option>
                      <option value={259200}>
                        {t("instanceUi.create.ttlOption.259200")}
                      </option>
                      <option value={604800}>
                        {t("instanceUi.create.ttlOption.604800")}
                      </option>
                    </Select>
                    <p className="text-xs leading-5 text-muted-foreground">
                      {t("instanceUi.create.ttlCurrent", {
                        duration: formatDuration(form.watch("ttlSeconds")),
                      })}
                    </p>
                    <FieldError
                      message={form.formState.errors.ttlSeconds?.message}
                    />
                  </div>
                )}
                <label className="flex items-center gap-3 self-end pb-2 text-sm sm:col-span-2">
                  <Checkbox {...form.register("publish")} />
                  {t("instanceUi.create.publish")}
                </label>
              </div>
            )}
            {step === 3 && (
              <div className="space-y-4">
                <div className="space-y-2">
                  <Label htmlFor="create-instance-name">
                    {t("instanceUi.create.name")}
                  </Label>
                  <Input
                    id="create-instance-name"
                    autoComplete="off"
                    {...form.register("displayName", {
                      onChange: () => {
                        nameEditedRef.current = true;
                      },
                    })}
                  />
                  <p className="text-xs leading-5 text-muted-foreground">
                    {t("instanceUi.create.nameHint")}
                  </p>
                  <FieldError
                    message={form.formState.errors.displayName?.message}
                  />
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Review
                    label={t("instanceUi.create.reviewImage")}
                    value={selectedImage?.name || form.getValues("imageId")}
                  />
                  <Review
                    label={t("instanceUi.create.reviewResource")}
                    value={
                      selectedResource?.name ||
                      form.getValues("resourceProfileId")
                    }
                  />
                  <Review
                    label={t("instanceUi.create.reviewNetwork")}
                    value={
                      proxyProfileLabelById(
                        form.getValues("proxyProfileId"),
                        proxies,
                      ) || t("instanceUi.create.noProxy")
                    }
                  />
                  <Review
                    label={t("instanceUi.create.reviewDevice")}
                    value={
                      devices.find(
                        (device) =>
                          device.id === form.getValues("deviceProfileId"),
                      )?.name || t("instanceUi.create.keepIdentity")
                    }
                  />
                  <Review
                    label={t("instanceUi.create.reviewLifecycle")}
                    value={
                      form.getValues("automaticReclaim")
                        ? t("instanceUi.create.reclaimAfter", {
                            duration: formatDuration(
                              form.getValues("ttlSeconds"),
                            ),
                          })
                        : t("instanceUi.create.manualLifecycle")
                    }
                  />
                  <Review
                    label={t("instanceUi.create.reviewRemote")}
                    value={
                      form.getValues("publish")
                        ? t("instanceUi.create.publishOnReady")
                        : t("instanceUi.create.doNotPublish")
                    }
                  />
                </div>
                {error !== undefined && error !== null && (
                  <Alert variant="destructive" className="space-y-2">
                    <p>{errorMessage(error)}</p>
                    {isCapacityError(error) && (
                      <p className="text-destructive/90">
                        {capacityErrorDetail(error)}
                      </p>
                    )}
                  </Alert>
                )}
                {capacity && selectedResource && (
                  <CapacityPreview
                    capacity={capacity}
                    profile={selectedResource}
                  />
                )}
                {catalogQuery.isError && (
                  <p className="text-sm text-destructive">
                    {t("instanceUi.create.catalogError")}
                  </p>
                )}
              </div>
            )}
          </form>
        </DialogBody>
        <DialogFooter>
          <Button
            variant="outline"
            type="button"
            disabled={step === 0 || busy}
            onClick={() => setStep((value) => value - 1)}
          >
            <ArrowLeft aria-hidden="true" className="h-4 w-4" />
            {t("instanceUi.create.back")}
          </Button>
          {step < steps.length - 1 ? (
            <Button
              type="button"
              onClick={(event) => {
                event.preventDefault();
                void next();
              }}
              disabled={catalogQuery.isPending || busy}
            >
              {t("instanceUi.create.next")}
              <ArrowRight aria-hidden="true" className="h-4 w-4" />
            </Button>
          ) : (
            <Button
              type="submit"
              form="create-instance-form"
              disabled={
                busy ||
                catalogQuery.isPending ||
                !images.length ||
                !resources.length
              }
            >
              <Rocket aria-hidden="true" className="h-4 w-4" />
              {busy
                ? t("instanceUi.submitting")
                : t("instanceUi.create.submit")}
            </Button>
          )}
          <Button
            variant="outline"
            type="button"
            onClick={close}
            disabled={busy}
          >
            {t("common.cancel")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DeviceConfiguration({ resource }: { resource: ResourceProfile }) {
  const { t } = useTranslation();
  const boot = resource.bootProfile ?? {
    width: 1080,
    height: 2400,
    dpi: 420,
    fps: 60,
    gpuMode: "guest" as const,
  };
  return (
    <section className="overflow-hidden rounded-md border border-border">
      <div className="border-b border-border bg-muted/40 px-4 py-3">
        <h3 className="text-sm font-semibold">
          {t("instanceUi.create.deviceConfigTitle")}
        </h3>
        <p className="mt-1 text-xs leading-5 text-muted-foreground">
          {t("instanceUi.create.deviceConfigHint")}
        </p>
      </div>
      <dl className="grid sm:grid-cols-2">
        <DeviceValue
          label={t("instanceUi.create.screen")}
          value={t("instanceUi.format.pixels", {
            width: boot.width,
            height: boot.height,
          })}
        />
        <DeviceValue
          label={t("instanceUi.create.display")}
          value={t("instanceUi.format.display", {
            dpi: boot.dpi,
            fps: boot.fps,
          })}
        />
        <DeviceValue
          label={t("instanceUi.create.gpu")}
          value={
            boot.gpuMode === "host"
              ? t("instanceUi.gpu.host")
              : t("instanceUi.gpu.guest")
          }
        />
        <DeviceValue
          label={t("instanceUi.create.cpuMemory")}
          value={t("instanceUi.format.cpuMemory", {
            cpu: (resource.cpuMillicores / 1000).toLocaleString(),
            memory: (resource.memoryBytes / 2 ** 30).toFixed(1),
          })}
        />
        <DeviceValue
          label={t("instanceUi.create.disk")}
          value={`${(resource.diskBytes / 2 ** 30).toFixed(1)} GiB`}
        />
        <DeviceValue
          label={t("instanceUi.create.pids")}
          value={`${resource.pidsLimit.toLocaleString()} PID`}
        />
      </dl>
    </section>
  );
}

function DeviceValue({ label, value }: { label: string; value: string }) {
  return (
    <div className="border-b border-border px-4 py-3 last:border-b-0 sm:odd:border-r">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-sm font-medium tabular-nums">{value}</dd>
    </div>
  );
}

function formatDuration(value: unknown) {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) return "—";
  if (seconds % 3600 === 0)
    return i18n.t("instanceUi.duration.hours", { count: seconds / 3600 });
  if (seconds % 60 === 0)
    return i18n.t("instanceUi.duration.minutes", { count: seconds / 60 });
  return i18n.t("instanceUi.duration.seconds", { count: seconds });
}

function Review({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border border-border px-4 py-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-1 break-all font-mono text-sm">{value}</dd>
    </div>
  );
}

function isCapacityError(error: unknown): error is APIError {
  return error instanceof APIError && error.code === "CAPACITY_EXHAUSTED";
}

function CapacityPreview({
  capacity,
  profile,
}: {
  capacity: Dashboard["capacity"];
  profile: ResourceProfile;
}) {
  const { t } = useTranslation();
  const definitions = [
    [
      "cpuMillicores",
      t("instanceUi.resource.cpu"),
      profile.cpuMillicores,
      "runtime",
    ],
    [
      "memoryBytes",
      t("instanceUi.resource.memory"),
      profile.memoryBytes,
      "runtime",
    ],
    ["pids", t("instanceUi.resource.pids"), profile.pidsLimit, "runtime"],
    [
      "diskBytes",
      t("instanceUi.resource.disk"),
      profile.diskBytes,
      "persistent",
    ],
    [
      "inodes",
      t("instanceUi.resource.inodes"),
      profile.inodeLimit,
      "persistent",
    ],
  ] as const;
  const rows = definitions.flatMap(([key, label, requested, kind]) => {
    const value = capacity[key];
    if (!value) return [];
    const after = value.used + requested;
    return [
      {
        key,
        label,
        requested,
        after,
        kind,
        value,
        fits: after <= value.usable,
      },
    ];
  });
  if (!rows.length) return null;
  return (
    <section className="rounded-md border border-border bg-muted/30 px-4 py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-sm font-medium">
          {t("instanceUi.capacity.createTitle")}
        </p>
        <code className="text-xs text-muted-foreground">{profile.id}</code>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        {t("instanceUi.capacity.createHint")}
      </p>
      <dl className="mt-3 divide-y divide-border border-y border-border text-xs">
        {rows.map((row) => (
          <div
            key={row.key}
            className="grid gap-1 py-2 sm:grid-cols-[72px_1fr_auto] sm:items-center sm:gap-3"
          >
            <dt className="font-medium">{row.label}</dt>
            <dd className="m-0 font-mono tabular-nums text-muted-foreground">
              {formatCapacity(row.key, row.value.used)} +{" "}
              {formatCapacity(row.key, row.requested)} ={" "}
              <span
                className={row.fits ? "text-foreground" : "text-destructive"}
              >
                {formatCapacity(row.key, row.after)} /{" "}
                {formatCapacity(row.key, row.value.usable)}
              </span>
            </dd>
            <dd
              className={`m-0 font-medium ${row.fits ? "text-success" : "text-destructive"}`}
            >
              {row.fits
                ? t("instanceUi.capacity.canCreate")
                : t("instanceUi.capacity.exceeded")}
            </dd>
          </div>
        ))}
      </dl>
      <div className="mt-3 grid gap-1 text-xs leading-5 text-muted-foreground sm:grid-cols-2 sm:gap-4">
        <p>{t("instanceUi.capacity.runtimeNote")}</p>
        <p>{t("instanceUi.capacity.persistentNote")}</p>
      </div>
    </section>
  );
}

function capacityErrorDetail(error: APIError) {
  const resource = String(error.details?.resource ?? "");
  const labels: Record<string, string> = {
    cpu: i18n.t("instanceUi.resource.cpu"),
    memory: i18n.t("instanceUi.resource.memory"),
    pids: i18n.t("instanceUi.resource.pids"),
    disk: i18n.t("instanceUi.resource.disk"),
    inodes: i18n.t("instanceUi.resource.inodes"),
  };
  const label = labels[resource];
  if (!label) {
    return i18n.t("instanceUi.capacity.errorFallback");
  }
  return i18n.t("instanceUi.capacity.errorItem", { label });
}

function formatCapacity(key: string, value: number) {
  if (key.includes("Bytes")) {
    const units = ["B", "KiB", "MiB", "GiB", "TiB"];
    let amount = value;
    let index = 0;
    while (amount >= 1024 && index < units.length - 1) {
      amount /= 1024;
      index += 1;
    }
    return `${amount.toFixed(index > 1 ? 1 : 0)} ${units[index]}`;
  }
  return value.toLocaleString();
}

/** The catalog stores "14" where a device may report "14.0.0". */
function majorRelease(value: string) {
  return String(value ?? "").split(".")[0];
}

/**
 * Mirrors the Controller's RequiresIdentityLayer: a value with a space cannot
 * ride the boot arguments, and ro.hardware must never ride them at all. The
 * build description is the one exception - it has a space-free stand-in.
 */
function needsIdentityLayer(spec: Record<string, unknown>) {
  if (spec.hardware) return true;
  return Object.entries(spec).some(
    ([name, value]) =>
      name !== "androidRelease" &&
      typeof value === "string" &&
      value.includes(" "),
  );
}
