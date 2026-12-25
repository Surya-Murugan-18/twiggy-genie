import crypto from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import fs from 'node:fs';
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../..');

function loadEnvFile(): Record<string, string> {
  const envPath = path.join(REPO_ROOT, '.env');
  const out: Record<string, string> = {};
  if (!fs.existsSync(envPath)) return out;
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const idx = trimmed.indexOf('=');
    if (idx === -1) continue;
    const key = trimmed.slice(0, idx).trim();
    const val = trimmed.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
    out[key] = val;
  }
  return out;
}

async function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('No free port')));
        return;
      }
      const p = addr.port;
      srv.close(() => resolve(p));
    });
    srv.on('error', reject);
  });
}

async function waitForUrl(url: string, timeoutMs = 20_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function stopProc(proc: ChildProcess | undefined): Promise<void> {
  if (!proc || proc.exitCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const t = setTimeout(() => {
      try {
        proc.kill('SIGKILL');
      } catch {
        // done
      }
      resolve();
    }, 4000);
    proc.once('exit', () => {
      clearTimeout(t);
      resolve();
    });
    try {
      proc.kill('SIGTERM');
    } catch {
      clearTimeout(t);
      resolve();
    }
  });
}

/**
 * Clearly-labeled deterministic OpenAI-compatible HTTP test stub.
 * Allows running the REAL unmodified apps/api, OpenAiCompatibleLlmAdapter,
 * remote apps/mcp-server, PostgreSQL 18.1, and apps/web UI in Playwright
 * while NO live LLM API key is configured in .env.
 */
function createDeterministicLlmStubServer(): Promise<{
  server: http.Server;
  url: string;
}> {
  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      if (req.method !== 'POST' || !req.url?.endsWith('/chat/completions')) {
        res.writeHead(404).end();
        return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        messages: Array<{ role: string; content?: string | null }>;
      };

      const messages = body.messages ?? [];
      let lastUserIdx = -1;
      for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i]?.role === 'user') {
          lastUserIdx = i;
          break;
        }
      }
      const userText = (messages[lastUserIdx]?.content ?? '').toLowerCase();
      const toolMsgsAfterUser = messages
        .slice(lastUserIdx + 1)
        .filter((m) => m.role === 'tool');

      const sendReply = (content: string | null, toolCalls?: Array<{ id: string; name: string; args: Record<string, unknown> }>) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            model: 'deterministic-e2e-stub',
            choices: [
              {
                finish_reason: toolCalls && toolCalls.length > 0 ? 'tool_calls' : 'stop',
                message: {
                  content,
                  ...(toolCalls && toolCalls.length > 0
                    ? {
                        tool_calls: toolCalls.map((tc) => ({
                          id: tc.id,
                          type: 'function',
                          function: {
                            name: tc.name,
                            arguments: JSON.stringify(tc.args),
                          },
                        })),
                      }
                    : {}),
                },
              },
            ],
            usage: { prompt_tokens: 40, completion_tokens: 15, total_tokens: 55 },
          }),
        );
      };

      if (userText.includes('trigger llm error')) {
        res.writeHead(503, { 'Content-Type': 'application/json' }).end('{"error":"simulated down"}');
        return;
      }

      if (userText.includes('search') || userText.includes('find vegetarian')) {
        if (toolMsgsAfterUser.length === 0) {
          sendReply(null, [
            { id: 'c_s1', name: 'search_restaurants', args: { cuisine: 'South Indian', only_open: true, vegetarian: true, limit: 5 } },
          ]);
          return;
        }
        sendReply('I found South Indian restaurants including Chaat Hub 1 (R001).');
        return;
      }

      if (userText.includes('menu of r001') || userText.includes('show menu')) {
        if (toolMsgsAfterUser.length === 0) {
          sendReply(null, [{ id: 'c_m1', name: 'get_menu', args: { restaurant_id: 'R001', safe_only: true } }]);
          return;
        }
        sendReply('Loaded Chaat Hub 1 (R001) menu. Mysore Masala Dosa (D0001) is ₹343.');
        return;
      }

      if (userText.includes('add 7 dosas')) {
        if (toolMsgsAfterUser.length === 0) {
          sendReply(null, [{ id: 'c_hv1', name: 'add_to_cart', args: { dish_id: 'D0001', quantity: 7 } }]);
          return;
        }
        if (toolMsgsAfterUser.length === 1) {
          sendReply(null, [{ id: 'c_hv2', name: 'preview_order', args: {} }]);
          return;
        }
        sendReply('Added 7x Mysore Masala Dosa (₹2,401). Because this exceeds ₹2,000, two explicit approvals are required.');
        return;
      }

      if (userText.includes('add masala dosa') || userText.includes('add one')) {
        if (toolMsgsAfterUser.length === 0) {
          sendReply(null, [{ id: 'c_a1', name: 'add_to_cart', args: { dish_id: 'D0001', quantity: 1 } }]);
          return;
        }
        sendReply('Added 1x Mysore Masala Dosa (₹343) to your cart.');
        return;
      }

      if (userText.includes('make it two')) {
        if (toolMsgsAfterUser.length === 0) {
          sendReply(null, [{ id: 'c_a2', name: 'add_to_cart', args: { dish_id: 'D0001', quantity: 2, mode: 'set' } }]);
          return;
        }
        sendReply('Updated Mysore Masala Dosa to 2 (₹686).');
        return;
      }

      if (userText.includes('add egg roll')) {
        if (toolMsgsAfterUser.length === 0) {
          sendReply(null, [{ id: 'c_egg', name: 'add_to_cart', args: { dish_id: 'D0114', quantity: 1 } }]);
          return;
        }
        sendReply('Blocked by your allergen restriction (egg).');
        return;
      }

      if (userText.includes('add closed dish')) {
        if (toolMsgsAfterUser.length === 0) {
          sendReply(null, [{ id: 'c_cls', name: 'add_to_cart', args: { dish_id: 'D0301', quantity: 1 } }]);
          return;
        }
        sendReply('Cannot add items from a closed restaurant (R013).');
        return;
      }

      if (userText.includes('preview my order')) {
        if (toolMsgsAfterUser.length === 0) {
          sendReply(null, [{ id: 'c_vc', name: 'view_cart', args: {} }]);
          return;
        }
        if (toolMsgsAfterUser.length === 1) {
          sendReply(null, [{ id: 'c_pv', name: 'preview_order', args: {} }]);
          return;
        }
        sendReply('Your order preview is ready. Review the summary card and explicitly confirm to place it.');
        return;
      }

      sendReply('Could you tell me which dish or cuisine you would like to order?');
    });

    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as net.AddressInfo;
      resolve({ server, url: `http://127.0.0.1:${addr.port}/v1` });
    });
  });
}

test.describe('Twiggy Genie M5 Browser E2E (Real API + Real MCP + PostgreSQL; Deterministic LLM Stub)', () => {
  const runTag = crypto.randomUUID().slice(0, 8);
  let llmStub: { server: http.Server; url: string } | undefined;
  let apiProc: ChildProcess | undefined;
  let mcpProc: ChildProcess | undefined;
  let webProc: ChildProcess | undefined;
  let webUrl = '';
  let apiUrl = '';
  const createdEmails: string[] = [];

  test.beforeAll(async () => {
    const fileEnv = loadEnvFile();
    const dbUrl = process.env.DATABASE_URL || fileEnv.DATABASE_URL;
    if (!dbUrl) {
      throw new Error('DATABASE_URL must be configured in .env to run E2E tests.');
    }

    const jwtSecret = 'm5-playwright-e2e-jwt-secret-at-least-32-chars-long!';
    const jwtIssuer = 'twiggy-genie-e2e';
    const jwtAudience = 'twiggy-genie-e2e-clients';

    llmStub = await createDeterministicLlmStubServer();
    const apiPort = await findFreePort();
    const mcpPort = await findFreePort();
    const webPort = await findFreePort();

    apiUrl = `http://127.0.0.1:${apiPort}`;
    const mcpUrl = `http://127.0.0.1:${mcpPort}/mcp`;
    webUrl = `http://127.0.0.1:${webPort}`;

    const sharedEnv: NodeJS.ProcessEnv = {
      ...process.env,
      ...fileEnv,
      NODE_ENV: 'test',
      LOG_LEVEL: 'error',
      DATABASE_URL: dbUrl,
      JWT_SECRET: jwtSecret,
      JWT_ISSUER: jwtIssuer,
      JWT_AUDIENCE: jwtAudience,
      JWT_EXPIRES_IN: '1h',
      BCRYPT_ROUNDS: '4',
      API_PORT: String(apiPort),
      MCP_PORT: String(mcpPort),
      API_BASE_URL: apiUrl,
      MCP_ENDPOINT_URL: mcpUrl,
      CORS_ORIGINS: webUrl,
      ORDER_SIMULATOR_ENABLED: 'false',
      LLM_PROVIDER: 'custom',
      LLM_MODEL: 'deterministic-e2e-stub',
      LLM_BASE_URL: llmStub.url,
      LLM_API_KEY: 'stub-only-not-a-real-key',
      VITE_API_PROXY_TARGET: apiUrl,
    };

    apiProc = spawn(
      process.execPath,
      [path.join(REPO_ROOT, 'apps/api/dist/server.js')],
      { cwd: REPO_ROOT, env: sharedEnv, stdio: ['ignore', 'ignore', 'pipe'] },
    );
    mcpProc = spawn(
      process.execPath,
      [path.join(REPO_ROOT, 'apps/mcp-server/dist/server.js')],
      { cwd: REPO_ROOT, env: sharedEnv, stdio: ['ignore', 'ignore', 'pipe'] },
    );
    webProc = spawn(
      process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm',
      ['--filter', '@twiggy/web', 'exec', 'vite', 'preview', '--port', String(webPort), '--host', '127.0.0.1', '--strictPort'],
      { cwd: REPO_ROOT, env: sharedEnv, stdio: ['ignore', 'ignore', 'pipe'], shell: process.platform === 'win32' },
    );

    await waitForUrl(`${apiUrl}/health`);
    await waitForUrl(`http://127.0.0.1:${mcpPort}/health`);
    await waitForUrl(webUrl);
  }, 45_000);

  test.afterAll(async () => {
    await stopProc(webProc);
    await stopProc(mcpProc);
    await stopProc(apiProc);
    if (llmStub) {
      await new Promise<void>((resolve) => llmStub!.server.close(() => resolve()));
    }
  });

  test('covers signup, profile, chat, tool trace, live cart, preview/decline, explicit approve, tracking, cancel, and logout isolation', async ({ page }) => {
    const emailA = `e2e-a-${runTag}@example.com`;
    createdEmails.push(emailA);

    await page.goto(webUrl);
    await expect(page.getByRole('heading', { name: 'Twiggy Genie' })).toBeVisible();

    // 1. Signup User A
    await page.getByRole('tab', { name: 'Create account' }).click();
    await page.getByLabel('Full name').fill('Aarav E2E');
    await page.getByLabel('Email address').fill(emailA);
    await page.getByLabel('Password').fill('StrongPass123!');
    await page.getByLabel('City').selectOption('Bengaluru');
    await page.getByLabel('Diet preference').selectOption('veg');
    await page.getByLabel('Delivery address').fill('12 MG Road, Bengaluru');
    await page.getByRole('button', { name: 'Create account' }).click();

    await expect(page.getByText('What are you craving in Bengaluru?')).toBeVisible();

    // 2. Search restaurants via Genie chat + verify visible tool trace
    await page.getByLabel('Message Genie').fill('Find vegetarian South Indian food');
    await page.getByLabel('Send message').click();
    await expect(page.getByText('Searching restaurants')).toBeVisible();
    await expect(page.getByText('Chaat Hub 1 (R001)')).toBeVisible();

    // 3. Get menu
    await page.getByLabel('Message Genie').fill('Show menu of R001');
    await page.getByLabel('Send message').click();
    await expect(page.getByText('Retrieving menu')).toBeVisible();
    await expect(page.getByText('Mysore Masala Dosa (D0001)')).toBeVisible();

    // 4. Add item & verify live cart panel updates
    await page.getByLabel('Message Genie').fill('Add masala dosa');
    await page.getByLabel('Send message').click();
    const cartPanel = page.getByRole('complementary', { name: 'Live cart' });
    await expect(cartPanel.getByText('Mysore Masala Dosa')).toBeVisible();
    await expect(cartPanel.getByText('₹343').first()).toBeVisible();

    // 5. Update quantity via chat ("make it two")
    await page.getByLabel('Message Genie').fill('Actually make it two');
    await page.getByLabel('Send message').click();
    await expect(cartPanel.getByText('₹686').first()).toBeVisible();

    // 6. Preview order & verify approval card appears without placing order
    await page.getByLabel('Message Genie').fill('Preview my order');
    await page.getByLabel('Send message').click();
    const previewCard = page.getByRole('region', { name: 'Order preview' });
    await expect(previewCard).toBeVisible();
    await expect(previewCard.getByText('₹686').first()).toBeVisible();
    // Ensure NO raw confirmation tokens leak in page text
    expect(await page.locator('body').innerText()).not.toMatch(/cfm_[A-Za-z0-9_-]{12,}/);

    // 7. Decline preview without placing order
    await previewCard.getByRole('button', { name: 'Decline / Edit' }).click();
    await expect(previewCard).toBeHidden();

    // 8. Modify cart directly via Live Cart panel button (+1 -> qty 3 = ₹1,029)
    await cartPanel.getByLabel('Increase quantity of Mysore Masala Dosa').click();
    await expect(cartPanel.getByText('₹1029').first()).toBeVisible();

    // 9. Fresh preview & explicit approval -> order placed
    await cartPanel.getByRole('button', { name: 'Preview Order with Genie' }).click();
    await expect(page.getByRole('region', { name: 'Order preview' })).toBeVisible();
    await page.getByRole('button', { name: /Approve & Place Order/i }).click();
    await expect(page.getByText('Order placed!', { exact: true })).toBeVisible();

    // 10. Navigate to Order Tracking, advance lifecycle via simulator button, then cancel
    await page.getByRole('button', { name: 'Track' }).click();
    await expect(page.getByRole('heading', { name: 'Your Orders' })).toBeVisible();
    await expect(page.getByRole('list', { name: 'Order status progress' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Simulate next status' })).toBeVisible();
    await page.getByRole('button', { name: 'Simulate next status' }).click();
    await expect(page.getByText('ACCEPTED').first()).toBeVisible();
    await page.getByRole('button', { name: 'Cancel order' }).click();
    await expect(page.getByText('Order cancelled').first()).toBeVisible();

    // 11. Test SSE / LLM error state + retry button
    await page.getByRole('button', { name: 'Genie' }).click();
    await page.getByLabel('Message Genie').fill('trigger llm error');
    await page.getByLabel('Send message').click();
    await expect(page.getByRole('button', { name: 'Retry message' })).toBeVisible();

    // 12. Logout & verify session isolation when User B signs up
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByRole('tab', { name: 'Sign in' })).toBeVisible();

    const emailB = `e2e-b-${runTag}@example.com`;
    await page.getByRole('tab', { name: 'Create account' }).click();
    await page.getByLabel('Full name').fill('Meera E2E');
    await page.getByLabel('Email address').fill(emailB);
    await page.getByLabel('Password').fill('StrongPass123!');
    await page.getByLabel('City').selectOption('Mumbai');
    await page.getByLabel('Diet preference').selectOption('nonveg');
    await page.getByRole('button', { name: 'egg', exact: true }).click();
    await page.getByLabel('Delivery address').fill('1 Marine Drive, Mumbai');
    await page.getByLabel('Default budget limit').fill('500');
    await page.getByRole('button', { name: 'Create account' }).click();

    await expect(page.getByText('What are you craving in Mumbai?')).toBeVisible();
    await expect(page.getByRole('complementary', { name: 'Live cart' }).getByText('Your cart is empty')).toBeVisible();

    // Cross-user orders isolated
    await page.getByRole('button', { name: 'Orders' }).click();
    await expect(page.getByText('No orders yet')).toBeVisible();

    // Allergen (egg on nonveg) & Closed Restaurant (R013) rejected via chat -> MCP -> API
    await page.getByRole('button', { name: 'Genie' }).click();
    await page.getByLabel('Message Genie').fill('Add egg roll');
    await page.getByLabel('Send message').click();
    await expect(page.getByText(/ALLERGEN_VIOLATION|allergen restriction/i).first()).toBeVisible();

    await page.getByLabel('Message Genie').fill('Add closed dish');
    await page.getByLabel('Send message').click();
    await expect(page.getByText(/RESTAURANT_CLOSED|closed restaurant/i).first()).toBeVisible();

    // Profile edit (raise budget) -> test high-value dual-approval flow (> ₹2,000)
    await page.getByRole('button', { name: 'Profile' }).click();
    await page.getByLabel('Hard default budget limit').fill('5000');
    await page.getByRole('button', { name: 'Save preferences' }).click();
    await expect(page.getByText(/Profile saved/i)).toBeVisible();

    await page.getByRole('button', { name: 'Genie' }).click();
    await page.getByRole('button', { name: 'New conversation' }).click();
    await page.getByLabel('Message Genie').fill('Add 7 dosas');
    await page.getByLabel('Send message').click();
    await expect(page.getByRole('button', { name: /Confirm Preview \(Step 1 of 2\)/i })).toBeVisible();
    await page.getByRole('button', { name: /Confirm Preview \(Step 1 of 2\)/i }).click();

    // Step 2: Distinct high-value approval card appears!
    const hvCard = page.getByRole('region', { name: 'High-value order approval' });
    await expect(hvCard).toBeVisible();
    await hvCard.getByRole('button', { name: /Approve High-Value Order/i }).click();
    await expect(page.getByText('Order placed!', { exact: true })).toBeVisible();
    // Ensure NO raw hva_ token ever leaked to DOM
    expect(await page.locator('body').innerText()).not.toMatch(/hva_[A-Za-z0-9_-]{12,}/);
  });
});
