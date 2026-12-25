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

export interface SeedSummary {
  restaurantsSeeded: number;
  dishesSeeded: number;
  closedRestaurants: number;
  duplicateNamePairs: number;
  spiceLevelRange: { min: number; max: number; countZero: number };
}

export async function runSeed(prisma: PrismaClient): Promise<SeedSummary> {
  const rawRestaurants = JSON.parse(fs.readFileSync(RESTAURANTS_PATH, 'utf8'));
  const rawDishes = JSON.parse(fs.readFileSync(DISHES_PATH, 'utf8'));

  if (!Array.isArray(rawRestaurants) || !Array.isArray(rawDishes)) {
    throw new Error('Seed files must contain JSON arrays');
  }

  const restaurants = rawRestaurants.map((r) => datasetRestaurantSchema.parse(r));
  const dishes = rawDishes.map((d) => datasetDishSchema.parse(d));

  // Idempotent transactional upsert preserving exact official IDs and values.
  await prisma.$transaction(
    async (tx) => {
      for (const r of restaurants) {
        await tx.restaurant.upsert({
          where: { id: r.id },
          create: {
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
          },
          update: {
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
          },
        });
      }

      for (const d of dishes) {
        await tx.dish.upsert({
          where: { id: d.id },
          create: {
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
          },
          update: {
            restaurantId: d.restaurant_id,
            name: d.name,
            vegType: d.veg_type,
            jainFriendly: d.jain_friendly,
            spiceLevel: d.spice_level,
            allergens: d.allergens,
            price: d.price,
            prepMinutes: d.prep_minutes,
            rating: d.rating,
          },
        });
      }
    },
    { maxWait: 10_000, timeout: 120_000 },
  );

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
