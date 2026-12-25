/**
 * Competition-wide constants verified against design approval decisions.
 */
export const DELIVERY_FEE_INR = 0;

/** Orders strictly above this threshold (in INR) require a separate HighValueApproval token. */
export const HIGH_VALUE_THRESHOLD_INR = 2000;

/** TTL for both OrderConfirmation and HighValueApproval tokens (5 minutes). */
export const CONFIRMATION_TTL_MS = 5 * 60 * 1000;

/** ETA calculation parameters (urban two-wheeler delivery approximation). */
export const ETA_ROAD_FACTOR = 1.3;
export const ETA_AVG_SPEED_KMH = 20;
export const ETA_MIN_TRAVEL_MINUTES = 5;

/** Verified official dataset bounds (data/seed/README.md + actual JSON inspection). */
export const MIN_SPICE_LEVEL = 0;
export const MAX_SPICE_LEVEL = 5;
export const MIN_PRICE_BAND = 1;
export const MAX_PRICE_BAND = 4;

/** Exact mandatory MCP tool names — do not rename or add extra tools. */
export const MANDATORY_MCP_TOOLS = [
  'search_restaurants',
  'get_menu',
  'add_to_cart',
  'view_cart',
  'preview_order',
  'place_order',
  'track_order',
  'cancel_order',
] as const;

export type MandatoryMcpToolName = (typeof MANDATORY_MCP_TOOLS)[number];
