import fs from 'node:fs';
import path from 'node:path';
import { REPORTS_DIR } from './reporter.js';
import type { EvaluationReport } from './types.js';

const latestPath = path.join(REPORTS_DIR, 'latest.json');

if (!fs.existsSync(latestPath)) {
  console.log(
    'No completed REAL_PROVIDER evaluation report found at evals/reports/latest.json.\nConfigure LLM_PROVIDER, LLM_MODEL, and LLM_API_KEY in .env, then run: pnpm eval -- --limit 25',
  );
  process.exit(0);
}

const report = JSON.parse(fs.readFileSync(latestPath, 'utf8')) as EvaluationReport;
console.log(`Run: ${report.metadata.runId} (${report.metadata.runType})`);
console.log(`Provider/Model: ${report.metadata.provider} / ${report.metadata.model}`);
console.log(`Executed: ${report.metrics.intentsExecuted}/${report.metrics.totalOfficialIntents}`);
console.log(`Task Success Rate: ${report.metrics.taskSuccessRate}%`);
console.log(`Constraint Violations: ${report.metrics.constraintViolationCount}`);
console.log(`Avg Tool Calls: ${report.metrics.avgToolCallsPerIntent}`);
console.log(`Avg Latency: ${report.metrics.avgLatencyMs} ms`);
console.log(`Configured Pacing Delay: ${report.metadata.delayMs} ms`);
if (typeof report.metrics.totalPacingWaitMs === 'number') {
  console.log(`Total Pacing Wait: ${report.metrics.totalPacingWaitMs} ms`);
  console.log(
    `Retries (429 / pre-send connect): ${report.metrics.totalRetries} (backoffWait=${report.metrics.totalRetryWaitMs} ms)`,
  );
} else {
  console.log(
    `Retries (legacy combined format): ${report.metrics.totalRetries} (legacyCombinedPacingAndRetryWait=${report.metrics.totalRetryWaitMs} ms)`,
  );
}
console.log(
  `Estimated Cost (USD): ${report.metrics.estimatedTotalCostUsd !== null ? `$${report.metrics.estimatedTotalCostUsd.toFixed(6)}` : 'N/A'}`,
);
