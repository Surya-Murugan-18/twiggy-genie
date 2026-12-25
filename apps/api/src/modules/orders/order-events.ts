import { EventEmitter } from 'node:events';
import type { OrderStatus } from '@twiggy/shared';

export interface OrderStatusUpdateEvent {
  orderId: string;
  userId: string;
  status: OrderStatus;
  note: string;
  timestamp: string;
  etaMinutes: number;
}

export class OrderEventBus {
  private readonly emitter = new EventEmitter();

  constructor() {
    this.emitter.setMaxListeners(100);
  }

  emitStatus(event: OrderStatusUpdateEvent): void {
    this.emitter.emit(`order:${event.orderId}`, event);
  }

  subscribe(
    orderId: string,
    listener: (event: OrderStatusUpdateEvent) => void,
  ): () => void {
    const channel = `order:${orderId}`;
    this.emitter.on(channel, listener);
    return () => {
      this.emitter.off(channel, listener);
    };
  }
}
