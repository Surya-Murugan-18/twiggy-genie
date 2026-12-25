import type { Prisma, PrismaClient } from '@twiggy/database';
import {
  DELIVERY_FEE_INR,
  ERROR_CODES,
  HIGH_VALUE_THRESHOLD_INR,
  calculateDeliveryEta,
  type EtaConfig,
} from '@twiggy/shared';
import { AppError } from '../../lib/errors.js';
import {
  assertBudgetHardLimit,
  assertDishSafeForUser,
  assertRestaurantOpen,
  computeCartTotals,
} from '../guardrails/safety.service.js';

export interface AddCartItemInput {
  dishId: string;
  quantity: number;
  mode: 'increment' | 'set';
  replaceCart: boolean;
}

type TxClient = Prisma.TransactionClient;

export async function invalidateUserApprovalsTx(
  tx: TxClient,
  userId: string,
): Promise<{ confirmations: number; highValueApprovals: number }> {
  const now = new Date();
  const [cfmRes, hvaRes] = await Promise.all([
    tx.orderConfirmation.updateMany({
      where: { userId, consumedAt: null, invalidatedAt: null },
      data: { invalidatedAt: now },
    }),
    tx.highValueApproval.updateMany({
      where: { userId, consumedAt: null, invalidatedAt: null },
      data: { invalidatedAt: now },
    }),
  ]);
  return { confirmations: cfmRes.count, highValueApprovals: hvaRes.count };
}

export async function ensureAndLockCartTx(
  tx: TxClient,
  userId: string,
): Promise<{ id: string; version: number; restaurantId: string | null }> {
  await tx.cart.upsert({
    where: { userId },
    create: { userId, version: 1 },
    update: {},
  });
  const rows = await tx.$queryRaw<
    Array<{ id: string; version: number; restaurant_id: string | null }>
  >`
    SELECT id, version, restaurant_id
    FROM carts
    WHERE user_id = ${userId}
    FOR UPDATE
  `;
  const row = rows[0];
  if (!row) {
    throw new AppError(ERROR_CODES.INTERNAL_ERROR, 500, 'Failed to lock user cart.');
  }
  return { id: row.id, version: row.version, restaurantId: row.restaurant_id };
}

export class CartService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly etaConfig: EtaConfig,
  ) {}

  private async buildCartDto(tx: TxClient, userId: string, cartId: string) {
    const [user, cart] = await Promise.all([
      tx.user.findUnique({
        where: { id: userId },
        select: {
          deliveryLat: true,
          deliveryLng: true,
          defaultBudget: true,
        },
      }),
      tx.cart.findUnique({
        where: { id: cartId },
        include: {
          restaurant: true,
          items: {
            include: { dish: true },
            orderBy: { dishId: 'asc' },
          },
        },
      }),
    ]);

    if (!user || !cart) {
      throw new AppError(ERROR_CODES.NOT_FOUND, 404, 'Cart not found.');
    }

    const items = cart.items.map((item) => ({
      id: item.id,
      dish_id: item.dish.id,
      name: item.dish.name,
      veg_type: item.dish.vegType,
      jain_friendly: item.dish.jainFriendly,
      spice_level: item.dish.spiceLevel,
      allergens: [...item.dish.allergens],
      unit_price: item.dish.price,
      quantity: item.quantity,
      line_total: item.dish.price * item.quantity,
      prep_minutes: item.dish.prepMinutes,
    }));

    const totals = computeCartTotals(
      items.map((i) => ({ unitPrice: i.unit_price, quantity: i.quantity })),
    );

    const itemCount = items.reduce((sum, i) => sum + i.quantity, 0);

    let eta: {
      distanceKm: number;
      prepMinutes: number;
      travelMinutes: number;
      etaMinutes: number;
    } | null = null;

    if (cart.restaurant && items.length > 0) {
      const maxPrep = Math.max(...items.map((i) => i.prep_minutes));
      eta = calculateDeliveryEta(
        { lat: cart.restaurant.lat, lng: cart.restaurant.lng },
        { lat: user.deliveryLat, lng: user.deliveryLng },
        maxPrep,
        this.etaConfig,
      );
    }

    return {
      id: cart.id,
      version: cart.version,
      restaurant: cart.restaurant
        ? {
            id: cart.restaurant.id,
            name: cart.restaurant.name,
            city: cart.restaurant.city,
            is_open: cart.restaurant.isOpen,
            orderable: cart.restaurant.isOpen,
          }
        : null,
      items,
      item_count: itemCount,
      subtotal: totals.subtotal,
      delivery_fee: DELIVERY_FEE_INR,
      total: totals.total,
      distance_km: eta?.distanceKm ?? null,
      preparation_minutes: eta?.prepMinutes ?? null,
      travel_minutes: eta?.travelMinutes ?? null,
      estimated_eta_minutes: eta?.etaMinutes ?? null,
      requires_high_value_approval: totals.total > HIGH_VALUE_THRESHOLD_INR,
      budget: {
        default_budget: user.defaultBudget,
        within_budget:
          user.defaultBudget === null || totals.total <= user.defaultBudget,
      },
    };
  }

  async getCart(userId: string) {
    return this.prisma.$transaction(async (tx) => {
      const cart = await ensureAndLockCartTx(tx, userId);
      return this.buildCartDto(tx, userId, cart.id);
    });
  }

  async addItem(userId: string, input: AddCartItemInput) {
    return this.prisma.$transaction(async (tx) => {
      const user = await tx.user.findUnique({
        where: { id: userId },
        select: {
          diet: true,
          allergens: true,
          defaultBudget: true,
        },
      });
      if (!user) {
        throw new AppError(ERROR_CODES.UNAUTHORIZED, 401, 'User not found.');
      }

      const lockedCart = await ensureAndLockCartTx(tx, userId);

      const dish = await tx.dish.findUnique({
        where: { id: input.dishId },
        include: { restaurant: true },
      });
      if (!dish) {
        throw new AppError(
          ERROR_CODES.NOT_FOUND,
          404,
          `Dish "${input.dishId}" not found.`,
        );
      }

      // Guardrail 1: Authoritative restaurant availability check (is_open === true)
      assertRestaurantOpen(dish.restaurant);

      // Guardrail 2: Independent diet & allergen checks (skip only if removing via mode='set' qty=0)
      if (!(input.mode === 'set' && input.quantity === 0)) {
        assertDishSafeForUser(dish, {
          diet: user.diet,
          allergens: user.allergens,
        });
      }

      // Guardrail 3: Single restaurant per cart
      const existingItems = await tx.cartItem.findMany({
        where: { cartId: lockedCart.id },
        include: { dish: true },
      });

      const isDifferentRestaurant =
        lockedCart.restaurantId !== null &&
        lockedCart.restaurantId !== dish.restaurantId &&
        existingItems.length > 0;

      if (isDifferentRestaurant && !input.replaceCart) {
        throw new AppError(
          ERROR_CODES.DIFFERENT_RESTAURANT,
          409,
          'Your cart already contains items from another restaurant. Clear the cart or set replaceCart=true.',
          {
            current_restaurant_id: lockedCart.restaurantId,
            requested_restaurant_id: dish.restaurantId,
          },
        );
      }

      const shouldClearExisting = isDifferentRestaurant && input.replaceCart;
      const baseItems = shouldClearExisting ? [] : existingItems;
      const existingItem = baseItems.find((i) => i.dishId === dish.id);

      const nextQty =
        input.mode === 'set'
          ? input.quantity
          : (existingItem?.quantity ?? 0) + input.quantity;

      if (nextQty > 50) {
        throw new AppError(
          ERROR_CODES.VALIDATION_ERROR,
          400,
          'Maximum quantity per dish is 50.',
        );
      }

      // Guardrail 4: Hard defaultBudget enforcement on projected cart total
      if (nextQty > 0) {
        const projected = baseItems
          .filter((i) => i.dishId !== dish.id)
          .map((i) => ({ unitPrice: i.dish.price, quantity: i.quantity }));
        projected.push({ unitPrice: dish.price, quantity: nextQty });
        const projectedTotals = computeCartTotals(projected);
        assertBudgetHardLimit(projectedTotals.total, user.defaultBudget);
      }

      if (shouldClearExisting) {
        await tx.cartItem.deleteMany({ where: { cartId: lockedCart.id } });
      }

      if (nextQty === 0) {
        if (existingItem) {
          await tx.cartItem.delete({ where: { id: existingItem.id } });
        }
      } else if (existingItem) {
        await tx.cartItem.update({
          where: { id: existingItem.id },
          data: { quantity: nextQty },
        });
      } else {
        await tx.cartItem.create({
          data: { cartId: lockedCart.id, dishId: dish.id, quantity: nextQty },
        });
      }

      const remainingCount = await tx.cartItem.count({
        where: { cartId: lockedCart.id },
      });

      await tx.cart.update({
        where: { id: lockedCart.id },
        data: {
          restaurantId: remainingCount > 0 ? dish.restaurantId : null,
          version: { increment: 1 },
        },
      });

      const invalidated = await invalidateUserApprovalsTx(tx, userId);
      const cart = await this.buildCartDto(tx, userId, lockedCart.id);
      return {
        cart,
        confirmation_invalidated:
          invalidated.confirmations > 0 || invalidated.highValueApprovals > 0,
      };
    });
  }

  async updateItemQuantity(userId: string, itemIdOrDishId: string, quantity: number) {
    return this.prisma.$transaction(async (tx) => {
      const user = await tx.user.findUnique({
        where: { id: userId },
        select: { diet: true, allergens: true, defaultBudget: true },
      });
      if (!user) {
        throw new AppError(ERROR_CODES.UNAUTHORIZED, 401, 'User not found.');
      }

      const lockedCart = await ensureAndLockCartTx(tx, userId);
      const item = await tx.cartItem.findFirst({
        where: {
          cartId: lockedCart.id,
          OR: [{ id: itemIdOrDishId }, { dishId: itemIdOrDishId }],
        },
        include: { dish: { include: { restaurant: true } } },
      });

      if (!item) {
        throw new AppError(
          ERROR_CODES.NOT_FOUND,
          404,
          `Cart item "${itemIdOrDishId}" not found.`,
        );
      }

      if (quantity === 0) {
        await tx.cartItem.delete({ where: { id: item.id } });
      } else {
        assertRestaurantOpen(item.dish.restaurant);
        assertDishSafeForUser(item.dish, {
          diet: user.diet,
          allergens: user.allergens,
        });

        const allItems = await tx.cartItem.findMany({
          where: { cartId: lockedCart.id },
          include: { dish: true },
        });
        const projected = allItems.map((i) => ({
          unitPrice: i.dish.price,
          quantity: i.id === item.id ? quantity : i.quantity,
        }));
        assertBudgetHardLimit(computeCartTotals(projected).total, user.defaultBudget);

        await tx.cartItem.update({
          where: { id: item.id },
          data: { quantity },
        });
      }

      const remaining = await tx.cartItem.count({
        where: { cartId: lockedCart.id },
      });
      await tx.cart.update({
        where: { id: lockedCart.id },
        data: {
          restaurantId: remaining > 0 ? lockedCart.restaurantId : null,
          version: { increment: 1 },
        },
      });

      const invalidated = await invalidateUserApprovalsTx(tx, userId);
      const cart = await this.buildCartDto(tx, userId, lockedCart.id);
      return {
        cart,
        confirmation_invalidated:
          invalidated.confirmations > 0 || invalidated.highValueApprovals > 0,
      };
    });
  }

  async removeItem(userId: string, itemIdOrDishId: string) {
    return this.updateItemQuantity(userId, itemIdOrDishId, 0);
  }

  async clearCart(userId: string) {
    return this.prisma.$transaction(async (tx) => {
      const lockedCart = await ensureAndLockCartTx(tx, userId);
      await tx.cartItem.deleteMany({ where: { cartId: lockedCart.id } });
      await tx.cart.update({
        where: { id: lockedCart.id },
        data: { restaurantId: null, version: { increment: 1 } },
      });
      const invalidated = await invalidateUserApprovalsTx(tx, userId);
      const cart = await this.buildCartDto(tx, userId, lockedCart.id);
      return {
        cart,
        confirmation_invalidated:
          invalidated.confirmations > 0 || invalidated.highValueApprovals > 0,
      };
    });
  }
}
