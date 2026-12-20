import {
  apiFetch,
  idempotencyKey,
  type Catalog,
  type ImageCandidate,
  type RedroidImage,
} from "@/features/controller/ported/lib/api";
import type { CatalogKind, CatalogPayload } from "./schema";

export function getCatalog() {
  return apiFetch<Catalog>("/api/v1/controller/catalog");
}

export function listImageCandidates() {
  return apiFetch<{ candidates: ImageCandidate[] }>(
    "/api/v1/controller/catalog/image-candidates",
  );
}

export function listRedroidImages() {
  return apiFetch<{ images: RedroidImage[] }>(
    "/api/v1/controller/catalog/redroid-images",
  );
}

export function pullRedroidImage(reference: string, csrfToken: string) {
  return apiFetch<{ reference: string; status: "pulling" | "downloaded" }>(
    "/api/v1/controller/catalog/image-pulls",
    {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey("web-image-pull") },
      body: JSON.stringify({ reference }),
    },
    csrfToken,
  );
}

export function cancelRedroidImagePull(reference: string, csrfToken: string) {
  return apiFetch<{ reference: string; status: "canceled" }>(
    "/api/v1/controller/catalog/image-pulls/cancel",
    {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey("web-image-pull-cancel") },
      body: JSON.stringify({ reference }),
    },
    csrfToken,
  );
}

export function removeLocalRedroidImage(reference: string, csrfToken: string) {
  return apiFetch<{ reference: string; status: "removed" }>(
    "/api/v1/controller/catalog/redroid-images/remove",
    {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey("web-image-remove") },
      body: JSON.stringify({ reference }),
    },
    csrfToken,
  );
}

export type ImageBuildProduct = {
  tag: string;
  digest: string;
  hasGms: boolean;
  gappsVersion?: string;
  gappsMatched?: boolean;
  /** arm64 payload on an x86_64 image, run through the image's translation. */
  gappsTranslated?: boolean;
};

export type ImageBuild = {
  tag: string;
  base: string;
  version: string;
  revision: number;
  withGms: boolean;
  status: "running" | "succeeded" | "failed" | "canceled";
  phase?: "fetch_magisk" | "build_identity" | "fetch_gapps" | "build_gms";
  detail?: string;
  startedAt: string;
  updatedAt: string;
  lastError?: string;
  artifacts?: ImageBuildProduct[];
};

export type ImageBuildInput = {
  base: string;
  version: string;
  revision: number;
  withGms: boolean;
  gmsFallback: boolean;
};

export type GmsPayload = {
  androidRelease: string;
  version: string;
  pinned: boolean;
};

/**
 * What a build from one base would use, as the Controller resolved it. Only the
 * Controller can say whether an image carries NDK translation: that is a fact
 * about its files, not its tag.
 */
export type GmsPayloadResolution = {
  base: string;
  architecture: "x86_64" | "arm64-v8a";
  androidRelease: string;
  translation?: boolean;
  kind: "match" | "translated" | "substitute" | "unpinned" | "none";
  version?: string;
  payloadArchitecture?: "x86_64" | "arm64-v8a";
};

export type GmsPayloadMatrix = {
  architectures: Record<string, GmsPayload[]>;
  newest: Record<string, string>;
  resolution?: GmsPayloadResolution;
};

export function listGmsPayloads(base: string, version: string) {
  const query = new URLSearchParams({ base, version });
  return apiFetch<GmsPayloadMatrix>(
    `/api/v1/controller/catalog/gms-payloads?${query.toString()}`,
  );
}

export function listImageBuilds() {
  return apiFetch<{ builds: ImageBuild[] }>(
    "/api/v1/controller/catalog/image-builds",
  );
}

export function startImageBuild(input: ImageBuildInput, csrfToken: string) {
  return apiFetch<ImageBuild>(
    "/api/v1/controller/catalog/image-builds",
    {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey("web-image-build") },
      body: JSON.stringify(input),
    },
    csrfToken,
  );
}

export function cancelImageBuild(tag: string, csrfToken: string) {
  return apiFetch<{ tag: string; status: "canceling" }>(
    "/api/v1/controller/catalog/image-builds/cancel",
    {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey("web-image-build-cancel") },
      body: JSON.stringify({ tag }),
    },
    csrfToken,
  );
}

export type ProxyCheckInput = {
  mode: "none" | "http" | "socks5";
  host?: string;
  port?: number;
};

/** What ipinfo.io reported for the upstream's exit; only `ip` is guaranteed. */
export type ProxyEgress = {
  ip: string;
  hostname?: string;
  city?: string;
  region?: string;
  country?: string;
  loc?: string;
  org?: string;
  postal?: string;
  timezone?: string;
};

export type ProxyCheckResult = {
  reachable: boolean;
  latencyMs: number;
  target: string;
  failure?: string;
  detail?: string;
  egress?: ProxyEgress;
  egressDetail?: string;
  checkedAt: string;
};

export function checkProxyProfile(input: ProxyCheckInput, csrfToken: string) {
  return apiFetch<ProxyCheckResult>(
    "/api/v1/controller/catalog/proxy-checks",
    {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey("web-proxy-check") },
      body: JSON.stringify(input),
    },
    csrfToken,
  );
}

export function deleteCatalogImage(id: string, csrfToken: string) {
  return apiFetch<void>(
    `/api/v1/controller/catalog/images/${encodeURIComponent(id)}`,
    {
      method: "DELETE",
      headers: {
        "Idempotency-Key": idempotencyKey("web-catalog-image-delete"),
      },
    },
    csrfToken,
  );
}

export function deleteResourceProfile(id: string, csrfToken: string) {
  return apiFetch<void>(
    `/api/v1/controller/catalog/resource-profiles/${encodeURIComponent(id)}`,
    {
      method: "DELETE",
      headers: {
        "Idempotency-Key": idempotencyKey("web-resource-profile-delete"),
      },
    },
    csrfToken,
  );
}

export function deleteProxyProfile(id: string, csrfToken: string) {
  return apiFetch<void>(
    `/api/v1/controller/catalog/proxy-profiles/${encodeURIComponent(id)}`,
    {
      method: "DELETE",
      headers: {
        "Idempotency-Key": idempotencyKey("web-network-delete"),
      },
    },
    csrfToken,
  );
}

export function saveCatalogEntry(
  kind: CatalogKind,
  payload: CatalogPayload,
  csrfToken: string,
) {
  return apiFetch<void>(
    `/api/v1/controller/catalog/${kind}/${encodeURIComponent(String(payload.id))}`,
    {
      method: "PUT",
      headers: { "Idempotency-Key": idempotencyKey("web-catalog-save") },
      body: JSON.stringify(payload),
    },
    csrfToken,
  );
}
