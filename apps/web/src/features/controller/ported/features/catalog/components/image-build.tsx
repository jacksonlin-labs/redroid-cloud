import { useMemo, useState } from "react";
import { Hammer, LoaderCircle, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import i18n from "@/i18n";
import {
  Alert,
  Badge,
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
} from "@/features/controller/ported/components/ui";
import type { GmsPayloadMatrix, ImageBuild, ImageBuildProduct } from "../api";
import {
  useGmsPayloadsQuery,
  useImageBuildCancelMutation,
  useImageBuildMutation,
} from "../hooks";

/**
 * Starts a build from one local reDroid image.
 *
 * The revision is the operator's, not the console's: a rebuild has to land on a
 * tag nobody is using, and only the person doing it knows whether the last one
 * is still wanted. The default is one past the highest revision already on the
 * host for this version, which is right almost always and visible when it is
 * not.
 */
export function ImageBuildDialog({
  base,
  version,
  architecture,
  existingTags,
  open,
  onClose,
}: {
  base: string;
  version: string;
  architecture: string;
  existingTags: string[];
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const suggested = useMemo(
    () => nextRevision(version, existingTags),
    [existingTags, version],
  );
  const [revision, setRevision] = useState(String(suggested));
  const [withGms, setWithGms] = useState(false);
  const [acceptMismatch, setAcceptMismatch] = useState(false);
  const payloads = useGmsPayloadsQuery(base, version, open);
  const build = useImageBuildMutation();
  const parsed = Number(revision);
  const valid = Number.isInteger(parsed) && parsed >= 1 && parsed <= 999;
  const identityTag = `redroid-cloud/redroid:${version}-identity-r${valid ? parsed : suggested}`;
  const gapps = gmsPayloadFor(payloads.data, architecture, version);
  const blockedByPayload =
    withGms &&
    (gapps.kind === "none" ||
      gapps.kind === "unpinned" ||
      (gapps.kind === "loading" && payloads.isError));
  const needsMismatchConsent =
    withGms && gapps.kind === "substitute" && !acceptMismatch;

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? null : onClose())}>
      <DialogContent>
        <DialogHeader>
          <div>
            <DialogTitle>{t("catalog.build.title")}</DialogTitle>
            <DialogDescription>{t("catalog.build.description")}</DialogDescription>
          </div>
          <DialogClose />
        </DialogHeader>
        <DialogBody>
          <div className="space-y-5 px-5 py-5">
            <div className="space-y-1.5">
              <Label>{t("catalog.build.base")}</Label>
              <code className="block break-all rounded-md bg-secondary px-3 py-2 text-xs text-muted-foreground">
                {base}
              </code>
              <p className="text-xs text-muted-foreground">
                {t("catalog.build.baseHint")}
              </p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="image-build-revision">
                {t("catalog.build.revision")}
              </Label>
              <Input
                id="image-build-revision"
                type="number"
                min={1}
                max={999}
                value={revision}
                onChange={(event) => setRevision(event.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                {t("catalog.build.tagHint", { tag: identityTag })}
              </p>
            </div>
            <label className="flex items-start gap-3">
              <Checkbox
                checked={withGms}
                onChange={(event) => setWithGms(event.target.checked)}
              />
              <span className="space-y-1">
                <span className="block text-sm font-medium">
                  {t("catalog.build.withGms")}
                </span>
                <span className="block text-xs text-muted-foreground">
                  {t("catalog.build.withGmsHint", {
                    tag: `${version}-identity-gms-r${valid ? parsed : suggested}`,
                    size:
                      architecture === "arm64-v8a" || gapps.kind === "translated"
                        ? t("catalog.build.sizeArm")
                        : t("catalog.build.sizeX86"),
                  })}
                </span>
              </span>
            </label>
            {withGms && gapps.kind === "match" && (
              <p className="text-xs text-muted-foreground">
                {t("catalog.build.gappsMatch", {
                  gapps: gapps.version,
                  arch: architectureLabel(architecture),
                  android: majorOf(version),
                })}
              </p>
            )}
            {withGms && gapps.kind === "loading" && payloads.isError && (
              <Alert variant="destructive">
                {t("catalog.build.gappsUnknown", {
                  reason:
                    payloads.error instanceof Error
                      ? payloads.error.message
                      : t("catalog.build.controllerSilent"),
                })}
              </Alert>
            )}
            {withGms && gapps.kind === "translated" && (
              <Alert variant="warning">
                <div className="space-y-1">
                  <p>
                    {t("catalog.build.translated", {
                      android: majorOf(version),
                      version: gapps.version,
                    })}
                  </p>
                  <p>{t("catalog.build.translatedCost")}</p>
                </div>
              </Alert>
            )}
            {withGms && gapps.kind === "none" && (
              <Alert variant="destructive">
                {t("catalog.build.none", {
                  android: majorOf(version),
                  arch: architectureLabel(architecture),
                })}
                {gapps.newest
                  ? t("catalog.build.newest", { version: gapps.newest })
                  : t("catalog.build.nonePayload")}
              </Alert>
            )}
            {withGms && gapps.kind === "unpinned" && (
              <Alert variant="destructive">
                {t("catalog.build.unpinned", {
                  gapps: gapps.version,
                  arch: architectureLabel(architecture),
                })}
              </Alert>
            )}
            {withGms && gapps.kind === "substitute" && (
              <Alert variant="destructive">
                <div className="space-y-2">
                  <p>
                    {t("catalog.build.substitute", {
                      android: majorOf(version),
                      arch: architectureLabel(architecture),
                    })}
                  </p>
                  {gapps.translation === false ? (
                    <p>{t("catalog.build.noTranslation")}</p>
                  ) : null}
                  <label className="flex items-start gap-3">
                    <Checkbox
                      checked={acceptMismatch}
                      onChange={(event) =>
                        setAcceptMismatch(event.target.checked)
                      }
                    />
                    <span className="text-sm">
                      {t("catalog.build.acceptMismatch", {
                        version: gapps.version,
                      })}
                    </span>
                  </label>
                </div>
              </Alert>
            )}
            {withGms && (
              <Alert variant="destructive">{t("catalog.build.gmsInternal")}</Alert>
            )}
          </div>
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            disabled={
              !valid ||
              build.isPending ||
              blockedByPayload ||
              needsMismatchConsent
            }
            onClick={() =>
              build.mutate(
                {
                  base,
                  version,
                  revision: parsed,
                  withGms,
                  gmsFallback: withGms && gapps.kind === "substitute",
                },
                { onSuccess: onClose },
              )
            }
          >
            {build.isPending ? (
              <LoaderCircle
                aria-hidden="true"
                className="h-4 w-4 animate-spin"
              />
            ) : (
              <Hammer aria-hidden="true" className="h-4 w-4" />
            )}
            {t("catalog.build.start")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The running and finished builds, newest first. */
export function ImageBuildList({ builds }: { builds: ImageBuild[] }) {
  const { t } = useTranslation();
  const cancel = useImageBuildCancelMutation();
  if (!builds.length) return null;
  return (
    <div className="space-y-3 rounded-lg border border-border bg-card p-4">
      <h3 className="text-sm font-medium">{t("catalog.build.jobs")}</h3>
      <ul className="space-y-3">
        {builds.map((build) => (
          <li key={`${build.tag}:${build.startedAt}`} className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={statusTone(build.status)}>
                {buildStatusLabel(build.status)}
              </Badge>
              <code className="text-xs">{build.tag}</code>
              {build.withGms ? (
                <Badge variant="accent">{t("catalog.build.withGmsBadge")}</Badge>
              ) : null}
              {build.status === "running" ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={cancel.isPending}
                  onClick={() => cancel.mutate(build.tag)}
                >
                  <X aria-hidden="true" className="h-4 w-4" />
                  {t("common.cancel")}
                </Button>
              ) : null}
            </div>
            {build.status === "running" ? (
              <p className="flex items-center gap-2 text-xs text-muted-foreground">
                <LoaderCircle
                  aria-hidden="true"
                  className="h-3.5 w-3.5 animate-spin"
                />
                {phaseLabel(build.phase)}
                {build.detail ? ` · ${build.detail}` : ""}
              </p>
            ) : null}
            {build.lastError ? (
              <p className="text-xs text-destructive">{build.lastError}</p>
            ) : null}
            {build.artifacts?.length ? (
              <p className="text-xs text-muted-foreground">
                {t("catalog.build.products", {
                  items: build.artifacts
                    .map((artifact) => `${artifact.tag}${gappsNote(artifact)}`)
                    .join(t("catalog.separator")),
                })}
              </p>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * One past the highest revision the host already carries for this version.
 * Reusing a revision would overwrite an image somebody may still be running.
 */
export function nextRevision(version: string, tags: string[]) {
  const pattern = new RegExp(
    `:${version.replace(/\./g, "\\.")}-identity(?:-gms)?-r(\\d+)$`,
  );
  let highest = 0;
  for (const tag of tags) {
    const match = pattern.exec(tag);
    if (match) highest = Math.max(highest, Number(match[1]));
  }
  return Math.min(highest + 1, 999);
}

/** Which payload went into a built GMS image, when it is worth saying. */
export function gappsNote(artifact: ImageBuildProduct) {
  if (!artifact.hasGms || !artifact.gappsVersion) return "";
  if (artifact.gappsTranslated)
    return i18n.t("catalog.build.translatedNote", {
      version: artifact.gappsVersion,
    });
  if (artifact.gappsMatched === false)
    return i18n.t("catalog.build.mismatchNote", {
      version: artifact.gappsVersion,
    });
  return "";
}

/**
 * Which MindTheGapps payload a build would use, and whether it targets this
 * Android release.
 *
 * The Controller's resolution is authoritative whenever it is present: only it
 * can look inside the base image for NDK translation, which is what lets an
 * x86_64 Android 14 use the arm64 payload. The matrix fallback covers a
 * Controller that predates it.
 */
export function gmsPayloadFor(
  matrix: GmsPayloadMatrix | undefined,
  architecture: string,
  version: string,
):
  | { kind: "loading" }
  | { kind: "match"; version: string }
  | { kind: "translated"; version: string }
  | { kind: "unpinned"; version: string }
  | { kind: "substitute"; version: string; translation?: boolean }
  | { kind: "none"; newest?: string } {
  if (!matrix) return { kind: "loading" };
  const resolved = matrix.resolution;
  if (resolved && resolved.androidRelease === majorOf(version)) {
    switch (resolved.kind) {
      case "match":
      case "translated":
      case "unpinned":
        return { kind: resolved.kind, version: resolved.version ?? "" };
      case "substitute":
        return {
          kind: "substitute",
          version: resolved.version ?? "",
          translation: resolved.translation,
        };
      default:
        return { kind: "none", newest: matrix.newest[architecture] };
    }
  }
  const payloads = matrix.architectures[architecture] ?? [];
  const release = majorOf(version);
  const exact = payloads.find((item) => item.androidRelease === release);
  if (exact)
    return exact.pinned
      ? { kind: "match", version: exact.version }
      : { kind: "unpinned", version: exact.version };
  const newest = matrix.newest[architecture];
  if (!newest) return { kind: "none" };
  return { kind: "substitute", version: newest };
}

export function majorOf(version: string) {
  const index = version.indexOf(".");
  return index > 0 ? version.slice(0, index) : version;
}

function architectureLabel(architecture: string) {
  return architecture === "arm64-v8a" ? "arm64" : "x86_64";
}

export function phaseLabel(phase?: ImageBuild["phase"]) {
  switch (phase) {
    case "fetch_magisk":
      return i18n.t("catalog.build.phaseMagisk");
    case "build_identity":
      return i18n.t("catalog.build.phaseIdentity");
    case "fetch_gapps":
      return i18n.t("catalog.build.phaseGapps");
    case "build_gms":
      return i18n.t("catalog.build.phaseGms");
    default:
      return i18n.t("catalog.build.phasePrepare");
  }
}

function buildStatusLabel(status: ImageBuild["status"]) {
  return status === "running"
    ? i18n.t("catalog.build.running")
    : status === "succeeded"
      ? i18n.t("catalog.build.succeeded")
      : status === "canceled"
        ? i18n.t("status.canceled")
        : i18n.t("status.failed");
}

function statusTone(status: ImageBuild["status"]) {
  return status === "succeeded"
    ? "success"
    : status === "failed"
      ? "danger"
      : status === "canceled"
        ? "neutral"
        : "accent";
}
