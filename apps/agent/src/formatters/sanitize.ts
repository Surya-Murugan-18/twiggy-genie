const SENSITIVE_KEYS = new Set([
  'authorization',
  'bearertoken',
  'bearer_token',
  'token',
  'accesstoken',
  'access_token',
  'apikey',
  'api_key',
  'secret',
  'password',
  'passwordhash',
  'confirmationid',
  'confirmation_id',
  'highvalueapprovaltoken',
  'high_value_approval_token',
  'deliveryaddress',
  'delivery_address',
]);

/**
 * Strips opaque tokens (cfm_*, hva_*, JWT-shaped strings) from free text
 * before emitting SSE deltas or assistant replies.
 */
export function redactTokensInText(text: string): string {
  return text
    .replace(/\bcfm_[A-Za-z0-9_-]{12,}\b/g, '[REDACTED_CONFIRMATION]')
    .replace(/\bhva_[A-Za-z0-9_-]{12,}\b/g, '[REDACTED_APPROVAL]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[REDACTED_JWT]');
}

/**
 * Recursively redacts sensitive keys from tool args/results before emitting SSE traces.
 */
export function sanitizeForTrace(value: unknown, depth = 0): unknown {
  if (depth > 5) return '[MAX_DEPTH]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactTokensInText(value);
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeForTrace(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEYS.has(key.toLowerCase())) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = sanitizeForTrace(val, depth + 1);
      }
    }
    return out;
  }
  return value;
}

/**
 * Formats an official preview into a truthful, deterministic summary block
 * sourced directly from the MCP preview_order response (never LLM-invented prices).
 */
export function formatPreviewSummary(preview: {
  restaurantName: string;
  items: Array<{ name: string; quantity: number; unit_price: number; line_total: number }>;
  subtotal: number;
  deliveryFee: number;
  total: number;
  etaMinutes: number;
  requiresHighValueApproval: boolean;
}): string {
  const lines = [
    `Order Preview — ${preview.restaurantName}`,
    ...preview.items.map(
      (item) => `- ${item.quantity}x ${item.name} @ ₹${item.unit_price} = ₹${item.line_total}`,
    ),
    `Subtotal: ₹${preview.subtotal}`,
    `Delivery fee: ₹${preview.deliveryFee}`,
    `Total: ₹${preview.total}`,
    `Estimated delivery time: ${preview.etaMinutes} minutes`,
  ];
  if (preview.requiresHighValueApproval) {
    lines.push(
      `Note: This total exceeds ₹2,000, so it requires both order confirmation AND a separate explicit high-value approval before placing.`,
    );
  }
  return lines.join('\n');
}
