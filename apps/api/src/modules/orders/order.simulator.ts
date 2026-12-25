import type { PrismaClient } from '@twiggy/database';
import {
  ERROR_CODES,
  getNextOrderStatus,
  type OrderStatus,
} from '@twiggy/shared';
import { AppError } from '../../lib/errors.js';
import type { OrderEventBus } from './order-events.js';

export interface SimulatorOptions {
  enabled: boolean;
  intervalMs: number;
}

const STATUS_NOTES: Readonly<Partial<Record<OrderStatus, string>>> = {
  ACCEPTED: 'Restaurant accepted your order.',
  PREPARING: 'Kitchen is preparing your food.',
  OUT_FOR_DELIVERY: 'Delivery partner picked up your order.',
  DELIVERED: 'Order delivered.',
};

/**
 * Deterministic, configurable order lifecycle simulator.
 * - Uses atomic conditional UPDATE so it NEVER overwrites CANCELLED or skips states.
 * - Safe to disable in production via ORDER_SIMULATOR_ENABLED=false.
 * - Exposes advanceOnce() for instant deterministic testing without timers/sleeps.
 */
export class OrderStatusSimulator {
  private readonly timers = new Map<string, NodeJS.Timeout>();

  constructor(
    private readonly prisma: PrismaClient,
    private readonly eventBus: OrderEventBus,
    private readonly options: SimulatorOptions,
  ) {}

  get isEnabled(): boolean {
    return this.options.enabled;
  }

  schedule(orderId: string): void {
    if (!this.options.enabled) return;
    if (this.timers.has(orderId)) return;

    const timer = setTimeout(async () => {
      this.timers.delete(orderId);
      try {
        const result = await this.advanceOnce(orderId);
        if (result.advanced && result.status !== 'DELIVERED') {
          this.schedule(orderId);
        }
      } catch {
        // Order may have been cancelled or deleted; do not retry blindly.
      }
    }, this.options.intervalMs);

    timer.unref();
    this.timers.set(orderId, timer);
  }

  cancel(orderId: string): void {
    const timer = this.timers.get(orderId);
    if (timer) {
      clearTimeout(timer);
      this.timers.delete(orderId);
    }
  }

  stopAll(): void {
    for (const timer of this.timers.values()) {
      clearTimeout(timer);
    }
    this.timers.clear();
  }

  /**
   * Advances a single order by exactly ONE valid lifecycle step atomically.
   * Never transitions CANCELLED or DELIVERED orders.
   */
  async advanceOnce(orderId: string, ownerUserId?: string) {
    return this.prisma.$transaction(async (tx) => {
      const order = await tx.order.findUnique({
        where: { id: orderId },
      });

      if (!order || (ownerUserId && order.userId !== ownerUserId)) {
        throw new AppError(ERROR_CODES.NOT_FOUND, 404, 'Order not found.');
      }

      const nextStatus = getNextOrderStatus(order.status);
      if (!nextStatus) {
        if (ownerUserId) {
          throw new AppError(
            ERROR_CODES.INVALID_ORDER_TRANSITION,
            409,
            `Order in terminal status "${order.status}" cannot advance further.`,
            { status: order.status },
          );
        }
        return { advanced: false, status: order.status };
      }

      const now = new Date();
      // Atomic guard: only transition if status has NOT changed concurrently (prevents overwriting CANCELLED).
      const updated = await tx.order.updateMany({
        where: {
          id: order.id,
          status: order.status,
          ...(ownerUserId ? { userId: ownerUserId } : {}),
        },
        data: {
          status: nextStatus,
          ...(nextStatus === 'DELIVERED' ? { deliveredAt: now } : {}),
        },
      });

      if (updated.count !== 1) {
        if (ownerUserId) {
          throw new AppError(
            ERROR_CODES.INVALID_ORDER_TRANSITION,
            409,
            'Order status changed concurrently; transition aborted.',
          );
        }
        return { advanced: false, status: order.status };
      }

      const note = STATUS_NOTES[nextStatus] ?? `Order transitioned to ${nextStatus}.`;
      await tx.orderStatusEvent.create({
        data: { orderId: order.id, status: nextStatus, note, createdAt: now },
      });

      if (nextStatus === 'DELIVERED') {
        this.cancel(order.id);
      }

      this.eventBus.emitStatus({
        orderId: order.id,
        userId: order.userId,
        status: nextStatus,
        note,
        timestamp: now.toISOString(),
        etaMinutes: order.etaMinutes,
      });

      return { advanced: true, status: nextStatus, previousStatus: order.status, timestamp: now };
    });
  }
}
