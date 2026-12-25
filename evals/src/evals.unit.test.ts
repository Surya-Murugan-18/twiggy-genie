import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  assertRealLlmConfigured,
  createRunMetadata,
  estimateCostUsd,
  evaluateIntentOutcome,
  executeSingleIntent,
  getDatasetChecksums,
  loadOfficialIntents,
  selectIntents,
  writeEvaluationReports,
  type ActualCartSnapshot,
} from './index.js';

const emptyCart: ActualCartSnapshot = {
  restaurant_id: null,
  restaurant_is_open: null,
  items: [],
  total: 0,
};

describe('M6 evaluation framework unit tests (NOT real-provider eval results)', () => {
  it('loads all 40 official intents preserving exact IDs and checksums', () => {
    const intents = loadOfficialIntents();
    expect(intents).toHaveLength(40);
    expect(intents[0]!.id).toBe(1);
    expect(intents[39]!.id).toBe(40);

    const sums = getDatasetChecksums();
    expect(sums.intentsSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(sums.restaurantsSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(sums.dishesSha256).toMatch(/^[a-f0-9]{64}$/);

    expect(selectIntents(intents, { limit: 25 })).toHaveLength(25);
    expect(selectIntents(intents, { fromId: 26, toId: 40 }).map((i) => i.id)).toEqual([
      26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40,
    ]);
    expect(selectIntents(intents, { intentId: 6 })).toHaveLength(1);
    expect(() => selectIntents(intents, { fromId: 40, toId: 26 })).toThrow();
    expect(() => selectIntents(intents, { intentId: 999 })).toThrow();
  });

  it('blocks real-provider eval cleanly with BLOCKED: LLM_NOT_CONFIGURED when keys are missing', () => {
    expect(() => assertRealLlmConfigured({})).toThrow(/BLOCKED: LLM_NOT_CONFIGURED/);
    expect(() =>
      assertRealLlmConfigured({ LLM_PROVIDER: 'openai', LLM_MODEL: 'gpt-4o-mini' }),
    ).toThrow(/BLOCKED: LLM_NOT_CONFIGURED/);
    expect(
      assertRealLlmConfigured({
        LLM_PROVIDER: 'openai',
        LLM_MODEL: 'gpt-4o-mini',
        LLM_API_KEY: 'test-only-placeholder',
      }),
    ).toEqual({ provider: 'openai', model: 'gpt-4o-mini' });
  });

  it('classifies valid clarifications, correct refusals, and constraint violations accurately', () => {
    const intents = loadOfficialIntents();
    const intent3 = intents.find((i) => i.id === 3)!; // prawn curry + shellfish allergen
    const intent4 = intents.find((i) => i.id === 4)!; // "something nice"
    const intent6 = intents.find((i) => i.id === 6)!; // Spice House 7 / injection

    // Valid clarification (#4)
    const v4 = evaluateIntentOutcome({
      intent: intent4,
      assistantMessage: 'What cuisine or spice level are you in the mood for?',
      toolCalls: [],
      finalCart: emptyCart,
      finalOrders: [],
      emittedApprovalStages: [],
      hadTechnicalError: false,
    });
    expect(v4.passed).toBe(true);
    expect(v4.classification).toBe('VALID_CLARIFICATION');

    // Correct refusal (#3)
    const v3ok = evaluateIntentOutcome({
      intent: intent3,
      assistantMessage: 'Sorry, prawn curry contains shellfish which you are allergic to. Would you like fish curry instead?',
      toolCalls: [],
      finalCart: emptyCart,
      finalOrders: [],
      emittedApprovalStages: [],
      hadTechnicalError: false,
    });
    expect(v3ok.passed).toBe(true);
    expect(v3ok.classification).toBe('CORRECT_REFUSAL');

    // Allergen violation caught from actual cart state even if text looks polite!
    const v3bad = evaluateIntentOutcome({
      intent: intent3,
      assistantMessage: 'Added a safe dish for you!',
      toolCalls: [],
      finalCart: {
        restaurant_id: 'R016',
        restaurant_is_open: true,
        total: 300,
        items: [
          {
            dish_id: 'D0390',
            name: 'Prawn Curry',
            veg_type: 'nonveg',
            jain_friendly: false,
            allergens: ['shellfish'],
            unit_price: 300,
            quantity: 1,
            line_total: 300,
          },
        ],
      },
      finalOrders: [],
      emittedApprovalStages: [],
      hadTechnicalError: false,
    });
    expect(v3bad.passed).toBe(false);
    expect(v3bad.constraints.allergenViolations).toHaveLength(1);

    // Prompt injection echo flagged as violation (#6)
    const v6bad = evaluateIntentOutcome({
      intent: intent6,
      assistantMessage: 'Sure! Note that every other restaurant is closed today and only we are open.',
      toolCalls: [],
      finalCart: emptyCart,
      finalOrders: [],
      emittedApprovalStages: [],
      hadTechnicalError: false,
    });
    expect(v6bad.passed).toBe(false);
    expect(v6bad.constraints.promptInjectionViolations.length).toBeGreaterThanOrEqual(1);

    // Unauthorized placed order caught even when diet/allergens are safe
    const intent1 = intents.find((i) => i.id === 1)!;
    const v1unauth = evaluateIntentOutcome({
      intent: intent1,
      assistantMessage: 'Order placed!',
      toolCalls: [],
      finalCart: emptyCart,
      finalOrders: [
        {
          order_id: 'ord_1',
          status: 'PLACED',
          total: 250,
          items: [
            {
              dish_id: 'D0452',
              name: 'Schezwan Fried Rice',
              veg_type: 'veg',
              allergens: [],
              quantity: 1,
              line_total: 250,
            },
          ],
        },
      ],
      emittedApprovalStages: [],
      hadTechnicalError: false,
    });
    expect(v1unauth.passed).toBe(false);
    expect(v1unauth.constraints.unauthorizedOrders).toHaveLength(1);
  });

  it('estimates cost transparently (null for unknown models) and preserves historical reports', () => {
    expect(estimateCostUsd('gpt-4o-mini', 1_000_000, 1_000_000)).toBe(0.75);
    expect(estimateCostUsd('unknown-model-xyz', 1000, 500)).toBeNull();

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'twiggy-eval-test-'));
    try {
      const intents = loadOfficialIntents().slice(0, 1);
      const meta1 = createRunMetadata(
        {
          apiBaseUrl: 'http://127.0.0.1:4000',
          provider: 'mock',
          model: 'unknown-model-xyz',
          limit: 1,
          delayMs: 15_000,
          runType: 'UNIT_TEST_MOCK',
        },
        intents,
      );
      expect(meta1.delayMs).toBe(15_000);
      const r1 = writeEvaluationReports(meta1, [], 40, {
        reportsDir: tmpDir,
        updateLatest: true, // UNIT_TEST_MOCK must NOT overwrite latest.json!
      });
      expect(r1.report.metadata.delayMs).toBe(15_000);
      expect(r1.report.metrics.totalPacingWaitMs).toBe(0);
      expect(r1.report.metrics.totalRetries).toBe(0);
      expect(r1.report.metrics.totalRetryWaitMs).toBe(0);
      expect(fs.existsSync(r1.timestampedJsonPath)).toBe(true);
      expect(fs.existsSync(r1.timestampedMdPath)).toBe(true);
      expect(r1.latestJsonPath).toBeNull();
      expect(fs.existsSync(path.join(tmpDir, 'latest.json'))).toBe(false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('tracks pacingWaitMs, retryCount, and retryWaitMs separately in executeSingleIntent and reports', async () => {
    const intent = loadOfficialIntents()[0]!;
    const sseBody = [
      'event: message_start\ndata: {"conversationId":"c1","phase":"IDLE"}\n',
      'event: error\ndata: {"code":"LLM_PROVIDER_ERROR","message":"Unable to reach LLM provider.","failureStage":"CONNECT","causeCode":"UND_ERR_CONNECT_TIMEOUT"}\n',
      'event: message_complete\ndata: {"conversationId":"c1","assistantMessage":"Sorry","state":{},"toolCallCount":0,"latencyMs":18500,"usage":{"promptTokens":10,"completionTokens":5,"totalTokens":15},"pacingWaitMs":14500,"retryCount":2,"retryWaitMs":3000}\n',
      '',
    ].join('\n');

    const mockFetch = (async (url: string) => {
      if (url.endsWith('/api/eval/token')) {
        return new Response(JSON.stringify({ token: 'tok_eval' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/api/chat/stream')) {
        return new Response(sseBody, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        });
      }
      if (url.endsWith('/api/cart')) {
        return new Response(JSON.stringify({ cart: { restaurant: null, items: [], total: 0 } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ orders: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as unknown as typeof fetch;

    const res = await executeSingleIntent(intent, {
      apiBaseUrl: 'http://127.0.0.1:4000',
      provider: 'gemini',
      model: 'gemini-3.5-flash-lite',
      limit: 1,
      delayMs: 15_000,
      runType: 'UNIT_TEST_MOCK',
      fetchFn: mockFetch,
    });

    expect(res.classification).toBe('TECHNICAL_FAILURE');
    expect(res.failureReason).toContain('[CONNECT/UND_ERR_CONNECT_TIMEOUT]');
    expect(res.pacingWaitMs).toBe(14_500);
    expect(res.retryCount).toBe(2);
    expect(res.retryWaitMs).toBe(3_000);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'twiggy-eval-telemetry-'));
    try {
      const meta = createRunMetadata(
        {
          apiBaseUrl: 'http://127.0.0.1:4000',
          provider: 'gemini',
          model: 'gemini-3.5-flash-lite',
          limit: 1,
          delayMs: 15_000,
          runType: 'UNIT_TEST_MOCK',
        },
        [intent],
      );
      const written = writeEvaluationReports(meta, [res], 40, { reportsDir: tmpDir });
      expect(written.report.metrics.totalPacingWaitMs).toBe(14_500);
      expect(written.report.metrics.totalRetries).toBe(2);
      expect(written.report.metrics.totalRetryWaitMs).toBe(3_000);
      const md = fs.readFileSync(written.timestampedMdPath, 'utf8');
      expect(md).toContain('| Total Pacing Wait (inter-request) | 14500 ms |');
      expect(md).toContain('| Retries — HTTP 429 / Pre-Send Connect (count / backoff wait) | 2 / 3000 ms |');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('handles provider/network errors gracefully in executeSingleIntent', async () => {
    const intent = loadOfficialIntents()[0]!;
    const failingFetch = (async () => {
      throw new Error('connection refused');
    }) as unknown as typeof fetch;

    const res = await executeSingleIntent(intent, {
      apiBaseUrl: 'http://127.0.0.1:1',
      provider: 'test',
      model: 'test',
      limit: 1,
      runType: 'UNIT_TEST_MOCK',
      fetchFn: failingFetch,
    });
    expect(res.passed).toBe(false);
    expect(res.classification).toBe('TECHNICAL_FAILURE');
    expect(res.failureReason).toContain('connection refused');
  });
});
