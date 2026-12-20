/**
 * Search and status filtering for the ADB public key list, kept out of the
 * page so the matching rules stay testable. Fingerprints are what an operator
 * actually pastes when comparing against `adb` output, so they are searchable
 * alongside the title.
 */
import type { AdbPublicKeySummary } from "@redroid/shared";

import i18n from "@/i18n";

export type AdbKeyFilterStatus = "all" | "synced" | "pending" | "error";

export const adbKeyStatusLabel = (
  status: AdbPublicKeySummary["syncStatus"],
): string => i18n.t(`adb.keyStatus.${status}`);

const matchesStatus = (
  key: AdbPublicKeySummary,
  status: AdbKeyFilterStatus,
): boolean => {
  if (status === "all") return true;
  if (status === "pending")
    return key.syncStatus === "pending" || key.syncStatus === "delete_pending";
  return key.syncStatus === status;
};

export const filterAdbPublicKeys = (
  keys: readonly AdbPublicKeySummary[],
  filters: { query: string; status: AdbKeyFilterStatus },
): AdbPublicKeySummary[] => {
  const needle = filters.query.trim().toLowerCase();
  return keys.filter(
    (key) =>
      matchesStatus(key, filters.status) &&
      (!needle ||
        key.title.toLowerCase().includes(needle) ||
        key.fingerprint.toLowerCase().includes(needle)),
  );
};
