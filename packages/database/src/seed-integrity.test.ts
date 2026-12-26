import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  datasetDishSchema,
  datasetRestaurantSchema,
} from '@twiggy/validation';
import { prisma } from './index.js';
import {
  DISH_BATCH_SIZE,
  RESTAURANT_BATCH_SIZE,
  chunkArray,
  runSeed,
} from '../prisma/seed.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../../..');

describe('official dataset files validate cleanly', () => {
  it('validates all 120 restaurants and 3,000 dishes against Zod schemas', () => {
    const rawR = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'data/seed/restaurants.json'), 'utf8'),
    ) as unknown[];
    const rawD = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'data/seed/dishes.json'), 'utf8'),
    ) as unknown[];

    const restaurants = rawR.map((r) => datasetRestaurantSchema.parse(r));
    const dishes = rawD.map((d) => datasetDishSchema.parse(d));

    expect(restaurants).toHaveLength(120);
    expect(dishes).toHaveLength(3000);
    expect(restaurants.filter((r) => !r.is_open)).toHaveLength(9);
    expect(dishes.filter((d) => d.spice_level === 0)).toHaveLength(430);
    expect(dishes.filter((d) => d.spice_level === 5)).toHaveLength(187);
  });

  it('chunks restaurants and dishes into bounded batches without losing records', () => {
    const items = Array.from({ length: 120 }, (_, i) => i);
    const chunks = chunkArray(items, RESTAURANT_BATCH_SIZE);
    expect(chunks.map((c) => c.length)).toEqual([50, 50, 20]);
    expect(chunks.flat()).toHaveLength(120);

    const dishChunks = chunkArray(Array.from({ length: 3000 }, (_, i) => i), DISH_BATCH_SIZE);
    expect(dishChunks).toHaveLength(6);
    expect(dishChunks.every((c) => c.length === 500)).toBe(true);
    expect(() => chunkArray(items, 0)).toThrow();
  });
});

const hasDbUrl = Boolean(process.env.DATABASE_URL);

describe.skipIf(!hasDbUrl)('PostgreSQL seeded dataset integrity', () => {
  it('preserves exact counts, IDs, closed restaurants, duplicates, and spice_level 0-5', async () => {
    const [restaurantCount, dishCount, closed, spiceAgg, zeroSpice, r001, d0001] =
      await Promise.all([
        prisma.restaurant.count(),
        prisma.dish.count(),
        prisma.restaurant.findMany({
          where: { isOpen: false },
          select: { id: true },
          orderBy: { id: 'asc' },
        }),
        prisma.dish.aggregate({
          _min: { spiceLevel: true },
          _max: { spiceLevel: true },
        }),
        prisma.dish.count({ where: { spiceLevel: 0 } }),
        prisma.restaurant.findUnique({ where: { id: 'R001' } }),
        prisma.dish.findUnique({ where: { id: 'D0001' } }),
      ]);

    expect(restaurantCount).toBe(120);
    expect(dishCount).toBe(3000);
    expect(closed.map((r) => r.id)).toEqual([
      'R013',
      'R026',
      'R039',
      'R052',
      'R065',
      'R078',
      'R091',
      'R104',
      'R117',
    ]);
    expect(spiceAgg._min.spiceLevel).toBe(0);
    expect(spiceAgg._max.spiceLevel).toBe(5);
    expect(zeroSpice).toBe(430);
    expect(r001?.name).toBe('Chaat Hub 1');
    expect(d0001?.restaurantId).toBe('R001');

    const dupRows = await prisma.$queryRaw<Array<{ count: bigint }>>`
      SELECT COUNT(*)::bigint AS count
      FROM (
        SELECT restaurant_id, name
        FROM dishes
        GROUP BY restaurant_id, name
        HAVING COUNT(*) > 1
      ) AS dups
    `;
    expect(Number(dupRows[0]?.count ?? 0)).toBe(739);

    // Every restaurant has exactly 25 dishes
    const perRestaurant = await prisma.dish.groupBy({
      by: ['restaurantId'],
      _count: { _all: true },
    });
    expect(perRestaurant).toHaveLength(120);
    expect(perRestaurant.every((g) => g._count._all === 25)).toBe(true);
  });

  it('is idempotent when run repeatedly via batched createMany(skipDuplicates)', async () => {
    const first = await runSeed(prisma);
    const second = await runSeed(prisma);

    expect(first.restaurantsSeeded).toBe(120);
    expect(first.dishesSeeded).toBe(3000);
    expect(first.restaurantBatches).toBe(3);
    expect(first.dishBatches).toBe(6);

    // Second run inserts zero duplicates while keeping exact totals
    expect(second.restaurantsInserted).toBe(0);
    expect(second.dishesInserted).toBe(0);
    expect(second.closedRestaurants).toBe(9);
    expect(second.duplicateNamePairs).toBe(739);

    const [restaurantCount, dishCount] = await Promise.all([
      prisma.restaurant.count(),
      prisma.dish.count(),
    ]);
    expect(restaurantCount).toBe(120);
    expect(dishCount).toBe(3000);
  });
});
