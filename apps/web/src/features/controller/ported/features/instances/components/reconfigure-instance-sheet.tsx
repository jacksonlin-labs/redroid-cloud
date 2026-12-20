import { zodResolver } from "@hookform/resolvers/zod";
import { RotateCcw, Save } from "lucide-react";
import { useEffect, useMemo } from "react";
import { useForm } from "react-hook-form";
import { useTranslation } from "react-i18next";
import i18n from "@/i18n";
import { statusLabel } from "@/features/controller/ported/i18n";
import {
  errorMessage,
  type Catalog,
  type Dashboard,
  type Instance,
  type InstanceConfigurationPatch,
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
  Select,
} from "@/features/controller/ported/components/ui";
import { FieldError } from "@/features/controller/ported/components/business";
import {
  reconfigureInstanceSchema,
  toBytes,
  toGibibytes,
  type ReconfigureInstanceInput,
  type ReconfigureInstanceValues,
} from "../schema";
import {
  buildConfigurationPatch,
  configurationImpact,
  currentConfigurationValues,
  type ConfigurationImpact,
} from "../reconfigure-patch";
import {
  proxyProfileLabelById,
  proxyProfileOptionLabel,
} from "../proxy-profile-label";

export function ReconfigureInstanceSheet({
  instance,
  open,
  onOpenChange,
  onSubmit,
  busy,
  error,
  catalogQuery,
  capacity,
}: {
  instance: Instance;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (patch: InstanceConfigurationPatch) => void;
  busy: boolean;
  error: unknown;
  catalogQuery: { data?: Catalog; isPending: boolean; isError: boolean };
  capacity?: Dashboard["capacity"];
}) {
  const { t } = useTranslation();
  const current = useMemo(
    () => currentConfigurationValues(instance),
    [instance],
  );
  const form = useForm<
    ReconfigureInstanceInput,
    undefined,
    ReconfigureInstanceValues
  >({
    resolver: zodResolver(reconfigureInstanceSchema),
    mode: "onChange",
    defaultValues: current,
  });
  useEffect(() => {
    if (open) form.reset(current);
  }, [current, form, open]);

  const watched = form.watch();
  const parsed = reconfigureInstanceSchema.safeParse(watched);
  const patch = parsed.success
    ? buildConfigurationPatch(parsed.data, current)
    : {};
  const impact = configurationImpact(patch);
  const changed = Object.keys(patch).length > 0;
  const running = instance.observedState === "available";
  const proxies =
    catalogQuery.data?.proxyProfiles.filter(
      (item) => item.status === "enabled",
    ) ?? [];
  const profiles =
    catalogQuery.data?.resourceProfiles.filter(
      (item) => item.status === "approved",
    ) ?? [];

  const applyProfile = (profile: ResourceProfile) => {
    const boot = profile.bootProfile ?? {
      width: 1080,
      height: 2400,
      dpi: 420,
      fps: 60,
      gpuMode: "guest" as const,
    };
    form.setValue("cpuCores", Math.round(profile.cpuMillicores / 1000), {
      shouldValidate: true,
    });
    form.setValue("memoryGiB", toGibibytes(profile.memoryBytes), {
      shouldValidate: true,
    });
    form.setValue("swapGiB", toGibibytes(profile.memorySwapBytes), {
      shouldValidate: true,
    });
    form.setValue("pidsLimit", profile.pidsLimit, { shouldValidate: true });
    form.setValue("diskGiB", toGibibytes(profile.diskBytes), {
      shouldValidate: true,
    });
    form.setValue("inodeLimit", profile.inodeLimit, { shouldValidate: true });
    form.setValue("width", boot.width, { shouldValidate: true });
    form.setValue("height", boot.height, { shouldValidate: true });
    form.setValue("dpi", boot.dpi, { shouldValidate: true });
    form.setValue("fps", boot.fps, { shouldValidate: true });
    form.setValue("gpuMode", boot.gpuMode, { shouldValidate: true });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange} className="max-w-3xl">
      <DialogContent className="p-0">
        <DialogHeader className="flex flex-row items-start justify-between gap-4">
          <div>
            <DialogTitle>{t("instanceUi.reconfigure.title")}</DialogTitle>
            <DialogDescription>
              {t("instanceUi.reconfigure.description")}
            </DialogDescription>
          </div>
          <DialogClose />
        </DialogHeader>
        <DialogBody>
          <form
            id="reconfigure-instance-form"
            className="space-y-6 px-5 py-5"
            onSubmit={form.handleSubmit((values) =>
              onSubmit(buildConfigurationPatch(values, current)),
            )}
          >
            <section className="space-y-2">
              <Label htmlFor="reconfigure-template">
                {t("instanceUi.reconfigure.applyTemplate")}
              </Label>
              <Select
                id="reconfigure-template"
                defaultValue=""
                onChange={(event) => {
                  const profile = profiles.find(
                    (item) => item.id === event.target.value,
                  );
                  if (profile) applyProfile(profile);
                  event.target.value = "";
                }}
                disabled={catalogQuery.isPending || !profiles.length}
              >
                <option value="">
                  {t("instanceUi.reconfigure.pickTemplate")}
                </option>
                {profiles.map((profile) => (
                  <option key={profile.id} value={profile.id}>
                    {profile.name || profile.id}
                  </option>
                ))}
              </Select>
              <p className="text-xs leading-5 text-muted-foreground">
                {t("instanceUi.reconfigure.templateHint", {
                  id: instance.resourceProfileId || "—",
                })}
              </p>
            </section>

            <Section
              title={t("instanceUi.reconfigure.computeTitle")}
              hint={t("instanceUi.reconfigure.computeHint")}
            >
              <Field
                id="reconfigure-cpu"
                label={t("instanceUi.reconfigure.cpu")}
                suffix={t("instanceUi.units.cores")}
                error={form.formState.errors.cpuCores?.message}
              >
                <Input
                  id="reconfigure-cpu"
                  type="number"
                  min={1}
                  max={64}
                  step={1}
                  {...form.register("cpuCores")}
                />
              </Field>
              <Field
                id="reconfigure-memory"
                label={t("instanceUi.reconfigure.memory")}
                suffix="GiB"
                error={form.formState.errors.memoryGiB?.message}
              >
                <Input
                  id="reconfigure-memory"
                  type="number"
                  min={0.5}
                  step={0.5}
                  {...form.register("memoryGiB")}
                />
              </Field>
              <Field
                id="reconfigure-swap"
                label={t("instanceUi.reconfigure.swap")}
                suffix="GiB"
                error={form.formState.errors.swapGiB?.message}
                hint={t("instanceUi.reconfigure.swapHint")}
              >
                <Input
                  id="reconfigure-swap"
                  type="number"
                  min={0.5}
                  step={0.5}
                  {...form.register("swapGiB")}
                />
              </Field>
              <Field
                id="reconfigure-pids"
                label={t("instanceUi.reconfigure.pids")}
                suffix="PID"
                error={form.formState.errors.pidsLimit?.message}
              >
                <Input
                  id="reconfigure-pids"
                  type="number"
                  min={256}
                  step={256}
                  {...form.register("pidsLimit")}
                />
              </Field>
            </Section>

            <Section
              title={t("instanceUi.reconfigure.storageTitle")}
              hint={t("instanceUi.reconfigure.storageHint")}
            >
              <Field
                id="reconfigure-disk"
                label={t("instanceUi.reconfigure.disk")}
                suffix="GiB"
                error={form.formState.errors.diskGiB?.message}
                hint={t("instanceUi.reconfigure.diskHint", {
                  size: current.diskGiB,
                })}
              >
                <Input
                  id="reconfigure-disk"
                  type="number"
                  min={current.diskGiB}
                  step={1}
                  {...form.register("diskGiB")}
                />
              </Field>
              <Field
                id="reconfigure-inodes"
                label={t("instanceUi.reconfigure.inodes")}
                suffix={t("instanceUi.units.count")}
                error={form.formState.errors.inodeLimit?.message}
                hint={t("instanceUi.reconfigure.inodesHint", {
                  count: current.inodeLimit.toLocaleString(),
                })}
              >
                <Input
                  id="reconfigure-inodes"
                  type="number"
                  min={current.inodeLimit}
                  step={100000}
                  {...form.register("inodeLimit")}
                />
              </Field>
            </Section>

            <Section
              title={t("instanceUi.reconfigure.displayTitle")}
              hint={t("instanceUi.reconfigure.displayHint")}
            >
              <Field
                id="reconfigure-width"
                label={t("instanceUi.reconfigure.width")}
                suffix={t("instanceUi.units.pixels")}
                error={form.formState.errors.width?.message}
              >
                <Input
                  id="reconfigure-width"
                  type="number"
                  min={320}
                  max={4096}
                  step={1}
                  {...form.register("width")}
                />
              </Field>
              <Field
                id="reconfigure-height"
                label={t("instanceUi.reconfigure.height")}
                suffix={t("instanceUi.units.pixels")}
                error={form.formState.errors.height?.message}
              >
                <Input
                  id="reconfigure-height"
                  type="number"
                  min={320}
                  max={4096}
                  step={1}
                  {...form.register("height")}
                />
              </Field>
              <Field
                id="reconfigure-dpi"
                label={t("instanceUi.reconfigure.dpi")}
                suffix="DPI"
                error={form.formState.errors.dpi?.message}
              >
                <Input
                  id="reconfigure-dpi"
                  type="number"
                  min={120}
                  max={640}
                  step={1}
                  {...form.register("dpi")}
                />
              </Field>
              <Field
                id="reconfigure-fps"
                label={t("instanceUi.reconfigure.fps")}
                suffix="FPS"
                error={form.formState.errors.fps?.message}
              >
                <Input
                  id="reconfigure-fps"
                  type="number"
                  min={1}
                  max={120}
                  step={1}
                  {...form.register("fps")}
                />
              </Field>
              <Field
                id="reconfigure-gpu"
                label={t("instanceUi.reconfigure.gpuMode")}
                error={form.formState.errors.gpuMode?.message}
                hint={t("instanceUi.reconfigure.gpuHint")}
              >
                <Select id="reconfigure-gpu" {...form.register("gpuMode")}>
                  <option value="guest">
                    {t("instanceUi.gpu.guestOption")}
                  </option>
                  <option value="host">{t("instanceUi.gpu.hostOption")}</option>
                </Select>
              </Field>
            </Section>

            <Section
              title={t("instanceUi.reconfigure.networkTitle")}
              hint={t("instanceUi.reconfigure.networkHint")}
            >
              <Field
                id="reconfigure-proxy"
                label={t("instanceUi.reconfigure.network")}
                error={form.formState.errors.proxyProfileId?.message}
              >
                <Select
                  id="reconfigure-proxy"
                  {...form.register("proxyProfileId")}
                >
                  <option value="">
                    {t("instanceUi.reconfigure.noProxy")}
                  </option>
                  {proxies.map((proxy) => (
                    <option key={proxy.id} value={proxy.id}>
                      {proxyProfileOptionLabel(proxy)}
                    </option>
                  ))}
                  {instance.proxyProfileId &&
                  !proxies.some(
                    (proxy) => proxy.id === instance.proxyProfileId,
                  ) ? (
                    <option value={instance.proxyProfileId}>
                      {t("instanceUi.reconfigure.currentDisabled", {
                        name: proxyProfileLabelById(
                          instance.proxyProfileId,
                          catalogQuery.data?.proxyProfiles ?? [],
                        ),
                      })}
                    </option>
                  ) : null}
                </Select>
              </Field>
              <label className="flex items-start gap-3 self-end pb-1 text-sm sm:col-span-2">
                <Checkbox {...form.register("publish")} />
                <span>
                  <strong className="block font-medium">
                    {t("instanceUi.reconfigure.publish")}
                  </strong>
                  <span className="mt-1 block text-xs leading-5 text-muted-foreground">
                    {t("instanceUi.reconfigure.publishHint")}
                  </span>
                </span>
              </label>
            </Section>

            <ImpactPanel
              impact={impact}
              changed={changed}
              running={running}
              observedState={instance.observedState}
            />
            {capacity && parsed.success && changed && (
              <CapacityDelta
                capacity={capacity}
                current={current}
                next={parsed.data}
              />
            )}
            {catalogQuery.isError && (
              <p className="text-sm text-destructive">
                {t("instanceUi.reconfigure.catalogError")}
              </p>
            )}
          </form>
        </DialogBody>
        {error !== undefined && error !== null && (
          // Outside the scrolling body: a failure reported at the bottom of a
          // long form is a failure the operator never sees.
          <div className="shrink-0 border-t border-border px-5 py-3">
            <Alert variant="destructive">
              <p>{errorMessage(error)}</p>
            </Alert>
          </div>
        )}
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => form.reset(current)}
          >
            <RotateCcw aria-hidden="true" className="h-4 w-4" />
            {t("instanceUi.reconfigure.reset")}
          </Button>
          <Button
            type="submit"
            form="reconfigure-instance-form"
            disabled={busy || !changed}
          >
            <Save aria-hidden="true" className="h-4 w-4" />
            {busy ? t("instanceUi.submitting") : submitLabel(impact, running)}
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={busy}
          >
            {t("common.cancel")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function submitLabel(impact: ConfigurationImpact, running: boolean) {
  if (impact.recreate)
    return running
      ? i18n.t("instanceUi.reconfigure.submitRecreateRunning")
      : i18n.t("instanceUi.reconfigure.submitRecreateStopped");
  if (impact.quota) return i18n.t("instanceUi.reconfigure.submitQuota");
  return i18n.t("instanceUi.reconfigure.submitSave");
}

function Section({
  title,
  hint,
  children,
}: {
  title: string;
  hint: string;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-3">
      <div>
        <h3 className="text-sm font-semibold">{title}</h3>
        <p className="mt-1 text-xs leading-5 text-muted-foreground">{hint}</p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">{children}</div>
    </section>
  );
}

function Field({
  id,
  label,
  suffix,
  hint,
  error,
  children,
}: {
  id: string;
  label: string;
  suffix?: string;
  hint?: string;
  error?: string;
  children: React.ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>
        {label}
        {suffix ? (
          <span className="ml-1 font-normal text-muted-foreground">
            {t("instanceUi.unitWrap", { unit: suffix })}
          </span>
        ) : null}
      </Label>
      {children}
      {hint ? (
        <p className="text-xs leading-5 text-muted-foreground">{hint}</p>
      ) : null}
      <FieldError message={error} />
    </div>
  );
}

function ImpactPanel({
  impact,
  changed,
  running,
  observedState,
}: {
  impact: ConfigurationImpact;
  changed: boolean;
  running: boolean;
  observedState: string;
}) {
  const { t } = useTranslation();
  const lines: string[] = [];
  if (impact.recreate) {
    lines.push(
      running
        ? t("instanceUi.reconfigure.impactRecreateRunning")
        : t("instanceUi.reconfigure.impactRecreateStopped", {
            state: statusLabel(observedState),
          }),
    );
    lines.push(t("instanceUi.reconfigure.impactDataKept"));
  }
  if (impact.quota) lines.push(t("instanceUi.reconfigure.impactQuota"));
  if (impact.publication)
    lines.push(t("instanceUi.reconfigure.impactPublication"));
  if (impact.recreate || impact.publication)
    lines.push(t("instanceUi.reconfigure.impactDisconnect"));
  return (
    <section className="rounded-md border border-border bg-muted/30 px-4 py-3">
      <p className="text-sm font-medium">
        {t("instanceUi.reconfigure.impactTitle")}
      </p>
      {changed ? (
        <ul className="mt-2 list-disc space-y-1 pl-5 text-xs leading-5 text-muted-foreground">
          {lines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-xs leading-5 text-muted-foreground">
          {t("instanceUi.reconfigure.impactEmpty")}
        </p>
      )}
    </section>
  );
}

function CapacityDelta({
  capacity,
  current,
  next,
}: {
  capacity: Dashboard["capacity"];
  current: ReconfigureInstanceValues;
  next: ReconfigureInstanceValues;
}) {
  const { t } = useTranslation();
  const rows = (
    [
      [
        "cpuMillicores",
        t("instanceUi.resource.cpu"),
        current.cpuCores * 1000,
        next.cpuCores * 1000,
      ],
      [
        "memoryBytes",
        t("instanceUi.resource.memory"),
        toBytes(current.memoryGiB),
        toBytes(next.memoryGiB),
      ],
      [
        "pids",
        t("instanceUi.resource.pids"),
        current.pidsLimit,
        next.pidsLimit,
      ],
      [
        "diskBytes",
        t("instanceUi.resource.disk"),
        toBytes(current.diskGiB),
        toBytes(next.diskGiB),
      ],
      [
        "inodes",
        t("instanceUi.resource.inodes"),
        current.inodeLimit,
        next.inodeLimit,
      ],
    ] as const
  ).flatMap(([key, label, before, after]) => {
    const value = capacity[key];
    if (!value || before === after) return [];
    // The dashboard total already counts this instance at its current value,
    // so the pool after the change swaps one for the other.
    const poolAfter = value.used - before + after;
    return [
      {
        key,
        label,
        before,
        after,
        poolAfter,
        usable: value.usable,
        fits: poolAfter <= value.usable,
      },
    ];
  });
  if (!rows.length) return null;
  return (
    <section className="rounded-md border border-border bg-muted/30 px-4 py-3">
      <p className="text-sm font-medium">
        {t("instanceUi.capacity.deltaTitle")}
      </p>
      <p className="mt-1 text-xs text-muted-foreground">
        {t("instanceUi.capacity.deltaHint")}
      </p>
      <dl className="mt-3 divide-y divide-border border-y border-border text-xs">
        {rows.map((row) => (
          <div
            key={row.key}
            className="grid gap-1 py-2 sm:grid-cols-[72px_1fr_auto] sm:items-center sm:gap-3"
          >
            <dt className="font-medium">{row.label}</dt>
            <dd className="m-0 font-mono tabular-nums text-muted-foreground">
              {formatCapacity(row.key, row.before)} →{" "}
              {formatCapacity(row.key, row.after)}
              <span className="ml-2">
                {t("instanceUi.capacity.pool")}
                <span
                  className={row.fits ? "text-foreground" : "text-destructive"}
                >
                  {formatCapacity(row.key, row.poolAfter)} /{" "}
                  {formatCapacity(row.key, row.usable)}
                </span>
              </span>
            </dd>
            <dd
              className={`m-0 font-medium ${row.fits ? "text-success" : "text-destructive"}`}
            >
              {row.fits
                ? t("instanceUi.capacity.allocatable")
                : t("instanceUi.capacity.exceeded")}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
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
