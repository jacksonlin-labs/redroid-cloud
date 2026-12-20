import type { ErrorCode } from "@redroid/shared";

export class PlatformError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly status:
      | 400
      | 401
      | 403
      | 404
      | 409
      | 413
      | 429
      | 500
      | 502
      | 503,
    public readonly retryable = false,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}
