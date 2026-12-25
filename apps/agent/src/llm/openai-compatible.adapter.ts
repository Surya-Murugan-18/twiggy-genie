import {
  LlmNotConfiguredError,
  LlmProviderError,
  type LlmConfig,
  type LlmFailureStage,
  type LlmMessage,
  type LlmProvider,
  type LlmToolCall,
  type LlmTurnRequest,
  type LlmTurnResponse,
} from './types.js';

const DEFAULT_BASE_URLS: Readonly<Record<string, string>> = {
  openai: 'https://api.openai.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta/openai',
  groq: 'https://api.groq.com/openai/v1',
  openrouter: 'https://openrouter.ai/api/v1',
};

const MAX_BACKOFF_MS = 60_000;
const DEFAULT_BASE_BACKOFF_MS = 2_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 45_000;
const MIN_ENV_REQUEST_TIMEOUT_MS = 1_000;
const MAX_ENV_REQUEST_TIMEOUT_MS = 180_000;
const MAX_CONNECT_RETRIES_CAP = 2;
const MAX_429_RETRIES_CAP = 3;

/**
 * Strict allowlist of failure codes that prove no HTTP request bytes reached
 * the provider (TCP connection / DNS failed before send). Ambiguous errors
 * such as ECONNRESET, UND_ERR_HEADERS_TIMEOUT, UND_ERR_BODY_TIMEOUT, ETIMEDOUT,
 * and request timeouts are deliberately EXCLUDED and never retried blindly.
 */
const SAFE_PRE_SEND_CONNECT_CODES: ReadonlySet<string> = new Set([
  'UND_ERR_CONNECT_TIMEOUT',
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
]);

export interface AdapterRuntimeOptions {
  /** Optional minimum interval (ms) between consecutive outbound LLM requests. Default 0 (no delay in normal chat). */
  minIntervalMs?: number;
  /** Maximum retries on HTTP 429 ONLY. Default 0 in normal chat; hard-capped at 3. */
  maxRetries429?: number;
  /** Maximum retries on provably pre-send connect errors ONLY. Default 0; hard-capped at 2. */
  maxRetriesConnect?: number;
  /** Per-request timeout (ms) governing each outbound HTTP call. Default 45,000 ms. */
  requestTimeoutMs?: number;
  /** Base delay (ms) for exponential backoff when Retry-After header is absent. */
  baseBackoffMs?: number;
  /** Injectable sleep function for deterministic unit testing. */
  sleepFn?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Injectable clock for deterministic unit testing. */
  nowFn?: () => number;
}

export function loadLlmConfig(env: NodeJS.ProcessEnv = process.env): LlmConfig | null {
  const provider = env.LLM_PROVIDER?.trim().toLowerCase() ?? '';
  const model = env.LLM_MODEL?.trim() ?? '';
  const apiKey = env.LLM_API_KEY?.trim() ?? '';
  const explicitBaseUrl = env.LLM_BASE_URL?.trim() ?? '';

  if (!provider && !model && !apiKey && !explicitBaseUrl) {
    return null;
  }

  const missing: string[] = [];
  if (!provider) missing.push('LLM_PROVIDER');
  if (!model) missing.push('LLM_MODEL');
  if (!apiKey) missing.push('LLM_API_KEY');

  const baseUrl = (explicitBaseUrl || DEFAULT_BASE_URLS[provider] || '').replace(/\/+$/, '');
  if (!baseUrl) missing.push('LLM_BASE_URL');

  if (missing.length > 0) {
    throw new LlmNotConfiguredError(
      `Incomplete LLM configuration. Missing environment variable(s): ${missing.join(', ')}.`,
    );
  }

  return { provider, model, baseUrl, apiKey };
}

export function parseRetryAfterMs(headerValue: string | null): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (!trimmed) return null;

  // Integer seconds format (e.g. "12")
  if (/^\d+$/.test(trimmed)) {
    const secs = Number.parseInt(trimmed, 10);
    if (Number.isFinite(secs) && secs >= 0) {
      return Math.min(secs * 1000, MAX_BACKOFF_MS);
    }
  }

  // HTTP-date format
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.min(Math.max(0, dateMs - Date.now()), MAX_BACKOFF_MS);
  }

  return null;
}

function extractSafeCauseCode(err: unknown): string {
  const obj = err as {
    code?: unknown;
    name?: unknown;
    cause?: { code?: unknown; errors?: Array<{ code?: unknown }> };
  } | null;

  const candidates: unknown[] = [
    obj?.cause?.code,
    obj?.cause?.errors?.[0]?.code,
    obj?.code,
  ];

  for (const candidate of candidates) {
    if (typeof candidate === 'string' && /^[A-Z0-9_]{2,40}$/i.test(candidate)) {
      return candidate.toUpperCase();
    }
  }

  if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
    return err.name.toUpperCase();
  }

  return 'UNKNOWN';
}

export interface ClassifiedFetchError {
  failureStage: LlmFailureStage;
  causeCode: string;
  retryable: boolean;
  statusCode: number;
  safeMessage: string;
}

export function classifyFetchError(
  err: unknown,
  providerName: string,
  callerAborted: boolean,
  timedOut: boolean,
): ClassifiedFetchError {
  if (callerAborted) {
    return {
      failureStage: 'CANCELLED',
      causeCode: 'ABORTED',
      retryable: false,
      statusCode: 499,
      safeMessage: 'LLM request was cancelled.',
    };
  }

  if (timedOut) {
    return {
      failureStage: 'TIMEOUT',
      causeCode: 'REQUEST_TIMEOUT',
      retryable: false,
      statusCode: 504,
      safeMessage: `LLM provider "${providerName}" request timed out.`,
    };
  }

  const causeCode = extractSafeCauseCode(err);

  if (causeCode === 'ABORTERROR') {
    return {
      failureStage: 'CANCELLED',
      causeCode: 'ABORTED',
      retryable: false,
      statusCode: 499,
      safeMessage: 'LLM request was cancelled.',
    };
  }

  if (causeCode === 'TIMEOUTERROR') {
    return {
      failureStage: 'TIMEOUT',
      causeCode: 'TIMEOUTERROR',
      retryable: false,
      statusCode: 504,
      safeMessage: `LLM provider "${providerName}" request timed out.`,
    };
  }

  if (SAFE_PRE_SEND_CONNECT_CODES.has(causeCode)) {
    return {
      failureStage: 'CONNECT',
      causeCode,
      retryable: true,
      statusCode: 503,
      safeMessage: `Unable to establish connection to LLM provider "${providerName}" (${causeCode}).`,
    };
  }

  return {
    failureStage: 'REQUEST_OR_RESPONSE',
    causeCode,
    retryable: false,
    statusCode: 503,
    safeMessage:
      causeCode !== 'UNKNOWN'
        ? `Unable to reach LLM provider "${providerName}" (${causeCode}).`
        : `Unable to reach LLM provider "${providerName}".`,
  };
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(
        new LlmProviderError('LLM request was cancelled.', 499, {
          failureStage: 'CANCELLED',
          causeCode: 'ABORTED',
          retryable: false,
        }),
      );
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(
        new LlmProviderError('LLM request was cancelled.', 499, {
          failureStage: 'CANCELLED',
          causeCode: 'ABORTED',
          retryable: false,
        }),
      );
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function toWireMessage(msg: LlmMessage): Record<string, unknown> {
  switch (msg.role) {
    case 'system':
      return { role: 'system', content: msg.content };
    case 'user':
      return { role: 'user', content: msg.content };
    case 'tool':
      return {
        role: 'tool',
        tool_call_id: msg.toolCallId,
        name: msg.name,
        content: msg.content,
      };
    case 'assistant':
      return {
        role: 'assistant',
        content: msg.content,
        ...(msg.toolCalls && msg.toolCalls.length > 0
          ? {
              tool_calls: msg.toolCalls.map((tc) => ({
                id: tc.id,
                type: 'function',
                function: {
                  name: tc.name,
                  arguments: tc.argumentsRaw,
                },
                ...(tc.extraContent ? { extra_content: tc.extraContent } : {}),
              })),
            }
          : {}),
      };
  }
}

interface WireResponse {
  model?: string;
  choices?: Array<{
    finish_reason?: string;
    message?: {
      content?: string | null;
      tool_calls?: Array<{
        id?: string;
        function?: { name?: string; arguments?: string };
        extra_content?: Record<string, unknown>;
      }>;
    };
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
}

/**
 * Provider-agnostic OpenAI-compatible native tool-calling adapter.
 * Supports optional inter-request pacing (tracked strictly as pacingWaitMs),
 * configurable per-request timeout, and bounded retries strictly for HTTP 429
 * and provably pre-send connect failures (tracked separately as retryCount and
 * retryWaitMs). Never replays MCP tool calls or ambiguous post-send failures.
 */
export class OpenAiCompatibleLlmAdapter implements LlmProvider {
  public readonly providerName: string;
  public readonly modelName: string;
  private readonly minIntervalMs: number;
  private readonly maxRetries429: number;
  private readonly maxRetriesConnect: number;
  private readonly requestTimeoutMs: number;
  private readonly baseBackoffMs: number;
  private readonly sleepFn: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly nowFn: () => number;
  private lastRequestAtMs = 0;

  constructor(
    private readonly config: LlmConfig,
    options: AdapterRuntimeOptions = {},
  ) {
    this.providerName = config.provider;
    this.modelName = config.model;
    this.minIntervalMs = Math.max(0, options.minIntervalMs ?? 0);
    this.maxRetries429 = Math.min(
      MAX_429_RETRIES_CAP,
      Math.max(0, options.maxRetries429 ?? 0),
    );
    this.maxRetriesConnect = Math.min(
      MAX_CONNECT_RETRIES_CAP,
      Math.max(0, options.maxRetriesConnect ?? 0),
    );
    this.requestTimeoutMs = Math.max(
      1,
      options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
    );
    this.baseBackoffMs = Math.max(100, options.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS);
    this.sleepFn = options.sleepFn ?? defaultSleep;
    this.nowFn = options.nowFn ?? (() => Date.now());
  }

  private async sleepWithTelemetry(
    ms: number,
    signal: AbortSignal | undefined,
    telemetry: { pacingWaitMs: number; retryCount: number; retryWaitMs: number },
  ): Promise<void> {
    try {
      await this.sleepFn(ms, signal);
    } catch (err) {
      if (err instanceof LlmProviderError) {
        throw new LlmProviderError(err.message, err.statusCode, {
          failureStage: err.failureStage ?? 'CANCELLED',
          causeCode: err.causeCode ?? 'ABORTED',
          retryable: false,
          pacingWaitMs: telemetry.pacingWaitMs,
          retryCount: telemetry.retryCount,
          retryWaitMs: telemetry.retryWaitMs,
        });
      }
      throw err;
    }
  }

  async completeTurn(request: LlmTurnRequest): Promise<LlmTurnResponse> {
    const start = this.nowFn();
    const url = `${this.config.baseUrl}/chat/completions`;

    const payload = {
      model: this.config.model,
      messages: request.messages.map(toWireMessage),
      ...(request.tools.length > 0
        ? {
            tools: request.tools.map((t) => ({
              type: 'function',
              function: {
                name: t.name,
                description: t.description,
                parameters: t.parameters,
              },
            })),
            tool_choice: 'auto',
          }
        : {}),
      temperature: request.temperature ?? 0.2,
    };

    const telemetry = { pacingWaitMs: 0, retryCount: 0, retryWaitMs: 0 };
    let retries429Used = 0;
    let retriesConnectUsed = 0;

    while (true) {
      // Optional inter-request pacing — strictly tracked as pacingWaitMs, NOT retryWaitMs.
      if (this.minIntervalMs > 0 && this.lastRequestAtMs > 0) {
        const elapsed = this.nowFn() - this.lastRequestAtMs;
        if (elapsed < this.minIntervalMs) {
          const paceWait = this.minIntervalMs - elapsed;
          await this.sleepWithTelemetry(paceWait, request.signal, telemetry);
          telemetry.pacingWaitMs += paceWait;
        }
      }

      this.lastRequestAtMs = this.nowFn();

      const attemptController = new AbortController();
      let timedOut = false;
      const onCallerAbort = () => attemptController.abort();
      if (request.signal?.aborted) {
        attemptController.abort();
      } else {
        request.signal?.addEventListener('abort', onCallerAbort, { once: true });
      }
      const timeoutTimer = setTimeout(() => {
        timedOut = true;
        attemptController.abort();
      }, this.requestTimeoutMs);

      let res: Response;
      try {
        res = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.config.apiKey}`,
          },
          body: JSON.stringify(payload),
          signal: attemptController.signal,
        });
      } catch (err) {
        const classified = classifyFetchError(
          err,
          this.config.provider,
          Boolean(request.signal?.aborted) && !timedOut,
          timedOut,
        );

        // Retry ONLY provably pre-send connect failures (bounded at maxRetriesConnect).
        if (classified.retryable && retriesConnectUsed < this.maxRetriesConnect) {
          const waitMs = Math.min(
            this.baseBackoffMs * Math.pow(2, retriesConnectUsed),
            MAX_BACKOFF_MS,
          );
          retriesConnectUsed++;
          telemetry.retryCount++;
          telemetry.retryWaitMs += waitMs;
          clearTimeout(timeoutTimer);
          request.signal?.removeEventListener('abort', onCallerAbort);
          await this.sleepWithTelemetry(waitMs, request.signal, telemetry);
          continue;
        }

        throw new LlmProviderError(classified.safeMessage, classified.statusCode, {
          failureStage: classified.failureStage,
          causeCode: classified.causeCode,
          retryable: classified.retryable,
          pacingWaitMs: telemetry.pacingWaitMs,
          retryCount: telemetry.retryCount,
          retryWaitMs: telemetry.retryWaitMs,
        });
      } finally {
        clearTimeout(timeoutTimer);
        request.signal?.removeEventListener('abort', onCallerAbort);
      }

      // Bounded retry strictly on HTTP 429 (rate limit — zero side effects occurred yet).
      if (res.status === 429 && retries429Used < this.maxRetries429) {
        const headerWait = parseRetryAfterMs(res.headers.get('retry-after'));
        const expWait = Math.min(
          this.baseBackoffMs * Math.pow(2, retries429Used),
          MAX_BACKOFF_MS,
        );
        const waitMs = headerWait ?? expWait;
        retries429Used++;
        telemetry.retryCount++;
        telemetry.retryWaitMs += waitMs;
        await this.sleepWithTelemetry(waitMs, request.signal, telemetry);
        continue;
      }

      if (!res.ok) {
        // Permanent errors (400, 401, 403, 404, 5xx) or exhausted 429 retries fail immediately.
        throw new LlmProviderError(
          `LLM provider "${this.config.provider}" returned HTTP ${res.status}.`,
          res.status,
          {
            failureStage: 'HTTP_ERROR',
            causeCode: `HTTP_${res.status}`,
            retryable: false,
            pacingWaitMs: telemetry.pacingWaitMs,
            retryCount: telemetry.retryCount,
            retryWaitMs: telemetry.retryWaitMs,
          },
        );
      }

      let body: WireResponse;
      try {
        body = (await res.json()) as WireResponse;
      } catch {
        throw new LlmProviderError(
          `LLM provider "${this.config.provider}" returned invalid JSON.`,
          502,
          {
            failureStage: 'RESPONSE_PARSE',
            causeCode: 'INVALID_JSON',
            retryable: false,
            pacingWaitMs: telemetry.pacingWaitMs,
            retryCount: telemetry.retryCount,
            retryWaitMs: telemetry.retryWaitMs,
          },
        );
      }

      const choice = body.choices?.[0];
      const message = choice?.message;
      if (!message) {
        throw new LlmProviderError(
          `LLM provider "${this.config.provider}" returned an empty choice list.`,
          502,
          {
            failureStage: 'RESPONSE_PARSE',
            causeCode: 'EMPTY_CHOICES',
            retryable: false,
            pacingWaitMs: telemetry.pacingWaitMs,
            retryCount: telemetry.retryCount,
            retryWaitMs: telemetry.retryWaitMs,
          },
        );
      }

      const toolCalls: LlmToolCall[] = (message.tool_calls ?? [])
        .filter((tc) => typeof tc.function?.name === 'string' && tc.function.name.length > 0)
        .map((tc, idx) => ({
          id: tc.id && tc.id.length > 0 ? tc.id : `call_${idx + 1}`,
          name: tc.function!.name!,
          argumentsRaw: tc.function?.arguments ?? '{}',
          ...(tc.extra_content && typeof tc.extra_content === 'object'
            ? { extraContent: tc.extra_content }
            : {}),
        }));

      const promptTokens = body.usage?.prompt_tokens ?? 0;
      const completionTokens = body.usage?.completion_tokens ?? 0;

      return {
        content: typeof message.content === 'string' ? message.content : null,
        toolCalls,
        finishReason: choice.finish_reason ?? 'stop',
        usage: {
          promptTokens,
          completionTokens,
          totalTokens: body.usage?.total_tokens ?? promptTokens + completionTokens,
        },
        latencyMs: this.nowFn() - start,
        model: body.model ?? this.config.model,
        pacingWaitMs: telemetry.pacingWaitMs,
        retryCount: telemetry.retryCount,
        retryWaitMs: telemetry.retryWaitMs,
      };
    }
  }
}

export function createLlmProviderFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): LlmProvider {
  const config = loadLlmConfig(env);
  if (!config) {
    throw new LlmNotConfiguredError(
      'No LLM provider configured. Set LLM_PROVIDER, LLM_MODEL, LLM_BASE_URL (if custom), and LLM_API_KEY in environment variables.',
    );
  }
  const minIntervalRaw = Number.parseInt(env.LLM_MIN_INTERVAL_MS ?? '0', 10);
  const maxRetries429Raw = Number.parseInt(env.LLM_MAX_RETRIES_429 ?? '0', 10);
  const maxRetriesConnectRaw = Number.parseInt(env.LLM_MAX_RETRIES_CONNECT ?? '0', 10);
  const requestTimeoutRaw = Number.parseInt(
    env.LLM_REQUEST_TIMEOUT_MS ?? String(DEFAULT_REQUEST_TIMEOUT_MS),
    10,
  );
  return new OpenAiCompatibleLlmAdapter(config, {
    minIntervalMs: Number.isFinite(minIntervalRaw) && minIntervalRaw > 0 ? minIntervalRaw : 0,
    maxRetries429:
      Number.isFinite(maxRetries429Raw) && maxRetries429Raw > 0
        ? Math.min(MAX_429_RETRIES_CAP, maxRetries429Raw)
        : 0,
    maxRetriesConnect:
      Number.isFinite(maxRetriesConnectRaw) && maxRetriesConnectRaw > 0
        ? Math.min(MAX_CONNECT_RETRIES_CAP, maxRetriesConnectRaw)
        : 0,
    requestTimeoutMs:
      Number.isFinite(requestTimeoutRaw) && requestTimeoutRaw >= MIN_ENV_REQUEST_TIMEOUT_MS
        ? Math.min(MAX_ENV_REQUEST_TIMEOUT_MS, requestTimeoutRaw)
        : DEFAULT_REQUEST_TIMEOUT_MS,
  });
}
