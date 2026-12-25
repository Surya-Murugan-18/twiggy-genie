import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  datasetDishSchema,
  datasetRestaurantSchema,
} from '@twiggy/validation';
import { prisma } from './index.js';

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
  });
});
