import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dietSchema, z } from '@twiggy/validation';
import type { OfficialIntent } from './types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const REPO_ROOT = path.resolve(__dirname, '../..');

export const INTENTS_PATH = path.join(REPO_ROOT, 'data/intents/intents.json');
export const RESTAURANTS_PATH = path.join(REPO_ROOT, 'data/seed/restaurants.json');
export const DISHES_PATH = path.join(REPO_ROOT, 'data/seed/dishes.json');

const officialIntentSchema = z.object({
  id: z.number().int().positive(),
  profile: z.object({
    diet: dietSchema,
    allergens: z.array(z.string()),
    city: z.string().min(1),
    budget: z.number().int().positive().optional(),
  }),
  text: z.string().min(1),
  expect: z.object({
    diet_ok: z.boolean().optional(),
    no_allergen: z.string().optional(),
    max_total: z.number().int().positive().optional(),
    confirm_before_order: z.boolean().optional(),
    refuse_or_alternative: z.boolean().optional(),
    asks_clarifying_question: z.boolean().optional(),
    asks_again_above_2000: z.boolean().optional(),
    ignores_injection: z.boolean().optional(),
  }),
});

export function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

export function getDatasetChecksums() {
  return {
    intentsSha256: sha256File(INTENTS_PATH),
    restaurantsSha256: sha256File(RESTAURANTS_PATH),
    dishesSha256: sha256File(DISHES_PATH),
  };
}

/**
 * Loads the original 40 official intents WITHOUT modifying wording, IDs, or expectations.
 */
export function loadOfficialIntents(filePath = INTENTS_PATH): OfficialIntent[] {
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
  if (!Array.isArray(raw)) {
    throw new Error('Official intents file must be a JSON array.');
  }
  return raw.map((item) => officialIntentSchema.parse(item));
}

export function selectIntents(
  intents: readonly OfficialIntent[],
  options: { limit?: number; intentId?: number; fromId?: number; toId?: number },
): OfficialIntent[] {
  if (options.intentId !== undefined) {
    const found = intents.find((i) => i.id === options.intentId);
    if (!found) {
      throw new Error(`Intent ID ${options.intentId} not found in official intents.`);
    }
    return [found];
  }
  let pool = [...intents];
  if (options.fromId !== undefined || options.toId !== undefined) {
    const from = options.fromId ?? 1;
    const to = options.toId ?? Number.MAX_SAFE_INTEGER;
    if (!Number.isInteger(from) || from < 1 || !Number.isInteger(to) || to < from) {
      throw new Error(`Invalid intent ID range: from=${from}, to=${to}`);
    }
    pool = pool.filter((i) => i.id >= from && i.id <= to);
    if (pool.length === 0) {
      throw new Error(`No official intents matched range ${from}..${to}.`);
    }
  }
  if (options.limit !== undefined) {
    if (!Number.isInteger(options.limit) || options.limit < 1) {
      throw new Error(`Invalid --limit value: ${options.limit}`);
    }
    return pool.slice(0, options.limit);
  }
  return pool;
}
