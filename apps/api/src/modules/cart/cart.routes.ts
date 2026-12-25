import { Router, type RequestHandler } from 'express';
import { addCartItemSchema, updateCartItemSchema } from '@twiggy/validation';
import { validateBody } from '../../middleware/validate.js';
import type { CartService } from './cart.service.js';

export function createCartRouter(
  cartService: CartService,
  requireAuth: RequestHandler,
): Router {
  const router = Router();
  router.use(requireAuth);

  router.get('/', async (req, res) => {
    const cart = await cartService.getCart(req.auth!.userId);
    res.status(200).json({ cart });
  });

  router.post('/items', validateBody(addCartItemSchema), async (req, res) => {
    const result = await cartService.addItem(req.auth!.userId, req.body);
    res.status(200).json(result);
  });

  router.patch(
    '/items/:itemId',
    validateBody(updateCartItemSchema),
    async (req, res) => {
      const itemId = String(req.params.itemId ?? '');
      const result = await cartService.updateItemQuantity(
        req.auth!.userId,
        itemId,
        req.body.quantity,
      );
      res.status(200).json(result);
    },
  );

  router.delete('/items/:itemId', async (req, res) => {
    const itemId = String(req.params.itemId ?? '');
    const result = await cartService.removeItem(req.auth!.userId, itemId);
    res.status(200).json(result);
  });

  router.delete('/', async (req, res) => {
    const result = await cartService.clearCart(req.auth!.userId);
    res.status(200).json(result);
  });

  return router;
}
