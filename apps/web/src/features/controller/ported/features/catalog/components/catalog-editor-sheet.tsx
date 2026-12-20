import { zodResolver } from "@hookform/resolvers/zod";
import { useEffect, useMemo, useState } from "react";
import { useForm, type Resolver } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { errorMessage } from "@/features/controller/ported/lib/api";
import {
  ConfirmDialog,
  FieldError,
} from "@/features/controller/ported/components/business";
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
import { useCatalogMutation } from "../hooks";
import { ProxyCheckButton } from "./proxy-check-button";
import {
  catalogPayload,
  deviceFingerprint,
  deviceSchema,
  imageSchema,
  proxySchema,
  prepareCatalogEditorValue,
  resourceFieldLabel,
  resourceSchema,
  type CatalogKind,
  type CatalogPayload,
  type FormValues,
} from "../schema";

export function CatalogEditorSheet({
  kind,
  mode,
  value,
  open,
  onClose,
}: {
  kind: CatalogKind;
  mode: "create" | "edit" | "clone";
  value: Record<string, unknown>;
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const mutation = useCatalogMutation();
  const isImage = kind === "images";
  const isResource = kind === "resource-profiles";
  const isDevice = kind === "device-profiles";
  const isProxy = kind === "proxy-profiles";
  const editingExisting = mode === "edit";
  const cloning = mode === "clone";
  const importingDiscoveredImage = isImage && Boolean(value.__candidate);
  const imageIdentityReadOnly = editingExisting || importingDiscoveredImage;
  const schema = useMemo(
    () =>
      isImage
        ? imageSchema
        : isResource
          ? resourceSchema
          : isDevice
            ? deviceSchema
            : proxySchema,
    [isImage, isResource, isDevice],
  );
  const editorValue = useMemo(
    () => prepareCatalogEditorValue(kind, mode, value),
    [kind, mode, value],
  );
  const form = useForm<FormValues>({
    resolver: zodResolver(schema) as unknown as Resolver<FormValues>,
    defaultValues: editorValue as FormValues,
    mode: "onChange",
  });
  const [pendingPayload, setPendingPayload] = useState<CatalogPayload | null>(
    null,
  );
  const proxyMode = form.watch("mode");
  const proxyHost = form.watch("host") as string | undefined;
  const proxyPort = form.watch("port") as string | number | undefined;
  const itemLabel = isImage
    ? t("catalog.editor.itemImage")
    : isResource
      ? t("catalog.editor.itemSpec")
      : isDevice
        ? t("catalog.editor.itemDevice")
        : t("catalog.editor.itemNetwork");
  const named = isImage || isResource || isDevice;
  const itemName = named ? String(value.name || "") : String(value.id || "");

  useEffect(() => {
    form.reset(editorValue as FormValues);
    setPendingPayload(null);
  }, [editorValue, form]);

  const submit = (fields: FormValues) => {
    setPendingPayload(catalogPayload(kind, fields));
  };

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) onClose();
        }}
        className="max-w-3xl"
      >
        <DialogContent className="p-0">
          <DialogHeader className="flex flex-row items-start justify-between gap-4">
            <div>
              <DialogTitle>
                {editingExisting
                  ? t("catalog.editor.editTitle", {
                      item: itemLabel,
                      name: itemName,
                    })
                  : cloning
                    ? t("catalog.editor.cloneTitle", {
                        item: itemLabel,
                        name: itemName,
                      })
                    : t("catalog.editor.createTitle", { item: itemLabel })}
              </DialogTitle>
              <DialogDescription>
                {isImage
                  ? importingDiscoveredImage
                    ? t("catalog.editor.importHint")
                    : t("catalog.editor.imageHint")
                  : isResource
                    ? t("catalog.editor.specHint")
                    : isDevice
                      ? t("catalog.editor.deviceHint")
                      : t("catalog.editor.networkHint")}
                {cloning &&
                  (isResource
                    ? t("catalog.editor.cloneSpecNote")
                    : t("catalog.editor.cloneNote", {
                        field: isImage
                          ? t("catalog.editor.imageName")
                          : t("catalog.editor.profileName"),
                      }))}
              </DialogDescription>
            </div>
            <DialogClose />
          </DialogHeader>
          <DialogBody>
            <form
              id="catalog-editor-form"
              className="grid gap-5 px-5 py-5 md:grid-cols-2"
              onSubmit={form.handleSubmit(submit)}
            >
              {named && <input type="hidden" {...form.register("id")} />}
              {isProxy && (
                <>
                  <Field
                    label={t("catalog.editor.profileName")}
                    htmlFor="catalog-proxy-name"
                    error={form.formState.errors.name?.message}
                    description={t("catalog.editor.nameHint")}
                  >
                    <Input
                      id="catalog-proxy-name"
                      autoFocus
                      placeholder={t("catalog.editor.proxyNamePlaceholder")}
                      {...form.register("name")}
                    />
                  </Field>
                  <Field
                    label={t("catalog.editor.idLabel")}
                    htmlFor="catalog-id"
                    error={form.formState.errors.id?.message}
                    description={t("catalog.editor.idHint")}
                  >
                    <Input id="catalog-id" readOnly {...form.register("id")} />
                  </Field>
                </>
              )}
              {named && (
                <Field
                  label={
                    isImage
                      ? t("catalog.editor.imageName")
                      : isDevice
                        ? t("catalog.editor.deviceName")
                        : t("catalog.editor.modelName")
                  }
                  htmlFor="catalog-name"
                  error={form.formState.errors.name?.message}
                >
                  <Input
                    id="catalog-name"
                    autoFocus
                    placeholder={
                      isImage
                        ? t("catalog.editor.imageNamePlaceholder")
                        : isDevice
                          ? t("catalog.editor.deviceNamePlaceholder")
                          : t("catalog.editor.modelNamePlaceholder")
                    }
                    {...form.register("name")}
                  />
                </Field>
              )}
              {isImage && (
                <>
                  <Field
                    label={t("catalog.editor.androidRelease")}
                    htmlFor="catalog-android-release"
                    error={form.formState.errors.androidRelease?.message}
                  >
                    <Input
                      id="catalog-android-release"
                      readOnly={imageIdentityReadOnly}
                      className="read-only:bg-muted read-only:text-muted-foreground"
                      {...form.register("androidRelease")}
                    />
                  </Field>
                  <Field
                    label={t("catalog.editor.apiLevel")}
                    htmlFor="catalog-api-level"
                    error={form.formState.errors.apiLevel?.message}
                  >
                    <Input
                      id="catalog-api-level"
                      type="number"
                      readOnly={imageIdentityReadOnly}
                      className="read-only:bg-muted read-only:text-muted-foreground"
                      {...form.register("apiLevel")}
                    />
                  </Field>
                  <Field
                    className="md:col-span-2"
                    label={t("catalog.editor.identityLayer")}
                    description={t("catalog.editor.identityLayerHint")}
                  >
                    <label className="flex items-center gap-2 text-sm">
                      <Checkbox {...form.register("hasIdentityLayer")} />
                      <span>{t("catalog.editor.hasIdentityLayer")}</span>
                    </label>
                  </Field>
                  <Field
                    className="md:col-span-2"
                    label={t("catalog.editor.pinnedDigest")}
                    htmlFor="catalog-image-digest"
                    error={form.formState.errors.imageDigest?.message}
                  >
                    <Input
                      id="catalog-image-digest"
                      readOnly={imageIdentityReadOnly}
                      className="read-only:bg-muted read-only:text-muted-foreground"
                      {...form.register("imageDigest")}
                    />
                  </Field>
                  <Field label={t("catalog.editor.architecture")}>
                    <Select {...form.register("architecture")}>
                      <option value="amd64">amd64</option>
                      <option value="arm64">arm64</option>
                    </Select>
                  </Field>
                  <Field
                    label={t("catalog.editor.minimumKernel")}
                    htmlFor="catalog-minimum-kernel"
                  >
                    <Input
                      id="catalog-minimum-kernel"
                      readOnly={imageIdentityReadOnly}
                      className="read-only:bg-muted read-only:text-muted-foreground"
                      {...form.register("minimumKernel")}
                    />
                  </Field>
                </>
              )}
              {isResource && (
                <>
                  <div className="md:col-span-2">
                    <h3 className="text-sm font-semibold">
                      {t("catalog.editor.appearanceTitle")}
                    </h3>
                    <p className="mt-1 text-xs leading-5 text-muted-foreground">
                      {t("catalog.editor.appearanceHint")}
                    </p>
                  </div>
                  {(
                    [
                      ["width", 1],
                      ["height", 1],
                      ["dpi", 1],
                      ["fps", 1],
                    ] as const
                  ).map(([name, step]) => (
                    <Field
                      key={name}
                      label={resourceFieldLabel(name)}
                      error={fieldError(form, name)}
                    >
                      <Input
                        type="number"
                        min={step}
                        step={step}
                        {...form.register(name as keyof FormValues)}
                      />
                    </Field>
                  ))}
                  <Field label={t("catalog.editor.gpuMode")}>
                    <Select {...form.register("gpuMode")}>
                      <option value="guest">{t("catalog.editor.gpuGuest")}</option>
                      <option value="host">{t("catalog.editor.gpuHost")}</option>
                    </Select>
                  </Field>
                  <div className="md:col-span-2 border-t border-border pt-5">
                    <h3 className="text-sm font-semibold">
                      {t("catalog.editor.capacityTitle")}
                    </h3>
                    <p className="mt-1 text-xs leading-5 text-muted-foreground">
                      {t("catalog.editor.capacityHint")}
                    </p>
                  </div>
                  {(
                    [
                      ["cpuCores", 1],
                      ["memoryGiB", 0.25],
                      ["swapGiB", 0.25],
                      ["pidsLimit", 1],
                      ["diskGiB", 0.25],
                      ["inodeLimit", 1],
                    ] as const
                  ).map(([name, step]) => (
                    <Field
                      key={name}
                      label={resourceFieldLabel(name)}
                      error={fieldError(form, name)}
                    >
                      <Input
                        type="number"
                        min={step}
                        step={step}
                        {...form.register(name as keyof FormValues)}
                      />
                    </Field>
                  ))}
                </>
              )}
              {isDevice && <DeviceFields form={form} />}
              {isProxy && (
                <>
                  <Field label={t("catalog.editor.proxyMode")} htmlFor="proxy-mode">
                    <Select id="proxy-mode" {...form.register("mode")}>
                      <option value="none">{t("catalog.editor.modeNone")}</option>
                      <option value="http">{t("catalog.editor.modeHttp")}</option>
                      <option value="socks5">
                        {t("catalog.editor.modeSocks5")}
                      </option>
                    </Select>
                  </Field>
                  {(proxyMode === "http" || proxyMode === "socks5") && (
                    <>
                      <Field
                        label={t("catalog.editor.proxyHost")}
                        htmlFor="proxy-host"
                        error={form.formState.errors.host?.message}
                      >
                        <Input
                          id="proxy-host"
                          placeholder="proxy.example.com"
                          autoComplete="off"
                          {...form.register("host")}
                        />
                      </Field>
                      <Field
                        label={t("catalog.editor.port")}
                        htmlFor="proxy-port"
                        error={form.formState.errors.port?.message}
                      >
                        <Input
                          id="proxy-port"
                          type="number"
                          min={1}
                          max={65535}
                          placeholder={proxyMode === "socks5" ? "1080" : "3128"}
                          {...form.register("port")}
                        />
                      </Field>
                      <Field
                        className="md:col-span-2"
                        label={t("catalog.editor.bypassHosts")}
                        htmlFor="proxy-bypass-hosts"
                        error={form.formState.errors.bypassHosts?.message}
                        description={t("catalog.editor.bypassHint")}
                      >
                        <Input
                          id="proxy-bypass-hosts"
                          placeholder="localhost, *.internal.example.com"
                          {...form.register("bypassHosts")}
                        />
                      </Field>
                    </>
                  )}
                  {proxyMode === "none" && (
                    <p className="self-end rounded-md bg-secondary px-3 py-2.5 text-sm text-muted-foreground">
                      {t("catalog.editor.directHint")}
                    </p>
                  )}
                  {/* Checking before saving is the point: a profile that does
                      not carry traffic cuts its instances off, and the router
                      fails closed rather than falling back to a direct exit. */}
                  <div className="md:col-span-2">
                    <ProxyCheckButton
                      input={{
                        mode:
                          (proxyMode as "none" | "http" | "socks5") ?? "none",
                        host: proxyHost?.trim() || undefined,
                        port: proxyPort ? Number(proxyPort) : undefined,
                      }}
                      label={t("catalog.editor.testConnection")}
                      showEgress
                    />
                  </div>
                </>
              )}
              <Field label={t("common.status")} htmlFor="catalog-status">
                <Select id="catalog-status" {...form.register("status")}>
                  {!isImage && !isResource ? (
                    <>
                      <option value="enabled">{t("status.enabled")}</option>
                      <option value="disabled">{t("status.disabled")}</option>
                    </>
                  ) : (
                    <>
                      <option value="approved">{t("status.approved")}</option>
                      {isImage && (
                        <option value="testing">{t("status.testing")}</option>
                      )}
                      <option value="deprecated">
                        {t("status.deprecated")}
                      </option>
                      <option value="blocked">{t("status.blocked")}</option>
                    </>
                  )}
                </Select>
              </Field>
            </form>
            {mutation.isError && (
              <Alert variant="destructive" className="mx-5 mb-5">
                {errorMessage(mutation.error)}
              </Alert>
            )}
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {t("common.cancel")}
            </Button>
            <Button
              type="submit"
              form="catalog-editor-form"
              disabled={mutation.isPending || !form.formState.isValid}
            >
              {mutation.isPending
                ? t("common.saving")
                : cloning
                  ? t("catalog.createCopy")
                  : t("common.save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {pendingPayload && (
        <ConfirmDialog
          open
          exact={false}
          title={
            cloning
              ? t("catalog.editor.confirmCloneTitle", { item: itemLabel })
              : t("catalog.editor.confirmSaveTitle", { item: itemLabel })
          }
          // Every catalog kind carries a name now, network profiles included.
          target={String(pendingPayload.name ?? t("catalog.newEntry"))}
          impact={
            <div className="space-y-3">
              <p>
                {cloning
                  ? t("catalog.editor.confirmCloneImpact", { item: itemLabel })
                  : t("catalog.editor.confirmSaveImpact", { item: itemLabel })}
              </p>
              {kind === "proxy-profiles" && (
                <p className="text-sm text-muted-foreground">
                  {t("catalog.editor.currentStatus", {
                    status:
                      pendingPayload.status === "enabled"
                        ? t("status.enabled")
                        : t("status.disabled"),
                  })}
                </p>
              )}
            </div>
          }
          confirmLabel={
            cloning
              ? t("catalog.editor.confirmClone")
              : t("catalog.editor.confirmSave")
          }
          busy={mutation.isPending}
          error={mutation.error}
          onClose={() => setPendingPayload(null)}
          onConfirm={() =>
            mutation.mutate(
              { kind, payload: pendingPayload },
              {
                onSuccess: () => {
                  setPendingPayload(null);
                  onClose();
                },
              },
            )
          }
        />
      )}
    </>
  );
}

/**
 * Every value here reaches Android as a boot property, and reDroid truncates
 * one at the first space with no escape available. The form therefore refuses
 * spaces rather than silently shipping a truncated model, and the live
 * fingerprint below lets an operator compare against a real device's getprop
 * output before saving.
 */
function DeviceFields({
  form,
}: {
  form: ReturnType<typeof useForm<FormValues>>;
}) {
  const { t } = useTranslation();
  const watched = form.watch();
  return (
    <>
      <div className="md:col-span-2 border-t border-border pt-5">
        <h3 className="text-sm font-semibold">{t("catalog.device.bodyTitle")}</h3>
        <p className="mt-1 text-xs leading-5 text-muted-foreground">
          {t("catalog.device.bodyHint")}
        </p>
      </div>
      {(
        [
          ["brand", "catalog.device.brand", "samsung"],
          ["manufacturer", "catalog.device.manufacturer", "samsung"],
          ["model", "catalog.device.model", "SM-S928B"],
          ["device", "catalog.device.device", "e3q"],
          ["productName", "catalog.device.productName", "e3qxxx"],
          ["androidRelease", "catalog.device.androidRelease", "14"],
          ["buildId", "catalog.device.buildId", "UP1A.231005.007"],
          ["incremental", "catalog.device.incremental", "S928BXXU1AXBA"],
          ["securityPatch", "catalog.device.securityPatch", "2025-09-01"],
        ] as const
      ).map(([name, labelKey, placeholder]) => (
        <Field key={name} label={t(labelKey)} error={fieldError(form, name)}>
          <Input
            placeholder={placeholder}
            {...form.register(name as keyof FormValues)}
          />
        </Field>
      ))}
      <Field
        className="md:col-span-2"
        label={t("catalog.device.fingerprint")}
        description={t("catalog.device.fingerprintHint")}
      >
        <code className="block break-all rounded-md border border-border bg-muted px-3 py-2 text-xs">
          {deviceFingerprint(watched)}
        </code>
      </Field>
      <div className="md:col-span-2 border-t border-border pt-5">
        <h3 className="text-sm font-semibold">
          {t("catalog.device.uniqueTitle")}
        </h3>
        <p className="mt-1 text-xs leading-5 text-muted-foreground">
          {t("catalog.device.uniqueHint")}
        </p>
      </div>
      <Field
        label={t("catalog.device.serialCharset")}
        htmlFor="device-serial-charset"
      >
        <Select id="device-serial-charset" {...form.register("serialCharset")}>
          <option value="alnum-upper">{t("catalog.device.serialAlnum")}</option>
          <option value="hex-upper">{t("catalog.device.serialHex")}</option>
          <option value="digits">{t("catalog.device.serialDigits")}</option>
        </Select>
      </Field>
      <Field
        label={t("catalog.device.serialLength")}
        error={fieldError(form, "serialLength")}
      >
        <Input
          type="number"
          min={6}
          max={24}
          {...form.register("serialLength")}
        />
      </Field>
      <Field
        label={t("catalog.device.macPrefix")}
        error={fieldError(form, "macPrefix")}
        description={t("catalog.device.macHint")}
      >
        <Input placeholder="a4:50:46" {...form.register("macPrefix")} />
      </Field>
      <div className="md:col-span-2 border-t border-border pt-5">
        <h3 className="text-sm font-semibold">{t("catalog.device.socTitle")}</h3>
      </div>
      {(
        [
          ["socManufacturer", "catalog.device.socManufacturer", "Qualcomm"],
          ["socModel", "catalog.device.socModel", "SM8650"],
          ["board", "catalog.device.board", "sun"],
          ["platform", "catalog.device.platform", "pineapple"],
          ["hardware", "catalog.device.hardware", "shiba"],
        ] as const
      ).map(([name, labelKey, placeholder]) => (
        <Field key={name} label={t(labelKey)} error={fieldError(form, name)}>
          <Input
            placeholder={placeholder}
            {...form.register(name as keyof FormValues)}
          />
        </Field>
      ))}
    </>
  );
}

function Field({
  label,
  htmlFor,
  error,
  description,
  className,
  children,
}: {
  label: string;
  htmlFor?: string;
  error?: string;
  description?: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={`space-y-2 ${className || ""}`}>
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {description && (
        <p className="text-xs leading-5 text-muted-foreground">{description}</p>
      )}
      <FieldError message={error} />
    </div>
  );
}

function fieldError(
  form: ReturnType<typeof useForm<FormValues>>,
  name: string,
) {
  const error = (form.formState.errors as Record<string, { message?: string }>)[
    name
  ];
  return error?.message;
}
