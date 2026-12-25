export interface LlmToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>; // JSON Schema object
}

export interface LlmToolCall {
  id: string;
  name: string;
  argumentsRaw: string;
  /** Opaque provider extension payload (e.g., Gemini 3 thought_signature in extra_content). */
  extraContent?: Record<string, unknown>;
}

export type LlmMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string }
  | {
      role: 'assistant';
      content: string | null;
      toolCalls?: LlmToolCall[];
    }
  | {
      role: 'tool';
      toolCallId: string;
      name: string;
      content: string;
    };

export interface LlmUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface LlmTurnRequest {
  messages: LlmMessage[];
  tools: LlmToolDefinition[];
  signal?: AbortSignal;
  temperature?: number;
}

export type LlmFailureStage =
  | 'CONNECT'
  | 'TIMEOUT'
  | 'CANCELLED'
  | 'REQUEST_OR_RESPONSE'
  | 'HTTP_ERROR'
  | 'RESPONSE_PARSE';

export interface LlmTurnResponse {
  content: string | null;
  toolCalls: LlmToolCall[];
  finishReason: string;
  usage: LlmUsage;
  latencyMs: number;
  model: string;
  pacingWaitMs?: number;
  retryCount?: number;
  retryWaitMs?: number;
}

export interface LlmProvider {
  readonly providerName: string;
  readonly modelName: string;
  completeTurn(request: LlmTurnRequest): Promise<LlmTurnResponse>;
}

export interface LlmConfig {
  provider: string;
  model: string;
  baseUrl: string;
  apiKey: string;
}

export class LlmNotConfiguredError extends Error {
  public readonly code = 'LLM_NOT_CONFIGURED';
  constructor(message: string) {
    super(message);
    this.name = 'LlmNotConfiguredError';
  }
}

export class LlmProviderError extends Error {
  public readonly code = 'LLM_PROVIDER_ERROR';
  public readonly statusCode?: number;
  public readonly retryAfterMs?: number;
  public readonly pacingWaitMs?: number;
  public readonly retryCount?: number;
  public readonly retryWaitMs?: number;
  public readonly failureStage?: LlmFailureStage;
  public readonly causeCode?: string;
  public readonly retryable?: boolean;
  constructor(
    message: string,
    statusCode?: number,
    options?: {
      retryAfterMs?: number;
      pacingWaitMs?: number;
      retryCount?: number;
      retryWaitMs?: number;
      failureStage?: LlmFailureStage;
      causeCode?: string;
      retryable?: boolean;
    },
  ) {
    super(message);
    this.name = 'LlmProviderError';
    this.statusCode = statusCode;
    this.retryAfterMs = options?.retryAfterMs;
    this.pacingWaitMs = options?.pacingWaitMs;
    this.retryCount = options?.retryCount;
    this.retryWaitMs = options?.retryWaitMs;
    this.failureStage = options?.failureStage;
    this.causeCode = options?.causeCode;
    this.retryable = options?.retryable;
  }
}
