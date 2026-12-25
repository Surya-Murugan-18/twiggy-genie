import type { Diet, VegType } from './enums.js';

export interface DishSafetyInput {
  vegType: VegType;
  jainFriendly: boolean;
  allergens: readonly string[];
}

export interface UserSafetyProfile {
  diet: Diet;
  allergens: readonly string[];
}

export interface SafetyEvaluation {
  safe: boolean;
  dietOk: boolean;
  conflictingAllergens: string[];
  reasons: string[];
}

/**
 * Normalizes allergen strings to trimmed lowercase deduplicated entries.
 */
export function normalizeAllergens(allergens: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of allergens) {
    const clean = raw.trim().toLowerCase();
    if (clean.length > 0 && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

/**
 * Pure dietary compatibility matrix (independent of allergens).
 * - jain: veg only AND jain_friendly === true
 * - veg: veg only
 * - eggetarian: veg or egg
 * - nonveg: any veg_type
 */
export function isDishDietCompatible(
  dish: Pick<DishSafetyInput, 'vegType' | 'jainFriendly'>,
  diet: Diet,
): boolean {
  switch (diet) {
    case 'jain':
      return dish.vegType === 'veg' && dish.jainFriendly;
    case 'veg':
      return dish.vegType === 'veg';
    case 'eggetarian':
      return dish.vegType === 'veg' || dish.vegType === 'egg';
    case 'nonveg':
      return true;
  }
}

/**
 * Pure allergen conflict check (independent of diet).
 * Important: e.g., nonveg Chicken Kathi Roll carries the 'egg' allergen in the official dataset.
 */
export function findConflictingAllergens(
  dishAllergens: readonly string[],
  userAllergens: readonly string[],
): string[] {
  const blocked = new Set(normalizeAllergens(userAllergens));
  if (blocked.size === 0) return [];
  return normalizeAllergens(dishAllergens).filter((a) => blocked.has(a));
}

/**
 * Evaluates BOTH diet compatibility AND allergen restrictions independently.
 */
export function evaluateDishSafety(
  dish: DishSafetyInput,
  user: UserSafetyProfile,
): SafetyEvaluation {
  const dietOk = isDishDietCompatible(dish, user.diet);
  const conflictingAllergens = findConflictingAllergens(dish.allergens, user.allergens);
  const reasons: string[] = [];

  if (!dietOk) {
    if (user.diet === 'jain') {
      reasons.push(
        dish.vegType !== 'veg'
          ? `DIET:${dish.vegType}_not_allowed_for_jain`
          : 'DIET:not_jain_friendly',
      );
    } else {
      reasons.push(`DIET:${dish.vegType}_not_allowed_for_${user.diet}`);
    }
  }

  for (const allergen of conflictingAllergens) {
    reasons.push(`ALLERGEN:${allergen}`);
  }

  return {
    safe: dietOk && conflictingAllergens.length === 0,
    dietOk,
    conflictingAllergens,
    reasons,
  };
}
