import { useEffect, useState } from "react";
import { Download, LoaderCircle, PencilLine, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import i18n from "@/i18n";
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Progress,
  TabsList,
  TabsTrigger,
} from "@/features/controller/ported/components/ui";
import {
  Empty,
  ErrorState,
  Loading,
  Status,
} from "@/features/controller/ported/components/business";
import { formatImageSize } from "../schema";
import {
  useImageCandidatesQuery,
  useImagePullMutation,
  useRedroidImagesQuery,
} from "../hooks";
import type {
  ImageCandidate,
  RedroidImage,
} from "@/features/controller/ported/lib/api";

type DiscoveryMode = "redroid-local" | "versions";

export function ImageDiscoveryDialog({
  open,
  onOpenChange,
  onImport,
  onManualAdd,
  canCreate,
  canPull,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onImport: (candidate: ImageCandidate | RedroidImage) => void;
  onManualAdd: () => void;
  canCreate: boolean;
  canPull: boolean;
}) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<DiscoveryMode>("redroid-local");
  const redroidVersions = useRedroidImagesQuery(open && mode === "versions");
  const localImages = useImageCandidatesQuery(open && mode === "redroid-local");

  useEffect(() => {
    if (open) setMode("redroid-local");
  }, [open]);

  const activeQuery = mode === "versions" ? redroidVersions : localImages;

  return (
    <Dialog open={open} onOpenChange={onOpenChange} className="max-w-4xl">
      <DialogContent className="flex max-h-[min(800px,calc(100vh-2rem))] flex-col overflow-hidden">
        <DialogHeader className="flex shrink-0 flex-row items-start justify-between gap-4">
          <div>
            <DialogTitle>{t("catalog.discovery.title")}</DialogTitle>
            <DialogDescription>
              {t("catalog.discovery.description")}
            </DialogDescription>
          </div>
          <DialogClose className="-mr-2 -mt-1 shrink-0" />
        </DialogHeader>

        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-3">
          <TabsList>
            <TabsTrigger
              value="redroid-local"
              active={mode === "redroid-local"}
              onClick={() => setMode("redroid-local")}
            >
              {t("catalog.discovery.tabLocal")}
            </TabsTrigger>
            <TabsTrigger
              value="versions"
              active={mode === "versions"}
              onClick={() => setMode("versions")}
            >
              {t("catalog.discovery.tabVersions")}
            </TabsTrigger>
          </TabsList>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void activeQuery.refetch()}
            disabled={activeQuery.isFetching}
          >
            <RefreshCw
              aria-hidden="true"
              className={`h-4 w-4 ${activeQuery.isFetching ? "animate-spin" : ""}`}
            />
            {mode === "versions"
              ? t("catalog.discovery.rescanVersions")
              : t("catalog.discovery.rescanLocal")}
          </Button>
        </div>

        <div className="min-h-72 flex-1 overflow-y-auto px-5">
          {mode === "versions" ? (
            <RedroidImageList query={redroidVersions} canPull={canPull} />
          ) : (
            <LocalImageList
              query={localImages}
              onImport={onImport}
              canCreate={canCreate}
            />
          )}
        </div>

        <DialogFooter className="shrink-0 items-center sm:justify-between">
          {canCreate ? (
            <Button variant="outline" onClick={onManualAdd}>
              <PencilLine aria-hidden="true" className="h-4 w-4" />
              {t("catalog.discovery.manual")}
            </Button>
          ) : null}
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t("catalog.close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RedroidImageList({
  query,
  canPull,
}: {
  query: ReturnType<typeof useRedroidImagesQuery>;
  canPull: boolean;
}) {
  const { t } = useTranslation();
  const pull = useImagePullMutation();
  if (query.isPending)
    return <Loading label={t("catalog.discovery.loadingVersions")} />;
  if (query.isError)
    return (
      <ErrorState error={query.error} retry={() => void query.refetch()} />
    );
  if (!query.data.images.length)
    return (
      <Empty title={t("catalog.discovery.noVersions")}>
        {t("catalog.discovery.noVersionsHint")}
      </Empty>
    );

  return (
    <div>
      <p className="border-b border-border py-3 text-xs leading-5 text-muted-foreground">
        {t("catalog.discovery.versionsHint")}
      </p>
      <div className="divide-y divide-border">
        {query.data.images.map((image) => (
          <div
            className="flex flex-col gap-3 py-4 lg:flex-row lg:items-center lg:justify-between"
            key={image.reference}
          >
            <ImageIdentity image={image} />
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {image.alreadyCataloged && (
                <Status value="approved" label={t("catalog.discovery.inCatalog")} />
              )}
              {image.downloadStatus === "downloaded" ? (
                <>
                  {!image.alreadyCataloged && (
                    <Status
                      value="available"
                      label={t("catalog.filter.downloaded")}
                    />
                  )}
                </>
              ) : image.downloadStatus === "pulling" ? (
                <div className="w-full min-w-64 space-y-1.5 lg:w-80">
                  <div className="flex items-center justify-between gap-3 text-sm">
                    <span className="flex items-center gap-2 font-medium">
                      <LoaderCircle
                        aria-hidden="true"
                        className="h-4 w-4 animate-spin"
                      />
                      {t("catalog.discovery.pulling")}
                    </span>
                    <span className="tabular-nums text-muted-foreground">
                      {downloadPercent(image)}
                    </span>
                  </div>
                  <Progress
                    value={downloadPercentValue(image)}
                    aria-label={t("catalog.discovery.progressAria", {
                      reference: image.reference,
                    })}
                  />
                  <div className="flex justify-between gap-3 text-xs text-muted-foreground">
                    <span>
                      {formatImageSize(image.downloadedBytes ?? 0)}
                      {image.totalBytes
                        ? ` / ${formatImageSize(image.totalBytes)}`
                        : ""}
                    </span>
                    <span className="tabular-nums">
                      {formatTransferRate(
                        image.downloadSpeedBytesPerSecond ?? 0,
                      )}
                    </span>
                  </div>
                </div>
              ) : (
                <>
                  {image.downloadStatus === "failed" && (
                    <Status
                      value="failed"
                      label={t("catalog.filter.pullFailed")}
                    />
                  )}
                  {canPull ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={pull.isPending}
                      onClick={() => pull.mutate(image.reference)}
                    >
                      <Download aria-hidden="true" className="h-4 w-4" />
                      {image.downloadStatus === "failed"
                        ? t("catalog.discovery.retry")
                        : t("catalog.discovery.pull")}
                    </Button>
                  ) : null}
                </>
              )}
            </div>
            {image.downloadStatus === "failed" && image.lastError && (
              <p className="text-xs text-destructive lg:basis-full">
                {image.lastError}
              </p>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function downloadPercentValue(image: RedroidImage) {
  if (!image.totalBytes) return 0;
  return Math.min(100, ((image.downloadedBytes ?? 0) / image.totalBytes) * 100);
}

function downloadPercent(image: RedroidImage) {
  if (!image.totalBytes) return i18n.t("catalog.discovery.calculating");
  return `${downloadPercentValue(image).toFixed(0)}%`;
}

function formatTransferRate(bytesPerSecond: number) {
  if (bytesPerSecond <= 0) return i18n.t("catalog.discovery.speedCalculating");
  const units = ["B/s", "KiB/s", "MiB/s", "GiB/s"];
  let value = bytesPerSecond;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value >= 10 ? value.toFixed(0) : value.toFixed(1)} ${units[unitIndex]}`;
}

function LocalImageList({
  query,
  onImport,
  canCreate,
}: {
  query: ReturnType<typeof useImageCandidatesQuery>;
  onImport: (candidate: ImageCandidate) => void;
  canCreate: boolean;
}) {
  const { t } = useTranslation();
  if (query.isPending)
    return <Loading label={t("catalog.discovery.scanning")} />;
  if (query.isError)
    return (
      <ErrorState error={query.error} retry={() => void query.refetch()} />
    );
  const candidates = query.data.candidates.filter(
    (candidate) => candidate.repository === "redroid/redroid",
  );
  if (!candidates.length)
    return (
      <Empty title={t("catalog.discovery.noLocal")}>
        {t("catalog.discovery.noLocalHint")}
      </Empty>
    );

  return (
    <div className="divide-y divide-border">
      {candidates.map((candidate) => (
        <div
          className="flex flex-col gap-3 py-4 lg:flex-row lg:items-center lg:justify-between"
          key={`${candidate.reference}-${candidate.digest}`}
        >
          <ImageIdentity image={candidate} />
          <div className="flex shrink-0 items-center gap-2">
            {candidate.alreadyCataloged && (
              <Status
                value="approved"
                label={t("catalog.discovery.inCatalog")}
              />
            )}
            {!candidate.alreadyCataloged && canCreate && (
              <Button
                size="sm"
                variant="outline"
                disabled={!candidate.importable}
                onClick={() => onImport(candidate)}
              >
                {t("catalog.discovery.import")}
              </Button>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

function ImageIdentity({ image }: { image: ImageCandidate | RedroidImage }) {
  const { t } = useTranslation();
  return (
    <div className="min-w-0">
      <strong>{image.reference}</strong>
      <small className="mt-1 block text-sm text-muted-foreground">
        {image.inferredAndroidRelease
          ? `Android ${image.inferredAndroidRelease} / API ${image.inferredApiLevel}`
          : t("catalog.discovery.fillAndroid")}{" "}
        · {image.architecture}/{image.os} · {formatImageSize(image.sizeBytes)}
        {"lastUpdatedAt" in image && image.lastUpdatedAt
          ? t("catalog.discovery.updatedAt", {
              date: new Date(image.lastUpdatedAt).toLocaleDateString(
                i18n.language === "en" ? "en-US" : "zh-CN",
              ),
            })
          : ""}
      </small>
      <code className="mt-2 block break-all text-xs text-muted-foreground">
        {image.digest || t("catalog.discovery.noRepoDigest")}
      </code>
    </div>
  );
}
