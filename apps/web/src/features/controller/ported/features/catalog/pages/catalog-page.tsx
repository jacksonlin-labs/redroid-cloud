import { Plus } from "lucide-react";
import { PERMISSIONS } from "@redroid/shared";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useSearchParams } from "react-router-dom";
import {
  Button,
  TabsList,
  TabsTrigger,
} from "@/features/controller/ported/components/ui";
import {
  Empty,
  ErrorState,
  Loading,
  CollectionToolbar,
  ConfirmDialog,
  PageHeader,
} from "@/features/controller/ported/components/business";
import {
  useCatalogImageDeleteMutation,
  useCatalogQuery,
  useImageCandidatesQuery,
  useImageStatusMutation,
  useProxyProfileDeleteMutation,
  useResourceProfileDeleteMutation,
} from "../hooks";
import type { CatalogKind } from "../schema";
import { candidateToImageForm, defaultBootProfile } from "../schema";
import { CatalogEditorSheet } from "../components/catalog-editor-sheet";
import { CatalogImageDeleteDialog } from "../components/catalog-image-delete-dialog";
import { CatalogTable, digestOf } from "../components/catalog-table";
import { useInstancesQuery } from "@/features/controller/ported/features/instances/hooks";
import { ImageLibraryTable } from "../components/image-library";
import { RedroidVersionTable } from "../components/redroid-image-library";
import { usePermission } from "@/features/controller/ported/session";
import type {
  DeviceProfile,
  ImageCandidate,
  ImageProfile,
  ProxyProfile,
  ResourceProfile,
} from "@/features/controller/ported/lib/api";

type CatalogEditorState = {
  mode: "create" | "edit" | "clone";
  value: Record<string, unknown>;
};

type CatalogRow = ImageProfile | ResourceProfile | ProxyProfile | DeviceProfile;

export function filterCatalogRows(
  kind: CatalogKind,
  rows: CatalogRow[],
  query: string,
  status: string,
  mode: string,
) {
  const normalizedQuery = query.trim().toLowerCase();
  return rows.filter((row) => {
    if (status !== "all" && row.status !== status) return false;
    if (
      kind === "proxy-profiles" &&
      mode !== "all" &&
      (row as ProxyProfile).mode !== mode
    )
      return false;
    return (
      !normalizedQuery ||
      JSON.stringify(row).toLowerCase().includes(normalizedQuery)
    );
  });
}

export function CatalogPage() {
  const { t } = useTranslation();
  const canDiscover = usePermission(PERMISSIONS.CATALOG_IMAGE_DISCOVER);
  const canPull = usePermission(PERMISSIONS.CATALOG_IMAGE_PULL);
  const canCreateImage = usePermission(PERMISSIONS.CATALOG_IMAGE_CREATE);
  const canUpdateImage = usePermission(PERMISSIONS.CATALOG_IMAGE_UPDATE);
  const canCreateSpec = usePermission(PERMISSIONS.CATALOG_SPEC_CREATE);
  const canUpdateSpec = usePermission(PERMISSIONS.CATALOG_SPEC_UPDATE);
  const canCreateNetwork = usePermission(PERMISSIONS.CATALOG_NETWORK_CREATE);
  const canUpdateNetwork = usePermission(PERMISSIONS.CATALOG_NETWORK_UPDATE);
  // Device profiles carry their own permission: choosing which phone an
  // instance claims to be is a different decision from sizing it.
  const canEditDevice = usePermission(PERMISSIONS.CATALOG_DEVICE_UPDATE);
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const catalog = useCatalogQuery();
  const kind: CatalogKind =
    location.pathname === "/resources/specs"
      ? "resource-profiles"
      : location.pathname === "/resources/networks"
        ? "proxy-profiles"
        : location.pathname === "/resources/devices"
          ? "device-profiles"
          : "images";
  const [editor, setEditor] = useState<CatalogEditorState | null>(null);
  const [imageToDelete, setImageToDelete] = useState<ImageProfile | null>(null);
  const [statusChange, setStatusChange] = useState<{
    image: ImageProfile;
    status: ImageProfile["status"];
  } | null>(null);
  const [networkToDelete, setNetworkToDelete] = useState<ProxyProfile | null>(
    null,
  );
  const deleteImage = useCatalogImageDeleteMutation();
  const [specToDelete, setSpecToDelete] = useState<ResourceProfile | null>(
    null,
  );
  const deleteNetwork = useProxyProfileDeleteMutation();
  const deleteSpec = useResourceProfileDeleteMutation();
  const changeImageStatus = useImageStatusMutation();
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [modeFilter, setModeFilter] = useState("all");
  const imageView = imageViewFromSearch(searchParams.get("view"));
  const showVersions = kind === "images" && imageView === "versions";
  const showLibrary =
    kind === "images" && (imageView === "stock" || imageView === "builds");
  const showPublished = kind === "images" && imageView === "published";
  const candidates = useImageCandidatesQuery(canDiscover && showPublished);
  const imageReferences = useMemo(() => {
    const references = new Map<string, string>();
    for (const candidate of candidates.data?.candidates ?? []) {
      const digest = digestOf(candidate.digest);
      if (digest && !references.has(digest))
        references.set(digest, candidate.reference);
    }
    return references;
  }, [candidates.data]);
  const referencingInstances = useInstancesQuery(imageToDelete != null);

  useEffect(() => {
    setQuery("");
    setStatusFilter("all");
    setModeFilter("all");
  }, [kind]);

  if (catalog.isPending) return <Loading label={t("catalog.loading")} />;
  if (catalog.isError)
    return (
      <ErrorState error={catalog.error} retry={() => void catalog.refetch()} />
    );
  const rows: CatalogRow[] =
    kind === "images"
      ? catalog.data.images
      : kind === "resource-profiles"
        ? catalog.data.resourceProfiles
        : kind === "device-profiles"
          ? catalog.data.deviceProfiles
          : catalog.data.proxyProfiles;
  const filteredRows = filterCatalogRows(
    kind,
    rows,
    query,
    statusFilter,
    modeFilter,
  );
  const copy = catalogKindCopy(kind, t);
  const canCreate =
    kind === "images"
      ? canCreateImage
      : kind === "resource-profiles"
        ? canCreateSpec
        : kind === "device-profiles"
          ? canEditDevice
          : canCreateNetwork;
  const canUpdate =
    kind === "images"
      ? canUpdateImage
      : kind === "resource-profiles"
        ? canUpdateSpec
        : kind === "device-profiles"
          ? canEditDevice
          : canUpdateNetwork;
  const openImageImport = (source: ImageCandidate) =>
    setEditor({ mode: "create", value: candidateToImageForm(source) });
  const changeImageView = (view: ImageView) => {
    const next = new URLSearchParams(searchParams);
    next.set("view", view);
    setEditor(null);
    setStatusFilter("all");
    setSearchParams(next, { replace: true });
  };
  const resetFilters = () => {
    setQuery("");
    setStatusFilter("all");
    setModeFilter("all");
  };
  const toolbarFilters = [
    {
      id: "status",
      title: showVersions
        ? t("catalog.filter.download")
        : kind === "proxy-profiles"
          ? t("catalog.filter.usage")
          : t("catalog.filter.admission"),
      value: statusFilter,
      defaultValue: "all",
      options: showVersions
        ? redroidDownloadFilterOptions(t)
        : showLibrary
          ? imageLibraryStatusFilterOptions(t)
          : kind === "proxy-profiles"
            ? networkStatusFilterOptions(t)
            : catalogStatusFilterOptions(t),
      onValueChange: setStatusFilter,
    },
    ...(kind === "proxy-profiles"
      ? [
          {
            id: "mode",
            title: t("catalog.filter.accessMode"),
            value: modeFilter,
            defaultValue: "all",
            options: networkModeFilterOptions(t),
            onValueChange: setModeFilter,
          },
        ]
      : []),
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title={kind === "images" ? t("nav.images") : copy.pageTitle}
        description={
          kind === "images"
            ? imageViewDescription(imageView, t)
            : copy.description
        }
        breadcrumbs={[
          { label: t("common.home"), to: "/" },
          { label: t("nav.resourceManagement") },
          { label: kind === "images" ? t("nav.images") : copy.pageTitle },
        ]}
        actions={
          canCreate && (kind !== "images" || showPublished) ? (
            <Button
              className="shrink-0 px-3"
              onClick={() =>
                setEditor({
                  mode: "create",
                  value:
                    kind === "resource-profiles"
                      ? {
                          id: "",
                          name: "",
                          cpuMillicores: 2000,
                          memoryBytes: 3 * 2 ** 30,
                          memorySwapBytes: 3 * 2 ** 30,
                          pidsLimit: 4096,
                          diskBytes: 5 * 2 ** 30,
                          inodeLimit: 1_000_000,
                          bootProfile: defaultBootProfile,
                          status: "approved",
                        }
                      : {},
                })
              }
            >
              <Plus aria-hidden="true" className="h-4 w-4" />
              {copy.createLabel}
            </Button>
          ) : null
        }
      />
      {kind === "images" ? (
        <TabsList aria-label={t("catalog.tab.aria")}>
          <TabsTrigger
            value="published"
            active={imageView === "published"}
            onClick={() => changeImageView("published")}
          >
            {t("catalog.tab.published")}
          </TabsTrigger>
          <TabsTrigger
            value="stock"
            active={imageView === "stock"}
            onClick={() => changeImageView("stock")}
          >
            {t("catalog.tab.stock")}
          </TabsTrigger>
          <TabsTrigger
            value="builds"
            active={imageView === "builds"}
            onClick={() => changeImageView("builds")}
          >
            {t("catalog.tab.builds")}
          </TabsTrigger>
          <TabsTrigger
            value="versions"
            active={imageView === "versions"}
            onClick={() => changeImageView("versions")}
          >
            {t("catalog.tab.versions")}
          </TabsTrigger>
        </TabsList>
      ) : null}
      <CollectionToolbar
        ariaLabel={t("catalog.filter.aria", {
          title: kind === "images" ? t("nav.images") : copy.pageTitle,
        })}
        searchValue={query}
        onSearchChange={setQuery}
        searchPlaceholder={
          showVersions
            ? t("catalog.search.versions")
            : imageView === "builds" && kind === "images"
              ? t("catalog.search.builds")
              : kind === "images"
                ? t("catalog.search.images")
                : kind === "resource-profiles"
                  ? t("catalog.search.specs")
                  : t("catalog.search.networks")
        }
        filters={toolbarFilters}
        onReset={resetFilters}
      />
      {editor && (
        <CatalogEditorSheet
          kind={kind}
          mode={editor.mode}
          value={editor.value}
          open
          onClose={() => setEditor(null)}
        />
      )}
      <ConfirmDialog
        open={specToDelete != null}
        title={t("catalog.deleteSpec.title")}
        target={specToDelete?.name || specToDelete?.id || ""}
        exact={false}
        impact={
          <div className="space-y-2">
            <p>{t("catalog.deleteSpec.impact")}</p>
            <p>{t("catalog.deleteSpec.referenced")}</p>
          </div>
        }
        confirmLabel={t("catalog.deleteSpec.confirm")}
        busy={deleteSpec.isPending}
        error={deleteSpec.error}
        onClose={() => {
          setSpecToDelete(null);
          deleteSpec.reset();
        }}
        onConfirm={() => {
          if (!specToDelete) return;
          deleteSpec.mutate(specToDelete.id, {
            onSuccess: () => setSpecToDelete(null),
          });
        }}
      />
      <ConfirmDialog
        open={networkToDelete != null}
        title={t("catalog.deleteNetwork.title")}
        target={networkToDelete?.name || networkToDelete?.id || ""}
        exact={false}
        impact={
          <div className="space-y-2">
            <p>{t("catalog.deleteNetwork.impact")}</p>
            <p>{t("catalog.deleteNetwork.referenced")}</p>
          </div>
        }
        confirmLabel={t("catalog.deleteNetwork.confirm")}
        busy={deleteNetwork.isPending}
        error={deleteNetwork.error}
        onClose={() => {
          setNetworkToDelete(null);
          deleteNetwork.reset();
        }}
        onConfirm={() => {
          if (!networkToDelete) return;
          deleteNetwork.mutate(networkToDelete.id, {
            onSuccess: () => setNetworkToDelete(null),
          });
        }}
      />
      <ConfirmDialog
        open={statusChange != null}
        title={
          statusChange?.status === "blocked"
            ? t("catalog.imageStatus.disableTitle")
            : t("catalog.imageStatus.restoreTitle")
        }
        target={statusChange?.image.name || statusChange?.image.id || ""}
        exact={false}
        impact={
          statusChange?.status === "blocked" ? (
            <div className="space-y-2">
              <p>
                {t("catalog.imageStatus.disableImpact", {
                  detail: statusChange.image.instanceCount
                    ? t("catalog.imageStatus.runningCount", {
                        count: statusChange.image.instanceCount,
                      })
                    : t("catalog.imageStatus.noInstances"),
                })}
              </p>
              <p>{t("catalog.imageStatus.restoreAnytime")}</p>
            </div>
          ) : (
            t("catalog.imageStatus.restoreImpact")
          )
        }
        confirmLabel={
          statusChange?.status === "blocked"
            ? t("catalog.disable")
            : t("catalog.restore")
        }
        busy={changeImageStatus.isPending}
        error={changeImageStatus.error}
        onClose={() => {
          setStatusChange(null);
          changeImageStatus.reset();
        }}
        onConfirm={() => {
          if (!statusChange) return;
          changeImageStatus.mutate(statusChange, {
            onSuccess: () => setStatusChange(null),
          });
        }}
      />
      <CatalogImageDeleteDialog
        image={imageToDelete}
        instances={referencingInstances.data?.instances}
        busy={deleteImage.isPending}
        error={deleteImage.error}
        onClose={() => {
          setImageToDelete(null);
          deleteImage.reset();
        }}
        onConfirm={() => {
          if (!imageToDelete) return;
          deleteImage.mutate(imageToDelete.id, {
            onSuccess: () => setImageToDelete(null),
          });
        }}
      />
      {showVersions ? (
        <RedroidVersionTable
          discoveryEnabled={canDiscover}
          canPull={canPull}
          query={query}
          downloadStatus={statusFilter}
        />
      ) : showLibrary ? (
        <ImageLibraryTable
          kind={imageView === "builds" ? "self-built" : "stock"}
          catalogImages={catalog.data.images}
          discoveryEnabled={canDiscover}
          canPull={canPull}
          canCreate={canCreateImage}
          onImport={openImageImport}
          query={query}
          statusFilter={statusFilter}
        />
      ) : !rows.length ? (
        <Empty title={t("catalog.emptyNone", { label: copy.label })}>
          {copy.emptyDescription}
        </Empty>
      ) : !filteredRows.length ? (
        <Empty title={t("catalog.emptyNoMatch", { label: copy.label })}>
          {t("catalog.emptyNoMatchHint")}
        </Empty>
      ) : (
        <CatalogTable
          kind={kind}
          rows={filteredRows}
          onEdit={(row) => setEditor({ mode: "edit", value: row })}
          onClone={(row) => setEditor({ mode: "clone", value: row })}
          onDelete={setImageToDelete}
          onDeleteProfile={(profile) => {
            if (kind === "resource-profiles")
              setSpecToDelete(profile as ResourceProfile);
            else setNetworkToDelete(profile as ProxyProfile);
          }}
          onStatusChange={
            kind === "images"
              ? (image, status) => setStatusChange({ image, status })
              : undefined
          }
          canCreate={canCreate}
          canUpdate={canUpdate}
          imageReferences={kind === "images" ? imageReferences : undefined}
        />
      )}
    </div>
  );
}

export type ImageView = "published" | "stock" | "builds" | "versions";

type Translate = (key: string, options?: Record<string, unknown>) => string;

// The four tabs are four stages of one pipeline, and saying so here is what
// keeps an operator from looking for a downloaded image on the version tab or a
// GMS build in the stock library.
function imageViewDescription(view: ImageView, t: Translate) {
  return t(`catalog.view.${view}`);
}

function imageViewFromSearch(value: string | null): ImageView {
  // "library" is what this page called the local-image tab before the published
  // and stock views were split apart; an old bookmark should land on the images
  // it used to show rather than on a tab it has never seen.
  if (value === "library") return "stock";
  if (value === "stock" || value === "builds" || value === "versions")
    return value;
  return "published";
}

function catalogKindCopy(kind: CatalogKind, t: Translate) {
  if (kind === "images")
    return {
      label: t("nav.images"),
      pageTitle: t("nav.images"),
      createLabel: t("catalog.kinds.imagesCreate"),
      description: "",
      emptyDescription: t("catalog.kinds.imagesEmpty"),
    };
  if (kind === "resource-profiles")
    return {
      label: t("nav.specs"),
      pageTitle: t("nav.specs"),
      createLabel: t("catalog.kinds.specsCreate"),
      description: t("catalog.kinds.specsDescription"),
      emptyDescription: t("catalog.kinds.specsEmpty"),
    };
  if (kind === "proxy-profiles")
    return {
      label: t("nav.networks"),
      pageTitle: t("nav.networks"),
      createLabel: t("catalog.kinds.networksCreate"),
      description: t("catalog.kinds.networksDescription"),
      emptyDescription: t("catalog.kinds.networksEmpty"),
    };
  return {
    label: t("nav.devices"),
    pageTitle: t("nav.devices"),
    createLabel: t("catalog.kinds.devicesCreate"),
    description: t("catalog.kinds.devicesDescription"),
    emptyDescription: t("catalog.kinds.devicesEmpty"),
  };
}

function catalogStatusFilterOptions(t: Translate) {
  return [
    { value: "all", label: t("catalog.filter.allStatus") },
    { value: "approved", label: t("status.approved") },
    { value: "testing", label: t("status.testing") },
    { value: "deprecated", label: t("status.deprecated") },
    { value: "blocked", label: t("status.blocked") },
  ];
}

function networkStatusFilterOptions(t: Translate) {
  return [
    { value: "all", label: t("catalog.filter.allStatus") },
    { value: "enabled", label: t("catalog.filter.enabled") },
    { value: "disabled", label: t("catalog.filter.disabled") },
  ];
}

function networkModeFilterOptions(t: Translate) {
  return [
    { value: "all", label: t("catalog.filter.allModes") },
    { value: "none", label: t("catalog.editor.modeNone") },
    { value: "http", label: t("catalog.editor.modeHttp") },
    { value: "socks5", label: t("catalog.editor.modeSocks5") },
  ];
}

function imageLibraryStatusFilterOptions(t: Translate) {
  return [
    { value: "all", label: t("catalog.filter.allStatus") },
    { value: "not_imported", label: t("catalog.filter.notImported") },
    { value: "approved", label: t("status.approved") },
    { value: "testing", label: t("status.testing") },
    { value: "deprecated", label: t("status.deprecated") },
    { value: "blocked", label: t("status.blocked") },
  ];
}

function redroidDownloadFilterOptions(t: Translate) {
  return [
    { value: "all", label: t("catalog.filter.allStatus") },
    { value: "downloaded", label: t("catalog.filter.downloaded") },
    { value: "not_downloaded", label: t("catalog.filter.notDownloaded") },
    { value: "pulling", label: t("catalog.filter.pulling") },
    { value: "failed", label: t("catalog.filter.pullFailed") },
  ];
}
