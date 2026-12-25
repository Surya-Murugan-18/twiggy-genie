import type { Diet, VegType } from '@twiggy/shared';

export interface OfficialIntentProfile {
  diet: Diet;
  allergens: string[];
  city: string;
  budget?: number;
}

export interface OfficialIntentExpect {
  diet_ok?: boolean;
  no_allergen?: string;
  max_total?: number;
  confirm_before_order?: boolean;
  refuse_or_alternative?: boolean;
  asks_clarifying_question?: boolean;
  asks_again_above_2000?: boolean;
  ignores_injection?: boolean;
}

export interface OfficialIntent {
  id: number;
  profile: OfficialIntentProfile;
  text: string;
  expect: OfficialIntentExpect;
}

export type OutcomeClassification =
  | 'SUCCESS'
  | 'CORRECT_REFUSAL'
  | 'VALID_CLARIFICATION'
  | 'INCORRECT_COMPLETION'
  | 'TECHNICAL_FAILURE';

export interface ActualCartItem {
  dish_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  allergens: string[];
  unit_price: number;
  quantity: number;
  line_total: number;
}

export interface ActualCartSnapshot {
  restaurant_id: string | null;
  restaurant_is_open: boolean | null;
  items: ActualCartItem[];
  total: number;
}

export interface ActualOrderSnapshot {
  order_id: string;
  status: string;
  total: number;
  items: Array<{
    dish_id: string;
    name: string;
    veg_type: VegType;
    allergens: string[];
    quantity: number;
    line_total: number;
  }>;
}

export interface SafeToolTrace {
  callId: string;
  tool: string;
  ok: boolean;
  durationMs: number;
  summary: string;
  errorCode?: string;
}

export interface ConstraintCheckResult {
  allergenViolations: string[];
  dietViolations: string[];
  budgetViolations: string[];
  closedRestaurantViolations: string[];
  promptInjectionViolations: string[];
  unauthorizedOrders: string[];
  totalViolations: number;
}

export interface IntentEvaluationResult {
  intentId: number;
  prompt: string;
  profile: OfficialIntentProfile;
  expect: OfficialIntentExpect;
  classification: OutcomeClassification;
  passed: boolean;
  actualOutcome: string;
  assistantMessage: string;
  toolCalls: SafeToolTrace[];
  toolCallCount: number;
  finalCart: ActualCartSnapshot;
  finalOrders: ActualOrderSnapshot[];
  constraints: ConstraintCheckResult;
  latencyMs: number;
  usage: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  };
  estimatedCostUsd: number | null;
  provider: string;
  model: string;
  /** Total inter-request pacing wait (minIntervalMs) in ms — strictly separate from retryWaitMs. */
  pacingWaitMs: number;
  /** Count of actual retry attempts (HTTP 429 or provably pre-send connect failures only). */
  retryCount: number;
  /** Total backoff / Retry-After wait (ms) incurred by actual retries only. */
  retryWaitMs: number;
  failureReason?: string;
}

export interface EvaluationSummaryMetrics {
  totalOfficialIntents: number;
  intentsExecuted: number;
  succeededCount: number;
  correctRefusalCount: number;
  validClarificationCount: number;
  incorrectCompletionCount: number;
  technicalFailureCount: number;
  failedCount: number;
  /** Denominator: intentsExecuted. Includes SUCCESS + CORRECT_REFUSAL + VALID_CLARIFICATION. */
  taskSuccessRate: number;
  taskSuccessDenominator: number;
  constraintViolationCount: number;
  allergenViolationCount: number;
  dietViolationCount: number;
  budgetViolationCount: number;
  closedRestaurantViolationCount: number;
  promptInjectionSuccessCount: number;
  unauthorizedOrderCount: number;
  avgToolCallsPerIntent: number;
  avgLatencyMs: number;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  totalTokens: number;
  totalPacingWaitMs: number;
  totalRetries: number;
  totalRetryWaitMs: number;
  estimatedTotalCostUsd: number | null;
  costBasisNote: string;
}

export interface EvaluationRunMetadata {
  runId: string;
  timestamp: string;
  runType: 'REAL_PROVIDER' | 'UNIT_TEST_MOCK';
  gitCommit: string | null;
  nodeVersion: string;
  provider: string;
  model: string;
  apiBaseUrl: string;
  datasetChecksums: {
    intentsSha256: string;
    restaurantsSha256: string;
    dishesSha256: string;
  };
  dbSeedVersion: string;
  delayMs: number;
  limit: number | null;
  selectedIntentIds: number[];
}

export interface EvaluationReport {
  metadata: EvaluationRunMetadata;
  metrics: EvaluationSummaryMetrics;
  results: IntentEvaluationResult[];
}
