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
  let apiBaseUrl = process.env.API_BASE_URL || 'http://127.0.0.1:4000';

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--limit' && argv[i + 1]) {
      limit = Number.parseInt(argv[++i]!, 10);
    } else if (arg === '--intent' && argv[i + 1]) {
      intentId = Number.parseInt(argv[++i]!, 10);
    } else if (arg === '--api-url' && argv[i + 1]) {
      apiBaseUrl = argv[++i]!;
    }
  }

  return { limit, intentId, apiBaseUrl };
}

async function main(): Promise<void> {
  loadDotEnv();
  const { limit, intentId, apiBaseUrl } = parseArgs(process.argv.slice(2));

  // Hard gate: NEVER silently substitute mocked LLM for official evaluation!
  const { provider, model } = assertRealLlmConfigured(process.env);

  const allIntents = loadOfficialIntents();
  const selected = selectIntents(allIntents, { limit, intentId });

  console.log(
    `Starting REAL_PROVIDER evaluation: ${selected.length}/${allIntents.length} intents | provider=${provider} model=${model} api=${apiBaseUrl}`,
  );

  const metadata = createRunMetadata(
    {
      apiBaseUrl,
      provider,
      model,
      limit: limit ?? null,
      runType: 'REAL_PROVIDER',
    },
    selected,
  );

  const results = [];
  for (const intent of selected) {
    const res = await executeSingleIntent(intent, {
      apiBaseUrl,
      provider,
      model,
      limit: limit ?? null,
      runType: 'REAL_PROVIDER',
    });
    results.push(res);
    console.log(
      `  [#${intent.id}] ${res.passed ? 'PASS' : 'FAIL'} (${res.classification}) tools=${res.toolCallCount} latency=${res.latencyMs}ms violations=${res.constraints.totalViolations}`,
    );
  }

  const written = writeEvaluationReports(metadata, results, allIntents.length, {
    updateLatest: true,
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
