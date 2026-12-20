import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import i18n from "@/i18n";
import { queryKeys } from "@/features/controller/ported/lib/query-keys";
import { errorMessage } from "@/features/controller/ported/lib/api";
import { useSession } from "@/features/controller/ported/session";
import {
  cancelImageBuild,
  cancelRedroidImagePull,
  checkProxyProfile,
  deleteProxyProfile,
  deleteResourceProfile,
  listGmsPayloads,
  listImageBuilds,
  startImageBuild,
  deleteCatalogImage,
  getCatalog,
  listImageCandidates,
  listRedroidImages,
  pullRedroidImage,
  removeLocalRedroidImage,
  saveCatalogEntry,
} from "./api";
import type { ImageProfile } from "@/features/controller/ported/lib/api";
import type { ImageBuildInput, ProxyCheckInput } from "./api";
import type { CatalogKind, CatalogPayload } from "./schema";

export function useCatalogQuery() {
  return useQuery({
    queryKey: queryKeys.catalog,
    queryFn: getCatalog,
    staleTime: 30_000,
  });
}

export function useImagePullCancelMutation() {
  const session = useSession();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (reference: string) =>
      cancelRedroidImagePull(reference, session.csrfToken),
    onSuccess: () => {
      toast.success(i18n.t("catalog.toasts.pullCanceled"));
      void queryClient.invalidateQueries({ queryKey: queryKeys.redroidImages });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.imageCandidates,
      });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
}

export function useLocalImageRemoveMutation() {
  const session = useSession();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (reference: string) =>
      removeLocalRedroidImage(reference, session.csrfToken),
    onSuccess: () => {
      toast.success(i18n.t("catalog.toasts.localCleared"));
      void queryClient.invalidateQueries({ queryKey: queryKeys.redroidImages });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.imageCandidates,
      });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
}

/**
 * Probing an upstream is a mutation only in the sense that it goes out to the
 * network; nothing is cached or invalidated, and a failed probe is a successful
 * call whose result the caller renders. Errors here mean the check could not be
 * run at all.
 */
export function useProxyCheckMutation() {
  const session = useSession();
  return useMutation({
    mutationFn: (input: ProxyCheckInput) =>
      checkProxyProfile(input, session.csrfToken),
    onError: (error) => toast.error(errorMessage(error)),
  });
}

/**
 * Flips one published image between usable and blocked.
 *
 * 恢复 returns the image to approved rather than to testing. Blocking is an
 * operational switch, not a verdict on the image: it does not undo the
 * verification that approved it, and dropping to testing silently breaks every
 * instance that references it - a reconfigure fails with CATALOG_NOT_APPROVED
 * at create_container, after the old container is already gone.
 *
 * It reuses the catalog upsert rather than adding a status-only route: the
 * Controller's contract for an image is the whole record, and sending anything
 * less would quietly drop fields the console did not know about.
 */
export function useImageStatusMutation() {
  const session = useSession();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      image,
      status,
    }: {
      image: ImageProfile;
      status: ImageProfile["status"];
    }) =>
      saveCatalogEntry(
        "images",
        {
          id: image.id,
          name: image.name,
          androidRelease: image.androidRelease,
          apiLevel: image.apiLevel,
          imageDigest: image.imageDigest,
          architecture: image.architecture,
          minimumKernel: image.minimumKernel ?? "",
          hasIdentityLayer: Boolean(image.hasIdentityLayer),
          status,
        },
        session.csrfToken,
      ),
    onSuccess: (_result, variables) => {
      toast.success(
        variables.status === "blocked"
          ? i18n.t("catalog.toasts.imageBlocked")
          : i18n.t("catalog.toasts.imageRestored"),
      );
      void queryClient.invalidateQueries({ queryKey: queryKeys.catalog });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
}

export function useCatalogImageDeleteMutation() {
  const session = useSession();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => deleteCatalogImage(id, session.csrfToken),
    onSuccess: () => {
      toast.success(i18n.t("catalog.toasts.imageDeleted"));
      void queryClient.invalidateQueries({ queryKey: queryKeys.catalog });
      void queryClient.invalidateQueries({ queryKey: queryKeys.redroidImages });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.imageCandidates,
      });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
}

export function useResourceProfileDeleteMutation() {
  const session = useSession();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => deleteResourceProfile(id, session.csrfToken),
    onSuccess: () => {
      toast.success(i18n.t("catalog.toasts.specDeleted"));
      void queryClient.invalidateQueries({ queryKey: queryKeys.catalog });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
}

export function useProxyProfileDeleteMutation() {
  const session = useSession();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => deleteProxyProfile(id, session.csrfToken),
    onSuccess: () => {
      toast.success(i18n.t("catalog.toasts.networkDeleted"));
      void queryClient.invalidateQueries({ queryKey: queryKeys.catalog });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
}

export function useImageCandidatesQuery(enabled = true) {
  return useQuery({
    queryKey: queryKeys.imageCandidates,
    queryFn: listImageCandidates,
    staleTime: 15_000,
    enabled,
  });
}

export function useRedroidImagesQuery(enabled = true) {
  return useQuery({
    queryKey: queryKeys.redroidImages,
    queryFn: listRedroidImages,
    staleTime: 15_000,
    enabled,
    refetchInterval: (query) =>
      query.state.data?.images.some(
        (image) => image.downloadStatus === "pulling",
      )
        ? 2_000
        : false,
  });
}

/**
 * Builds are minutes long, so the list polls while one is running and stops as
 * soon as none is - the same arrangement the download list uses.
 */
export function useImageBuildsQuery(enabled = true) {
  return useQuery({
    queryKey: queryKeys.imageBuilds,
    queryFn: listImageBuilds,
    staleTime: 5_000,
    enabled,
    refetchInterval: (query) =>
      query.state.data?.builds.some((build) => build.status === "running")
        ? 2_000
        : false,
  });
}

/**
 * What MindTheGapps publishes, and what a build from this base would use.
 * Both are fixed for a given digest and Controller build - the Controller
 * caches the image check per digest too - so the answer is kept.
 */
export function useGmsPayloadsQuery(
  base: string,
  version: string,
  enabled = true,
) {
  return useQuery({
    queryKey: queryKeys.gmsPayloads(base, version),
    queryFn: () => listGmsPayloads(base, version),
    staleTime: Infinity,
    enabled,
  });
}

export function useImageBuildMutation() {
  const session = useSession();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: ImageBuildInput) =>
      startImageBuild(input, session.csrfToken),
    onSuccess: (build) => {
      toast.success(
        build.withGms
          ? i18n.t("catalog.toasts.buildGms")
          : i18n.t("catalog.toasts.buildIdentity"),
      );
      void queryClient.invalidateQueries({ queryKey: queryKeys.imageBuilds });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
}

export function useImageBuildCancelMutation() {
  const session = useSession();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (tag: string) => cancelImageBuild(tag, session.csrfToken),
    onSuccess: () => {
      toast.success(i18n.t("catalog.toasts.buildCanceled"));
      void queryClient.invalidateQueries({ queryKey: queryKeys.imageBuilds });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
}

export function useImagePullMutation() {
  const session = useSession();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (reference: string) =>
      pullRedroidImage(reference, session.csrfToken),
    onSuccess: (result) => {
      toast.success(
        result.status === "downloaded"
          ? i18n.t("catalog.toasts.alreadyLocal")
          : i18n.t("catalog.toasts.pullStarted"),
      );
      void queryClient.invalidateQueries({ queryKey: queryKeys.redroidImages });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.imageCandidates,
      });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
}

export function useCatalogMutation() {
  const session = useSession();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      kind,
      payload,
    }: {
      kind: CatalogKind;
      payload: CatalogPayload;
    }) => saveCatalogEntry(kind, payload, session.csrfToken),
    onSuccess: () => {
      toast.success(i18n.t("catalog.toasts.saved"));
      void queryClient.invalidateQueries({ queryKey: queryKeys.catalog });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
}
