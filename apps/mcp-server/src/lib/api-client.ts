import { ERROR_CODES, type ApiErrorBody, type ErrorCode } from '@twiggy/shared';

export class CommerceApiError extends Error {
  public readonly statusCode: number;
  public readonly errorCode: ErrorCode;
  public readonly details?: Record<string, unknown>;

  constructor(
    statusCode: number,
    errorCode: ErrorCode,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'CommerceApiError';
    this.statusCode = statusCode;
    this.errorCode = errorCode;
    this.details = details;
  }
}

export interface CommerceApiClientOptions {
  apiBaseUrl: string;
  bearerToken: string;
  timeoutMs: number;
  requestId?: string;
}

/**
 * Thin typed HTTP adapter to Twiggy Commerce API.
 * Forwards the verified user's Bearer JWT on every call.
 * Zero direct database access. Zero duplicated business logic.
 */
export class CommerceApiClient {
  private readonly baseUrl: string;
  private readonly bearerToken: string;
  private readonly timeoutMs: number;
  private readonly requestId?: string;

  constructor(options: CommerceApiClientOptions) {
    this.baseUrl = options.apiBaseUrl.replace(/\/+$/, '');
    this.bearerToken = options.bearerToken;
    this.timeoutMs = options.timeoutMs;
    this.requestId = options.requestId;
  }

  async request<TResponse>(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    options?: {
      query?: Record<string, string | number | boolean | undefined>;
      body?: unknown;
    },
  ): Promise<TResponse> {
    const url = new URL(`${this.baseUrl}${path}`);
    if (options?.query) {
      for (const [key, value] of Object.entries(options.query)) {
        if (value !== undefined) {
          url.searchParams.set(key, String(value));
        }
      }
    }

    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.bearerToken}`,
      Accept: 'application/json',
    };
    if (this.requestId) {
      headers['X-Request-Id'] = this.requestId;
    }
    if (options?.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    let res: Response;
    try {
      res = await fetch(url.toString(), {
        method,
        headers,
        body: options?.body !== undefined ? JSON.stringify(options.body) : undefined,
        signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timer);
      const isTimeout = err instanceof Error && err.name === 'AbortError';
      throw new CommerceApiError(
        503,
        ERROR_CODES.INTERNAL_ERROR,
        isTimeout
          ? 'Commerce API request timed out.'
          : 'Unable to reach Commerce API.',
      );
    } finally {
      clearTimeout(timer);
    }

    let payload: unknown = null;
    try {
      payload = await res.json();
    } catch {
      payload = null;
    }

    if (!res.ok) {
      const apiErr = (payload as Partial<ApiErrorBody> | null)?.error;
      const code =
        apiErr?.code && apiErr.code in ERROR_CODES
          ? apiErr.code
          : ERROR_CODES.INTERNAL_ERROR;
      const message =
        typeof apiErr?.message === 'string' && apiErr.message.length > 0
          ? apiErr.message
          : `Commerce API request failed with HTTP ${res.status}.`;
      throw new CommerceApiError(res.status, code, message, apiErr?.details);
    }

    return payload as TResponse;
  }
}
