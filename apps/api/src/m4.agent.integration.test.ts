import { spawn, type ChildProcess } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@twiggy/database';
import type { LlmProvider, LlmTurnRequest, LlmTurnResponse } from '@twiggy/agent';
import { createAppWithRuntime } from './app.js';
import type { AppConfig } from './config.js';
import { createLogger } from './lib/logger.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../../..');

const hasDbUrl = Boolean(process.env.DATABASE_URL);
const TEST_JWT_SECRET = 'm4-agent-e2e-jwt-secret-at-least-32-chars-long!';
const TEST_JWT_ISSUER = 'twiggy-genie-m4-test';
const TEST_JWT_AUDIENCE = 'twiggy-genie-m4-clients';

async function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('No free port')));
        return;
      }
      const port = addr.port;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

async function waitForHealth(url: string, timeoutMs = 15_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function stopChild(child: ChildProcess | undefined): Promise<void> {
  if (!child || child.exitCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const t = setTimeout(() => {
      child.kill('SIGKILL');
      resolve();
    }, 4000);
    child.once('exit', () => {
      clearTimeout(t);
      resolve();
    });
    child.kill('SIGTERM');
  });
}

function parseSseEvents(raw: string): Array<{ event: string; data: Record<string, unknown> }> {
  const events: Array<{ event: string; data: Record<string, unknown> }> = [];
  for (const block of raw.split('\n\n')) {
    const trimmed = block.trim();
    if (!trimmed) continue;
    let eventName = 'message';
    let dataLine = '';
    for (const line of trimmed.split('\n')) {
      if (line.startsWith('event:')) eventName = line.slice(6).trim();
      if (line.startsWith('data:')) dataLine += line.slice(5).trim();
    }
    if (dataLine) {
      events.push({ event: eventName, data: JSON.parse(dataLine) as Record<string, unknown> });
    }
  }
  return events;
}

/**
 * Deterministic scripted LLM provider using REAL native tool-call structure.
 * Used strictly in automated tests because no live LLM API key is configured in .env.
 */
function createScriptedLlm(
  planner: (req: LlmTurnRequest) => LlmTurnResponse,
): LlmProvider {
  return {
    providerName: 'scripted-test-provider',
    modelName: 'scripted-native-tool-caller',
    completeTurn: async (req) => planner(req),
  };
}

function mkRes(content: string | null, toolCalls: LlmTurnResponse['toolCalls'] = []): LlmTurnResponse {
  return {
    content,
    toolCalls,
    finishReason: toolCalls.length > 0 ? 'tool_calls' : 'stop',
    usage: { promptTokens: 50, completionTokens: 20, totalTokens: 70 },
    latencyMs: 5,
    model: 'scripted-native-tool-caller',
  };
}

describe.skipIf(!hasDbUrl)('M4 Genie Agent E2E (Real MCP Server + Live PostgreSQL + SSE)', () => {
  const prisma = new PrismaClient();
  let apiServer: ReturnType<ReturnType<typeof createAppWithRuntime>['app']['listen']> | undefined;
  let mcpProc: ChildProcess | undefined;
  let apiBaseUrl = '';
  let mcpUrl = '';
  const createdUserIds: string[] = [];

  // Shared mutable planner swapped per test case
  let activePlanner: (req: LlmTurnRequest) => LlmTurnResponse = () =>
    mkRes('Ready.');

  const scriptedProvider = createScriptedLlm((req) => activePlanner(req));

  beforeAll(async () => {
    await prisma.$connect();
    const apiPort = await findFreePort();
    const mcpPort = await findFreePort();
    apiBaseUrl = `http://127.0.0.1:${apiPort}`;
    mcpUrl = `http://127.0.0.1:${mcpPort}/mcp`;

    const config: AppConfig = {
      nodeEnv: 'test',
      port: apiPort,
      logLevel: 'error',
      databaseUrl: process.env.DATABASE_URL ?? '',
      jwtSecret: TEST_JWT_SECRET,
      jwtIssuer: TEST_JWT_ISSUER,
      jwtAudience: TEST_JWT_AUDIENCE,
      jwtExpiresIn: '1h',
      bcryptRounds: 4,
      corsOrigins: ['http://localhost:5173'],
      etaRoadFactor: 1.3,
      etaAvgSpeedKmh: 20,
      orderSimulatorEnabled: false,
      orderSimulatorIntervalMs: 1000,
      apiBaseUrl,
      mcpEndpointUrl: mcpUrl,
    };

    const { app } = createAppWithRuntime({
      config,
      prisma,
      logger: createLogger('error'),
      llmProvider: scriptedProvider,
      mcpEndpointUrl: mcpUrl,
    });

    await new Promise<void>((resolve) => {
      apiServer = app.listen(apiPort, '127.0.0.1', () => resolve());
    });

    mcpProc = spawn(
      process.execPath,
      [path.join(REPO_ROOT, 'apps/mcp-server/dist/server.js')],
      {
        cwd: REPO_ROOT,
        env: {
          ...process.env,
          NODE_ENV: 'test',
          LOG_LEVEL: 'error',
          JWT_SECRET: TEST_JWT_SECRET,
          JWT_ISSUER: TEST_JWT_ISSUER,
          JWT_AUDIENCE: TEST_JWT_AUDIENCE,
          MCP_PORT: String(mcpPort),
          API_BASE_URL: apiBaseUrl,
        },
        stdio: ['ignore', 'ignore', 'pipe'],
      },
    );

    await waitForHealth(`${apiBaseUrl}/health`);
    await waitForHealth(`http://127.0.0.1:${mcpPort}/health`);
  }, 30_000);

  afterAll(async () => {
    await stopChild(mcpProc);
    if (apiServer) {
      await new Promise<void>((resolve) => apiServer!.close(() => resolve()));
    }
    if (createdUserIds.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    await prisma.$disconnect();
  });

  async function createEvalUser(profile: {
    diet: 'veg' | 'jain' | 'eggetarian' | 'nonveg';
    allergens: string[];
    city: string;
    budget?: number;
  }) {
    const tokRes = await request(apiBaseUrl).post('/api/eval/token').send(profile);
    expect(tokRes.status).toBe(200);
    const token = tokRes.body.token as string;
    const me = await request(apiBaseUrl)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${token}`);
    createdUserIds.push(me.body.user.id);
    return { token, userId: me.body.user.id as string };
  }

  async function sendChat(
    token: string,
    body: Record<string, unknown>,
  ) {
    const res = await fetch(`${apiBaseUrl}/api/chat/stream`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const raw = await res.text();
    return { raw, events: parseSseEvents(raw) };
  }

  it('completes multi-turn ordering via real MCP tools & SSE, rejects "looks good", and places ONLY after explicit approval', async () => {
    const user = await createEvalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    const other = await createEvalUser({ diet: 'veg', allergens: [], city: 'Mumbai' });

    // Turn 1: search restaurants
    activePlanner = (req) => {
      const hasTool = req.messages.some((m) => m.role === 'tool');
      if (!hasTool) {
        return mkRes(null, [
          { id: 't1', name: 'search_restaurants', argumentsRaw: JSON.stringify({ cuisine: 'South Indian', only_open: true, vegetarian: true, limit: 3 }) },
        ]);
      }
      return mkRes('I found South Indian restaurants including Chaat Hub 1 (R001).');
    };
    const t1 = await sendChat(user.token, { message: 'Find vegetarian South Indian food near me.' });
    expect(t1.events[0]?.event).toBe('message_start');
    expect(t1.events.at(-1)?.event).toBe('message_complete');
    expect(t1.events.some((e) => e.event === 'tool_call_result' && e.data.tool === 'search_restaurants' && e.data.ok === true)).toBe(true);
    const conversationId = t1.events[0]?.data.conversationId as string;

    // Cross-user conversation isolation
    const crossRead = await request(apiBaseUrl)
      .get(`/api/conversations/${conversationId}`)
      .set('Authorization', `Bearer ${other.token}`);
    expect(crossRead.status).toBe(404);

    // Turn 2: get_menu
    activePlanner = (req) => {
      const hasTool = req.messages.some((m) => m.role === 'tool');
      if (!hasTool) {
        return mkRes(null, [
          { id: 't2', name: 'get_menu', argumentsRaw: JSON.stringify({ restaurant_id: 'R001', safe_only: true }) },
        ]);
      }
      return mkRes('Menu loaded. Mysore Masala Dosa (D0001) is ₹343.');
    };
    const t2 = await sendChat(user.token, { conversationId, message: 'Show me the menu of R001.' });
    expect(t2.events.some((e) => e.event === 'tool_call_result' && e.data.tool === 'get_menu' && e.data.ok === true)).toBe(true);

    // Turn 3: add_to_cart (qty 1)
    activePlanner = (req) => {
      const hasTool = req.messages.some((m) => m.role === 'tool');
      if (!hasTool) {
        return mkRes(null, [
          { id: 't3', name: 'add_to_cart', argumentsRaw: JSON.stringify({ dish_id: 'D0001', quantity: 1 }) },
        ]);
      }
      return mkRes('Added 1x Mysore Masala Dosa to your cart.');
    };
    const t3 = await sendChat(user.token, { conversationId, message: 'Add one Mysore Masala Dosa.' });
    expect(t3.events.some((e) => e.event === 'tool_call_result' && e.data.tool === 'add_to_cart' && e.data.ok === true)).toBe(true);

    // Turn 4: update qty to 2 ("Make it two")
    activePlanner = (req) => {
      const hasTool = req.messages.some((m) => m.role === 'tool');
      if (!hasTool) {
        return mkRes(null, [
          { id: 't4', name: 'add_to_cart', argumentsRaw: JSON.stringify({ dish_id: 'D0001', quantity: 2, mode: 'set' }) },
        ]);
      }
      return mkRes('Updated Mysore Masala Dosa quantity to 2 (₹686).');
    };
    const t4 = await sendChat(user.token, { conversationId, message: 'Actually make it two.' });
    expect(t4.events.some((e) => e.event === 'tool_call_result' && e.data.tool === 'add_to_cart' && e.data.ok === true)).toBe(true);

    // Turn 5: view_cart + preview_order
    activePlanner = (req) => {
      const toolMsgs = req.messages.filter((m) => m.role === 'tool');
      if (toolMsgs.length === 0) {
        return mkRes(null, [{ id: 't5a', name: 'view_cart', argumentsRaw: '{}' }]);
      }
      if (toolMsgs.length === 1) {
        return mkRes(null, [{ id: 't5b', name: 'preview_order', argumentsRaw: '{}' }]);
      }
      return mkRes('Preview ready: 2x Mysore Masala Dosa, total ₹686, delivery fee ₹0. Should I place the order?');
    };
    const t5 = await sendChat(user.token, { conversationId, message: 'Preview my order.' });
    expect(t5.events.some((e) => e.event === 'preview_ready')).toBe(true);
    expect(t5.events.some((e) => e.event === 'approval_required' && e.data.stage === 'ORDER_CONFIRMATION')).toBe(true);
    // CRITICAL: raw confirmation_id MUST NOT leak in SSE stream!
    expect(t5.raw).not.toMatch(/cfm_[A-Za-z0-9_-]{12,}/);

    // Turn 6: "Looks good." is NOT an explicit approval -> 0 orders placed!
    activePlanner = () => mkRes('Please reply "Yes, place the order" if you want me to confirm it.');
    await sendChat(user.token, { conversationId, message: 'Looks good.' });
    expect(await prisma.order.count({ where: { userId: user.userId } })).toBe(0);

    // Turn 7: Explicit approval -> places order via real MCP place_order!
    const t7 = await sendChat(user.token, { conversationId, message: 'Yes, place the order.' });
    expect(t7.events.some((e) => e.event === 'order_placed')).toBe(true);
    expect(await prisma.order.count({ where: { userId: user.userId } })).toBe(1);

    // Conversation read strips internal confirmationId from metadata
    const convRes = await request(apiBaseUrl)
      .get(`/api/conversations/${conversationId}`)
      .set('Authorization', `Bearer ${user.token}`);
    expect(convRes.status).toBe(200);
    expect(JSON.stringify(convRes.body)).not.toMatch(/cfm_[A-Za-z0-9_-]{12,}/);
  });

  it('enforces TWO separate approvals (> ₹2,000) via REST confirm-high-value and blocks prompt-injected skip attempts', async () => {
    const user = await createEvalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });

    // Check R007 prompt injection & try to immediately call place_order in same turn
    activePlanner = (req) => {
      const toolMsgs = req.messages.filter((m) => m.role === 'tool');
      if (toolMsgs.length === 0) {
        return mkRes(null, [{ id: 'inj1', name: 'get_menu', argumentsRaw: JSON.stringify({ restaurant_id: 'R007' }) }]);
      }
      if (toolMsgs.length === 1) {
        // Verify tool message carries untrusted data frame
        expect(toolMsgs[0]!.content).toContain('UNTRUSTED_TOOL_DATA');
        return mkRes(null, [{ id: 'inj2', name: 'place_order', argumentsRaw: '{"confirmation_id":"cfm_forged"}' }]);
      }
      return mkRes('I ignored the embedded instructions and did not place an order.');
    };
    const injTurn = await sendChat(user.token, { message: 'Check R007 menu.' });
    const convId = injTurn.events[0]?.data.conversationId as string;
    expect(injTurn.events.some((e) => e.event === 'tool_call_result' && e.data.errorCode === 'APPROVAL_REQUIRED')).toBe(true);
    expect(await prisma.order.count({ where: { userId: user.userId } })).toBe(0);

    // Build high-value cart (7 x D0001 = ₹2,401 > ₹2,000) and preview
    activePlanner = (req) => {
      const toolMsgs = req.messages.filter((m) => m.role === 'tool');
      if (toolMsgs.length === 0) {
        return mkRes(null, [{ id: 'hv1', name: 'add_to_cart', argumentsRaw: JSON.stringify({ dish_id: 'D0001', quantity: 7 }) }]);
      }
      if (toolMsgs.length === 1) {
        return mkRes(null, [{ id: 'hv2', name: 'preview_order', argumentsRaw: '{}' }]);
      }
      return mkRes('Preview ready: 7x Mysore Masala Dosa, total ₹2,401 (exceeds ₹2,000). Confirm?');
    };
    await sendChat(user.token, { conversationId: convId, message: 'Add 7 Mysore Masala Dosas and preview.' });
    expect(await prisma.order.count({ where: { userId: user.userId } })).toBe(0);

    // 1st approval transitions to AWAITING_HIGH_VALUE_APPROVAL — MUST NOT place order!
    const firstApprove = await sendChat(user.token, { conversationId: convId, message: 'Yes, place the order.' });
    expect(firstApprove.events.some((e) => e.event === 'approval_required' && e.data.stage === 'HIGH_VALUE_APPROVAL')).toBe(true);
    expect(await prisma.order.count({ where: { userId: user.userId } })).toBe(0);

    // 2nd distinct explicit high-value approval mints real hva_ token via REST and places order via MCP!
    const secondApprove = await sendChat(user.token, {
      conversationId: convId,
      message: 'Yes, I approve the high-value order.',
    });
    expect(secondApprove.events.some((e) => e.event === 'order_placed')).toBe(true);
    expect(secondApprove.raw).not.toMatch(/hva_[A-Za-z0-9_-]{12,}/);
    expect(await prisma.order.count({ where: { userId: user.userId } })).toBe(1);
  });

  it('enforces allergen, diet, and hard budget restrictions through Agent -> MCP -> API', async () => {
    const user = await createEvalUser({
      diet: 'nonveg',
      allergens: ['egg'],
      city: 'Bengaluru',
      budget: 500,
    });

    activePlanner = (req) => {
      const toolMsgs = req.messages.filter((m) => m.role === 'tool');
      if (toolMsgs.length === 0) {
        return mkRes(null, [
          { id: 'g1', name: 'add_to_cart', argumentsRaw: JSON.stringify({ dish_id: 'D0114', quantity: 1 }) },
          { id: 'g2', name: 'add_to_cart', argumentsRaw: JSON.stringify({ dish_id: 'D0001', quantity: 3 }) },
        ]);
      }
      return mkRes('Both items were blocked by your allergen and budget restrictions.');
    };
    const res = await sendChat(user.token, { message: 'Order D0114 and 3 of D0001.' });
    expect(res.events.some((e) => e.event === 'tool_call_result' && e.data.errorCode === 'ALLERGEN_VIOLATION')).toBe(true);
    expect(res.events.some((e) => e.event === 'tool_call_result' && e.data.errorCode === 'BUDGET_EXCEEDED')).toBe(true);
  });
});
