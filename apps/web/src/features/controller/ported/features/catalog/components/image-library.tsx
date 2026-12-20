import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Hammer, Trash2, Upload } from "lucide-react";
import { useTranslation } from "react-i18next";
import i18n from "@/i18n";
import {
  Badge,
  Button,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/features/controller/ported/components/ui";
import {
  ConfirmDialog,
  Empty,
  ErrorState,
  Loading,
  Status,
} from "@/features/controller/ported/components/business";
import type {
  ImageCandidate,
  ImageProfile,
} from "@/features/controller/ported/lib/api";
import { queryKeys } from "@/features/controller/ported/lib/query-keys";
import {
  useImageBuildsQuery,
  useImageCandidatesQuery,
  useLocalImageRemoveMutation,
} from "../hooks";
import { formatImageSize } from "../schema";
import { ImageBuildDialog, ImageBuildList } from "./image-build";

/** The repository build.sh writes its identity and GMS images into. */
export const SELF_BUILT_REPOSITORY = "redroid-cloud/redroid";
/** Where the version tab's downloads land. */
export const STOCK_REPOSITORY = "redroid/redroid";

/**
 * Which of the two libraries a row belongs to. "stock" holds what the version
 * tab downloaded from the registry; "self-built" holds what this host built on
 * top of it. They are the same table with different sources, because the
 * lifecycle - import, approve, clear - is identical.
 */
export type LibraryKind = "stock" | "self-built";

/** What the image is, as the tag spells it. Only the self-built ones differ. */
export type ImageVariant = "stock" | "identity" | "identity-gms";

export type ImageLibraryRow = {
  key: string;
  reference: string;
  variant: ImageVariant;
  androidRelease?: string;
  apiLevel?: number;
  architecture: string;
  sizeBytes?: number;
  digest: string;
  local?: ImageCandidate;
  catalog?: ImageProfile;
};

export function ImageLibraryTable({
  kind,
  catalogImages,
  discoveryEnabled,
  canPull,
  canCreate,
  onImport,
  query,
  statusFilter,
}: {
  kind: LibraryKind;
  catalogImages: ImageProfile[];
  discoveryEnabled: boolean;
  canPull: boolean;
  canCreate: boolean;
  onImport: (value: ImageCandidate) => void;
  query: string;
  statusFilter: string;
}) {
  const { t } = useTranslation();
  const candidates = useImageCandidatesQuery(discoveryEnabled);
  const builds = useImageBuildsQuery(discoveryEnabled);
  const removeLocal = useLocalImageRemoveMutation();
  const queryClient = useQueryClient();
  const [imageToRemove, setImageToRemove] = useState<ImageLibraryRow | null>(
    null,
  );
  const [imageToBuild, setImageToBuild] = useState<ImageLibraryRow | null>(
    null,
  );
  const selfBuiltTags = useMemo(
    () =>
      (candidates.data?.candidates ?? [])
        .filter((candidate) => candidate.repository === SELF_BUILT_REPOSITORY)
        .map((candidate) => candidate.reference),
    [candidates.data],
  );
  // A build finishes minutes after the click, and the images it produced would
  // not show up here until the list refetched on its own.
  const settled = useMemo(
    () =>
      (builds.data?.builds ?? [])
        .filter((build) => build.status !== "running")
        .map((build) => `${build.tag}@${build.updatedAt}`)
        .join("|"),
    [builds.data],
  );
  useEffect(() => {
    if (!settled) return;
    void queryClient.invalidateQueries({ queryKey: queryKeys.imageCandidates });
  }, [queryClient, settled]);
  const rows = useMemo(
    () =>
      mergeLibraryRows(kind, candidates.data?.candidates ?? [], catalogImages),
    [candidates.data, catalogImages, kind],
  );
  const visibleRows = useMemo(
    () => filterLibraryRows(rows, query, statusFilter),
    [query, rows, statusFilter],
  );
  const copy = libraryCopy(kind, t);

  if (!rows.length && candidates.isPending)
    return <Loading label={t("catalog.loadingKind", { label: copy.label })} />;
  if (!rows.length && candidates.isError)
    return (
      <ErrorState
        error={candidates.error}
        retry={() => void candidates.refetch()}
      />
    );
  if (!rows.length)
    return (
      <Empty title={t("catalog.emptyNone", { label: copy.label })}>
        {copy.emptyDescription}
      </Empty>
    );
  if (!visibleRows.length)
    return (
      <Empty title={t("catalog.emptyNoMatch", { label: copy.label })}>
        {t("catalog.emptyNoMatchHintShort")}
      </Empty>
    );

  return (
    <>
      {candidates.isError && (
        <div className="rounded-lg border border-border px-4 py-3 text-sm text-destructive">
          {t("catalog.library.localUnavailable")}
        </div>
      )}
      {kind === "self-built" ? (
        <ImageBuildList builds={builds.data?.builds ?? []} />
      ) : null}
      <div className="overflow-hidden rounded-lg border border-border bg-card">
        <div className="overflow-x-auto">
          <Table className="min-w-[960px]">
            <TableHeader>
              <TableRow>
                <TableHead>{copy.identityLabel}</TableHead>
                <TableHead>{t("catalog.library.imageInfo")}</TableHead>
                <TableHead>{t("catalog.library.localStatus")}</TableHead>
                <TableHead>{t("catalog.filter.admission")}</TableHead>
                <TableHead className="text-right">
                  {t("catalog.actions")}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visibleRows.map((row) => (
                <TableRow key={row.key} className="align-top">
                  <TableCell className="min-w-64">
                    <strong className="block text-sm">{row.reference}</strong>
                    <span className="mt-1 flex flex-wrap items-center gap-2">
                      {kind === "self-built" && (
                        <Badge
                          variant={
                            row.variant === "identity-gms"
                              ? "accent"
                              : "neutral"
                          }
                        >
                          {variantLabel(row.variant)}
                        </Badge>
                      )}
                      <span className="text-sm text-muted-foreground">
                        {row.androidRelease
                          ? `Android ${row.androidRelease} / API ${row.apiLevel}`
                          : t("catalog.unknownAndroid")}
                      </span>
                    </span>
                  </TableCell>
                  <TableCell className="min-w-64">
                    <span className="text-sm">
                      {row.architecture}
                      {row.sizeBytes != null
                        ? ` · ${formatImageSize(row.sizeBytes)}`
                        : ""}
                    </span>
                    <code className="mt-1 block max-w-lg break-all text-xs text-muted-foreground">
                      {row.digest || t("catalog.noDigest")}
                    </code>
                  </TableCell>
                  <TableCell className="min-w-36">
                    {row.local ? (
                      <Status
                        value="available"
                        label={t("catalog.library.present")}
                      />
                    ) : (
                      <div>
                        <Status
                          value="unavailable"
                          label={t("catalog.library.missing")}
                        />
                        <span className="mt-1 block text-xs text-muted-foreground">
                          {t("catalog.library.missingHint")}
                        </span>
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="min-w-32">
                    {row.catalog ? (
                      <Status
                        value={row.catalog.status}
                        label={catalogStatusLabel(row.catalog.status)}
                      />
                    ) : (
                      <Status
                        value="unknown"
                        label={t("catalog.filter.notImported")}
                      />
                    )}
                  </TableCell>
                  <TableCell>
                    <div className="flex min-w-44 justify-end gap-2">
                      {!row.catalog && canCreate && row.local?.importable ? (
                        <Button
                          size="sm"
                          onClick={() => onImport(row.local!)}
                          title={t("catalog.library.importTitle")}
                        >
                          <Upload aria-hidden="true" className="h-4 w-4" />
                          {t("catalog.library.import")}
                        </Button>
                      ) : null}
                      {/* Editing and deleting a published record happen on
                          the published tab only: these two tabs manage files
                          on the host. */}
                      {kind === "stock" && canCreate && row.local?.digest ? (
                        <Button
                          size="sm"
                          variant="outline"
                          title={t("catalog.library.buildTitle")}
                          onClick={() => setImageToBuild(row)}
                        >
                          <Hammer aria-hidden="true" className="h-4 w-4" />
                          {t("catalog.library.build")}
                        </Button>
                      ) : null}
                      {row.local && canPull ? (
                        <Button
                          size="sm"
                          variant="outline"
                          title={t("catalog.library.clearTitle")}
                          onClick={() => setImageToRemove(row)}
                        >
                          <Trash2 aria-hidden="true" className="h-4 w-4" />
                          {t("catalog.library.clear")}
                        </Button>
                      ) : null}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </div>
      {imageToBuild?.local ? (
        <ImageBuildDialog
          open
          base={imageToBuild.local.digest}
          version={versionOf(imageToBuild.local.tag)}
          // The base image's architecture, not the host's: it decides both the
          // Magisk applet and which GApps payload exists at all.
          architecture={
            imageToBuild.local.architecture === "arm64" ? "arm64-v8a" : "x86_64"
          }
          existingTags={selfBuiltTags}
          onClose={() => setImageToBuild(null)}
        />
      ) : null}
      <ConfirmDialog
        open={imageToRemove != null}
        title={
          imageToRemove && !canClearLibraryImage(imageToRemove)
            ? t("catalog.library.blockedTitle")
            : t("catalog.library.clearTitleDialog")
        }
        target={imageToRemove?.reference ?? ""}
        impact={
          imageToRemove && !canClearLibraryImage(imageToRemove) ? (
            <div className="space-y-2">
              <p>
                {t("catalog.library.blockedImpact", {
                  name:
                    imageToRemove.catalog?.name || imageToRemove.catalog?.id,
                  instances: imageToRemove.catalog?.instanceCount
                    ? t("catalog.library.blockedInstances", {
                        count: imageToRemove.catalog.instanceCount,
                      })
                    : "",
                })}
              </p>
              <p>{t("catalog.library.blockedHint")}</p>
            </div>
          ) : kind === "self-built" ? (
            t("catalog.library.clearSelfBuilt")
          ) : (
            t("catalog.library.clearStock")
          )
        }
        confirmLabel={t("catalog.library.clear")}
        exact={false}
        busy={removeLocal.isPending}
        confirmDisabled={
          imageToRemove != null && !canClearLibraryImage(imageToRemove)
        }
        error={removeLocal.error}
        onClose={() => {
          setImageToRemove(null);
          removeLocal.reset();
        }}
        onConfirm={() => {
          if (!imageToRemove) return;
          removeLocal.mutate(imageToRemove.reference, {
            onSuccess: () => setImageToRemove(null),
          });
        }}
      />
    </>
  );
}

/**
 * Joins the local Docker images of one repository with the catalog rows that
 * pin a digest in it.
 *
 * The join is by digest only. Matching on release/architecture the way the
 * version table does would pair `14.0.0-identity-r2` with the catalog entry of
 * `14.0.0-identity-gms-r2`: same Android release, same architecture, different
 * image. A catalog row whose image is gone still has to appear - instances
 * reference it, and "the file was cleared" is exactly what the operator needs
 * to see.
 */
export function mergeLibraryRows(
  kind: LibraryKind,
  candidates: ImageCandidate[],
  catalogImages: ImageProfile[],
): ImageLibraryRow[] {
  const local = candidates.filter(
    (candidate) => libraryOf(candidate.repository) === kind,
  );
  const catalog = catalogImages.filter(
    (image) => libraryOf(digestRepository(image.imageDigest)) === kind,
  );
  const claimed = new Set<ImageProfile>();
  const rows: ImageLibraryRow[] = local.map((candidate) => {
    const digest = normalizeDigest(candidate.digest);
    const entry = catalog.find(
      (image) =>
        !claimed.has(image) &&
        !!digest &&
        normalizeDigest(image.imageDigest) === digest,
    );
    if (entry) claimed.add(entry);
    return {
      key: `${candidate.reference}:${digest || entry?.id || "unknown"}`,
      reference: candidate.reference,
      variant: imageVariant(candidate.reference),
      androidRelease:
        candidate.inferredAndroidRelease || entry?.androidRelease || undefined,
      apiLevel: candidate.inferredApiLevel || entry?.apiLevel || undefined,
      architecture: candidate.architecture || entry?.architecture || "—",
      sizeBytes: candidate.sizeBytes,
      digest,
      local: candidate,
      catalog: entry,
    };
  });
  for (const entry of catalog) {
    if (claimed.has(entry)) continue;
    rows.push({
      key: `catalog:${entry.id}`,
      reference: entry.name || entry.id,
      variant: imageVariant(`${entry.name} ${entry.imageDigest}`),
      androidRelease: entry.androidRelease,
      apiLevel: entry.apiLevel,
      architecture: entry.architecture,
      digest: normalizeDigest(entry.imageDigest),
      catalog: entry,
    });
  }
  return rows.sort((left, right) =>
    left.reference.localeCompare(right.reference),
  );
}

export function filterLibraryRows(
  rows: ImageLibraryRow[],
  query: string,
  statusFilter: string,
) {
  const normalizedQuery = query.trim().toLowerCase();
  return rows.filter((row) => {
    if (statusFilter !== "all" && libraryRowStatus(row) !== statusFilter)
      return false;
    const haystack = [
      row.reference,
      row.androidRelease,
      row.apiLevel,
      row.architecture,
      row.digest,
      row.catalog?.id,
      row.catalog?.name,
    ]
      .filter((value) => value != null)
      .join(" ")
      .toLowerCase();
    return !normalizedQuery || haystack.includes(normalizedQuery);
  });
}

/** "not_imported" is a state of its own - it is not a catalog status. */
export function libraryRowStatus(row: ImageLibraryRow) {
  return row.catalog ? row.catalog.status : "not_imported";
}

/**
 * The Controller refuses to remove an image a catalog row pins, so the button
 * mirrors that rather than letting the operator discover it as a 409.
 */
export function canClearLibraryImage(row: ImageLibraryRow) {
  return !!row.local && !row.catalog && !row.local.alreadyCataloged;
}

/**
 * Which library a repository belongs to, or null for one that belongs to
 * neither.
 *
 * The candidate endpoint lists every image on the host - the legacy device
 * backend, RethinkDB, Grafana, Prometheus, whatever else runs there - and none
 * of those are Android images the console manages. Anything outside the two
 * reDroid repositories is not ours to show or to offer a delete button for.
 */
export function libraryOf(repository: string): LibraryKind | null {
  if (repository === SELF_BUILT_REPOSITORY) return "self-built";
  if (repository === STOCK_REPOSITORY) return "stock";
  return null;
}

/**
 * build.sh spells the variant into the tag, and writes that same tag into the
 * catalog name, so the tag is the only thing that has to be read.
 */
export function imageVariant(reference: string): ImageVariant {
  if (reference.includes("-identity-gms")) return "identity-gms";
  if (reference.includes("-identity")) return "identity";
  return "stock";
}

export function variantLabel(variant: ImageVariant) {
  return variant === "identity-gms"
    ? i18n.t("catalog.library.variantGms")
    : variant === "identity"
      ? i18n.t("catalog.library.variantIdentity")
      : i18n.t("catalog.library.variantStock");
}

/**
 * The version segment of a reDroid tag: 14.0.0-latest and 14.0.0_64only-latest
 * are both Android 14.0.0, and the built tag carries only that part.
 */
export function versionOf(tag: string) {
  const match = /^([0-9]+(?:\.[0-9]+){0,2})/.exec(tag);
  return match ? match[1]! : tag;
}

function digestRepository(imageDigest: string) {
  const at = imageDigest.lastIndexOf("@");
  return at === -1 ? "" : imageDigest.slice(0, at);
}

function normalizeDigest(value: string) {
  return value.includes("@") ? value.slice(value.lastIndexOf("@") + 1) : value;
}

function catalogStatusLabel(status: ImageProfile["status"]) {
  return i18n.t(`status.${status}`);
}

function libraryCopy(
  kind: LibraryKind,
  t: (key: string, options?: Record<string, unknown>) => string,
) {
  if (kind === "stock")
    return {
      label: t("catalog.library.stockLabel"),
      identityLabel: t("catalog.library.stockIdentity"),
      emptyDescription: t("catalog.library.stockEmpty", {
        repository: STOCK_REPOSITORY,
      }),
    };
  return {
    label: t("catalog.library.buildsLabel"),
    identityLabel: t("catalog.library.buildsIdentity"),
    emptyDescription: t("catalog.library.buildsEmpty"),
  };
}
