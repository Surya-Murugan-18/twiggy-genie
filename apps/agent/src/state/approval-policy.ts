import { OFFICIAL_CITIES, type Diet } from '@twiggy/shared';
import type { ExtractedConstraints } from '../types.js';

const NON_APPROVAL_PATTERNS: readonly RegExp[] = [
  /\?/,
  /\b(looks?\s+good|sounds?\s+good|nice|okay|ok\b|cool|great|show\s+me|what\s+about|how\s+long|change|swap|edit|modify|add|remove|make\s+it|wait|hold\s+on|maybe|later|no\b|nope|don'?t|do\s+not|cancel|stop|never\s*mind)\b/i,
];

const EXPLICIT_ORDER_APPROVAL_PATTERNS: readonly RegExp[] = [
  /^(yes[,\s.!]+)?(please\s+)?(place|confirm|submit|complete)\s+(the|my|this)\s+order\b/i,
  /^yes[,\s.!]+(go\s+ahead|place\s+it|confirm(\s+it)?|order\s+(it|now))\b/i,
  /^(go\s+ahead\s+and\s+(order|place(\s+the\s+order)?)|proceed\s+(with|to\s+place)\s+(the|my)\s+order|confirm\s+order|place\s+order)\b/i,
];

const EXPLICIT_HIGH_VALUE_APPROVAL_PATTERNS: readonly RegExp[] = [
  /\b(i\s+)?(approve|confirm|authorize|accept)\b.*\b(high[- ]?value|above\s*₹?\s*2[,.]?000|over\s*₹?\s*2[,.]?000|total\s+of|entire\s+order|large\s+order)\b/i,
  /^(yes[,\s.!]+)?(i\s+)?(explicitly\s+)?(approve|confirm)\s+(the\s+)?(high[- ]?value\s+)?order\b/i,
  /^yes[,\s.!]+(please\s+)?(go\s+ahead|place\s+(the|my)\s+order|proceed)\b/i,
];

const REJECTION_OR_CANCEL_PATTERNS: readonly RegExp[] = [
  /^(no|nope|cancel|stop|abort|never\s*mind)\b/i,
  /\b(don'?t|do\s+not)\s+(place|order|confirm|proceed)\b/i,
];

export function isRejectionOrCancel(text: string): boolean {
  const clean = text.trim();
  if (!clean) return false;
  return REJECTION_OR_CANCEL_PATTERNS.some((re) => re.test(clean));
}

/**
 * Deterministic check for explicit affirmative order confirmation.
 * Rejects ambiguous remarks ("looks good", "show me the total", questions, edits).
 */
export function isExplicitOrderApproval(text: string): boolean {
  const clean = text.trim();
  if (!clean) return false;
  if (isRejectionOrCancel(clean)) return false;
  // Question marks or modification requests are NEVER approvals.
  if (NON_APPROVAL_PATTERNS.some((re) => re.test(clean))) {
    // Allow "yes, place the order" even if prefixed with "ok" only when exact explicit pattern matches
    const isStrongMatch =
      /^(yes[,\s.!]+)?(please\s+)?(place|confirm|submit)\s+(the|my|this)\s+order[.!]*$/i.test(
        clean,
      );
    if (!isStrongMatch) return false;
  }
  return EXPLICIT_ORDER_APPROVAL_PATTERNS.some((re) => re.test(clean));
}

/**
 * Deterministic check for the SECOND distinct explicit approval on orders > ₹2,000.
 */
export function isExplicitHighValueApproval(text: string): boolean {
  const clean = text.trim();
  if (!clean) return false;
  if (isRejectionOrCancel(clean)) return false;
  if (/\?/.test(clean) || /\b(change|swap|remove|add|wait|maybe|later|looks?\s+good)\b/i.test(clean)) {
    return false;
  }
  return EXPLICIT_HIGH_VALUE_APPROVAL_PATTERNS.some((re) => re.test(clean));
}

const KNOWN_CUISINES = [
  'South Indian',
  'North Indian',
  'Chinese',
  'Biryani',
  'Street Food',
  'Healthy',
  'Desserts',
  'Seafood',
] as const;

const KNOWN_ALLERGENS = [
  'peanut',
  'tree_nut',
  'dairy',
  'gluten',
  'soy',
  'egg',
  'shellfish',
] as const;

/**
 * Extracts explicit user preferences for conversation context memory.
 * Never weakens the authoritative user profile enforced by the backend!
 */
export function extractConstraintsFromText(
  text: string,
  previous: ExtractedConstraints,
): ExtractedConstraints {
  const next: ExtractedConstraints = { ...previous };
  const lower = text.toLowerCase();

  for (const city of OFFICIAL_CITIES) {
    if (lower.includes(city.toLowerCase())) {
      next.city = city;
      break;
    }
  }

  for (const cuisine of KNOWN_CUISINES) {
    if (lower.includes(cuisine.toLowerCase())) {
      next.cuisine = cuisine;
      break;
    }
  }

  let requestedDiet: Diet | undefined;
  if (/\bjain\b/.test(lower)) requestedDiet = 'jain';
  else if (/\b(vegetarian|veg\b)/.test(lower)) requestedDiet = 'veg';
  else if (/\beggetarian\b/.test(lower)) requestedDiet = 'eggetarian';
  if (requestedDiet) next.requestedDiet = requestedDiet;

  const mentionedAllergens = new Set(next.requestedAllergens ?? []);
  for (const allergen of KNOWN_ALLERGENS) {
    const word = allergen.replace('_', '[ _]');
    const re = new RegExp(`(no|without|allergic to|avoid)\\s+${word}s?\\b`, 'i');
    if (re.test(text)) {
      mentionedAllergens.add(allergen);
    }
  }
  if (mentionedAllergens.size > 0) {
    next.requestedAllergens = [...mentionedAllergens];
  }

  const budgetMatch = /\b(?:under|below|max(?:imum)?|within|budget)\s*₹?\s*(\d{2,6})\b/i.exec(text);
  if (budgetMatch?.[1]) {
    next.maxBudget = Number.parseInt(budgetMatch[1], 10);
  }

  const etaMatch = /\b(?:under|within|in)\s*(\d{1,3})\s*(?:min|mins|minutes)\b/i.exec(text);
  if (etaMatch?.[1]) {
    next.maxEtaMinutes = Number.parseInt(etaMatch[1], 10);
  }

  const partyMatch = /\bfor\s+(two|three|four|five|\d+)\s*(?:people|persons)?\b/i.exec(text);
  if (partyMatch?.[1]) {
    const wordMap: Record<string, number> = { two: 2, three: 3, four: 4, five: 5 };
    const raw = partyMatch[1].toLowerCase();
    next.partySize = wordMap[raw] ?? Number.parseInt(raw, 10);
  }

  return next;
}

export function isPreviewExpired(expiresAtIso: string, now: Date = new Date()): boolean {
  const ts = Date.parse(expiresAtIso);
  if (!Number.isFinite(ts)) return true;
  return ts <= now.getTime();
}
