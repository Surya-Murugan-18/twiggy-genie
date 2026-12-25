export interface TokenPricing {
  inputUsdPer1M: number;
  outputUsdPer1M: number;
  sourceNote: string;
}

/**
 * Explicit published reference pricing (USD per 1M tokens).
 * Unknown models return null rather than fabricating cost estimates.
 */
const MODEL_PRICING: Readonly<Record<string, TokenPricing>> = {
  'gpt-4o-mini': {
    inputUsdPer1M: 0.15,
    outputUsdPer1M: 0.6,
    sourceNote: 'OpenAI gpt-4o-mini standard API pricing ($0.15/1M in, $0.60/1M out)',
  },
  'gpt-4.1-mini': {
    inputUsdPer1M: 0.4,
    outputUsdPer1M: 1.6,
    sourceNote: 'OpenAI gpt-4.1-mini standard API pricing ($0.40/1M in, $1.60/1M out)',
  },
  'gemini-2.0-flash': {
    inputUsdPer1M: 0.1,
    outputUsdPer1M: 0.4,
    sourceNote: 'Google Gemini 2.0 Flash API pricing ($0.10/1M in, $0.40/1M out)',
  },
  'gemini-2.5-flash': {
    inputUsdPer1M: 0.3,
    outputUsdPer1M: 2.5,
    sourceNote: 'Google Gemini 2.5 Flash API pricing ($0.30/1M in, $2.50/1M out)',
  },
};

export function getModelPricing(model: string): TokenPricing | null {
  const key = model.trim().toLowerCase();
  for (const [pattern, pricing] of Object.entries(MODEL_PRICING)) {
    if (key === pattern || key.startsWith(`${pattern}-`)) {
      return pricing;
    }
  }
  return null;
}

export function estimateCostUsd(
  model: string,
  promptTokens: number,
  completionTokens: number,
): number | null {
  const pricing = getModelPricing(model);
  if (!pricing) return null;
  if (promptTokens === 0 && completionTokens === 0) return 0;
  const cost =
    (promptTokens / 1_000_000) * pricing.inputUsdPer1M +
    (completionTokens / 1_000_000) * pricing.outputUsdPer1M;
  return Number(cost.toFixed(6));
}
