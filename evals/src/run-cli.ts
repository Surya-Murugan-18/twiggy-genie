import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, loadOfficialIntents, selectIntents } from './intents.js';
import {
  assertRealLlmConfigured,
  createRunMetadata,
  executeSingleIntent,
} from './runner.js';
import { writeEvaluationReports } from './reporter.js';

function loadDotEnv(): void {
  const envPath = path.join(REPO_ROOT, '.env');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const idx = trimmed.indexOf('=');
    if (idx === -1) continue;
    const key = trimmed.slice(0, idx).trim();
    const val = trimmed.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
    if (!(key in process.env)) process.env[key] = val;
  }
}

function parseArgs(argv: string[]) {
  let limit: number | undefined;
  let intentId: number | undefined;
  let fromId: number | undefined;
  let toId: number | undefined;
  let updateLatest = true;
  let delayMs = 15_000;
  let apiBaseUrl = process.env.API_BASE_URL || 'http://127.0.0.1:4000';

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--limit' && argv[i + 1]) {
      limit = Number.parseInt(argv[++i]!, 10);
    } else if (arg === '--intent' && argv[i + 1]) {
      intentId = Number.parseInt(argv[++i]!, 10);
    } else if (arg === '--from-id' && argv[i + 1]) {
      fromId = Number.parseInt(argv[++i]!, 10);
    } else if (arg === '--to-id' && argv[i + 1]) {
      toId = Number.parseInt(argv[++i]!, 10);
    } else if (arg === '--no-update-latest') {
      updateLatest = false;
    } else if (arg === '--delay-ms' && argv[i + 1]) {
      const parsed = Number.parseInt(argv[++i]!, 10);
      if (!Number.isInteger(parsed) || parsed < 0 || parsed > 120_000) {
        throw new Error(`Invalid --delay-ms value: ${argv[i]} (expected 0..120000)`);
      }
      delayMs = parsed;
    } else if (arg === '--api-url' && argv[i + 1]) {
      apiBaseUrl = argv[++i]!;
    }
  }

  return { limit, intentId, fromId, toId, updateLatest, delayMs, apiBaseUrl };
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main(): Promise<void> {
  loadDotEnv();
  const { limit, intentId, fromId, toId, updateLatest, delayMs, apiBaseUrl } =
    parseArgs(process.argv.slice(2));

  // Hard gate: NEVER silently substitute mocked LLM for official evaluation!
  const { provider, model } = assertRealLlmConfigured(process.env);

  const allIntents = loadOfficialIntents();
  const selected = selectIntents(allIntents, { limit, intentId, fromId, toId });

  console.log(
    `Starting REAL_PROVIDER evaluation: ${selected.length}/${allIntents.length} intents [${selected.map((s) => s.id).join(',')}] | provider=${provider} model=${model} delayMs=${delayMs} updateLatest=${updateLatest} api=${apiBaseUrl}`,
  );
  console.log(
    `Tip: Start apps/api with LLM_MIN_INTERVAL_MS=${delayMs} LLM_MAX_RETRIES_429=3 LLM_MAX_RETRIES_CONNECT=2 LLM_REQUEST_TIMEOUT_MS=45000 to pace multi-step tool calls inside each intent and enable bounded HTTP 429 / pre-send connect retries.`,
  );

  const metadata = createRunMetadata(
    {
      apiBaseUrl,
      provider,
      model,
      limit: limit ?? null,
      delayMs,
      runType: 'REAL_PROVIDER',
    },
    selected,
  );

  const results = [];
  for (let i = 0; i < selected.length; i++) {
    const intent = selected[i]!;
    if (i > 0 && delayMs > 0) {
      await sleep(delayMs);
    }
    const res = await executeSingleIntent(intent, {
      apiBaseUrl,
      provider,
      model,
      limit: limit ?? null,
      delayMs,
      runType: 'REAL_PROVIDER',
    });
    results.push(res);
    console.log(
      `  [#${intent.id}] ${res.passed ? 'PASS' : 'FAIL'} (${res.classification}) tools=${res.toolCallCount} pacing=${res.pacingWaitMs}ms retries=${res.retryCount} retryWait=${res.retryWaitMs}ms latency=${res.latencyMs}ms violations=${res.constraints.totalViolations}`,
    );
  }

  const written = writeEvaluationReports(metadata, results, allIntents.length, {
    updateLatest,
  });

  console.log('\nEvaluation complete!');
  console.log(`  Task success rate: ${written.report.metrics.taskSuccessRate}%`);
  console.log(`  Constraint violations: ${written.report.metrics.constraintViolationCount}`);
  console.log(`  JSON report: ${written.timestampedJsonPath}`);
  console.log(`  MD report:   ${written.timestampedMdPath}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
