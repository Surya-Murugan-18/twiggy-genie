import { Router, type RequestHandler } from 'express';
import { ERROR_CODES } from '@twiggy/shared';
import {
  ZodError,
  listRestaurantsQuerySchema,
  restaurantMenuQuerySchema,
} from '@twiggy/validation';
import { AppError } from '../../lib/errors.js';
import type { RestaurantsService } from './restaurants.service.js';

function parseQuery<T>(schema: { parse: (input: unknown) => T }, raw: unknown): T {
  try {
    return schema.parse(raw);
  } catch (err) {
    if (err instanceof ZodError) {
      throw new AppError(
        ERROR_CODES.VALIDATION_ERROR,
        400,
        'Query parameter validation failed.',
        {
          issues: err.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
        },
      );
    }
    throw err;
  }
}

export function createRestaurantsRouter(
  restaurantsService: RestaurantsService,
  requireAuth: RequestHandler,
): Router {
  const router = Router();
  router.use(requireAuth);

  router.get('/', async (req, res) => {
    const query = parseQuery(listRestaurantsQuerySchema, req.query);
    const result = await restaurantsService.listRestaurants(
      req.auth!.userId,
      query,
    );
    res.status(200).json(result);
  });

  router.get('/:id', async (req, res) => {
    const id = String(req.params.id ?? '');
    const restaurant = await restaurantsService.getRestaurantById(
      req.auth!.userId,
      id,
    );
    res.status(200).json({ restaurant });
  });

  router.get('/:id/menu', async (req, res) => {
    const id = String(req.params.id ?? '');
    const query = parseQuery(restaurantMenuQuerySchema, req.query);
    const result = await restaurantsService.getMenu(
      req.auth!.userId,
      id,
      query,
    );
    res.status(200).json(result);
  });

  return router;
}
