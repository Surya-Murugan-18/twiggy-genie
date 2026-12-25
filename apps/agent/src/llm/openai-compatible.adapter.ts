import {
  LlmNotConfiguredError,
  LlmProviderError,
  type LlmConfig,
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
 * Works with OpenAI, Gemini (OpenAI-compat endpoint), Groq, OpenRouter, or any
 * custom OpenAI-compatible URL configured via LLM_PROVIDER/LLM_MODEL/LLM_BASE_URL/LLM_API_KEY.
 * Zero hardcoded API keys or model names.
 */
export class OpenAiCompatibleLlmAdapter implements LlmProvider {
  public readonly providerName: string;
  public readonly modelName: string;

  constructor(private readonly config: LlmConfig) {
    this.providerName = config.provider;
    this.modelName = config.model;
  }

  async completeTurn(request: LlmTurnRequest): Promise<LlmTurnResponse> {
    const start = Date.now();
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

    let res: Response;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.config.apiKey}`,
        },
        body: JSON.stringify(payload),
        signal: request.signal,
      });
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw new LlmProviderError('LLM request was cancelled.', 499);
      }
      throw new LlmProviderError(
        `Unable to reach LLM provider "${this.config.provider}".`,
        503,
      );
    }

    if (!res.ok) {
      throw new LlmProviderError(
        `LLM provider "${this.config.provider}" returned HTTP ${res.status}.`,
        res.status,
      );
    }

    let body: WireResponse;
    try {
      body = (await res.json()) as WireResponse;
    } catch {
      throw new LlmProviderError(
        `LLM provider "${this.config.provider}" returned invalid JSON.`,
        502,
      );
    }

    const choice = body.choices?.[0];
    const message = choice?.message;
    if (!message) {
      throw new LlmProviderError(
        `LLM provider "${this.config.provider}" returned an empty choice list.`,
        502,
      );
    }

    const toolCalls: LlmToolCall[] = (message.tool_calls ?? [])
      .filter((tc) => typeof tc.function?.name === 'string' && tc.function.name.length > 0)
      .map((tc, idx) => ({
        id: tc.id && tc.id.length > 0 ? tc.id : `call_${idx + 1}`,
        name: tc.function!.name!,
        argumentsRaw: tc.function?.arguments ?? '{}',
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
      latencyMs: Date.now() - start,
      model: body.model ?? this.config.model,
    };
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
  return new OpenAiCompatibleLlmAdapter(config);
}
