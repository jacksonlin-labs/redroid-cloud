import type { ColumnDef } from "@tanstack/react-table";
import { Ban, Copy, Pencil, RotateCcw, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import i18n from "@/i18n";
import {
  DataTable,
  Status,
} from "@/features/controller/ported/components/business";
import { Button } from "@/features/controller/ported/components/ui";
import type {
  DeviceProfile,
  ImageProfile,
  ProxyProfile,
  ResourceProfile,
} from "@/features/controller/ported/lib/api";
import type { CatalogKind } from "../schema";
import { defaultBootProfile, deviceFingerprint } from "../schema";
import { ProxyCheckButton } from "./proxy-check-button";

type CatalogRow = ImageProfile | ResourceProfile | ProxyProfile | DeviceProfile;

export function CatalogTable({
  kind,
  rows,
  onEdit,
  onClone,
  onDelete,
  onDeleteProfile,
  onStatusChange,
  canCreate,
  canUpdate,
  imageReferences,
}: {
  kind: CatalogKind;
  rows: CatalogRow[];
  onEdit: (value: Record<string, unknown>) => void;
  onClone: (value: Record<string, unknown>) => void;
  onDelete: (value: ImageProfile) => void;
  /**
   * Network and hardware profiles are both deletable when nothing references
   * them; images have their own dialog because a used image can never be
   * removed. One handler covers both kinds.
   */
  onDeleteProfile?: (value: ProxyProfile | ResourceProfile) => void;
  onStatusChange?: (
    value: ImageProfile,
    status: ImageProfile["status"],
  ) => void;
  canCreate: boolean;
  canUpdate: boolean;
  /**
   * Local image references by digest ("sha256:..."), so a published image can
   * be named by the tag it came from instead of by its hash.
   */
  imageReferences?: ReadonlyMap<string, string>;
}) {
  const { t } = useTranslation();
  const copy = catalogTableCopy(kind, t);
  const columns = [
    {
      header: copy.identityLabel,
      accessorKey: "id",
      cell: ({ row }) => {
        const item = row.original;
        const name = catalogDisplayName(kind, item);
        return (
          <div>
            <strong className="block text-sm">{name}</strong>
            {kind === "proxy-profiles" || kind === "images" ? (
              <code className="mt-1 block text-xs text-muted-foreground">
                {item.id}
              </code>
            ) : null}
          </div>
        );
      },
    },
    {
      header: copy.summaryLabel,
      cell: ({ row }) => (
        <CatalogSummary
          kind={kind}
          value={row.original}
          imageReferences={imageReferences}
        />
      ),
    },
    {
      header: copy.statusLabel,
      accessorKey: "status",
      cell: ({ row }) => <Status value={row.original.status} />,
    },
    {
      header: t("catalog.actions"),
      id: "actions",
      enableSorting: false,
      cell: ({ row }) => {
        const value = row.original as unknown as Record<string, unknown>;
        const rowName =
          "name" in row.original
            ? row.original.name || row.original.id
            : row.original.id;
        return (
          <div className="flex items-center gap-2">
            {canCreate && kind !== "images" ? (
              <Button
                variant="outline"
                size="icon"
                aria-label={t("catalog.cloneAction", { name: rowName })}
                title={t("catalog.cloneAction", { name: rowName })}
                onClick={() => onClone(value)}
              >
                <Copy aria-hidden="true" className="h-4 w-4" />
              </Button>
            ) : null}
            {canUpdate ? (
              <Button
                variant="outline"
                size="icon"
                aria-label={t("catalog.editAction", { name: rowName })}
                title={t("catalog.editAction", { name: rowName })}
                onClick={() => onEdit(value)}
              >
                <Pencil aria-hidden="true" className="h-4 w-4" />
              </Button>
            ) : null}
            {(kind === "proxy-profiles" || kind === "resource-profiles") &&
            canUpdate &&
            onDeleteProfile ? (
              <Button
                variant="outline"
                size="icon"
                aria-label={t("catalog.deleteAction", {
                  name: catalogDisplayName(kind, row.original),
                })}
                title={t("catalog.deleteAction", {
                  name: catalogDisplayName(kind, row.original),
                })}
                onClick={() =>
                  onDeleteProfile(
                    row.original as ProxyProfile | ResourceProfile,
                  )
                }
              >
                <Trash2 aria-hidden="true" className="h-4 w-4" />
              </Button>
            ) : null}
            {kind === "images" && canUpdate && onStatusChange ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  onStatusChange(
                    row.original as ImageProfile,
                    (row.original as ImageProfile).status === "blocked"
                      ? "approved"
                      : "blocked",
                  )
                }
              >
                {(row.original as ImageProfile).status === "blocked" ? (
                  <>
                    <RotateCcw aria-hidden="true" className="h-4 w-4" />
                    {t("catalog.restore")}
                  </>
                ) : (
                  <>
                    <Ban aria-hidden="true" className="h-4 w-4" />
                    {t("catalog.disable")}
                  </>
                )}
              </Button>
            ) : null}
            {kind === "images" && canUpdate ? (
              <Button
                variant="outline"
                size="icon"
                aria-label={t("catalog.deleteAction", { name: rowName })}
                title={
                  !canDeleteCatalogImage(row.original as ImageProfile)
                    ? t("catalog.deleteBlockedTitle")
                    : t("catalog.deleteAction", { name: rowName })
                }
                onClick={() => onDelete(row.original as ImageProfile)}
              >
                <Trash2 aria-hidden="true" className="h-4 w-4" />
              </Button>
            ) : null}
            {/* Last on the row on purpose: this one grows when the result comes
                back, and a widening control in the middle shifts every icon
                after it. */}
            {kind === "proxy-profiles" ? (
              <ProxyCheckButton
                input={proxyCheckInput(row.original as ProxyProfile)}
                label={t("catalog.check")}
              />
            ) : null}
          </div>
        );
      },
    },
  ] satisfies ColumnDef<CatalogRow, unknown>[];
  return (
    <DataTable
      label={copy.tableLabel}
      data={rows}
      columns={columns}
      getRowId={(row) => row.id}
    />
  );
}

/**
 * A disabled profile is still probed on request: "is the upstream back yet" is
 * exactly the question asked before re-enabling one.
 */
export function proxyCheckInput(profile: ProxyProfile) {
  return {
    mode: profile.mode,
    host: profile.config.host,
    port: profile.config.port,
  };
}

export function catalogDisplayName(kind: CatalogKind, item: CatalogRow) {
  if (kind === "images")
    return (item as ImageProfile).name || i18n.t("catalog.unnamedImage");
  if (kind === "resource-profiles")
    return (item as ResourceProfile).name || i18n.t("catalog.unnamedModel");
  if (kind === "device-profiles")
    return (item as DeviceProfile).name || i18n.t("catalog.unnamedDevice");
  return (item as ProxyProfile).name || item.id;
}

/**
 * The tag a published image came from, found by digest among the images on the
 * host. A digest is what the catalog pins, but nobody can tell two hashes
 * apart; the tag is what an operator recognises.
 */
export function imageReferenceFor(
  image: ImageProfile,
  references?: ReadonlyMap<string, string>,
) {
  return references?.get(digestOf(image.imageDigest));
}

export function digestOf(reference: string) {
  const at = reference.lastIndexOf("@");
  return at === -1 ? reference : reference.slice(at + 1);
}

function digestRepository(reference: string) {
  const at = reference.lastIndexOf("@");
  const digest = digestOf(reference);
  const short = digest.replace(/^sha256:/, "").slice(0, 12);
  return at === -1 ? short : `${reference.slice(0, at)}@${short}`;
}

export function canDeleteCatalogImage(image: ImageProfile) {
  return image.instanceCount === 0;
}

function catalogTableCopy(
  kind: CatalogKind,
  t: (key: string) => string,
) {
  if (kind === "images")
    return {
      tableLabel: t("catalog.table.imagesLabel"),
      identityLabel: t("catalog.table.imageName"),
      summaryLabel: t("catalog.table.imageId"),
      statusLabel: t("catalog.filter.admission"),
    };
  if (kind === "resource-profiles")
    return {
      tableLabel: t("catalog.table.specsLabel"),
      identityLabel: t("catalog.table.model"),
      summaryLabel: t("catalog.table.deviceParams"),
      statusLabel: t("catalog.filter.admission"),
    };
  if (kind === "proxy-profiles")
    return {
      tableLabel: t("catalog.table.networksLabel"),
      identityLabel: t("catalog.table.profileName"),
      summaryLabel: t("catalog.table.accessMode"),
      statusLabel: t("catalog.filter.usage"),
    };
  return {
    tableLabel: t("catalog.table.devicesLabel"),
    identityLabel: t("catalog.table.devicesLabel"),
    summaryLabel: t("catalog.table.bodyId"),
    statusLabel: t("catalog.filter.admission"),
  };
}

function CatalogSummary({
  kind,
  value,
  imageReferences,
}: {
  kind: CatalogKind;
  value: CatalogRow;
  imageReferences?: ReadonlyMap<string, string>;
}) {
  const { t } = useTranslation();
  if (kind === "images") {
    const image = value as ImageProfile;
    const reference = imageReferenceFor(image, imageReferences);
    return (
      <div className="min-w-64">
        <strong className="block break-all" title={image.imageDigest}>
          {reference ?? digestRepository(image.imageDigest)}
        </strong>
        <span className="mt-1 block text-sm text-muted-foreground">
          Android {image.androidRelease} / API {image.apiLevel}
          {reference ? "" : t("catalog.table.missingLocal")}
        </span>
      </div>
    );
  }
  if (kind === "resource-profiles") {
    const resource = value as ResourceProfile;
    const boot = resource.bootProfile ?? defaultBootProfile;
    return (
      <div>
        <strong>
          {boot.width} × {boot.height} · {boot.dpi} DPI · {boot.fps} FPS
        </strong>
        <small className="mt-1 block text-sm text-muted-foreground">
          {t("catalog.table.resourceSummary", {
            gpu:
              boot.gpuMode === "host"
                ? t("catalog.table.hostGpu")
                : t("catalog.table.guestGpu"),
            cores: formatCpuCores(resource.cpuMillicores),
            memory: (resource.memoryBytes / 2 ** 30).toFixed(1),
            disk: (resource.diskBytes / 2 ** 30).toFixed(1),
          })}
        </small>
      </div>
    );
  }
  if (kind === "device-profiles") {
    const spec = (value as DeviceProfile).spec;
    return (
      <div className="min-w-64">
        <strong>
          {spec.manufacturer} {spec.model}
        </strong>
        <small className="mt-1 block text-sm text-muted-foreground">
          {t("catalog.table.deviceSummary", {
            android: spec.androidRelease,
            patch: spec.securityPatch,
            serial: spec.serialLength,
          })}
        </small>
        <code className="mt-1 block max-w-xl break-all text-xs text-muted-foreground">
          {deviceFingerprint(spec)}
        </code>
      </div>
    );
  }
  const proxy = value as ProxyProfile;
  const proxied = proxy.mode === "http" || proxy.mode === "socks5";
  const modeLabel =
    proxy.mode === "http"
      ? t("catalog.editor.modeHttp")
      : proxy.mode === "socks5"
        ? t("catalog.editor.modeSocks5")
        : t("catalog.editor.modeNone");
  return (
    <div>
      <strong>{modeLabel}</strong>
      <small className="mt-1 block text-sm text-muted-foreground">
        {proxied
          ? `${proxy.config.host}:${proxy.config.port}`
          : t("catalog.table.directNet")}
      </small>
      {proxied && proxy.config.bypassHosts?.length ? (
        <small className="mt-1 block text-xs text-muted-foreground">
          {t("catalog.table.bypass", {
            hosts: proxy.config.bypassHosts.join(", "),
          })}
        </small>
      ) : null}
    </div>
  );
}

function formatCpuCores(millicores: number) {
  return (millicores / 1000).toLocaleString(
    i18n.language === "en" ? "en-US" : "zh-CN",
    {
      maximumFractionDigits: 2,
    },
  );
}
