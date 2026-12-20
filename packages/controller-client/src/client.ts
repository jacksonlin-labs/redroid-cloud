import { createHmac } from "node:crypto";
import { z } from "zod";
import { mapControllerErrorCode } from "./adapters.js";
import {
  auditEventSchema,
  catalogSchema,
  dashboardSchema,
  healthSchema,
  imageCandidateSchema,
  gmsPayloadMatrixSchema,
  imageBuildSchema,
  imagePullSchema,
  instanceSchema,
  inventorySchema,
  operationPageSchema,
  operationSchema,
  operationTicketSchema,
  proxyCheckSchema,
  quarantineSchema,
  reconfigureResultSchema,
  redroidImageSchema,
  provisionResultSchema,
  type AuditEvent,
  type Catalog,
  type Dashboard,
  type Health,
  type ImageCandidate,
  type GmsPayloadMatrix,
  type ImageBuild,
  type ImagePull,
  type Instance,
  type InstanceConfigurationPatch,
  type Inventory,
  type Operation,
  type OperationPage,
  type OperationStatus,
  type OperationType,
  type OperationTicket,
  type ProvisionResult,
  type ProxyCheck,
  type Quarantine,
  type ReconfigureResult,
  type QuarantineStatus,
  type RedroidImage,
} from "./schemas.js";

export class ControllerClientError extends Error {
  constructor(
    readonly status: number,
    readonly controllerCode: string,
    readonly platformCode: string,
    message: string,
    readonly retryable: boolean,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "ControllerClientError";
  }
}
export type ControllerFetch = (
  input: string,
  init: RequestInit,
) => Promise<Response>;
export interface ControllerClientOptions {
  baseUrl: string;
  bearerToken: string;
  fetch?: ControllerFetch;
  timeoutMs?: number;
  platformSigningKey?: string;
  now?: () => Date;
}

export interface ControllerRequestIdentity {
  actor: string;
  correlationId: string;
}
export type LifecycleAction = "start" | "stop" | "reset" | "rebuild" | "delete";

export interface OperationListQuery {
  instanceId?: string;
  status?: OperationStatus;
  type?: OperationType;
  limit?: number;
  offset?: number;
}

export interface QuarantineListQuery {
  status?: QuarantineStatus;
  limit?: number;
}

/**
 * Controllers before SR-T40 name the publication switch `publishToStf`; newer
 * ones call it `publish`. Reading either keeps instance reads working while
 * the platform runs ahead of the Controller during a deploy, and after a
 * Controller rollback. Requests always use the new name. Remove once no
 * pre-SR-T40 Controller can be deployed.
 */
const LEGACY_PUBLISH_KEY = "publishToStf";
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const withLegacyPublish = (value: unknown): unknown => {
  if (!isRecord(value) || "publish" in value || !(LEGACY_PUBLISH_KEY in value))
    return value;
  const { [LEGACY_PUBLISH_KEY]: publish, ...rest } = value;
  return { ...rest, publish };
};
const instanceResponseSchema = z.preprocess(withLegacyPublish, instanceSchema);
const reconfigureResponseSchema = z.preprocess(
  (value) =>
    isRecord(value)
      ? { ...value, configuration: withLegacyPublish(value.configuration) }
      : value,
  reconfigureResultSchema,
);

const queryString = (values: Record<string, string | number | undefined>) => {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(values))
    if (value !== undefined && value !== "") query.set(key, String(value));
  const encoded = query.toString();
  return encoded ? `?${encoded}` : "";
};

export class ControllerClient {
  readonly #baseUrl: string;
  readonly #token: string;
  readonly #fetch: ControllerFetch;
  readonly #timeoutMs: number;
  readonly #signingKey?: string;
  readonly #now: () => Date;
  constructor(options: ControllerClientOptions) {
    const url = new URL(options.baseUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:")
      throw new Error("Controller baseUrl must use HTTP(S)");
    this.#baseUrl = url.toString().replace(/\/$/, "");
    this.#token = options.bearerToken;
    this.#fetch = options.fetch ?? globalThis.fetch;
    this.#timeoutMs = options.timeoutMs ?? 5_000;
    if (options.platformSigningKey && options.platformSigningKey.length < 32)
      throw new Error(
        "Controller platformSigningKey must contain at least 32 characters",
      );
    this.#signingKey = options.platformSigningKey;
    this.#now = options.now ?? (() => new Date());
  }
  async #request<T>(
    method: string,
    path: string,
    schema: z.ZodType<T>,
    options: {
      body?: unknown;
      idempotencyKey?: string;
      identity?: ControllerRequestIdentity;
    } = {},
  ): Promise<T> {
    const signal = AbortSignal.timeout(this.#timeoutMs);
    const headers: Record<string, string> = {
      Accept: "application/json",
      Authorization: `Bearer ${this.#token}`,
    };
    if (options.body !== undefined)
      headers["Content-Type"] = "application/json";
    if (options.idempotencyKey)
      headers["Idempotency-Key"] = options.idempotencyKey;
    if (options.identity) {
      if (!this.#signingKey)
        throw new Error("Controller mutation signing is not configured");
      const timestamp = this.#now().toISOString();
      const source = "platform";
      const canonical = [
        timestamp,
        method,
        path,
        options.identity.actor,
        source,
        options.identity.correlationId,
      ].join("\n");
      headers["X-Redroid-Actor"] = options.identity.actor;
      headers["X-Redroid-Source"] = source;
      headers["X-Redroid-Correlation-Id"] = options.identity.correlationId;
      headers["X-Redroid-Timestamp"] = timestamp;
      headers["X-Redroid-Signature"] = createHmac("sha256", this.#signingKey)
        .update(canonical)
        .digest("hex");
    }
    let response: Response;
    try {
      response = await this.#fetch(`${this.#baseUrl}${path}`, {
        method,
        headers,
        ...(options.body !== undefined
          ? { body: JSON.stringify(options.body) }
          : {}),
        signal,
      });
    } catch {
      throw new ControllerClientError(
        503,
        "CONTROLLER_UNAVAILABLE",
        "CONTROLLER_UNAVAILABLE",
        "Controller 暂时不可用",
        true,
      );
    }
    const body: unknown =
      response.status === 204
        ? undefined
        : await response.json().catch(() => undefined);
    if (!response.ok) {
      const error = (
        body as
          | { error?: { code?: unknown; message?: unknown; details?: unknown } }
          | undefined
      )?.error;
      const code =
        typeof error?.code === "string"
          ? error.code
          : `HTTP_${response.status}`;
      throw new ControllerClientError(
        response.status,
        code,
        mapControllerErrorCode(code),
        response.status >= 500
          ? "Controller 暂时不可用"
          : "Controller 拒绝了请求",
        response.status >= 500,
        typeof error?.details === "object" && error.details !== null
          ? (error.details as Record<string, unknown>)
          : undefined,
      );
    }
    const parsed = schema.safeParse(body);
    if (!parsed.success)
      throw new ControllerClientError(
        502,
        "MALFORMED_RESPONSE",
        "CONTROLLER_UNAVAILABLE",
        "Controller 返回了不符合合同的数据",
        false,
      );
    return parsed.data;
  }
  #get<T>(path: string, schema: z.ZodType<T>): Promise<T> {
    return this.#request("GET", path, schema);
  }
  getLiveness(): Promise<Health> {
    return this.#get("/health/live", healthSchema);
  }
  getReadiness(): Promise<Health> {
    return this.#get("/health/ready", healthSchema);
  }
  getDashboard(): Promise<Dashboard> {
    return this.#get("/api/v1/dashboard", dashboardSchema);
  }
  listInstances(): Promise<Instance[]> {
    return this.#get(
      "/api/v1/instances",
      z
        .object({ instances: instanceResponseSchema.array() })
        .transform((value) => value.instances),
    );
  }
  getInstance(id: string): Promise<Instance> {
    return this.#get(
      `/api/v1/instances/${encodeURIComponent(id)}`,
      instanceResponseSchema,
    );
  }
  getCatalog(): Promise<Catalog> {
    return this.#get("/api/v1/catalog", catalogSchema);
  }
  listImageCandidates(): Promise<ImageCandidate[]> {
    return this.#get(
      "/api/v1/catalog/image-candidates",
      z
        .object({ candidates: imageCandidateSchema.array() })
        .transform((value) => value.candidates),
    );
  }
  listRedroidImages(): Promise<RedroidImage[]> {
    return this.#get(
      "/api/v1/catalog/redroid-images",
      z
        .object({ images: redroidImageSchema.array() })
        .transform((value) => value.images),
    );
  }
  listOperations(query: OperationListQuery = {}): Promise<OperationPage> {
    return this.#get(
      `/api/v1/operations${queryString({
        instanceId: query.instanceId,
        status: query.status,
        type: query.type,
        limit: query.limit,
        offset: query.offset,
      })}`,
      operationPageSchema,
    );
  }
  getOperation(id: string): Promise<Operation> {
    return this.#get(
      `/api/v1/operations/${encodeURIComponent(id)}`,
      operationSchema,
    );
  }
  listQuarantines(query: QuarantineListQuery = {}): Promise<Quarantine[]> {
    return this.#get(
      `/api/v1/quarantines${queryString({
        status: query.status,
        limit: query.limit,
      })}`,
      z
        .object({ quarantines: quarantineSchema.array() })
        .transform((value) => value.quarantines),
    );
  }
  listAuditEvents(limit = 500): Promise<AuditEvent[]> {
    return this.#get(
      `/api/v1/audit${queryString({ limit })}`,
      z
        .object({ events: auditEventSchema.array() })
        .transform((value) => value.events),
    );
  }
  getInventory(): Promise<Inventory> {
    return this.#get("/api/v1/inventory", inventorySchema);
  }

  createInstance(
    input: {
      displayName?: string;
      imageId: string;
      resourceProfileId: string;
      proxyProfileId?: string;
      deviceProfileId?: string;
      publish: boolean;
      automaticReclaim?: boolean;
      ttlSeconds?: number;
    },
    idempotencyKey: string,
    identity: ControllerRequestIdentity,
  ): Promise<ProvisionResult> {
    return this.#request("POST", "/api/v1/instances", provisionResultSchema, {
      body: input,
      idempotencyKey,
      identity,
    });
  }
  renameInstance(
    id: string,
    displayName: string,
    idempotencyKey: string,
    identity: ControllerRequestIdentity,
  ): Promise<void> {
    return this.#request(
      "PATCH",
      `/api/v1/instances/${encodeURIComponent(id)}`,
      z.undefined(),
      { body: { displayName }, idempotencyKey, identity },
    );
  }
  reconfigureInstance(
    id: string,
    patch: InstanceConfigurationPatch,
    idempotencyKey: string,
    identity: ControllerRequestIdentity,
  ): Promise<ReconfigureResult> {
    return this.#request(
      "PATCH",
      `/api/v1/instances/${encodeURIComponent(id)}/configuration`,
      reconfigureResponseSchema,
      { body: patch, idempotencyKey, identity },
    );
  }
  scheduleInstanceAction(
    id: string,
    action: LifecycleAction,
    body: { resetData?: boolean },
    idempotencyKey: string,
    identity: ControllerRequestIdentity,
  ): Promise<OperationTicket> {
    return this.#request(
      "POST",
      `/api/v1/instances/${encodeURIComponent(id)}/actions/${action}`,
      operationTicketSchema,
      { body, idempotencyKey, identity },
    );
  }
  renewLease(
    id: string,
    ttlSeconds: number,
    idempotencyKey: string,
    identity: ControllerRequestIdentity,
  ): Promise<void> {
    return this.#request(
      "POST",
      `/api/v1/instances/${encodeURIComponent(id)}/lease/renew`,
      z.undefined(),
      { body: { ttlSeconds }, idempotencyKey, identity },
    );
  }
  /** Removes a deleted instance's record and its operation history. */
  purgeInstance(
    id: string,
    idempotencyKey: string,
    identity: ControllerRequestIdentity,
  ): Promise<{ instanceId: string; status: "purged" }> {
    return this.#request(
      "POST",
      `/api/v1/instances/${encodeURIComponent(id)}/purge`,
      z.object({ instanceId: z.string(), status: z.literal("purged") }),
      { idempotencyKey, identity },
    );
  }
  cancelOperation(
    id: string,
    idempotencyKey: string,
    identity: ControllerRequestIdentity,
  ): Promise<void> {
    return this.#request(
      "POST",
      `/api/v1/operations/${encodeURIComponent(id)}/cancel`,
      z.undefined(),
      { idempotencyKey, identity },
    );
  }
  requeueQuarantine(
    id: string,
    resetFailureBudget: boolean,
    idempotencyKey: string,
    identity: ControllerRequestIdentity,
  ): Promise<void> {
    return this.#request(
      "POST",
      `/api/v1/quarantines/${encodeURIComponent(id)}/requeue`,
      z.undefined(),
      { body: { confirm: id, resetFailureBudget }, idempotencyKey, identity },
    );
  }
  pullImage(
    reference: string,
    idempotencyKey: string,
    identity: ControllerRequestIdentity,
  ): Promise<ImagePull> {
    return this.#request(
      "POST",
      "/api/v1/catalog/image-pulls",
      imagePullSchema,
      { body: { reference }, idempotencyKey, identity },
    );
  }
  cancelImagePull(
    reference: string,
    idempotencyKey: string,
    identity: ControllerRequestIdentity,
  ): Promise<ImagePull> {
    return this.#request(
      "POST",
      "/api/v1/catalog/image-pulls/cancel",
      imagePullSchema,
      { body: { reference }, idempotencyKey, identity },
    );
  }
  removeLocalImage(
    reference: string,
    idempotencyKey: string,
    identity: ControllerRequestIdentity,
  ): Promise<{ reference: string; status: "removed" }> {
    return this.#request(
      "POST",
      "/api/v1/catalog/redroid-images/remove",
      z.object({ reference: z.string(), status: z.literal("removed") }),
      { body: { reference }, idempotencyKey, identity },
    );
  }
  listImageBuilds(): Promise<{ builds: ImageBuild[] }> {
    return this.#request(
      "GET",
      "/api/v1/catalog/image-builds",
      z.object({ builds: z.array(imageBuildSchema) }),
      {},
    );
  }
  /**
   * With `base` and `version`, the Controller also resolves the payload that a
   * build from that base would use; that may inspect the image.
   */
  listGmsPayloads(
    query: { base?: string; version?: string } = {},
  ): Promise<GmsPayloadMatrix> {
    return this.#request(
      "GET",
      `/api/v1/catalog/gms-payloads${queryString({
        base: query.base,
        version: query.version,
      })}`,
      gmsPayloadMatrixSchema,
      {},
    );
  }
  startImageBuild(
    input: {
      base: string;
      version: string;
      revision: number;
      withGms?: boolean;
      gmsFallback?: boolean;
    },
    idempotencyKey: string,
    identity: ControllerRequestIdentity,
  ): Promise<ImageBuild> {
    return this.#request(
      "POST",
      "/api/v1/catalog/image-builds",
      imageBuildSchema,
      { body: input, idempotencyKey, identity },
    );
  }
  cancelImageBuild(
    tag: string,
    idempotencyKey: string,
    identity: ControllerRequestIdentity,
  ): Promise<{ tag: string; status: "canceling" }> {
    return this.#request(
      "POST",
      "/api/v1/catalog/image-builds/cancel",
      z.object({ tag: z.string(), status: z.literal("canceling") }),
      { body: { tag }, idempotencyKey, identity },
    );
  }
  checkProxyProfile(
    input: { mode: string; host?: string; port?: number },
    idempotencyKey: string,
    identity: ControllerRequestIdentity,
  ): Promise<ProxyCheck> {
    return this.#request(
      "POST",
      "/api/v1/catalog/proxy-checks",
      proxyCheckSchema,
      { body: input, idempotencyKey, identity },
    );
  }
  upsertImage(
    id: string,
    input: Catalog["images"][number],
    idempotencyKey: string,
    identity: ControllerRequestIdentity,
  ): Promise<void> {
    return this.#request(
      "PUT",
      `/api/v1/catalog/images/${encodeURIComponent(id)}`,
      z.undefined(),
      { body: input, idempotencyKey, identity },
    );
  }
  deleteResourceProfile(
    id: string,
    idempotencyKey: string,
    identity: ControllerRequestIdentity,
  ): Promise<void> {
    return this.#request(
      "DELETE",
      `/api/v1/catalog/resource-profiles/${encodeURIComponent(id)}`,
      z.undefined(),
      { idempotencyKey, identity },
    );
  }
  deleteProxyProfile(
    id: string,
    idempotencyKey: string,
    identity: ControllerRequestIdentity,
  ): Promise<void> {
    return this.#request(
      "DELETE",
      `/api/v1/catalog/proxy-profiles/${encodeURIComponent(id)}`,
      z.undefined(),
      { idempotencyKey, identity },
    );
  }
  deleteImage(
    id: string,
    idempotencyKey: string,
    identity: ControllerRequestIdentity,
  ): Promise<void> {
    return this.#request(
      "DELETE",
      `/api/v1/catalog/images/${encodeURIComponent(id)}`,
      z.undefined(),
      { idempotencyKey, identity },
    );
  }
  upsertResourceProfile(
    id: string,
    input: Catalog["resourceProfiles"][number],
    idempotencyKey: string,
    identity: ControllerRequestIdentity,
  ): Promise<void> {
    return this.#request(
      "PUT",
      `/api/v1/catalog/resource-profiles/${encodeURIComponent(id)}`,
      z.undefined(),
      { body: input, idempotencyKey, identity },
    );
  }
  upsertProxyProfile(
    id: string,
    input: Catalog["proxyProfiles"][number],
    idempotencyKey: string,
    identity: ControllerRequestIdentity,
  ): Promise<void> {
    return this.#request(
      "PUT",
      `/api/v1/catalog/proxy-profiles/${encodeURIComponent(id)}`,
      z.undefined(),
      { body: input, idempotencyKey, identity },
    );
  }
  upsertDeviceProfile(
    id: string,
    input: Catalog["deviceProfiles"][number],
    idempotencyKey: string,
    identity: ControllerRequestIdentity,
  ): Promise<void> {
    return this.#request(
      "PUT",
      `/api/v1/catalog/device-profiles/${encodeURIComponent(id)}`,
      z.undefined(),
      { body: input, idempotencyKey, identity },
    );
  }
}
