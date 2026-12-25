import crypto from 'node:crypto';
import type { Dish, Restaurant } from '@twiggy/database';
import {
  DELIVERY_FEE_INR,
  ERROR_CODES,
  evaluateDishSafety,
  type UserSafetyProfile,
} from '@twiggy/shared';
import { AppError } from '../../lib/errors.js';

export function assertRestaurantOpen(
  restaurant: Pick<Restaurant, 'id' | 'name' | 'isOpen'>,
): void {
  if (!restaurant.isOpen) {
    throw new AppError(
      ERROR_CODES.RESTAURANT_CLOSED,
      409,
      `${restaurant.name} (${restaurant.id}) is currently closed and cannot accept orders.`,
      { restaurant_id: restaurant.id },
    );
  }
}

/**
 * Enforces dietary compatibility AND allergen restrictions independently.
 * Always checks allergens even when diet is compatible (e.g., nonveg + egg allergen).
 */
export function assertDishSafeForUser(
  dish: Pick<Dish, 'id' | 'name' | 'vegType' | 'jainFriendly' | 'allergens'>,
  user: UserSafetyProfile,
): void {
  const result = evaluateDishSafety(
    {
      vegType: dish.vegType,
      jainFriendly: dish.jainFriendly,
      allergens: dish.allergens,
    },
    user,
  );

  if (result.conflictingAllergens.length > 0) {
    throw new AppError(
      ERROR_CODES.ALLERGEN_VIOLATION,
      422,
      `${dish.name} (${dish.id}) contains restricted allergen(s): ${result.conflictingAllergens.join(', ')}.`,
      {
        dish_id: dish.id,
        conflicting_allergens: result.conflictingAllergens,
        reasons: result.reasons,
      },
    );
  }

  if (!result.dietOk) {
    throw new AppError(
      ERROR_CODES.DIETARY_VIOLATION,
      422,
      `${dish.name} (${dish.id}) is not compatible with your "${user.diet}" diet preference.`,
      {
        dish_id: dish.id,
        veg_type: dish.vegType,
        jain_friendly: dish.jainFriendly,
        diet: user.diet,
        reasons: result.reasons,
      },
    );
  }
}

/**
 * Enforces user.defaultBudget as a hard backend spending limit (Decision #1).
 */
export function assertBudgetHardLimit(
  totalInr: number,
  defaultBudget: number | null,
): void {
  if (defaultBudget !== null && totalInr > defaultBudget) {
    throw new AppError(
      ERROR_CODES.BUDGET_EXCEEDED,
      422,
      `Order total ₹${totalInr} exceeds your default budget limit of ₹${defaultBudget}. Update your cart or raise your profile budget.`,
      {
        total: totalInr,
        default_budget: defaultBudget,
        exceeded_by: totalInr - defaultBudget,
      },
    );
  }
}

export function computeCartTotals(
  items: ReadonlyArray<{ unitPrice: number; quantity: number }>,
): { subtotal: number; deliveryFee: number; total: number } {
  const subtotal = items.reduce(
    (sum, item) => sum + item.unitPrice * item.quantity,
    0,
  );
  const deliveryFee = DELIVERY_FEE_INR;
  return {
    subtotal,
    deliveryFee,
    total: subtotal + deliveryFee,
  };
}

export interface SnapshotItem {
  dishId: string;
  quantity: number;
  unitPriceInr: number;
}

export function computeCartSnapshotHash(input: {
  restaurantId: string;
  items: readonly SnapshotItem[];
  totalInr: number;
  deliveryAddress: string;
}): string {
  const sorted = [...input.items]
    .sort((a, b) => a.dishId.localeCompare(b.dishId))
    .map((item) => `${item.dishId}:${item.quantity}:${item.unitPriceInr}`)
    .join(',');
  const canonical = `${input.restaurantId}|${sorted}|${input.totalInr}|${input.deliveryAddress}`;
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export function generateOpaqueToken(prefix: 'cfm' | 'hva'): {
  rawToken: string;
  tokenHash: string;
} {
  const rawToken = `${prefix}_${crypto.randomBytes(32).toString('base64url')}`;
  return { rawToken, tokenHash: hashToken(rawToken) };
}

export function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}
