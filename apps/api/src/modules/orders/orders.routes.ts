import { Router, type RequestHandler } from 'express';
import {
  cancelOrderSchema,
  confirmHighValueSchema,
  placeOrderSchema,
  previewOrderSchema,
} from '@twiggy/validation';
import { validateBody } from '../../middleware/validate.js';
import type { OrderEventBus } from './order-events.js';
import type { OrdersService } from './orders.service.js';

export function createOrdersRouter(
  ordersService: OrdersService,
  eventBus: OrderEventBus,
  requireAuth: RequestHandler,
): Router {
  const router = Router();
  router.use(requireAuth);

  router.post(
    '/preview',
    validateBody(previewOrderSchema),
    async (req, res) => {
      const preview = await ordersService.previewOrder(req.auth!.userId);
      res.status(200).json(preview);
    },
  );

  router.post(
    '/confirm-high-value',
    validateBody(confirmHighValueSchema),
    async (req, res) => {
      const approval = await ordersService.confirmHighValue(
        req.auth!.userId,
        req.body.confirmationId,
      );
      res.status(200).json(approval);
    },
  );

  router.post('/', validateBody(placeOrderSchema), async (req, res) => {
    const order = await ordersService.placeOrder(req.auth!.userId, {
      confirmationId: req.body.confirmationId,
      highValueApprovalToken: req.body.highValueApprovalToken,
    });
    res.status(201).json({ order });
  });

  router.get('/', async (req, res) => {
    const result = await ordersService.listOrders(req.auth!.userId);
    res.status(200).json(result);
  });

  router.get('/:id', async (req, res) => {
    const id = String(req.params.id ?? '');
    const order = await ordersService.getOrderById(req.auth!.userId, id);
    res.status(200).json({ order });
  });

  router.post(
    '/:id/cancel',
    validateBody(cancelOrderSchema),
    async (req, res) => {
      const id = String(req.params.id ?? '');
      const order = await ordersService.cancelOrder(
        req.auth!.userId,
        id,
        req.body.reason,
      );
      res.status(200).json({ order });
    },
  );

  router.post('/:id/advance', async (req, res) => {
    const id = String(req.params.id ?? '');
    const order = await ordersService.advanceOrder(req.auth!.userId, id);
    res.status(200).json({ order });
  });

  router.get('/:id/events', async (req, res) => {
    const id = String(req.params.id ?? '');
    const current = await ordersService.getOrderById(req.auth!.userId, id);

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const sendEvent = (payload: unknown) => {
      if (res.writableEnded) return;
      res.write(`event: status\ndata: ${JSON.stringify(payload)}\n\n`);
    };

    sendEvent({
      orderId: current.order_id,
      status: current.status,
      etaMinutes: current.eta_minutes,
      timestamp: current.updated_at,
    });

    if (current.status === 'DELIVERED' || current.status === 'CANCELLED') {
      res.end();
      return;
    }

    const unsubscribe = eventBus.subscribe(id, (event) => {
      sendEvent(event);
      if (event.status === 'DELIVERED' || event.status === 'CANCELLED') {
        unsubscribe();
        res.end();
      }
    });

    req.on('close', () => {
      unsubscribe();
    });
  });

  return router;
}
