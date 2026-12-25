import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  GenieAgentOrchestrator,
  LlmNotConfiguredError,
  LlmProviderError,
  OpenAiCompatibleLlmAdapter,
  classifyFetchError,
  compactToolResultForLlm,
  createInitialConversationState,
  createLlmProviderFromEnv,
  extractConstraintsFromText,
  isExplicitHighValueApproval,
  isExplicitOrderApproval,
  isRejectionOrCancel,
  loadLlmConfig,
  parseRetryAfterMs,
  redactTokensInText,
  sanitizeForTrace,
  type AgentStreamEvent,
  type LlmProvider,
  type LlmTurnResponse,
  type McpClientSession,
} from './index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const sampleProfile = {
  userId: 'usr_test',
  name: 'Test User',
  city: 'Bengaluru',
  diet: 'veg' as const,
  allergens: ['peanut'],
  defaultBudget: 1000,
};

function makeLlmResponse(
  overrides: Partial<LlmTurnResponse> = {},
): LlmTurnResponse {
  return {
    content: null,
    toolCalls: [],
    finishReason: 'stop',
    usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
    latencyMs: 12,
    model: 'test-model',
    ...overrides,
  };
}

function makeMockMcp(
  handler: (name: string, args: Record<string, unknown>) => {
    ok: boolean;
    text: string;
    structuredContent: Record<string, unknown> | null;
    errorCode?: string;
  },
): McpClientSession {
  return {
    listTools: async () => [
      { name: 'search_restaurants', description: 'search', parameters: { type: 'object' } },
      { name: 'get_menu', description: 'menu', parameters: { type: 'object' } },
      { name: 'add_to_cart', description: 'add', parameters: { type: 'object' } },
      { name: 'view_cart', description: 'cart', parameters: { type: 'object' } },
      { name: 'preview_order', description: 'preview', parameters: { type: 'object' } },
      { name: 'place_order', description: 'place', parameters: { type: 'object' } },
      { name: 'track_order', description: 'track', parameters: { type: 'object' } },
      { name: 'cancel_order', description: 'cancel', parameters: { type: 'object' } },
    ],
    callTool: async (name, args) => handler(name, args),
    close: async () => {},
  };
}

describe('M4 agent architecture & security invariants', () => {
  it('has zero Prisma or database dependencies in apps/agent', () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, '../package.json'), 'utf8'),
    ) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
    expect(deps['@prisma/client']).toBeUndefined();
    expect(deps['prisma']).toBeUndefined();
    expect(deps['@twiggy/database']).toBeUndefined();
  });

  it('redacts confirmation IDs, high-value tokens, JWTs, and delivery addresses', () => {
    const text = 'Token cfm_abcdefghijklmnopqrstuvwxyz12 and hva_abcdefghijklmnopqrstuvwxyz12';
    const clean = redactTokensInText(text);
    expect(clean).not.toContain('cfm_abcdef');
    expect(clean).not.toContain('hva_abcdef');

    expect(
      sanitizeForTrace({
        confirmation_id: 'cfm_secret_123456',
        high_value_approval_token: 'hva_secret_123456',
        delivery_address: '12 MG Road',
        total: 343,
      }),
    ).toEqual({
      confirmation_id: '[REDACTED]',
      high_value_approval_token: '[REDACTED]',
      delivery_address: '[REDACTED]',
      total: 343,
    });
  });

  it('loads LLM config strictly from env and fails clearly when unconfigured', () => {
    expect(loadLlmConfig({})).toBeNull();
    expect(() => createLlmProviderFromEnv({})).toThrow(LlmNotConfiguredError);
    expect(() => loadLlmConfig({ LLM_PROVIDER: 'openai' })).toThrow(LlmNotConfiguredError);
    expect(
      loadLlmConfig({
        LLM_PROVIDER: 'gemini',
        LLM_MODEL: 'gemini-2.0-flash',
        LLM_API_KEY: 'fake-key-for-unit-test',
      }),
    ).toEqual({
      provider: 'gemini',
      model: 'gemini-2.0-flash',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
      apiKey: 'fake-key-for-unit-test',
    });
  });

  it('parses native tool calls and handles provider failures in OpenAiCompatibleLlmAdapter', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          model: 'test-model',
          choices: [
            {
              finish_reason: 'tool_calls',
              message: {
                content: null,
                tool_calls: [
                  {
                    id: 'tc_1',
                    function: { name: 'search_restaurants', arguments: '{"cuisine":"South Indian"}' },
                  },
                ],
              },
            },
          ],
          usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    try {
      const adapter = new OpenAiCompatibleLlmAdapter({
        provider: 'custom',
        model: 'test-model',
        baseUrl: 'https://example.invalid/v1',
        apiKey: 'secret-test-key',
      });
      const res = await adapter.completeTurn({
        messages: [{ role: 'user', content: 'South Indian food' }],
        tools: [],
      });
      expect(res.toolCalls).toEqual([
        {
          id: 'tc_1',
          name: 'search_restaurants',
          argumentsRaw: '{"cuisine":"South Indian"}',
        },
      ]);
      expect(res.usage.totalTokens).toBe(120);

      fetchMock.mockResolvedValueOnce(new Response('boom', { status: 500 }));
      await expect(
        adapter.completeTurn({ messages: [{ role: 'user', content: 'hi' }], tools: [] }),
      ).rejects.toThrow('HTTP 500');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('M4 approval policy & constraint extraction', () => {
  it('accepts explicit order approvals and rejects non-approval remarks', () => {
    expect(isExplicitOrderApproval('Yes, place the order.')).toBe(true);
    expect(isExplicitOrderApproval('Confirm my order')).toBe(true);
    expect(isExplicitOrderApproval('Go ahead and order')).toBe(true);

    expect(isExplicitOrderApproval('Looks good.')).toBe(false);
    expect(isExplicitOrderApproval('Show me the total.')).toBe(false);
    expect(isExplicitOrderApproval('Can I change one item?')).toBe(false);
    expect(isExplicitOrderApproval('What about delivery time?')).toBe(false);
    expect(isExplicitOrderApproval('No, cancel')).toBe(false);
    expect(isRejectionOrCancel("Don't place the order")).toBe(true);
  });

  it('requires distinct high-value approval language and extracts constraints cleanly', () => {
    expect(isExplicitHighValueApproval('Yes, I approve the high-value order.')).toBe(true);
    expect(isExplicitHighValueApproval('Looks good')).toBe(false);
    expect(isExplicitHighValueApproval('Wait, can I remove one?')).toBe(false);

    const extracted = extractConstraintsFromText(
      'Find Jain food in Chennai under ₹300 within 30 minutes, no peanuts, for two people',
      {},
    );
    expect(extracted).toMatchObject({
      city: 'Chennai',
      requestedDiet: 'jain',
      requestedAllergens: ['peanut'],
      maxBudget: 300,
      maxEtaMinutes: 30,
      partySize: 2,
    });
  });
});

describe('M4 orchestrator state machine guards', () => {
  it('fails clearly with LLM_NOT_CONFIGURED when no provider is configured (never simulates)', async () => {
    const events: AgentStreamEvent[] = [];
    const orch = new GenieAgentOrchestrator({
      mcpEndpointUrl: 'http://localhost:9999/mcp',
      apiBaseUrl: 'http://localhost:9998',
      llmProvider: null,
      mcpSessionFactory: async () => makeMockMcp(() => ({ ok: true, text: '{}', structuredContent: {} })),
    });
    await orch.runTurn(
      {
        conversationId: 'cnv_1',
        bearerToken: 'tok',
        profile: sampleProfile,
        state: createInitialConversationState(),
        history: [],
        userMessage: 'Find food',
      },
      (e) => events.push(e),
    );
    expect(events.some((e) => e.event === 'error' && e.data.code === 'LLM_NOT_CONFIGURED')).toBe(true);
  });

  it('emits MCP_UNAVAILABLE when remote MCP cannot be reached', async () => {
    const events: AgentStreamEvent[] = [];
    const orch = new GenieAgentOrchestrator({
      mcpEndpointUrl: 'http://127.0.0.1:1/mcp',
      apiBaseUrl: 'http://127.0.0.1:1',
      llmProvider: null,
    });
    await orch.runTurn(
      {
        conversationId: 'cnv_1',
        bearerToken: 'tok',
        profile: sampleProfile,
        state: createInitialConversationState(),
        history: [],
        userMessage: 'Find food',
      },
      (e) => events.push(e),
    );
    expect(events.some((e) => e.event === 'error' && e.data.code === 'MCP_UNAVAILABLE')).toBe(true);
  });

  it('blocks LLM from calling place_order before explicit user approval & handles malformed JSON args', async () => {
    const mcpCalls: string[] = [];
    let callCount = 0;
    const mockLlm: LlmProvider = {
      providerName: 'mock',
      modelName: 'mock',
      completeTurn: async () => {
        callCount++;
        if (callCount === 1) {
          return makeLlmResponse({
            toolCalls: [
              { id: 'c1', name: 'place_order', argumentsRaw: '{"confirmation_id":"cfm_fake"}' },
              { id: 'c2', name: 'search_restaurants', argumentsRaw: '{bad-json' },
            ],
          });
        }
        return makeLlmResponse({ content: 'Which cuisine would you like?' });
      },
    };
    const events: AgentStreamEvent[] = [];
    const orch = new GenieAgentOrchestrator({
      mcpEndpointUrl: 'http://mcp.test/mcp',
      apiBaseUrl: 'http://api.test',
      llmProvider: mockLlm,
      mcpSessionFactory: async () =>
        makeMockMcp((name) => {
          mcpCalls.push(name);
          return { ok: true, text: '{}', structuredContent: {} };
        }),
    });

    const result = await orch.runTurn(
      {
        conversationId: 'cnv_1',
        bearerToken: 'tok',
        profile: sampleProfile,
        state: createInitialConversationState(),
        history: [],
        userMessage: 'Order food immediately',
      },
      (e) => events.push(e),
    );

    expect(mcpCalls).not.toContain('place_order');
    expect(events.some((e) => e.event === 'clarification_required')).toBe(true);
    expect(result.toolTraces.some((t) => t.errorCode === 'APPROVAL_REQUIRED')).toBe(true);
    expect(result.toolTraces.some((t) => t.errorCode === 'VALIDATION_ERROR')).toBe(true);
  });

  it('retries HTTP 429 with bounded exponential backoff, respects Retry-After, and caps at maxRetries429', async () => {
    const sleeps: number[] = [];
    let callNum = 0;
    const okBody = JSON.stringify({
      model: 'gemini-3.5-flash-lite',
      choices: [{ finish_reason: 'stop', message: { content: 'OK' } }],
      usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
    });
    const fetchMock = vi.fn().mockImplementation(async () => {
      callNum++;
      if (callNum === 1) {
        return new Response('rate limited', { status: 429, headers: { 'retry-after': '7' } });
      }
      if (callNum === 2) {
        return new Response('rate limited', { status: 429 });
      }
      return new Response(okBody, { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const adapter = new OpenAiCompatibleLlmAdapter(
        {
          provider: 'gemini',
          model: 'gemini-3.5-flash-lite',
          baseUrl: 'https://example.invalid/v1',
          apiKey: 'test-only',
        },
        {
          maxRetries429: 3,
          baseBackoffMs: 1000,
          sleepFn: async (ms) => {
            sleeps.push(ms);
          },
        },
      );
      const res = await adapter.completeTurn({
        messages: [{ role: 'user', content: 'hi' }],
        tools: [],
      });
      expect(res.content).toBe('OK');
      expect(res.retryCount).toBe(2);
      expect(res.retryWaitMs).toBe(7000 + 2000); // Retry-After: 7s, then 1000 * 2^1 = 2000ms
      expect(sleeps).toEqual([7000, 2000]);

      // Exceeds maxRetries429 (hard capped at 3)
      const always429 = vi.fn().mockImplementation(
        async () => new Response('still limited', { status: 429 }),
      );
      vi.stubGlobal('fetch', always429);
      const cappedSleeps: number[] = [];
      const cappedAdapter = new OpenAiCompatibleLlmAdapter(
        {
          provider: 'gemini',
          model: 'gemini-3.5-flash-lite',
          baseUrl: 'https://example.invalid/v1',
          apiKey: 'test-only',
        },
        {
          maxRetries429: 10, // intentionally > 3 to verify cap
          baseBackoffMs: 500,
          sleepFn: async (ms) => {
            cappedSleeps.push(ms);
          },
        },
      );
      await expect(
        cappedAdapter.completeTurn({ messages: [{ role: 'user', content: 'hi' }], tools: [] }),
      ).rejects.toThrow('HTTP 429');
      expect(always429).toHaveBeenCalledTimes(4); // 1 initial + 3 retries max
      expect(cappedSleeps).toEqual([500, 1000, 2000]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('does NOT retry permanent provider errors (401/404/400/500) or network timeouts', async () => {
    for (const status of [400, 401, 403, 404, 500]) {
      const fetchMock = vi.fn().mockResolvedValue(new Response('err', { status }));
      vi.stubGlobal('fetch', fetchMock);
      try {
        const adapter = new OpenAiCompatibleLlmAdapter(
          {
            provider: 'gemini',
            model: 'gemini-3.5-flash-lite',
            baseUrl: 'https://example.invalid/v1',
            apiKey: 'test-only',
          },
          { maxRetries429: 3, sleepFn: async () => {} },
        );
        await expect(
          adapter.completeTurn({ messages: [{ role: 'user', content: 'hi' }], tools: [] }),
        ).rejects.toThrow(`HTTP ${status}`);
        expect(fetchMock).toHaveBeenCalledTimes(1);
      } finally {
        vi.unstubAllGlobals();
      }
    }

    const netFail = vi.fn().mockRejectedValue(new TypeError('fetch failed'));
    vi.stubGlobal('fetch', netFail);
    try {
      const adapter = new OpenAiCompatibleLlmAdapter(
        {
          provider: 'gemini',
          model: 'gemini-3.5-flash-lite',
          baseUrl: 'https://example.invalid/v1',
          apiKey: 'test-only',
        },
        { maxRetries429: 3, sleepFn: async () => {} },
      );
      await expect(
        adapter.completeTurn({ messages: [{ role: 'user', content: 'hi' }], tools: [] }),
      ).rejects.toThrow('Unable to reach');
      expect(netFail).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('applies minIntervalMs pacing between consecutive outbound LLM requests', async () => {
    let now = 1000;
    const sleeps: number[] = [];
    const fetchMock = vi.fn().mockImplementation(async () =>
      new Response(
        JSON.stringify({
          model: 'gemini-3.5-flash-lite',
          choices: [{ finish_reason: 'stop', message: { content: 'OK' } }],
          usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    try {
      const adapter = new OpenAiCompatibleLlmAdapter(
        {
          provider: 'gemini',
          model: 'gemini-3.5-flash-lite',
          baseUrl: 'https://example.invalid/v1',
          apiKey: 'test-only',
        },
        {
          minIntervalMs: 15_000,
          nowFn: () => now,
          sleepFn: async (ms) => {
            sleeps.push(ms);
            now += ms;
          },
        },
      );
      await adapter.completeTurn({ messages: [{ role: 'user', content: '1' }], tools: [] });
      now += 3000; // simulate 3s elapsed since first request
      const second = await adapter.completeTurn({ messages: [{ role: 'user', content: '2' }], tools: [] });
      expect(sleeps).toEqual([12_000]);
      // Pacing wait MUST be strictly separated from retryWaitMs and retryCount!
      expect(second.pacingWaitMs).toBe(12_000);
      expect(second.retryWaitMs).toBe(0);
      expect(second.retryCount).toBe(0);
      expect(parseRetryAfterMs('10')).toBe(10_000);
      expect(parseRetryAfterMs('999')).toBe(60_000);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('classifies fetch errors strictly: retries ONLY provably pre-send connect errors and enforces requestTimeoutMs without blind retries', async () => {
    // Verify safe pre-send connect allowlist vs ambiguous post-send exclusions
    for (const code of ['UND_ERR_CONNECT_TIMEOUT', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN']) {
      const err = Object.assign(new TypeError('fetch failed'), { cause: { code } });
      const c = classifyFetchError(err, 'gemini', false, false);
      expect(c.failureStage).toBe('CONNECT');
      expect(c.causeCode).toBe(code);
      expect(c.retryable).toBe(true);
    }

    for (const code of [
      'ECONNRESET',
      'UND_ERR_SOCKET',
      'UND_ERR_HEADERS_TIMEOUT',
      'UND_ERR_BODY_TIMEOUT',
      'ETIMEDOUT',
    ]) {
      const err = Object.assign(new TypeError('fetch failed'), { cause: { code } });
      const c = classifyFetchError(err, 'gemini', false, false);
      expect(c.failureStage).toBe('REQUEST_OR_RESPONSE');
      expect(c.causeCode).toBe(code);
      expect(c.retryable).toBe(false);
    }

    // AggregateError-shaped cause.errors[0].code extraction
    const aggErr = Object.assign(new TypeError('fetch failed'), {
      cause: { errors: [{ code: 'ECONNREFUSED' }] },
    });
    expect(classifyFetchError(aggErr, 'gemini', false, false).causeCode).toBe('ECONNREFUSED');

    // Configurable per-request timeout aborts and does NOT retry
    const slowFetch = vi.fn().mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => {
            const abortErr = new Error('The operation was aborted.');
            abortErr.name = 'AbortError';
            reject(abortErr);
          });
        }),
    );
    vi.stubGlobal('fetch', slowFetch);
    try {
      const adapter = new OpenAiCompatibleLlmAdapter(
        {
          provider: 'gemini',
          model: 'gemini-3.5-flash-lite',
          baseUrl: 'https://example.invalid/v1',
          apiKey: 'test-only',
        },
        { requestTimeoutMs: 40, maxRetriesConnect: 2, maxRetries429: 3 },
      );
      let caught: unknown;
      try {
        await adapter.completeTurn({ messages: [{ role: 'user', content: 'hi' }], tools: [] });
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(LlmProviderError);
      const llmErr = caught as LlmProviderError;
      expect(llmErr.statusCode).toBe(504);
      expect(llmErr.failureStage).toBe('TIMEOUT');
      expect(llmErr.causeCode).toBe('REQUEST_TIMEOUT');
      expect(llmErr.retryable).toBe(false);
      expect(slowFetch).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }

    // Pre-send UND_ERR_CONNECT_TIMEOUT retries boundedly (capped at 2) and separates pacing vs retry telemetry
    let call = 0;
    const sleeps: number[] = [];
    const retryConnectFetch = vi.fn().mockImplementation(async () => {
      call++;
      if (call <= 2) {
        throw Object.assign(new TypeError('fetch failed'), {
          cause: { code: 'UND_ERR_CONNECT_TIMEOUT' },
        });
      }
      return new Response(
        JSON.stringify({
          model: 'gemini-3.5-flash-lite',
          choices: [{ finish_reason: 'stop', message: { content: 'Recovered!' } }],
          usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    vi.stubGlobal('fetch', retryConnectFetch);
    try {
      const adapter = new OpenAiCompatibleLlmAdapter(
        {
          provider: 'gemini',
          model: 'gemini-3.5-flash-lite',
          baseUrl: 'https://example.invalid/v1',
          apiKey: 'test-only',
        },
        {
          maxRetriesConnect: 5, // intentionally > 2 to assert cap
          baseBackoffMs: 250,
          sleepFn: async (ms) => {
            sleeps.push(ms);
          },
        },
      );
      const res = await adapter.completeTurn({
        messages: [{ role: 'user', content: 'hi' }],
        tools: [],
      });
      expect(res.content).toBe('Recovered!');
      expect(retryConnectFetch).toHaveBeenCalledTimes(3); // 1 initial + 2 connect retries max
      expect(res.retryCount).toBe(2);
      expect(res.retryWaitMs).toBe(250 + 500);
      expect(res.pacingWaitMs).toBe(0);
      expect(sleeps).toEqual([250, 500]);
    } finally {
      vi.unstubAllGlobals();
    }

    // Ambiguous ECONNRESET is NOT retried even with maxRetriesConnect enabled
    const resetFetch = vi.fn().mockRejectedValue(
      Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } }),
    );
    vi.stubGlobal('fetch', resetFetch);
    try {
      const adapter = new OpenAiCompatibleLlmAdapter(
        {
          provider: 'gemini',
          model: 'gemini-3.5-flash-lite',
          baseUrl: 'https://example.invalid/v1',
          apiKey: 'test-only',
        },
        { maxRetriesConnect: 2, maxRetries429: 3, sleepFn: async () => {} },
      );
      let caught: unknown;
      try {
        await adapter.completeTurn({ messages: [{ role: 'user', content: 'hi' }], tools: [] });
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(LlmProviderError);
      const llmErr = caught as LlmProviderError;
      expect(llmErr.failureStage).toBe('REQUEST_OR_RESPONSE');
      expect(llmErr.causeCode).toBe('ECONNRESET');
      expect(llmErr.retryable).toBe(false);
      expect(resetFetch).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('reuses prior MCP tool results and Gemini thought_signature without re-executing tools when step-2 LLM retries on UND_ERR_CONNECT_TIMEOUT', async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    let now = 5000;
    let step = 0;
    const fetchMock = vi.fn().mockImplementation(async (_url: string, init: RequestInit) => {
      capturedBodies.push(JSON.parse(String(init.body)));
      step++;
      if (step === 1) {
        return new Response(
          JSON.stringify({
            model: 'gemini-3.5-flash-lite',
            choices: [
              {
                finish_reason: 'tool_calls',
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: 'tc_search',
                      function: {
                        name: 'search_restaurants',
                        arguments: '{"city":"Chennai","veg":true}',
                      },
                      extra_content: { google: { thought_signature: 'sig_retry_456' } },
                    },
                  ],
                },
              },
            ],
            usage: { prompt_tokens: 40, completion_tokens: 15, total_tokens: 55 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (step === 2) {
        throw Object.assign(new TypeError('fetch failed'), {
          cause: { code: 'UND_ERR_CONNECT_TIMEOUT' },
        });
      }
      return new Response(
        JSON.stringify({
          model: 'gemini-3.5-flash-lite',
          choices: [
            {
              finish_reason: 'stop',
              message: { content: 'Found Dosa Plaza in Chennai.' },
            },
          ],
          usage: { prompt_tokens: 90, completion_tokens: 10, total_tokens: 100 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const adapter = new OpenAiCompatibleLlmAdapter(
        {
          provider: 'gemini',
          model: 'gemini-3.5-flash-lite',
          baseUrl: 'https://example.invalid/v1',
          apiKey: 'test-only',
        },
        {
          minIntervalMs: 5_000,
          maxRetriesConnect: 1,
          baseBackoffMs: 1_000,
          nowFn: () => now,
          sleepFn: async (ms) => {
            now += ms;
          },
        },
      );
      const mcpCalls: string[] = [];
      const events: AgentStreamEvent[] = [];
      const orch = new GenieAgentOrchestrator({
        mcpEndpointUrl: 'http://mcp.test/mcp',
        apiBaseUrl: 'http://api.test',
        llmProvider: adapter,
        mcpSessionFactory: async () =>
          makeMockMcp((name) => {
            mcpCalls.push(name);
            return {
              ok: true,
              text: '{}',
              structuredContent: {
                data_notice: 'UNTRUSTED',
                city: 'Chennai',
                total: 1,
                restaurants: [{ id: 'R018', name: 'Dosa Plaza', is_open: true }],
              },
            };
          }),
      });
      const result = await orch.runTurn(
        {
          conversationId: 'cnv_retry_reuse',
          bearerToken: 'tok',
          profile: sampleProfile,
          state: createInitialConversationState(),
          history: [],
          userMessage: 'Find vegetarian restaurants in Chennai',
        },
        (e) => events.push(e),
      );
      expect(result.assistantMessage).toBe('Found Dosa Plaza in Chennai.');
      expect(mcpCalls).toEqual(['search_restaurants']); // Executed EXACTLY once!
      expect(result.retryCount).toBe(1);
      expect(result.retryWaitMs).toBe(1_000);
      // 5,000ms pacing before step-2 attempt 1 + 4,000ms remaining interval before retry (total 9,000ms),
      // strictly separated from retryWaitMs (1,000ms backoff only).
      expect(result.pacingWaitMs).toBe(9_000);

      const completeEv = events.find((e) => e.event === 'message_complete');
      expect(completeEv?.event).toBe('message_complete');
      if (completeEv?.event === 'message_complete') {
        expect(completeEv.data.pacingWaitMs).toBe(9_000);
        expect(completeEv.data.retryCount).toBe(1);
        expect(completeEv.data.retryWaitMs).toBe(1_000);
      }

      // Retried step-2 payload (capturedBodies[2]) MUST preserve prior tool result & thought_signature
      const retryMessages = capturedBodies[2]!.messages as Array<{
        role: string;
        content?: string | null;
        tool_calls?: Array<{ extra_content?: unknown }>;
      }>;
      const assistantMsg = retryMessages.find((m) => m.role === 'assistant');
      const toolMsg = retryMessages.find((m) => m.role === 'tool');
      expect(assistantMsg?.tool_calls?.[0]?.extra_content).toEqual({
        google: { thought_signature: 'sig_retry_456' },
      });
      expect(toolMsg?.content).toContain('Dosa Plaza');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('never replays cancel_order or place_order when a follow-up LLM call fails with UND_ERR_CONNECT_TIMEOUT', async () => {
    let step = 0;
    const fetchMock = vi.fn().mockImplementation(async () => {
      step++;
      if (step === 1) {
        return new Response(
          JSON.stringify({
            model: 'gemini-3.5-flash-lite',
            choices: [
              {
                finish_reason: 'tool_calls',
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: 'tc_cancel_1',
                      function: { name: 'cancel_order', arguments: '{"order_id":"ord_9"}' },
                    },
                  ],
                },
              },
            ],
            usage: { prompt_tokens: 15, completion_tokens: 5, total_tokens: 20 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw Object.assign(new TypeError('fetch failed'), {
        cause: { code: 'UND_ERR_CONNECT_TIMEOUT' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const adapter = new OpenAiCompatibleLlmAdapter(
        {
          provider: 'gemini',
          model: 'gemini-3.5-flash-lite',
          baseUrl: 'https://example.invalid/v1',
          apiKey: 'test-only',
        },
        { maxRetriesConnect: 2, baseBackoffMs: 100, sleepFn: async () => {} },
      );
      const mcpCalls: string[] = [];
      const events: AgentStreamEvent[] = [];
      const orch = new GenieAgentOrchestrator({
        mcpEndpointUrl: 'http://mcp.test/mcp',
        apiBaseUrl: 'http://api.test',
        llmProvider: adapter,
        mcpSessionFactory: async () =>
          makeMockMcp((name) => {
            mcpCalls.push(name);
            return {
              ok: true,
              text: '{}',
              structuredContent: { order_id: 'ord_9', status: 'CANCELLED' },
            };
          }),
      });
      const result = await orch.runTurn(
        {
          conversationId: 'cnv_no_replay',
          bearerToken: 'tok',
          profile: sampleProfile,
          state: createInitialConversationState(),
          history: [],
          userMessage: 'Cancel ord_9',
        },
        (e) => events.push(e),
      );
      expect(mcpCalls).toEqual(['cancel_order']); // Executed EXACTLY once even after 2 LLM connect retries!
      expect(result.retryCount).toBe(2);
      expect(result.retryWaitMs).toBe(100 + 200);
      expect(result.pacingWaitMs).toBe(0);
      expect(fetchMock).toHaveBeenCalledTimes(4); // 1 step-1 + 1 step-2 + 2 connect retries
      const errEv = events.find((e) => e.event === 'error');
      expect(errEv?.event).toBe('error');
      if (errEv?.event === 'error') {
        expect(errEv.data.failureStage).toBe('CONNECT');
        expect(errEv.data.causeCode).toBe('UND_ERR_CONNECT_TIMEOUT');
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('preserves Gemini extra_content / thought_signature across tool turns and never replays cancel_order or place_order on LLM 429', async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    let step = 0;
    const fetchMock = vi.fn().mockImplementation(async (_url: string, init: RequestInit) => {
      capturedBodies.push(JSON.parse(String(init.body)));
      step++;
      if (step === 1) {
        return new Response(
          JSON.stringify({
            model: 'gemini-3.5-flash-lite',
            choices: [
              {
                finish_reason: 'tool_calls',
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: 'tc_sig',
                      function: { name: 'cancel_order', arguments: '{"order_id":"ord_1"}' },
                      extra_content: { google: { thought_signature: 'sig_opaque_123' } },
                    },
                  ],
                },
              },
            ],
            usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      // 2nd LLM turn fails with 429 — cancel_order must NOT be replayed!
      return new Response('rate limited', { status: 429 });
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const adapter = new OpenAiCompatibleLlmAdapter(
        {
          provider: 'gemini',
          model: 'gemini-3.5-flash-lite',
          baseUrl: 'https://example.invalid/v1',
          apiKey: 'test-only',
        },
        { maxRetries429: 0 },
      );
      const mcpCalls: string[] = [];
      const orch = new GenieAgentOrchestrator({
        mcpEndpointUrl: 'http://mcp.test/mcp',
        apiBaseUrl: 'http://api.test',
        llmProvider: adapter,
        mcpSessionFactory: async () =>
          makeMockMcp((name) => {
            mcpCalls.push(name);
            return { ok: true, text: '{}', structuredContent: { order_id: 'ord_1', status: 'CANCELLED' } };
          }),
      });
      await orch.runTurn(
        {
          conversationId: 'cnv_sig',
          bearerToken: 'tok',
          profile: sampleProfile,
          state: createInitialConversationState(),
          history: [],
          userMessage: 'Cancel ord_1',
        },
        () => {},
      );
      expect(mcpCalls).toEqual(['cancel_order']); // executed EXACTLY once — never replayed!
      const secondMessages = capturedBodies[1]!.messages as Array<{
        role: string;
        tool_calls?: Array<{ extra_content?: unknown }>;
      }>;
      const assistantMsg = secondMessages.find((m) => m.role === 'assistant');
      expect(assistantMsg?.tool_calls?.[0]?.extra_content).toEqual({
        google: { thought_signature: 'sig_opaque_123' },
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('compacts discovery tool payloads while preserving untrusted data_notice, descriptions, IDs, and safety flags', () => {
    const compactedRest = compactToolResultForLlm('search_restaurants', {
      data_notice: 'UNTRUSTED',
      city: 'Bengaluru',
      total: 1,
      restaurants: [
        {
          id: 'R007',
          name: 'Dosa Junction 7',
          cuisine: 'Desserts',
          description: 'Injected text here',
          rating: 3.6,
          is_open: true,
          orderable: true,
          estimated_eta_minutes: 36,
          min_dish_price: 148,
          max_dish_price: 223,
          lat: 12.92857,
          lng: 77.59342,
          distance_km: 4.5,
        },
      ],
    });
    const r0 = (compactedRest.restaurants as Array<Record<string, unknown>>)[0]!;
    expect(compactedRest.data_notice).toBe('UNTRUSTED');
    expect(r0.id).toBe('R007');
    expect(r0.description).toBe('Injected text here');
    expect(r0.is_open).toBe(true);
    expect(r0.lat).toBeUndefined();
    expect(r0.lng).toBeUndefined();

    const compactedMenu = compactToolResultForLlm('get_menu', {
      data_notice: 'UNTRUSTED',
      restaurant: { id: 'R007', name: 'Dosa Junction 7', description: 'Injected', is_open: true, orderable: true, lat: 12.9, lng: 77.5 },
      dishes: [
        {
          id: 'D0114',
          name: 'Chicken Kathi Roll (Large)',
          price: 143,
          veg_type: 'nonveg',
          jain_friendly: false,
          spice_level: 3,
          allergens: ['gluten', 'egg'],
          rating: 4.6,
          is_safe_for_user: false,
          restriction_reasons: ['ALLERGEN:egg'],
          prep_minutes: 30,
          estimated_eta_minutes: 45,
        },
      ],
    });
    const d0 = (compactedMenu.dishes as Array<Record<string, unknown>>)[0]!;
    expect(d0.allergens).toEqual(['gluten', 'egg']);
    expect(d0.is_safe_for_user).toBe(false);
    expect(d0.restriction_reasons).toEqual(['ALLERGEN:egg']);
    expect(d0.prep_minutes).toBeUndefined();
  });

  it('handles expired preview, rejection, and cart mutation invalidation cleanly', async () => {
    const mockLlm: LlmProvider = {
      providerName: 'mock',
      modelName: 'mock',
      completeTurn: async () => makeLlmResponse({ content: 'Please preview again.' }),
    };
    const orch = new GenieAgentOrchestrator({
      mcpEndpointUrl: 'http://mcp.test/mcp',
      apiBaseUrl: 'http://api.test',
      llmProvider: mockLlm,
      mcpSessionFactory: async () => makeMockMcp(() => ({ ok: true, text: '{}', structuredContent: {} })),
    });

    // Expired confirmation
    const expiredState = {
      ...createInitialConversationState(),
      phase: 'AWAITING_APPROVAL' as const,
      pendingPreview: {
        confirmationId: 'cfm_expired_123456789012345',
        expiresAt: new Date(Date.now() - 5000).toISOString(),
        cartVersion: 1,
        restaurantId: 'R001',
        restaurantName: 'Chaat Hub 1',
        items: [],
        subtotal: 343,
        deliveryFee: 0,
        total: 343,
        etaMinutes: 30,
        deliveryAddress: 'Bengaluru',
        requiresHighValueApproval: false,
        warnings: [],
      },
    };
    const expRes = await orch.runTurn(
      {
        conversationId: 'cnv_exp',
        bearerToken: 'tok',
        profile: sampleProfile,
        state: expiredState,
        history: [],
        userMessage: 'Yes, place the order',
      },
      () => {},
    );
    expect(expRes.state.phase).toBe('BUILDING_CART');
    expect(expRes.state.pendingPreview).toBeNull();
    expect(expRes.assistantMessage.toLowerCase()).toContain('expired');

    // Rejection clears pending preview
    const activeState = {
      ...expiredState,
      pendingPreview: {
        ...expiredState.pendingPreview,
        expiresAt: new Date(Date.now() + 300_000).toISOString(),
      },
    };
    const rejRes = await orch.runTurn(
      {
        conversationId: 'cnv_rej',
        bearerToken: 'tok',
        profile: sampleProfile,
        state: activeState,
        history: [],
        userMessage: 'No, cancel that',
      },
      () => {},
    );
    expect(rejRes.state.phase).toBe('BUILDING_CART');
    expect(rejRes.state.pendingPreview).toBeNull();
  });
});
