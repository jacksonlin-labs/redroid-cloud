import i18n from "@/i18n";
import type { ProxyProfile } from "@/features/controller/ported/lib/api";

/**
 * What to call a network profile on screen.
 *
 * Its id is a generated `net-<uuid>` - it exists so instances have something
 * stable to reference, and it reads like nothing at all in a dropdown. The name
 * is what an operator called it. Profiles created before names existed carry
 * their id as the name, so the fallback is only for a profile whose name was
 * somehow cleared.
 */
export function proxyProfileLabel(
  profile: Pick<ProxyProfile, "id"> & { name?: string },
) {
  return profile.name?.trim() || profile.id;
}

export function proxyModeLabel(mode: string) {
  return mode === "http"
    ? i18n.t("instanceUi.proxy.http")
    : mode === "socks5"
      ? i18n.t("instanceUi.proxy.socks5")
      : i18n.t("instanceUi.proxy.direct");
}

/** The dropdown line: what it is called, and how it reaches the network. */
export function proxyProfileOptionLabel(
  profile: Pick<ProxyProfile, "id" | "mode"> & { name?: string },
) {
  return i18n.t("instanceUi.proxy.option", {
    name: proxyProfileLabel(profile),
    mode: proxyModeLabel(profile.mode),
  });
}

/**
 * Resolves an instance's stored profile id to a readable label, falling back to
 * the id when the catalog has not loaded or no longer carries that profile -
 * which is itself worth seeing, since the instance still references it.
 */
export function proxyProfileLabelById(
  id: string | undefined,
  profiles: readonly (Pick<ProxyProfile, "id" | "mode"> & { name?: string })[],
) {
  if (!id) return "";
  const found = profiles.find((profile) => profile.id === id);
  return found ? proxyProfileLabel(found) : id;
}
