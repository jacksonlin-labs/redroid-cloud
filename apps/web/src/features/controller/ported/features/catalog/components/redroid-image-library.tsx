import { useMemo } from "react";
import { Download, LoaderCircle, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  Button,
  Progress,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/features/controller/ported/components/ui";
import {
  Empty,
  ErrorState,
  Loading,
  Status,
} from "@/features/controller/ported/components/business";
import type { RedroidImage } from "@/features/controller/ported/lib/api";
import {
  useImagePullCancelMutation,
  useImagePullMutation,
  useRedroidImagesQuery,
} from "../hooks";
import { formatImageSize } from "../schema";

export type VersionRow = {
  key: string;
  reference: string;
  androidRelease?: string;
  apiLevel?: number;
  architecture: string;
  sizeBytes?: number;
  digest: string;
  version: RedroidImage;
};

/**
 * The upstream release list and nothing else.
 *
 * This tab answers one question - which reDroid versions exist, and is this one
 * on the host yet. What the host does with a downloaded image afterwards
 * (importing it, approving it, building an identity or GMS layer on it,
 * clearing it) belongs to the two library tabs, which are keyed on local images
 * rather than on registry tags.
 */
export function RedroidVersionTable({
  discoveryEnabled,
  canPull,
  query,
  downloadStatus,
}: {
  discoveryEnabled: boolean;
  canPull: boolean;
  query: string;
  downloadStatus: string;
}) {
  const { t } = useTranslation();
  const versions = useRedroidImagesQuery(discoveryEnabled);
  const pull = useImagePullMutation();
  const cancelPull = useImagePullCancelMutation();
  const rows = useMemo(
    () => mergeVersionRows(versions.data?.images ?? []),
    [versions.data],
  );
  const visibleRows = useMemo(
    () => filterVersionRows(rows, query, downloadStatus),
    [downloadStatus, query, rows],
  );

  if (!rows.length && versions.isPending)
    return <Loading label={t("catalog.versions.loading")} />;
  if (!rows.length && versions.isError)
    return (
      <ErrorState
        error={versions.error}
        retry={() => void versions.refetch()}
      />
    );
  if (!rows.length)
    return (
      <Empty title={t("catalog.versions.empty")}>
        {t("catalog.versions.emptyHint")}
      </Empty>
    );
  if (!visibleRows.length)
    return (
      <Empty title={t("catalog.versions.noMatch")}>
        {t("catalog.versions.noMatchHint")}
      </Empty>
    );

  return (
    <div className="overflow-hidden rounded-lg border border-border bg-card">
      <div className="overflow-x-auto">
        <Table className="min-w-[820px]">
          <TableHeader>
            <TableRow>
              <TableHead>{t("catalog.versions.columnVersion")}</TableHead>
              <TableHead>{t("catalog.library.imageInfo")}</TableHead>
              <TableHead>{t("catalog.filter.download")}</TableHead>
              <TableHead className="text-right">{t("catalog.actions")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {visibleRows.map((row) => (
              <TableRow key={row.key} className="align-top">
                <TableCell className="min-w-56">
                  <strong>{row.reference}</strong>
                  <span className="mt-1 block text-sm text-muted-foreground">
                    {row.androidRelease
                      ? `Android ${row.androidRelease} / API ${row.apiLevel}`
                      : t("catalog.versions.customImport")}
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
                <TableCell className="min-w-40">
                  <LocalImageState image={row.version} />
                </TableCell>
                <TableCell>
                  <div className="flex min-w-44 justify-end gap-2">
                    {["not_downloaded", "failed"].includes(
                      row.version.downloadStatus,
                    ) && canPull ? (
                      <Button
                        size="sm"
                        disabled={pull.isPending}
                        onClick={() => pull.mutate(row.version.reference)}
                      >
                        <Download aria-hidden="true" className="h-4 w-4" />
                        {row.version.downloadStatus === "failed"
                          ? t("catalog.discovery.retry")
                          : t("catalog.discovery.pull")}
                      </Button>
                    ) : null}
                    {row.version.downloadStatus === "pulling" && canPull ? (
                      <Button
                        size="sm"
                        disabled={cancelPull.isPending}
                        onClick={() => cancelPull.mutate(row.version.reference)}
                      >
                        <X aria-hidden="true" className="h-4 w-4" />
                        {t("catalog.versions.cancelPull")}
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
  );
}

export function filterVersionRows(
  rows: VersionRow[],
  query: string,
  downloadStatus: string,
) {
  const normalizedQuery = query.trim().toLowerCase();
  return rows.filter((row) => {
    if (
      downloadStatus !== "all" &&
      row.version.downloadStatus !== downloadStatus
    )
      return false;
    const haystack = [
      row.reference,
      row.androidRelease,
      row.apiLevel,
      row.architecture,
      row.digest,
    ]
      .filter((value) => value != null)
      .join(" ")
      .toLowerCase();
    return !normalizedQuery || haystack.includes(normalizedQuery);
  });
}

function LocalImageState({ image }: { image: RedroidImage }) {
  const { t } = useTranslation();
  if (image.downloadStatus === "pulling") {
    const progress = downloadPercentValue(image);
    return (
      <div className="min-w-40 space-y-1.5">
        <span className="flex items-center gap-2 text-sm font-medium">
          <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" />
          {t("catalog.versions.pulling", {
            percent: progress ? `${progress.toFixed(0)}%` : "",
          })}
        </span>
        <Progress
          value={progress}
          aria-label={t("catalog.versions.progressAria", {
            reference: image.reference,
          })}
        />
      </div>
    );
  }
  if (image.downloadStatus === "failed")
    return (
      <div>
        <Status value="failed" label={t("catalog.filter.pullFailed")} />
        {image.lastError ? (
          <span className="mt-1 block text-xs text-destructive">
            {image.lastError}
          </span>
        ) : null}
      </div>
    );
  if (image.downloadStatus === "downloaded")
    return (
      <Status value="available" label={t("catalog.filter.downloaded")} />
    );
  return <Status value="unknown" label={t("catalog.filter.notDownloaded")} />;
}

export function mergeVersionRows(versions: RedroidImage[]): VersionRow[] {
  return versions.map((version) => ({
    key: `${version.reference}:${version.digest || "unknown"}`,
    reference: version.reference,
    androidRelease: version.inferredAndroidRelease || undefined,
    apiLevel: version.inferredApiLevel || undefined,
    architecture: version.architecture || "—",
    sizeBytes: version.sizeBytes,
    digest: normalizeDigest(version.digest),
    version,
  }));
}

function normalizeDigest(value: string) {
  return value.includes("@") ? value.slice(value.lastIndexOf("@") + 1) : value;
}

function downloadPercentValue(image: RedroidImage) {
  if (!image.totalBytes) return 0;
  return Math.min(100, ((image.downloadedBytes ?? 0) / image.totalBytes) * 100);
}
