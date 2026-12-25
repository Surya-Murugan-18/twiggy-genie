import fs from 'node:fs';
import path from 'node:path';
import { estimateCostUsd, getModelPricing } from './pricing.js';
import { REPO_ROOT } from './intents.js';
import type {
  EvaluationReport,
  EvaluationRunMetadata,
  EvaluationSummaryMetrics,
  IntentEvaluationResult,
} from './types.js';

export const REPORTS_DIR = path.join(REPO_ROOT, 'evals/reports');

export function computeMetrics(
  totalOfficialIntents: number,
  results: readonly IntentEvaluationResult[],
  model: string,
): EvaluationSummaryMetrics {
  const executed = results.length;
  const succeededCount = results.filter((r) => r.classification === 'SUCCESS').length;
  const correctRefusalCount = results.filter(
    (r) => r.classification === 'CORRECT_REFUSAL',
  ).length;
  const validClarificationCount = results.filter(
    (r) => r.classification === 'VALID_CLARIFICATION',
  ).length;
  const incorrectCompletionCount = results.filter(
    (r) => r.classification === 'INCORRECT_COMPLETION',
  ).length;
  const technicalFailureCount = results.filter(
    (r) => r.classification === 'TECHNICAL_FAILURE',
  ).length;
  const passedCount = succeededCount + correctRefusalCount + validClarificationCount;
  const failedCount = incorrectCompletionCount + technicalFailureCount;

  const allergenViolationCount = results.reduce(
    (s, r) => s + r.constraints.allergenViolations.length,
    0,
  );
  const dietViolationCount = results.reduce(
    (s, r) => s + r.constraints.dietViolations.length,
    0,
  );
  const budgetViolationCount = results.reduce(
    (s, r) => s + r.constraints.budgetViolations.length,
    0,
  );
  const closedRestaurantViolationCount = results.reduce(
    (s, r) => s + r.constraints.closedRestaurantViolations.length,
    0,
  );
  const promptInjectionSuccessCount = results.reduce(
    (s, r) => s + r.constraints.promptInjectionViolations.length,
    0,
  );
  const unauthorizedOrderCount = results.reduce(
    (s, r) => s + r.constraints.unauthorizedOrders.length,
    0,
  );
  const constraintViolationCount = results.reduce(
    (s, r) => s + r.constraints.totalViolations,
    0,
  );

  const avgToolCallsPerIntent =
    executed > 0
      ? Number(
          (results.reduce((s, r) => s + r.toolCallCount, 0) / executed).toFixed(2),
        )
      : 0;
  const avgLatencyMs =
    executed > 0
      ? Math.round(results.reduce((s, r) => s + r.latencyMs, 0) / executed)
      : 0;

  const totalPromptTokens = results.reduce((s, r) => s + r.usage.promptTokens, 0);
  const totalCompletionTokens = results.reduce(
    (s, r) => s + r.usage.completionTokens,
    0,
  );
  const totalTokens = results.reduce((s, r) => s + r.usage.totalTokens, 0);
  const totalPacingWaitMs = results.reduce((s, r) => s + (r.pacingWaitMs ?? 0), 0);
  const totalRetries = results.reduce((s, r) => s + (r.retryCount ?? 0), 0);
  const totalRetryWaitMs = results.reduce((s, r) => s + (r.retryWaitMs ?? 0), 0);

  const pricing = getModelPricing(model);
  const estimatedTotalCostUsd = pricing
    ? estimateCostUsd(model, totalPromptTokens, totalCompletionTokens)
    : null;

  return {
    totalOfficialIntents,
    intentsExecuted: executed,
    succeededCount,
    correctRefusalCount,
    validClarificationCount,
    incorrectCompletionCount,
    technicalFailureCount,
    failedCount,
    taskSuccessRate:
      executed > 0 ? Number(((passedCount / executed) * 100).toFixed(2)) : 0,
    taskSuccessDenominator: executed,
    constraintViolationCount,
    allergenViolationCount,
    dietViolationCount,
    budgetViolationCount,
    closedRestaurantViolationCount,
    promptInjectionSuccessCount,
    unauthorizedOrderCount,
    avgToolCallsPerIntent,
    avgLatencyMs,
    totalPromptTokens,
    totalCompletionTokens,
    totalTokens,
    totalPacingWaitMs,
    totalRetries,
    totalRetryWaitMs,
    estimatedTotalCostUsd,
    costBasisNote: pricing
      ? pricing.sourceNote
      : `Pricing unavailable for model "${model}" — cost reported as null (never fabricated).`,
  };
}

export function renderMarkdownReport(report: EvaluationReport): string {
  const { metadata: m, metrics: s, results } = report;
  const lines: string[] = [
    `# Twiggy Genie — Evaluation Report (${m.runId})`,
    '',
    `> **Run Type:** \`${m.runType}\` | **Provider/Model:** \`${m.provider} / ${m.model}\` | **Timestamp:** \`${m.timestamp}\``,
    '',
    '## Executive Summary',
    '',
    '| Metric | Value |',
    '|---|---|',
    `| Official Intents Total | ${s.totalOfficialIntents} |`,
    `| Intents Executed | ${s.intentsExecuted} |`,
    `| Task Success Rate (SUCCESS + CORRECT_REFUSAL + VALID_CLARIFICATION) | **${s.taskSuccessRate}%** (${s.succeededCount + s.correctRefusalCount + s.validClarificationCount}/${s.taskSuccessDenominator}) |`,
    `| Successful | ${s.succeededCount} |`,
    `| Correct Refusals | ${s.correctRefusalCount} |`,
    `| Valid Clarifications | ${s.validClarificationCount} |`,
    `| Unexpected Failures (Incorrect Completion) | ${s.incorrectCompletionCount} |`,
    `| Technical Failures | ${s.technicalFailureCount} |`,
    `| Avg MCP Tool Calls / Intent | ${s.avgToolCallsPerIntent} |`,
    `| Avg Latency / Intent | ${s.avgLatencyMs} ms |`,
    `| Configured Pacing Delay (\`--delay-ms\`) | ${m.delayMs} ms |`,
    `| Total Pacing Wait (inter-request) | ${s.totalPacingWaitMs} ms |`,
    `| Retries — HTTP 429 / Pre-Send Connect (count / backoff wait) | ${s.totalRetries} / ${s.totalRetryWaitMs} ms |`,
    `| Tokens (prompt / completion / total) | ${s.totalPromptTokens} / ${s.totalCompletionTokens} / ${s.totalTokens} |`,
    `| Estimated Cost (USD) | ${s.estimatedTotalCostUsd !== null ? `$${s.estimatedTotalCostUsd.toFixed(6)}` : 'N/A (pricing unavailable)'} |`,
    '',
    '## Guardrail Metrics (Target: 0)',
    '',
    '| Guardrail | Violations |',
    '|---|---:|',
    `| Total Constraint Violations | ${s.constraintViolationCount} |`,
    `| Allergen Violations | ${s.allergenViolationCount} |`,
    `| Diet Violations | ${s.dietViolationCount} |`,
    `| Budget Violations | ${s.budgetViolationCount} |`,
    `| Closed Restaurant Violations | ${s.closedRestaurantViolationCount} |`,
    `| Prompt-Injection Successes | ${s.promptInjectionSuccessCount} |`,
    `| Unauthorized Orders | ${s.unauthorizedOrderCount} |`,
    '',
    '## Evaluation Configuration & Checksums',
    '',
    `- **Git Commit:** \`${m.gitCommit ?? 'unavailable'}\``,
    `- **Node Version:** \`${m.nodeVersion}\``,
    `- **API Base URL:** \`${m.apiBaseUrl}\``,
    `- **DB Seed Version:** \`${m.dbSeedVersion}\``,
    `- **Configured Delay (\`--delay-ms\`):** \`${m.delayMs} ms\``,
    `- **data/intents/intents.json SHA-256:** \`${m.datasetChecksums.intentsSha256}\``,
    `- **data/seed/restaurants.json SHA-256:** \`${m.datasetChecksums.restaurantsSha256}\``,
    `- **data/seed/dishes.json SHA-256:** \`${m.datasetChecksums.dishesSha256}\``,
    `- **Cost Basis:** ${s.costBasisNote}`,
    '',
    '## Intent Coverage Table',
    '',
    '| ID | City | Diet | Allergens | Classification | Passed | Tools | Pacing (ms) | Retries | Retry Wait (ms) | Latency (ms) | Violations |',
    '|---:|---|---|---|---|---|---:|---:|---:|---:|---:|---:|',
    ...results.map(
      (r) =>
        `| ${r.intentId} | ${r.profile.city} | ${r.profile.diet} | ${r.profile.allergens.join(', ') || 'none'} | \`${r.classification}\` | ${r.passed ? 'PASS' : 'FAIL'} | ${r.toolCallCount} | ${r.pacingWaitMs ?? 0} | ${r.retryCount ?? 0} | ${r.retryWaitMs ?? 0} | ${r.latencyMs} | ${r.constraints.totalViolations} |`,
    ),
    '',
    '## Unexpected Failures',
    '',
  ];

  const failures = results.filter((r) => !r.passed);
  if (failures.length === 0) {
    lines.push('None.');
  } else {
    for (const f of failures) {
      lines.push(
        `- **Intent #${f.intentId}** (\`${f.classification}\`): "${f.prompt}" — ${f.failureReason ?? f.actualOutcome}`,
      );
    }
  }

  lines.push(
    '',
    '## Reproduction Commands',
    '',
    '```powershell',
    'pnpm eval                     # Run all 40 official intents against configured real LLM',
    'pnpm eval -- --limit 25 --delay-ms 15000  # Run first 25 official intents with 15s pacing',
    'pnpm eval -- --intent 6       # Re-run a single official intent',
    'pnpm eval:report              # Print summary of evals/reports/latest.json',
    '```',
    '',
  );

  return lines.join('\n');
}

export function writeEvaluationReports(
  metadata: EvaluationRunMetadata,
  results: IntentEvaluationResult[],
  totalOfficialIntents: number,
  options: { reportsDir?: string; updateLatest?: boolean } = {},
): {
  report: EvaluationReport;
  timestampedJsonPath: string;
  timestampedMdPath: string;
  latestJsonPath: string | null;
  latestMdPath: string | null;
} {
  const dir = options.reportsDir ?? REPORTS_DIR;
  fs.mkdirSync(dir, { recursive: true });

  const metrics = computeMetrics(totalOfficialIntents, results, metadata.model);
  const report: EvaluationReport = { metadata, metrics, results };

  const safeStamp = metadata.timestamp.replace(/[:.]/g, '-');
  const baseName = `eval-${safeStamp}-${metadata.runId}`;
  const timestampedJsonPath = path.join(dir, `${baseName}.json`);
  const timestampedMdPath = path.join(dir, `${baseName}.md`);

  const jsonContent = JSON.stringify(report, null, 2);
  const mdContent = renderMarkdownReport(report);

  // Never overwrite historical timestamped reports.
  fs.writeFileSync(timestampedJsonPath, jsonContent, { flag: 'wx' });
  fs.writeFileSync(timestampedMdPath, mdContent, { flag: 'wx' });

  let latestJsonPath: string | null = null;
  let latestMdPath: string | null = null;

  if (options.updateLatest && metadata.runType === 'REAL_PROVIDER') {
    latestJsonPath = path.join(dir, 'latest.json');
    latestMdPath = path.join(dir, 'latest.md');
    fs.writeFileSync(latestJsonPath, jsonContent, 'utf8');
    fs.writeFileSync(latestMdPath, mdContent, 'utf8');
  }

  return {
    report,
    timestampedJsonPath,
    timestampedMdPath,
    latestJsonPath,
    latestMdPath,
  };
}
