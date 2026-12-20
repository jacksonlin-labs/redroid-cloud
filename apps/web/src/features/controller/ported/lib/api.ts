import { currentCsrfToken, refreshCsrf } from "@/api";
import i18n from "@/i18n";
import { errorsZh } from "@/locales/errors";
import type { components } from "@/features/controller/ported/api/schema";

export type Dashboard = components["schemas"]["Dashboard"];
export type Instance = components["schemas"]["Instance"];
export type Operation = components["schemas"]["Operation"];
export type OperationPage = components["schemas"]["OperationPage"];
export type Catalog = components["schemas"]["Catalog"];
export type ImageProfile = components["schemas"]["Image"];
export type ImageCandidate = components["schemas"]["ImageCandidate"];
export type RedroidImage = components["schemas"]["RedroidImage"];
export type ResourceProfile = components["schemas"]["ResourceProfile"];
export type ProxyProfile = components["schemas"]["ProxyProfile"];
export type DeviceProfile = components["schemas"]["DeviceProfile"];
export type DeviceIdentity = components["schemas"]["DeviceIdentity"];
export type Quarantine = components["schemas"]["Quarantine"];
export type AuditEvent = components["schemas"]["AuditEvent"];
export type Inventory = components["schemas"]["Inventory"];
export type ProvisionResult = components["schemas"]["ProvisionResult"];
export type OperationTicket = components["schemas"]["OperationTicket"];
export type BootProfile = components["schemas"]["BootProfile"];
export type InstanceConfigurationPatch =
  components["schemas"]["InstanceConfigurationPatch"];
export type ReconfigureResult = components["schemas"]["ReconfigureResult"];
export type ConfigurationChange = components["schemas"]["ConfigurationChange"];

export class APIError extends Error {
  status: number;
  code: string;
  details?: Record<string, string | number>;

  constructor(
    status: number,
    code: string,
    message: string,
    details?: Record<string, string | number>,
  ) {
    super(message);
    this.name = "APIError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const knownControllerErrors = new Set(Object.keys(errorsZh.controllerError));

export function errorMessage(error: unknown): string {
  if (error instanceof APIError && knownControllerErrors.has(error.code))
    return i18n.t(`controllerError.${error.code}`);
  if (error instanceof Error) return error.message;
  return i18n.t("controllerError.unknown");
}

function shouldRedirectToLogin(path: string, status: number) {
  return status === 401;
}

function announceSessionExpired() {
  window.dispatchEvent(new Event("redroid:session-expired"));
}

/**
 * All API calls go through this same-origin client. The browser never receives
 * the long-lived Controller token; mutations use the in-memory CSRF token from
 * the short-lived admin session and the HttpOnly session cookie.
 */
export async function apiFetch<T>(
  path: string,
  init: RequestInit = {},
  csrfToken?: string,
  retryCsrf = true,
): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has("Content-Type"))
    headers.set("Content-Type", "application/json");
  if (csrfToken) headers.set("X-CSRF-Token", csrfToken);
  // Pages hold the token from the auth context they mounted with, but the
  // server rotates it on every session read. Prefer the newest one we have seen.
  const rotated = currentCsrfToken();
  if (headers.has("X-CSRF-Token") && rotated)
    headers.set("X-CSRF-Token", rotated);
  const response = await fetch(path, {
    ...init,
    headers,
    credentials: "same-origin",
  });
  if (!response.ok) {
    let code = `HTTP_${response.status}`;
    let message = response.statusText || "Request failed";
    let details: Record<string, string | number> | undefined;
    try {
      const body = (await response.json()) as {
        error?: {
          code?: string;
          message?: string;
          details?: Record<string, string | number>;
        };
      };
      code = body.error?.code ?? code;
      message = body.error?.message ?? message;
      details = body.error?.details;
    } catch {
      // A proxy/service text response still retains the HTTP status.
    }
    if (retryCsrf && code === "CSRF_INVALID" && headers.has("X-CSRF-Token")) {
      // One rotation behind is normal and recoverable; only a second failure
      // means the session is genuinely gone.
      return apiFetch<T>(path, init, await refreshCsrf(), false);
    }
    if (shouldRedirectToLogin(path, response.status)) announceSessionExpired();
    throw new APIError(response.status, code, message, details);
  }
  if (response.status === 204) return undefined as T;
  const body = (await response.json()) as {
    data?: unknown;
    pagination?: unknown;
  };
  if (!("data" in body)) return body as T;
  if (
    body.pagination !== undefined &&
    body.data !== null &&
    typeof body.data === "object" &&
    !Array.isArray(body.data)
  ) {
    const pagination = body.pagination as {
      page?: number;
      pageSize?: number;
      total?: number;
    };
    return {
      ...body.data,
      ...pagination,
      limit: pagination.pageSize,
      offset:
        pagination.page !== undefined && pagination.pageSize !== undefined
          ? (pagination.page - 1) * pagination.pageSize
          : undefined,
    } as T;
  }
  return body.data as T;
}

export function operationTerminal(status: string): boolean {
  return ["succeeded", "failed", "canceled"].includes(status);
}

export function idempotencyKey(prefix: string): string {
  const browserCrypto = globalThis.crypto;
  if (typeof browserCrypto?.randomUUID === "function") {
    return `${prefix}-${browserCrypto.randomUUID()}`;
  }
  if (typeof browserCrypto?.getRandomValues !== "function") {
    throw new Error("Secure random number generation is unavailable");
  }
  const bytes = browserCrypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (value) => value.toString(16).padStart(2, "0"));
  const uuid = [
    hex.slice(0, 4).join(""),
    hex.slice(4, 6).join(""),
    hex.slice(6, 8).join(""),
    hex.slice(8, 10).join(""),
    hex.slice(10, 16).join(""),
  ].join("-");
  return `${prefix}-${uuid}`;
}

export function operationQuery(
  filters: Record<string, string | number | undefined>,
): string {
  const query = new URLSearchParams();
  Object.entries(filters).forEach(([key, value]) => {
    if (value !== undefined && value !== "") query.set(key, String(value));
  });
  const encoded = query.toString();
  return encoded ? `?${encoded}` : "";
}
