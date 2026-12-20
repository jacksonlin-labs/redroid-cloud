import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ConfirmDialog } from "@/features/controller/ported/components/business";
import type {
  ImageProfile,
  Instance,
} from "@/features/controller/ported/lib/api";
import { instanceBusinessState } from "@/features/controller/ported/features/instances/instance-business-state";

export type ImageDeleteBlockers = {
  /** Instances that still exist and have to be stopped and deleted first. */
  live: Instance[];
  /** Deleted instances whose records still pin the image until purged. */
  deleted: Instance[];
};

/**
 * Which instances keep a published image from being deleted.
 *
 * A deleted instance counts too: its record stays for history and still
 * references the image, so the fix for those is "彻底删除", not "删除".
 */
export function imageDeleteBlockers(
  image: ImageProfile,
  instances: Instance[],
): ImageDeleteBlockers {
  const referencing = instances.filter(
    (instance) => instance.imageId === image.id,
  );
  return {
    live: referencing.filter(
      (instance) => instanceBusinessState(instance).filter !== "deleted",
    ),
    deleted: referencing.filter(
      (instance) => instanceBusinessState(instance).filter === "deleted",
    ),
  };
}

/**
 * Delete confirmation for a published image. The button that opens it is never
 * disabled: when the image cannot be deleted, this is where the operator learns
 * which instances hold it and what to do about each.
 */
export function CatalogImageDeleteDialog({
  image,
  instances,
  busy,
  error,
  onClose,
  onConfirm,
}: {
  image: ImageProfile | null;
  /** Undefined while loading or when the instance list is not readable. */
  instances?: Instance[];
  busy: boolean;
  error: unknown;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
  const blocked = image != null && (image.instanceCount ?? 0) > 0;
  const blockers =
    image && instances ? imageDeleteBlockers(image, instances) : null;
  return (
    <ConfirmDialog
      open={image != null}
      title={
        blocked
          ? t("catalog.deleteImage.blockedTitle")
          : t("catalog.deleteImage.title")
      }
      // Typed confirmation is by id, as everywhere else: names are free text
      // and two records can share one.
      target={image?.id ?? ""}
      exact={!blocked}
      impact={
        blocked && image ? (
          <div className="space-y-3">
            <p>
              {t("catalog.deleteImage.referenced", {
                count: image.instanceCount ?? 0,
                id: image.id,
              })}
            </p>
            {blockers?.live.length ? (
              <div className="space-y-1">
                <p className="font-medium text-foreground">
                  {t("catalog.deleteImage.live")}
                </p>
                <InstanceList instances={blockers.live} />
              </div>
            ) : null}
            {blockers?.deleted.length ? (
              <div className="space-y-1">
                <p className="font-medium text-foreground">
                  {t("catalog.deleteImage.deleted")}
                </p>
                <InstanceList instances={blockers.deleted} />
              </div>
            ) : null}
            {!blockers ? (
              <p>{t("catalog.deleteImage.unavailable")}</p>
            ) : null}
            <p>{t("catalog.deleteImage.thenDelete")}</p>
          </div>
        ) : (
          <p>
            {t("catalog.deleteImage.impact", {
              name: image?.name || t("catalog.unnamedImage"),
            })}
          </p>
        )
      }
      confirmLabel={t("catalog.deleteImage.confirm")}
      confirmDisabled={blocked}
      busy={busy}
      error={error}
      onClose={onClose}
      onConfirm={onConfirm}
    />
  );
}

function InstanceList({ instances }: { instances: Instance[] }) {
  const { t } = useTranslation();
  return (
    <ul className="space-y-1">
      {instances.map((instance) => (
        <li key={instance.id} className="flex flex-wrap items-center gap-2">
          <Link
            to={`/cloud/instances/${encodeURIComponent(instance.id)}`}
            className="font-medium text-foreground hover:underline"
          >
            {instance.displayName || t("catalog.unnamedInstance")}
          </Link>
          <code className="text-xs">{instance.id}</code>
          <span className="text-xs">
            {instanceBusinessState(instance).label}
          </span>
        </li>
      ))}
    </ul>
  );
}
