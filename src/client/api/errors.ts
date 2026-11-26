import { ApiErrorSchema, type ApiError } from "@shared/api";

export class ApiRequestError extends Error implements ApiError {
  readonly error: ApiError["error"];
  readonly retryable: boolean;
  constructor(error: ApiError["error"], message: string, retryable: boolean) {
    super(message);
    this.name = "ApiRequestError";
    this.error = error;
    this.retryable = retryable;
  }
  toApiError(): ApiError {
    return { error: this.error, message: this.message, retryable: this.retryable };
  }
}

/** Normalises anything thrown into the ApiError shape (used by the engine). */
export function toApiError(e: unknown): ApiError {
  if (e instanceof ApiRequestError) return e.toApiError();
  const shaped = ApiErrorSchema.safeParse(e);
  if (shaped.success) return shaped.data;
  return {
    error: "internal",
    message: e instanceof Error ? e.message : "Something went wrong.",
    retryable: true,
  };
}

