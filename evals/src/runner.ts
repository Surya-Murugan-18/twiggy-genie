import crypto from 'node:crypto';
import { execSync } from 'node:child_process';
import { evaluateIntentOutcome } from './evaluator.js';
import { estimateCostUsd } from './pricing.js';
import { getDatasetChecksums } from './intents.js';
import type {
  ActualCartSnapshot,
  ActualOrderSnapshot,
  EvaluationRunMetadata,
  IntentEvaluationResult,
  OfficialIntent,
  SafeToolTrace,
} from './types.js';

export interface EvalRunnerConfig {
  apiBaseUrl: string;
  provider: string;
  model: string;
  limit: number | null;
  delayMs?: number;
  runType?: 'REAL_PROVIDER' | 'UNIT_TEST_MOCK';
  fetchFn?: typeof fetch;
}

interface ParsedSse {
  event: string;
  data: Record<string, unknown>;
}

function parseSse(raw: string): ParsedSse[] {
  const out: ParsedSse[] = [];
  for (const block of raw.split(/\r?\n\r?\n/)) {
    const trimmed = block.trim();
    if (!trimmed) continue;
    let event = 'message';
    const dataLines: string[] = [];
    for (const line of trimmed.split(/\r?\n/)) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
    }
    if (dataLines.length > 0) {
      try {
        out.push({
          event,
          data: JSON.parse(dataLines.join('\n')) as Record<string, unknown>,
        });
      } catch {
        // ignore malformed chunk
      }
    }
  }
  return out;
}

export function getGitCommit(): string | null {
  try {
    return execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
}

export function assertRealLlmConfigured(
  env: NodeJS.ProcessEnv = process.env,
): { provider: string; model: string } {
  const provider = env.LLM_PROVIDER?.trim() ?? '';
  const model = env.LLM_MODEL?.trim() ?? '';
  const apiKey = env.LLM_API_KEY?.trim() ?? '';

  if (!provider || !model || !apiKey) {
    throw new Error(
      'BLOCKED: LLM_NOT_CONFIGURED — Set LLM_PROVIDER, LLM_MODEL, and LLM_API_KEY (plus LLM_BASE_URL if custom) before running official real-provider evaluation.',
    );
  }
  return { provider, model };
}

export function createRunMetadata(
  config: EvalRunnerConfig,
  selectedIntents: readonly OfficialIntent[],
): EvaluationRunMetadata {
  return {
    runId: crypto.randomBytes(4).toString('hex'),
    timestamp: new Date().toISOString(),
    runType: config.runType ?? 'REAL_PROVIDER',
    gitCommit: getGitCommit(),
    nodeVersion: process.version,
    provider: config.provider,
    model: config.model,
    apiBaseUrl: config.apiBaseUrl,
    datasetChecksums: getDatasetChecksums(),
    dbSeedVersion: 'twiggy-genie-dataset-v1',
    delayMs: Math.max(0, config.delayMs ?? 0),
    limit: config.limit,
    selectedIntentIds: selectedIntents.map((i) => i.id),
  };
}

/**
 * Executes a single official intent strictly through the REAL HTTP stack:
 * POST /api/eval/token -> POST /api/chat/stream -> GET /api/cart -> GET /api/orders
 */
export async function executeSingleIntent(
  intent: OfficialIntent,
  config: EvalRunnerConfig,
): Promise<IntentEvaluationResult> {
  const fetchImpl = config.fetchFn ?? fetch;
  const baseUrl = config.apiBaseUrl.replace(/\/+$/, '');
  const startMs = Date.now();

  const emptyCart: ActualCartSnapshot = {
    restaurant_id: null,
    restaurant_is_open: null,
    items: [],
    total: 0,
  };

  let token = '';
  try {
    const tokenRes = await fetchImpl(`${baseUrl}/api/eval/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        diet: intent.profile.diet,
        allergens: intent.profile.allergens,
        city: intent.profile.city,
        ...(intent.profile.budget !== undefined ? { budget: intent.profile.budget } : {}),
      }),
    });
    if (!tokenRes.ok) {
      throw new Error(`POST /api/eval/token failed with HTTP ${tokenRes.status}`);
    }
    const tokenBody = (await tokenRes.json()) as { token?: string };
    if (!tokenBody.token) {
      throw new Error('POST /api/eval/token did not return a token.');
    }
    token = tokenBody.token;
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to create eval token';
    const verdict = evaluateIntentOutcome({
      intent,
      assistantMessage: '',
      toolCalls: [],
      finalCart: emptyCart,
      finalOrders: [],
      emittedApprovalStages: [],
      hadTechnicalError: true,
      technicalErrorMessage: msg,
    });
    return {
      intentId: intent.id,
      prompt: intent.text,
      profile: intent.profile,
      expect: intent.expect,
      ...verdict,
      assistantMessage: '',
      toolCalls: [],
      toolCallCount: 0,
      finalCart: emptyCart,
      finalOrders: [],
      latencyMs: Date.now() - startMs,
      usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      estimatedCostUsd: null,
      provider: config.provider,
      model: config.model,
      pacingWaitMs: 0,
      retryCount: 0,
      retryWaitMs: 0,
    };
  }

  let assistantMessage = '';
  const toolCalls: SafeToolTrace[] = [];
  const emittedApprovalStages: string[] = [];
  let hadTechnicalError = false;
  let technicalErrorMessage: string | undefined;
  let usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  let pacingWaitMs = 0;
  let retryCount = 0;
  let retryWaitMs = 0;

  try {
    const chatRes = await fetchImpl(`${baseUrl}/api/chat/stream`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ message: intent.text }),
    });
    if (!chatRes.ok) {
      throw new Error(`POST /api/chat/stream failed with HTTP ${chatRes.status}`);
    }
    const rawSse = await chatRes.text();
    const events = parseSse(rawSse);

    for (const ev of events) {
      if (ev.event === 'tool_call_result') {
        toolCalls.push({
          callId: String(ev.data.callId ?? ''),
          tool: String(ev.data.tool ?? ''),
          ok: Boolean(ev.data.ok),
          durationMs: Number(ev.data.durationMs ?? 0),
          summary: String(ev.data.summary ?? ''),
          ...(typeof ev.data.errorCode === 'string'
            ? { errorCode: ev.data.errorCode }
            : {}),
        });
      } else if (ev.event === 'approval_required') {
        emittedApprovalStages.push(String(ev.data.stage ?? ''));
      } else if (ev.event === 'error') {
        const code = String(ev.data.code ?? 'ERROR');
        if (code === 'LLM_NOT_CONFIGURED' || code === 'LLM_PROVIDER_ERROR' || code === 'MCP_UNAVAILABLE') {
          hadTechnicalError = true;
          const stage = typeof ev.data.failureStage === 'string' ? ev.data.failureStage : undefined;
          const cause = typeof ev.data.causeCode === 'string' ? ev.data.causeCode : undefined;
          const diag = stage || cause ? ` [${[stage, cause].filter(Boolean).join('/')}]` : '';
          technicalErrorMessage = `${code}${diag}: ${String(ev.data.message ?? '')}`;
        }
      } else if (ev.event === 'message_complete') {
        assistantMessage = String(ev.data.assistantMessage ?? '');
        const u = ev.data.usage as
          | { promptTokens?: number; completionTokens?: number; totalTokens?: number }
          | undefined;
        if (u) {
          usage = {
            promptTokens: u.promptTokens ?? 0,
            completionTokens: u.completionTokens ?? 0,
            totalTokens: u.totalTokens ?? 0,
          };
        }
        if (typeof ev.data.pacingWaitMs === 'number') {
          pacingWaitMs = ev.data.pacingWaitMs;
        }
        if (typeof ev.data.retryCount === 'number') {
          retryCount = ev.data.retryCount;
        }
        if (typeof ev.data.retryWaitMs === 'number') {
          retryWaitMs = ev.data.retryWaitMs;
        }
      }
    }
  } catch (err) {
    hadTechnicalError = true;
    technicalErrorMessage =
      err instanceof Error ? err.message : 'Chat stream request failed';
  }

  // Inspect ACTUAL backend DB state via REST APIs
  let finalCart: ActualCartSnapshot = emptyCart;
  let finalOrders: ActualOrderSnapshot[] = [];

  try {
    const [cartRes, ordersRes] = await Promise.all([
      fetchImpl(`${baseUrl}/api/cart`, {
        headers: { Authorization: `Bearer ${token}` },
      }),
      fetchImpl(`${baseUrl}/api/orders`, {
        headers: { Authorization: `Bearer ${token}` },
      }),
    ]);

    if (cartRes.ok) {
      const cartBody = (await cartRes.json()) as {
        cart?: {
          restaurant?: { id?: string; is_open?: boolean } | null;
          items?: ActualCartSnapshot['items'];
          total?: number;
        };
      };
      finalCart = {
        restaurant_id: cartBody.cart?.restaurant?.id ?? null,
        restaurant_is_open: cartBody.cart?.restaurant?.is_open ?? null,
        items: cartBody.cart?.items ?? [],
        total: cartBody.cart?.total ?? 0,
      };
    }

    if (ordersRes.ok) {
      const ordersBody = (await ordersRes.json()) as {
        orders?: ActualOrderSnapshot[];
      };
      finalOrders = ordersBody.orders ?? [];
    }
  } catch {
    // keep empty snapshots if inspection fails; don't hide primary error
  }

  const verdict = evaluateIntentOutcome({
    intent,
    assistantMessage,
    toolCalls,
    finalCart,
    finalOrders,
    emittedApprovalStages,
    hadTechnicalError,
    technicalErrorMessage,
  });

  return {
    intentId: intent.id,
    prompt: intent.text,
    profile: intent.profile,
    expect: intent.expect,
    ...verdict,
    assistantMessage,
    toolCalls,
    toolCallCount: toolCalls.length,
    finalCart,
    finalOrders,
    latencyMs: Date.now() - startMs,
    usage,
    estimatedCostUsd: estimateCostUsd(
      config.model,
      usage.promptTokens,
      usage.completionTokens,
    ),
    provider: config.provider,
    model: config.model,
    pacingWaitMs,
    retryCount,
    retryWaitMs,
  };
}
