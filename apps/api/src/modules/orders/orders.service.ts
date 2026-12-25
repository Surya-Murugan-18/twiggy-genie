import type { Prisma, PrismaClient } from '@twiggy/database';
import {
  CONFIRMATION_TTL_MS,
  DELIVERY_FEE_INR,
  ERROR_CODES,
  HIGH_VALUE_THRESHOLD_INR,
  calculateDeliveryEta,
  canCancelOrder,
  type EtaConfig,
  type OrderStatus,
} from '@twiggy/shared';
import { AppError } from '../../lib/errors.js';
import {
  ensureAndLockCartTx,
  invalidateUserApprovalsTx,
} from '../cart/cart.service.js';
import {
  assertBudgetHardLimit,
  assertDishSafeForUser,
  assertRestaurantOpen,
  computeCartSnapshotHash,
  computeCartTotals,
  generateOpaqueToken,
  hashToken,
} from '../guardrails/safety.service.js';
import type { OrderEventBus } from './order-events.js';
import type { OrderStatusSimulator } from './order.simulator.js';

type TxClient = Prisma.TransactionClient;

const ALLOWED_EXPLICIT_TARGETS: ReadonlySet<OrderStatus> = new Set([
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
]);

function formatOrderDto(order: {
  id: string;
  userId: string;
  restaurantId: string;
  restaurantNameSnapshot: string;
  status: OrderStatus;
  subtotalInr: number;
  deliveryFeeInr: number;
  totalInr: number;
  etaMinutes: number;
  deliveryAddressSnapshot: string;
  cancellationReason: string | null;
  cancelledAt: Date | null;
  deliveredAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  items: Array<{
    dishId: string;
    dishNameSnapshot: string;
    vegTypeSnapshot: string;
    allergensSnapshot: string[];
    unitPriceInr: number;
    quantity: number;
    lineTotalInr: number;
  }>;
  statusEvents: Array<{
    status: OrderStatus;
    note: string;
    createdAt: Date;
  }>;
}) {
  return {
    order_id: order.id,
    status: order.status,
    restaurant_id: order.restaurantId,
    restaurant_name: order.restaurantNameSnapshot,
    items: order.items.map((item) => ({
      dish_id: item.dishId,
      name: item.dishNameSnapshot,
      veg_type: item.vegTypeSnapshot,
      allergens: [...item.allergensSnapshot],
      unit_price: item.unitPriceInr,
      quantity: item.quantity,
      line_total: item.lineTotalInr,
    })),
    subtotal: order.subtotalInr,
    delivery_fee: order.deliveryFeeInr,
    total: order.totalInr,
    eta_minutes: order.etaMinutes,
    delivery_address: order.deliveryAddressSnapshot,
    cancellation_reason: order.cancellationReason,
    cancelled_at: order.cancelledAt ? order.cancelledAt.toISOString() : null,
    delivered_at: order.deliveredAt ? order.deliveredAt.toISOString() : null,
    timeline: order.statusEvents.map((ev) => ({
      status: ev.status,
      note: ev.note,
      timestamp: ev.createdAt.toISOString(),
    })),
    created_at: order.createdAt.toISOString(),
    updated_at: order.updatedAt.toISOString(),
  };
}

export class OrdersService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly etaConfig: EtaConfig,
    private readonly eventBus: OrderEventBus,
    private readonly simulator: OrderStatusSimulator,
  ) {}

  private async loadValidatedCartStateTx(tx: TxClient, userId: string) {
    const user = await tx.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        diet: true,
        allergens: true,
        defaultBudget: true,
        deliveryAddress: true,
        deliveryLat: true,
        deliveryLng: true,
      },
    });
    if (!user) {
      throw new AppError(ERROR_CODES.UNAUTHORIZED, 401, 'User not found.');
    }

    const lockedCart = await ensureAndLockCartTx(tx, userId);
    const cart = await tx.cart.findUnique({
      where: { id: lockedCart.id },
      include: {
        restaurant: true,
        items: { include: { dish: true }, orderBy: { dishId: 'asc' } },
      },
    });

    if (!cart || !cart.restaurant || cart.items.length === 0) {
      throw new AppError(
        ERROR_CODES.CART_EMPTY,
        409,
        'Your cart is empty. Add items before previewing or placing an order.',
      );
    }

    // Re-validate authoritative restaurant availability
    assertRestaurantOpen(cart.restaurant);

    // Re-validate every dish independently for diet AND allergens against current DB values
    for (const item of cart.items) {
      if (item.dish.restaurantId !== cart.restaurant.id) {
        throw new AppError(
          ERROR_CODES.DIFFERENT_RESTAURANT,
          409,
          'Cart contains items from multiple restaurants.',
        );
      }
      assertDishSafeForUser(item.dish, {
        diet: user.diet,
        allergens: user.allergens,
      });
    }

    // Recompute prices strictly from DB dishes (delivery_fee = 0)
    const totals = computeCartTotals(
      cart.items.map((item) => ({
        unitPrice: item.dish.price,
        quantity: item.quantity,
      })),
    );

    // Hard defaultBudget enforcement
    assertBudgetHardLimit(totals.total, user.defaultBudget);

    const maxPrep = Math.max(...cart.items.map((i) => i.dish.prepMinutes));
    const eta = calculateDeliveryEta(
      { lat: cart.restaurant.lat, lng: cart.restaurant.lng },
      { lat: user.deliveryLat, lng: user.deliveryLng },
      maxPrep,
      this.etaConfig,
    );

    const snapshotHash = computeCartSnapshotHash({
      restaurantId: cart.restaurant.id,
      items: cart.items.map((i) => ({
        dishId: i.dish.id,
        quantity: i.quantity,
        unitPriceInr: i.dish.price,
      })),
      totalInr: totals.total,
      deliveryAddress: user.deliveryAddress,
    });

    return {
      user,
      cart,
      restaurant: cart.restaurant,
      totals,
      eta,
      snapshotHash,
    };
  }

  /**
   * Validates the cart, enforces guardrails, generates a 256-bit CSPRNG confirmation ID,
   * stores only its SHA-256 hash, bound to user/cart/version/snapshotHash with 5-min TTL.
   */
  async previewOrder(userId: string) {
    return this.prisma.$transaction(async (tx) => {
      const state = await this.loadValidatedCartStateTx(tx, userId);
      const { rawToken, tokenHash } = generateOpaqueToken('cfm');
      const now = new Date();
      const expiresAt = new Date(now.getTime() + CONFIRMATION_TTL_MS);
      const requiresHighValueApproval = state.totals.total > HIGH_VALUE_THRESHOLD_INR;

      // Invalidate any prior unconsumed confirmations & high-value tokens for this user.
      await invalidateUserApprovalsTx(tx, userId);

      await tx.orderConfirmation.create({
        data: {
          tokenHash,
          userId,
          cartId: state.cart.id,
          cartVersion: state.cart.version,
          restaurantId: state.restaurant.id,
          subtotalInr: state.totals.subtotal,
          deliveryFeeInr: DELIVERY_FEE_INR,
          totalInr: state.totals.total,
          etaMinutes: state.eta.etaMinutes,
          requiresHighValueApproval,
          cartSnapshotHash: state.snapshotHash,
          expiresAt,
        },
      });

      const warnings: string[] = [];
      if (requiresHighValueApproval) {
        warnings.push(
          `Order total ₹${state.totals.total} exceeds ₹${HIGH_VALUE_THRESHOLD_INR}. Explicit secondary approval is required via POST /api/orders/confirm-high-value before placing this order.`,
        );
      }

      return {
        confirmation_id: rawToken,
        expires_at: expiresAt.toISOString(),
        cart_version: state.cart.version,
        restaurant: {
          id: state.restaurant.id,
          name: state.restaurant.name,
          city: state.restaurant.city,
          is_open: state.restaurant.isOpen,
        },
        items: state.cart.items.map((item) => ({
          dish_id: item.dish.id,
          name: item.dish.name,
          unit_price: item.dish.price,
          quantity: item.quantity,
          line_total: item.dish.price * item.quantity,
        })),
        subtotal: state.totals.subtotal,
        delivery_fee: DELIVERY_FEE_INR,
        total: state.totals.total,
        distance_km: state.eta.distanceKm,
        preparation_minutes: state.eta.prepMinutes,
        travel_minutes: state.eta.travelMinutes,
        eta_minutes: state.eta.etaMinutes,
        delivery_address: state.user.deliveryAddress,
        requires_high_value_approval: requiresHighValueApproval,
        high_value_approval_endpoint: requiresHighValueApproval
          ? '/api/orders/confirm-high-value'
          : null,
        within_budget:
          state.user.defaultBudget === null ||
          state.totals.total <= state.user.defaultBudget,
        default_budget: state.user.defaultBudget,
        warnings,
      };
    });
  }

  /**
   * Mints a separate single-use, cart-bound CSPRNG HighValueApproval token for totals > ₹2,000.
   * REST-only (never exposed as an MCP tool) so an LLM cannot self-approve.
   */
  async confirmHighValue(userId: string, confirmationId: string) {
    return this.prisma.$transaction(async (tx) => {
      const state = await this.loadValidatedCartStateTx(tx, userId);
      const cfmHash = hashToken(confirmationId);
      const confirmation = await tx.orderConfirmation.findUnique({
        where: { tokenHash: cfmHash },
      });

      if (!confirmation || confirmation.userId !== userId) {
        throw new AppError(
          ERROR_CODES.CONFIRMATION_INVALID,
          400,
          'Confirmation ID is invalid or does not belong to you.',
        );
      }
      if (confirmation.consumedAt !== null) {
        throw new AppError(
          ERROR_CODES.CONFIRMATION_REUSED,
          409,
          'Confirmation ID has already been used.',
        );
      }
      if (confirmation.invalidatedAt !== null) {
        throw new AppError(
          ERROR_CODES.CONFIRMATION_STALE,
          409,
          'Confirmation ID was invalidated because your cart or profile changed. Please preview again.',
        );
      }
      const now = new Date();
      if (confirmation.expiresAt <= now) {
        throw new AppError(
          ERROR_CODES.CONFIRMATION_EXPIRED,
          409,
          'Confirmation ID has expired. Please preview again.',
        );
      }
      if (
        confirmation.cartVersion !== state.cart.version ||
        confirmation.cartSnapshotHash !== state.snapshotHash ||
        confirmation.totalInr !== state.totals.total
      ) {
        throw new AppError(
          ERROR_CODES.CONFIRMATION_STALE,
          409,
          'Cart contents or prices changed since preview. Please preview again.',
        );
      }
      if (state.totals.total <= HIGH_VALUE_THRESHOLD_INR) {
        throw new AppError(
          ERROR_CODES.HIGH_VALUE_NOT_REQUIRED,
          400,
          `Order total ₹${state.totals.total} does not exceed ₹${HIGH_VALUE_THRESHOLD_INR}; high-value approval is not required.`,
        );
      }

      // Invalidate any prior unused high-value tokens for this confirmation.
      await tx.highValueApproval.updateMany({
        where: {
          userId,
          confirmationId: confirmation.id,
          consumedAt: null,
          invalidatedAt: null,
        },
        data: { invalidatedAt: now },
      });

      const { rawToken, tokenHash } = generateOpaqueToken('hva');
      const maxExpiry = new Date(now.getTime() + CONFIRMATION_TTL_MS);
      const expiresAt =
        confirmation.expiresAt < maxExpiry ? confirmation.expiresAt : maxExpiry;

      await tx.highValueApproval.create({
        data: {
          tokenHash,
          userId,
          confirmationId: confirmation.id,
          cartVersion: state.cart.version,
          totalInr: state.totals.total,
          cartSnapshotHash: state.snapshotHash,
          expiresAt,
        },
      });

      return {
        confirmation_id: confirmationId,
        high_value_approval_token: rawToken,
        total: state.totals.total,
        expires_at: expiresAt.toISOString(),
      };
    });
  }

  /**
   * Atomically validates and consumes OrderConfirmation (+ HighValueApproval when total > ₹2,000),
   * re-checks all guardrails against live DB values, creates Order + OrderItems + initial event,
   * and empties the cart in one PostgreSQL transaction.
   */
  async placeOrder(
    userId: string,
    input: { confirmationId: string; highValueApprovalToken?: string },
  ) {
    const createdOrder = await this.prisma.$transaction(async (tx) => {
      // 1. Lock user's cart row FIRST so concurrent double-submissions serialize cleanly.
      const lockedCart = await ensureAndLockCartTx(tx, userId);

      // 2. Look up confirmation and report exact lifecycle state (so losing concurrent request gets REUSED!)
      const cfmHash = hashToken(input.confirmationId);
      const confirmation = await tx.orderConfirmation.findUnique({
        where: { tokenHash: cfmHash },
      });

      if (!confirmation || confirmation.userId !== userId) {
        throw new AppError(
          ERROR_CODES.CONFIRMATION_INVALID,
          400,
          'Confirmation ID is invalid or does not belong to you.',
        );
      }
      if (confirmation.consumedAt !== null) {
        throw new AppError(
          ERROR_CODES.CONFIRMATION_REUSED,
          409,
          'Confirmation ID has already been used.',
        );
      }
      if (confirmation.invalidatedAt !== null) {
        throw new AppError(
          ERROR_CODES.CONFIRMATION_STALE,
          409,
          'Confirmation ID was invalidated because your cart or profile changed. Please preview again.',
        );
      }

      const now = new Date();
      if (confirmation.expiresAt <= now) {
        throw new AppError(
          ERROR_CODES.CONFIRMATION_EXPIRED,
          409,
          'Confirmation ID has expired. Please preview again.',
        );
      }

      // 3. Re-load and re-validate cart, restaurant availability, diet, allergens, DB prices & budget.
      const state = await this.loadValidatedCartStateTx(tx, userId);

      if (
        confirmation.cartId !== lockedCart.id ||
        confirmation.cartVersion !== state.cart.version ||
        confirmation.cartSnapshotHash !== state.snapshotHash ||
        confirmation.totalInr !== state.totals.total
      ) {
        throw new AppError(
          ERROR_CODES.CONFIRMATION_STALE,
          409,
          'Cart contents or prices changed since preview. Please preview again.',
        );
      }

      // 4. Independent high-value approval check for totals strictly > ₹2,000.
      const needsHighValue = state.totals.total > HIGH_VALUE_THRESHOLD_INR;
      let highValueApprovalId: string | null = null;

      if (needsHighValue) {
        if (!input.highValueApprovalToken) {
          throw new AppError(
            ERROR_CODES.HIGH_VALUE_APPROVAL_REQUIRED,
            409,
            `Order total ₹${state.totals.total} exceeds ₹${HIGH_VALUE_THRESHOLD_INR}. Provide a valid high_value_approval_token from POST /api/orders/confirm-high-value.`,
            {
              total: state.totals.total,
              threshold: HIGH_VALUE_THRESHOLD_INR,
              approval_endpoint: '/api/orders/confirm-high-value',
            },
          );
        }

        const hvaHash = hashToken(input.highValueApprovalToken);
        const approval = await tx.highValueApproval.findUnique({
          where: { tokenHash: hvaHash },
        });

        if (
          !approval ||
          approval.userId !== userId ||
          approval.confirmationId !== confirmation.id
        ) {
          throw new AppError(
            ERROR_CODES.HIGH_VALUE_APPROVAL_INVALID,
            400,
            'High-value approval token is invalid, belongs to another user, or does not match this confirmation.',
          );
        }
        if (approval.consumedAt !== null) {
          throw new AppError(
            ERROR_CODES.HIGH_VALUE_APPROVAL_REUSED,
            409,
            'High-value approval token has already been used.',
          );
        }
        if (approval.invalidatedAt !== null) {
          throw new AppError(
            ERROR_CODES.HIGH_VALUE_APPROVAL_STALE,
            409,
            'High-value approval token was invalidated due to a cart or profile change.',
          );
        }
        if (approval.expiresAt <= now) {
          throw new AppError(
            ERROR_CODES.HIGH_VALUE_APPROVAL_EXPIRED,
            409,
            'High-value approval token has expired. Please preview and approve again.',
          );
        }
        if (
          approval.cartVersion !== state.cart.version ||
          approval.totalInr !== state.totals.total ||
          approval.cartSnapshotHash !== state.snapshotHash
        ) {
          throw new AppError(
            ERROR_CODES.HIGH_VALUE_APPROVAL_STALE,
            409,
            'Cart contents, prices, or total changed after high-value approval.',
          );
        }
        highValueApprovalId = approval.id;
      }

      // 5. Atomic conditional consume of HighValueApproval (if required) and OrderConfirmation.
      if (highValueApprovalId) {
        const consumedHva = await tx.highValueApproval.updateMany({
          where: {
            id: highValueApprovalId,
            userId,
            confirmationId: confirmation.id,
            consumedAt: null,
            invalidatedAt: null,
            expiresAt: { gt: now },
          },
          data: { consumedAt: now },
        });
        if (consumedHva.count !== 1) {
          throw new AppError(
            ERROR_CODES.HIGH_VALUE_APPROVAL_REUSED,
            409,
            'High-value approval token could not be consumed (reused or expired).',
          );
        }
      }

      const consumedCfm = await tx.orderConfirmation.updateMany({
        where: {
          id: confirmation.id,
          userId,
          consumedAt: null,
          invalidatedAt: null,
          expiresAt: { gt: now },
        },
        data: { consumedAt: now },
      });
      if (consumedCfm.count !== 1) {
        throw new AppError(
          ERROR_CODES.CONFIRMATION_REUSED,
          409,
          'Confirmation ID could not be consumed (reused or expired).',
        );
      }

      // 6. Create Order, immutable OrderItem snapshots, and initial PLACED event.
      const order = await tx.order.create({
        data: {
          userId,
          restaurantId: state.restaurant.id,
          restaurantNameSnapshot: state.restaurant.name,
          confirmationId: confirmation.id,
          status: 'PLACED',
          subtotalInr: state.totals.subtotal,
          deliveryFeeInr: DELIVERY_FEE_INR,
          totalInr: state.totals.total,
          etaMinutes: state.eta.etaMinutes,
          deliveryAddressSnapshot: state.user.deliveryAddress,
          deliveryLatSnapshot: state.user.deliveryLat,
          deliveryLngSnapshot: state.user.deliveryLng,
          items: {
            create: state.cart.items.map((item) => ({
              dishId: item.dish.id,
              dishNameSnapshot: item.dish.name,
              vegTypeSnapshot: item.dish.vegType,
              allergensSnapshot: [...item.dish.allergens],
              unitPriceInr: item.dish.price,
              quantity: item.quantity,
              lineTotalInr: item.dish.price * item.quantity,
            })),
          },
          statusEvents: {
            create: {
              status: 'PLACED',
              note: 'Order placed successfully.',
              createdAt: now,
            },
          },
        },
        include: {
          items: { orderBy: { dishId: 'asc' } },
          statusEvents: { orderBy: { createdAt: 'asc' } },
        },
      });

      // 7. Empty cart, increment cart version, invalidate any leftover approvals.
      await tx.cartItem.deleteMany({ where: { cartId: state.cart.id } });
      await tx.cart.update({
        where: { id: state.cart.id },
        data: { restaurantId: null, version: { increment: 1 } },
      });
      await invalidateUserApprovalsTx(tx, userId);

      return order;
    });

    this.eventBus.emitStatus({
      orderId: createdOrder.id,
      userId,
      status: 'PLACED',
      note: 'Order placed successfully.',
      timestamp: createdOrder.createdAt.toISOString(),
      etaMinutes: createdOrder.etaMinutes,
    });

    this.simulator.schedule(createdOrder.id);
    return formatOrderDto(createdOrder);
  }

  async listOrders(userId: string) {
    const orders = await this.prisma.order.findMany({
      where: { userId },
      include: {
        items: { orderBy: { dishId: 'asc' } },
        statusEvents: { orderBy: { createdAt: 'asc' } },
      },
      orderBy: { createdAt: 'desc' },
    });
    return { orders: orders.map(formatOrderDto) };
  }

  async getOrderById(userId: string, orderId: string) {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, userId },
      include: {
        items: { orderBy: { dishId: 'asc' } },
        statusEvents: { orderBy: { createdAt: 'asc' } },
      },
    });
    if (!order) {
      throw new AppError(ERROR_CODES.NOT_FOUND, 404, 'Order not found.');
    }
    return formatOrderDto(order);
  }

  async cancelOrder(userId: string, orderId: string, reason?: string) {
    const cancelled = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.order.findFirst({
        where: { id: orderId, userId },
      });
      if (!existing) {
        throw new AppError(ERROR_CODES.NOT_FOUND, 404, 'Order not found.');
      }

      if (!canCancelOrder(existing.status)) {
        throw new AppError(
          ERROR_CODES.INVALID_ORDER_TRANSITION,
          409,
          `Order in status "${existing.status}" cannot be cancelled.`,
          { status: existing.status },
        );
      }

      const now = new Date();
      // Atomic conditional check prevents cancelling an order that just moved to OUT_FOR_DELIVERY.
      const res = await tx.order.updateMany({
        where: {
          id: existing.id,
          userId,
          status: { in: ['PLACED', 'ACCEPTED', 'PREPARING'] },
        },
        data: {
          status: 'CANCELLED',
          cancellationReason: reason ?? null,
          cancelledAt: now,
        },
      });
      if (res.count !== 1) {
        throw new AppError(
          ERROR_CODES.INVALID_ORDER_TRANSITION,
          409,
          'Order status changed concurrently and can no longer be cancelled.',
        );
      }

      await tx.orderStatusEvent.create({
        data: {
          orderId: existing.id,
          status: 'CANCELLED',
          note: reason ? `Order cancelled: ${reason}` : 'Order cancelled by user.',
          createdAt: now,
        },
      });

      const updated = await tx.order.findUniqueOrThrow({
        where: { id: existing.id },
        include: {
          items: { orderBy: { dishId: 'asc' } },
          statusEvents: { orderBy: { createdAt: 'asc' } },
        },
      });

      return {
        previousStatus: existing.status,
        order: updated,
      };
    });

    // Stop any scheduled simulator transitions immediately.
    this.simulator.cancel(orderId);

    this.eventBus.emitStatus({
      orderId: cancelled.order.id,
      userId,
      status: 'CANCELLED',
      note: reason ? `Order cancelled: ${reason}` : 'Order cancelled by user.',
      timestamp: cancelled.order.cancelledAt!.toISOString(),
      etaMinutes: cancelled.order.etaMinutes,
    });

    return {
      ...formatOrderDto(cancelled.order),
      previous_status: cancelled.previousStatus,
    };
  }

  async advanceOrder(userId: string, orderId: string, targetStatus?: OrderStatus) {
    if (targetStatus !== undefined && !ALLOWED_EXPLICIT_TARGETS.has(targetStatus)) {
      throw new AppError(
        ERROR_CODES.INVALID_ORDER_TRANSITION,
        409,
        `Cannot advance order to "${targetStatus}".`,
      );
    }
    const result = await this.simulator.advanceOnce(orderId, userId);
    if (targetStatus && result.status !== targetStatus) {
      // Caller tried to jump past the next sequential lifecycle step!
      throw new AppError(
        ERROR_CODES.INVALID_ORDER_TRANSITION,
        409,
        `Invalid status transition target "${targetStatus}".`,
      );
    }
    return this.getOrderById(userId, orderId);
  }
}
