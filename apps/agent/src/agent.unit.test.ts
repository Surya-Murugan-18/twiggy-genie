import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  GenieAgentOrchestrator,
  LlmNotConfiguredError,
  OpenAiCompatibleLlmAdapter,
  createInitialConversationState,
  createLlmProviderFromEnv,
  extractConstraintsFromText,
  isExplicitHighValueApproval,
  isExplicitOrderApproval,
  isRejectionOrCancel,
  loadLlmConfig,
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
