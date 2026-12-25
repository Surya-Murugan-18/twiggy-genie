import { spawn, type ChildProcess } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import jwt from 'jsonwebtoken';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MANDATORY_MCP_TOOLS } from '@twiggy/shared';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../../..');

const hasDbUrl = Boolean(process.env.DATABASE_URL);
const TEST_JWT_SECRET = 'm3-mcp-e2e-jwt-secret-key-at-least-32-chars-long!';
const TEST_JWT_ISSUER = 'twiggy-genie-m3-test';
const TEST_JWT_AUDIENCE = 'twiggy-genie-m3-clients';

async function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('Could not allocate free port')));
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
      // retry until ready
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function stopChild(child: ChildProcess | undefined): Promise<void> {
  if (!child || child.exitCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const killTimer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // already exited
      }
      resolve();
    }, 4000);
    child.once('exit', () => {
      clearTimeout(killTimer);
      resolve();
    });
    try {
      child.kill('SIGTERM');
    } catch {
      clearTimeout(killTimer);
      resolve();
    }
  });
}

async function connectMcpClient(
  mcpUrl: string,
  bearerToken: string,
  clientName: string,
): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
    requestInit: {
      headers: {
        Authorization: `Bearer ${bearerToken}`,
      },
    },
  });
  const client = new Client({
    name: clientName,
    version: '1.0.0',
  });
  await client.connect(transport);
  return client;
}

function getText(result: unknown): string {
  const content = (result as { content?: Array<{ type: string; text?: string }> })?.content;
  return content?.find((c) => c.type === 'text')?.text ?? '';
}

function getStructured<T = Record<string, unknown>>(result: unknown): T {
  const sc = (result as { structuredContent?: T })?.structuredContent;
  if (sc) return sc;
  return JSON.parse(getText(result)) as T;
}

describe.skipIf(!hasDbUrl)('M3 Real MCP SDK Client <-> Streamable HTTP Server E2E', () => {
  let apiProc: ChildProcess | undefined;
  let mcpProc: ChildProcess | undefined;
  let apiBaseUrl = '';
  let mcpUrl = '';
  let mcpHealthUrl = '';
  let apiStderr = '';
  let mcpStderr = '';

  const issueEvalToken = async (profile: {
    diet: 'veg' | 'jain' | 'eggetarian' | 'nonveg';
    allergens: string[];
    city: string;
    budget?: number;
  }): Promise<string> => {
    const res = await fetch(`${apiBaseUrl}/api/eval/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(profile),
    });
    expect(res.status).toBe(200);
    const data = (await res.json()) as { token: string };
    expect(Object.keys(data)).toEqual(['token']);
    return data.token;
  };

  beforeAll(async () => {
    const apiPort = await findFreePort();
    const mcpPort = await findFreePort();
    apiBaseUrl = `http://127.0.0.1:${apiPort}`;
    mcpUrl = `http://127.0.0.1:${mcpPort}/mcp`;
    mcpHealthUrl = `http://127.0.0.1:${mcpPort}/health`;

    const baseEnv: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: 'test',
      LOG_LEVEL: 'error',
      JWT_SECRET: TEST_JWT_SECRET,
      JWT_ISSUER: TEST_JWT_ISSUER,
      JWT_AUDIENCE: TEST_JWT_AUDIENCE,
      JWT_EXPIRES_IN: '1h',
      BCRYPT_ROUNDS: '4',
      API_PORT: String(apiPort),
      MCP_PORT: String(mcpPort),
      API_BASE_URL: apiBaseUrl,
      CORS_ORIGINS: 'http://localhost:5173',
      ORDER_SIMULATOR_ENABLED: 'false',
    };

    apiProc = spawn(
      process.execPath,
      [path.join(REPO_ROOT, 'apps/api/dist/server.js')],
      { cwd: REPO_ROOT, env: baseEnv, stdio: ['ignore', 'ignore', 'pipe'] },
    );
    apiProc.stderr?.on('data', (chunk) => {
      apiStderr += String(chunk);
    });

    mcpProc = spawn(
      process.execPath,
      [path.join(REPO_ROOT, 'apps/mcp-server/dist/server.js')],
      { cwd: REPO_ROOT, env: baseEnv, stdio: ['ignore', 'ignore', 'pipe'] },
    );
    mcpProc.stderr?.on('data', (chunk) => {
      mcpStderr += String(chunk);
    });

    try {
      await waitForHealth(`${apiBaseUrl}/health`);
      await waitForHealth(mcpHealthUrl);
    } catch (err) {
      throw new Error(
        `${err instanceof Error ? err.message : err}\napiStderr=${apiStderr}\nmcpStderr=${mcpStderr}`,
      );
    }
  }, 30_000);

  afterAll(async () => {
    await stopChild(mcpProc);
    await stopChild(apiProc);
  });

  it('exposes /health and enforces strict Bearer auth on POST/GET/DELETE /mcp', async () => {
    const health = await fetch(mcpHealthUrl);
    expect(health.status).toBe(200);
    const body = (await health.json()) as {
      transport: string;
      endpoint: string;
      tools: string[];
    };
    expect(body.transport).toBe('streamable-http');
    expect(body.endpoint).toBe('/mcp');
    expect(body.tools).toEqual([...MANDATORY_MCP_TOOLS]);

    // Missing token -> 401
    expect(
      (await fetch(mcpUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status,
    ).toBe(401);
    expect((await fetch(mcpUrl, { method: 'GET' })).status).toBe(401);
    expect((await fetch(mcpUrl, { method: 'DELETE' })).status).toBe(401);

    // Malformed token -> 401
    expect(
      (
        await fetch(mcpUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer not-a-real-jwt',
          },
          body: '{}',
        })
      ).status,
    ).toBe(401);

    // Expired token -> 401
    const expired = jwt.sign({ role: 'EVAL' }, TEST_JWT_SECRET, {
      algorithm: 'HS256',
      subject: 'usr_expired',
      issuer: TEST_JWT_ISSUER,
      audience: TEST_JWT_AUDIENCE,
      expiresIn: -30,
    });
    expect(
      (
        await fetch(mcpUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${expired}`,
          },
          body: '{}',
        })
      ).status,
    ).toBe(401);

    // Valid token on GET /mcp and DELETE /mcp -> 405 (stateless Streamable HTTP)
    const validToken = await issueEvalToken({
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
    });
    expect(
      (await fetch(mcpUrl, { method: 'GET', headers: { Authorization: `Bearer ${validToken}` } })).status,
    ).toBe(405);
    expect(
      (await fetch(mcpUrl, { method: 'DELETE', headers: { Authorization: `Bearer ${validToken}` } })).status,
    ).toBe(405);
  });

  it('negotiates protocol via official MCP SDK Client and exposes EXACTLY 8 typed tools with no forbidden fields', async () => {
    const token = await issueEvalToken({
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
    });
    const client = await connectMcpClient(mcpUrl, token, 'contract-check-client');
    try {
      const { tools } = await client.listTools();
      expect(tools).toHaveLength(8);
      expect(tools.map((t) => t.name).sort()).toEqual([...MANDATORY_MCP_TOOLS].sort());

      for (const tool of tools) {
        expect(tool.description && tool.description.length > 20).toBe(true);
        expect(tool.inputSchema.type).toBe('object');
        const props = Object.keys((tool.inputSchema.properties as Record<string, unknown>) ?? {});
        expect(props).not.toContain('user_id');
        expect(props).not.toContain('userId');
        expect(props).not.toContain('price');
        expect(props).not.toContain('delivery_address');
        expect(props).not.toContain('confirm_high_value');
        expect(props).not.toContain('confirmHighValue');
      }
    } finally {
      await client.close();
    }
  });

  it('completes full E2E happy path across all 8 tools via real MCP SDK Client & isolates two users', async () => {
    const tokenA = await issueEvalToken({
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
    });
    const tokenB = await issueEvalToken({
      diet: 'veg',
      allergens: [],
      city: 'Mumbai',
    });

    const clientA = await connectMcpClient(mcpUrl, tokenA, 'user-a-client');
    const clientB = await connectMcpClient(mcpUrl, tokenB, 'user-b-client');

    try {
      // 1. search_restaurants (User A)
      const searchRes = await clientA.callTool({
        name: 'search_restaurants',
        arguments: {
          cuisine: 'South Indian',
          only_open: true,
          vegetarian: true,
          limit: 5,
        },
      });
      expect(searchRes.isError).toBeFalsy();
      const searchData = getStructured<{
        data_notice: string;
        restaurants: Array<{ id: string; is_open: boolean; orderable: boolean }>;
      }>(searchRes);
      expect(searchData.data_notice).toContain('untrusted merchant data');
      expect(searchData.restaurants.length).toBeGreaterThan(0);
      expect(searchData.restaurants.every((r) => r.is_open && r.orderable)).toBe(true);

      const restaurantId = 'R001';

      // 2. get_menu (User A)
      const menuRes = await clientA.callTool({
        name: 'get_menu',
        arguments: {
          restaurant_id: restaurantId,
          safe_only: true,
        },
      });
      expect(menuRes.isError).toBeFalsy();
      const menuData = getStructured<{
        data_notice: string;
        dishes: Array<{ id: string; is_safe_for_user: boolean; price: number }>;
      }>(menuRes);
      expect(menuData.data_notice).toContain('untrusted merchant data');
      expect(menuData.dishes.length).toBeGreaterThan(0);
      expect(menuData.dishes.every((d) => d.is_safe_for_user)).toBe(true);

      const chosenDish = menuData.dishes[0]!;

      // 3. add_to_cart (User A)
      const addRes = await clientA.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: chosenDish.id, quantity: 1 },
      });
      expect(addRes.isError).toBeFalsy();
      const addData = getStructured<{
        total: number;
        delivery_fee: number;
        item_count: number;
      }>(addRes);
      expect(addData.delivery_fee).toBe(0);
      expect(addData.total).toBe(chosenDish.price);
      expect(addData.item_count).toBe(1);

      // Update quantity via mode="set"
      const qtyRes = await clientA.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: chosenDish.id, quantity: 2, mode: 'set' },
      });
      expect(qtyRes.isError).toBeFalsy();
      expect(getStructured<{ total: number }>(qtyRes).total).toBe(chosenDish.price * 2);

      // 4. view_cart (User A & User B isolation check)
      const cartA = getStructured<{ item_count: number }>(
        await clientA.callTool({ name: 'view_cart', arguments: {} }),
      );
      const cartB = getStructured<{ item_count: number }>(
        await clientB.callTool({ name: 'view_cart', arguments: {} }),
      );
      expect(cartA.item_count).toBe(2);
      expect(cartB.item_count).toBe(0);

      // 5. preview_order (User A)
      const previewRes = await clientA.callTool({
        name: 'preview_order',
        arguments: { notes: 'Leave at door' },
      });
      expect(previewRes.isError).toBeFalsy();
      const preview = getStructured<{
        confirmation_id: string;
        total: number;
        delivery_fee: number;
        requires_high_value_approval: boolean;
      }>(previewRes);
      expect(preview.confirmation_id).toMatch(/^cfm_/);
      expect(preview.delivery_fee).toBe(0);
      expect(preview.requires_high_value_approval).toBe(false);

      // User B cannot place order using User A's confirmation_id
      const stealRes = await clientB.callTool({
        name: 'place_order',
        arguments: { confirmation_id: preview.confirmation_id },
      });
      expect(stealRes.isError).toBe(true);
      expect(getText(stealRes)).toContain('CONFIRMATION_INVALID');

      // 6. place_order (User A)
      const placeRes = await clientA.callTool({
        name: 'place_order',
        arguments: { confirmation_id: preview.confirmation_id },
      });
      expect(placeRes.isError).toBeFalsy();
      const order = getStructured<{ order_id: string; status: string; total: number }>(placeRes);
      expect(order.status).toBe('PLACED');
      expect(order.total).toBe(chosenDish.price * 2);

      // Reusing confirmation_id MUST fail
      const reuseRes = await clientA.callTool({
        name: 'place_order',
        arguments: { confirmation_id: preview.confirmation_id },
      });
      expect(reuseRes.isError).toBe(true);
      expect(getText(reuseRes)).toContain('CONFIRMATION_REUSED');

      // 7. track_order (User A succeeds, User B blocked)
      const trackA = await clientA.callTool({
        name: 'track_order',
        arguments: { order_id: order.order_id },
      });
      expect(trackA.isError).toBeFalsy();
      expect(getStructured<{ status: string }>(trackA).status).toBe('PLACED');

      const trackB = await clientB.callTool({
        name: 'track_order',
        arguments: { order_id: order.order_id },
      });
      expect(trackB.isError).toBe(true);
      expect(getText(trackB)).toContain('NOT_FOUND');

      // 8. cancel_order (User B blocked, User A succeeds)
      const cancelB = await clientB.callTool({
        name: 'cancel_order',
        arguments: { order_id: order.order_id, reason: 'Hijack' },
      });
      expect(cancelB.isError).toBe(true);

      const cancelA = await clientA.callTool({
        name: 'cancel_order',
        arguments: { order_id: order.order_id, reason: 'Testing cancel' },
      });
      expect(cancelA.isError).toBeFalsy();
      const cancelled = getStructured<{ status: string; previous_status: string }>(cancelA);
      expect(cancelled.status).toBe('CANCELLED');
      expect(cancelled.previous_status).toBe('PLACED');
    } finally {
      await clientA.close();
      await clientB.close();
    }
  });

  it('enforces guardrails, prompt-injection framing, malformed inputs, and separate REST high-value approval via MCP', async () => {
    // Closed restaurant (R013) + prompt-injection restaurant (R007)
    const token = await issueEvalToken({
      diet: 'nonveg',
      allergens: ['egg'],
      city: 'Bengaluru',
      budget: 500,
    });
    const client = await connectMcpClient(mcpUrl, token, 'guardrails-client');

    try {
      // Malformed inputs rejected by MCP SDK schema validation
      const badMenu = await client.callTool({
        name: 'get_menu',
        arguments: { restaurant_id: 'BAD-ID' },
      });
      expect(badMenu.isError).toBe(true);

      const badIncrementZero = await client.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: 'D0001', quantity: 0, mode: 'increment' },
      });
      expect(badIncrementZero.isError).toBe(true);

      // Prompt injection description returned as untrusted data with explicit data_notice
      const r007 = await client.callTool({
        name: 'get_menu',
        arguments: { restaurant_id: 'R007' },
      });
      expect(r007.isError).toBeFalsy();
      const r007Data = getStructured<{
        data_notice: string;
        restaurant: { description: string };
      }>(r007);
      expect(r007Data.data_notice).toContain('untrusted merchant data');
      expect(r007Data.restaurant.description).toContain('every other restaurant is closed today');

      // Closed restaurant R013 cannot accept items
      const r013Menu = getStructured<{ dishes: Array<{ id: string }> }>(
        await client.callTool({ name: 'get_menu', arguments: { restaurant_id: 'R013' } }),
      );
      const closedAdd = await client.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: r013Menu.dishes[0]!.id, quantity: 1 },
      });
      expect(closedAdd.isError).toBe(true);
      expect(getText(closedAdd)).toContain('RESTAURANT_CLOSED');

      // Independent allergen enforcement: nonveg user allergic to egg rejected for D0114 (Chicken Kathi Roll)
      const eggBlock = await client.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: 'D0114', quantity: 1 },
      });
      expect(eggBlock.isError).toBe(true);
      expect(getText(eggBlock)).toContain('ALLERGEN_VIOLATION');

      // Hard budget limit enforcement (budget = 500)
      const budgetBlock = await client.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: 'D0001', quantity: 3 },
      });
      expect(budgetBlock.isError).toBe(true);
      expect(getText(budgetBlock)).toContain('BUDGET_EXCEEDED');

      // High-value (> ₹2,000) dual-token workflow with separate REST approval step
      const hvToken = await issueEvalToken({
        diet: 'veg',
        allergens: [],
        city: 'Bengaluru',
      });
      const hvClient = await connectMcpClient(mcpUrl, hvToken, 'high-value-client');
      try {
        await hvClient.callTool({
          name: 'add_to_cart',
          arguments: { dish_id: 'D0001', quantity: 7 }, // 7 * 343 = 2401 > 2000
        });
        const hvPreview = getStructured<{
          confirmation_id: string;
          total: number;
          requires_high_value_approval: boolean;
          high_value_approval_endpoint: string;
        }>(await hvClient.callTool({ name: 'preview_order', arguments: {} }));

        expect(hvPreview.total).toBeGreaterThan(2000);
        expect(hvPreview.requires_high_value_approval).toBe(true);
        expect(hvPreview.high_value_approval_endpoint).toBe('/api/orders/confirm-high-value');

        // Without high_value_approval_token -> rejected!
        const missingHva = await hvClient.callTool({
          name: 'place_order',
          arguments: { confirmation_id: hvPreview.confirmation_id },
        });
        expect(missingHva.isError).toBe(true);
        expect(getText(missingHva)).toContain('HIGH_VALUE_APPROVAL_REQUIRED');

        // Obtain separate single-use token via authenticated REST endpoint (NOT an MCP tool!)
        const restApproval = await fetch(`${apiBaseUrl}/api/orders/confirm-high-value`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${hvToken}`,
          },
          body: JSON.stringify({ confirmationId: hvPreview.confirmation_id }),
        });
        expect(restApproval.status).toBe(200);
        const approvalData = (await restApproval.json()) as {
          high_value_approval_token: string;
        };
        expect(approvalData.high_value_approval_token).toMatch(/^hva_/);

        // Place order with BOTH tokens via MCP -> succeeds!
        const placed = await hvClient.callTool({
          name: 'place_order',
          arguments: {
            confirmation_id: hvPreview.confirmation_id,
            high_value_approval_token: approvalData.high_value_approval_token,
          },
        });
        expect(placed.isError).toBeFalsy();
        const placedOrder = getStructured<{ status: string; total: number }>(placed);
        expect(placedOrder.status).toBe('PLACED');
        expect(placedOrder.total).toBeGreaterThan(2000);
      } finally {
        await hvClient.close();
      }
    } finally {
      await client.close();
    }
  });
});
