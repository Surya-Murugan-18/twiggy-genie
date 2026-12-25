export interface LlmToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>; // JSON Schema object
}

export interface LlmToolCall {
  id: string;
  name: string;
  argumentsRaw: string;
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

export interface LlmTurnResponse {
  content: string | null;
  toolCalls: LlmToolCall[];
  finishReason: string;
  usage: LlmUsage;
  latencyMs: number;
  model: string;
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
  constructor(message: string, statusCode?: number) {
    super(message);
    this.name = 'LlmProviderError';
    this.statusCode = statusCode;
  }
}
