import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PrismaClient } from '@prisma/client';
import {
  datasetDishSchema,
  datasetRestaurantSchema,
} from '@twiggy/validation';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../../..');
const RESTAURANTS_PATH = path.join(REPO_ROOT, 'data/seed/restaurants.json');
const DISHES_PATH = path.join(REPO_ROOT, 'data/seed/dishes.json');

export const RESTAURANT_BATCH_SIZE = 50;
export const DISH_BATCH_SIZE = 500;

export function chunkArray<T>(items: readonly T[], batchSize: number): T[][] {
  if (!Number.isInteger(batchSize) || batchSize < 1) {
    throw new Error(`Invalid batch size: ${batchSize}`);
  }
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += batchSize) {
    chunks.push(items.slice(i, i + batchSize));
  }
  return chunks;
}

export interface SeedSummary {
  restaurantsSeeded: number;
  dishesSeeded: number;
  restaurantsInserted: number;
  dishesInserted: number;
  restaurantBatches: number;
  dishBatches: number;
  closedRestaurants: number;
  duplicateNamePairs: number;
  spiceLevelRange: { min: number; max: number; countZero: number };
}

/**
 * Idempotently seeds the official Twiggy Genie dataset using bounded bulk
 * `createMany({ skipDuplicates: true })` batches — avoiding a single large
 * interactive transaction (which causes Prisma P2028 on remote databases).
 *
 * - Restaurants are inserted completely before dishes to preserve FK integrity.
 * - `skipDuplicates: true` relies on primary keys (`id`: R001..R120, D0001..D3000),
 *   so all 739 legitimate duplicate `(restaurant_id, name)` dish pairs are preserved.
 * - Safe to rerun after full or partial completion.
 */
export async function runSeed(prisma: PrismaClient): Promise<SeedSummary> {
  const rawRestaurants = JSON.parse(fs.readFileSync(RESTAURANTS_PATH, 'utf8'));
  const rawDishes = JSON.parse(fs.readFileSync(DISHES_PATH, 'utf8'));

  if (!Array.isArray(rawRestaurants) || !Array.isArray(rawDishes)) {
    throw new Error('Seed files must contain JSON arrays');
  }

  const restaurants = rawRestaurants.map((r) => datasetRestaurantSchema.parse(r));
  const dishes = rawDishes.map((d) => datasetDishSchema.parse(d));

  const restaurantBatches = chunkArray(
    restaurants.map((r) => ({
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      description: r.description,
      lat: r.lat,
      lng: r.lng,
      rating: r.rating,
      openHours: r.open_hours,
      isOpen: r.is_open,
      priceBand: r.price_band,
    })),
    RESTAURANT_BATCH_SIZE,
  );

  let restaurantsInserted = 0;
  for (const batch of restaurantBatches) {
    const result = await prisma.restaurant.createMany({
      data: batch,
      skipDuplicates: true,
    });
    restaurantsInserted += result.count;
  }

  const dishBatches = chunkArray(
    dishes.map((d) => ({
      id: d.id,
      restaurantId: d.restaurant_id,
      name: d.name,
      vegType: d.veg_type,
      jainFriendly: d.jain_friendly,
      spiceLevel: d.spice_level,
      allergens: d.allergens,
      price: d.price,
      prepMinutes: d.prep_minutes,
      rating: d.rating,
    })),
    DISH_BATCH_SIZE,
  );

  let dishesInserted = 0;
  for (const batch of dishBatches) {
    const result = await prisma.dish.createMany({
      data: batch,
      skipDuplicates: true,
    });
    dishesInserted += result.count;
  }

  const pairCounts = new Map<string, number>();
  let minSpice = Infinity;
  let maxSpice = -Infinity;
  let countZero = 0;

  for (const d of dishes) {
    const key = `${d.restaurant_id}|${d.name}`;
    pairCounts.set(key, (pairCounts.get(key) ?? 0) + 1);
    if (d.spice_level < minSpice) minSpice = d.spice_level;
    if (d.spice_level > maxSpice) maxSpice = d.spice_level;
    if (d.spice_level === 0) countZero++;
  }

  return {
    restaurantsSeeded: restaurants.length,
    dishesSeeded: dishes.length,
    restaurantsInserted,
    dishesInserted,
    restaurantBatches: restaurantBatches.length,
    dishBatches: dishBatches.length,
    closedRestaurants: restaurants.filter((r) => !r.is_open).length,
    duplicateNamePairs: [...pairCounts.values()].filter((c) => c > 1).length,
    spiceLevelRange: { min: minSpice, max: maxSpice, countZero },
  };
}

const isMain =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(__filename);

if (isMain) {
  const prisma = new PrismaClient();
  runSeed(prisma)
    .then((summary) => {
      console.log('Seed completed:', JSON.stringify(summary, null, 2));
    })
    .catch((err) => {
      console.error('Seed failed:', err);
      process.exitCode = 1;
    })
    .finally(async () => {
      await prisma.$disconnect();
    });
}
