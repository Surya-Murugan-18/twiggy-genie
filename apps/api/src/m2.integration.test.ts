import crypto from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@twiggy/database';
import {
  DELIVERY_FEE_INR,
  calculateDeliveryEta,
  getCityCentroid,
} from '@twiggy/shared';
import { createAppWithRuntime } from './app.js';
import type { AppConfig } from './config.js';
import { createLogger } from './lib/logger.js';

const hasDbUrl = Boolean(process.env.DATABASE_URL);
const RUN_TAG = crypto.randomUUID().slice(0, 8);

const testConfig: AppConfig = {
  nodeEnv: 'test',
  port: 0,
  logLevel: 'error',
  databaseUrl: process.env.DATABASE_URL ?? '',
  jwtSecret: 'm2-test-jwt-secret-key-at-least-32-chars-long!',
  jwtIssuer: 'twiggy-genie-m2-test',
  jwtAudience: 'twiggy-genie-m2-clients',
  jwtExpiresIn: '1h',
  bcryptRounds: 4,
  corsOrigins: ['http://localhost:5173'],
  etaRoadFactor: 1.3,
  etaAvgSpeedKmh: 20,
  orderSimulatorEnabled: false, // deterministic manual advanceOnce() in tests
  orderSimulatorIntervalMs: 1000,
};

describe.skipIf(!hasDbUrl)('M2 Commerce API, Guardrails, Dual-Token Confirmation & Lifecycle (PostgreSQL)', () => {
  const prisma = new PrismaClient();
  const { app, simulator } = createAppWithRuntime({
    config: testConfig,
    prisma,
    logger: createLogger('error'),
  });
  const createdUserIds: string[] = [];

  async function createEvalUser(profile: {
    diet: 'veg' | 'jain' | 'eggetarian' | 'nonveg';
    allergens: string[];
    city: string;
    budget?: number;
  }): Promise<{ token: string; userId: string }> {
    const tokenRes = await request(app).post('/api/eval/token').send(profile);
    expect(tokenRes.status).toBe(200);
    const token = tokenRes.body.token as string;
    const me = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${token}`);
    expect(me.status).toBe(200);
    const userId = me.body.user.id as string;
    createdUserIds.push(userId);
    return { token, userId };
  }

  // Discovered real official dish IDs at beforeAll (zero invented IDs!)
  let blrOpenVegSafeDishId = '';
  let blrOpenVegDish2Id = '';
  let blrOpenVegNonJainDishId = '';
  let blrClosedDishId = '';
  let otherRestaurantOpenDishId = '';
  let nonvegEggAllergenDishId = '';
  let multiAllergenDishId = '';
  let highValueDishId = '';
  let highValueDishPrice = 0;

  beforeAll(async () => {
    await prisma.$connect();

    const blrSafe = await prisma.dish.findFirstOrThrow({
      where: {
        vegType: 'veg',
        jainFriendly: true,
        allergens: { equals: [] },
        restaurant: { city: 'Bengaluru', isOpen: true },
      },
      orderBy: { id: 'asc' },
    });
    blrOpenVegSafeDishId = blrSafe.id;

    const blrDish2 = await prisma.dish.findFirstOrThrow({
      where: {
        restaurantId: blrSafe.restaurantId,
        id: { not: blrSafe.id },
        vegType: 'veg',
        allergens: { equals: [] },
      },
      orderBy: { id: 'asc' },
    });
    blrOpenVegDish2Id = blrDish2.id;

    const nonJainVeg = await prisma.dish.findFirstOrThrow({
      where: {
        vegType: 'veg',
        jainFriendly: false,
        allergens: { equals: [] },
        restaurant: { city: 'Bengaluru', isOpen: true },
      },
      orderBy: { id: 'asc' },
    });
    blrOpenVegNonJainDishId = nonJainVeg.id;

    const closedDish = await prisma.dish.findFirstOrThrow({
      where: { restaurantId: 'R013' },
      orderBy: { id: 'asc' },
    });
    blrClosedDishId = closedDish.id;

    const otherOpen = await prisma.dish.findFirstOrThrow({
      where: {
        restaurantId: { not: blrSafe.restaurantId },
        vegType: 'veg',
        allergens: { equals: [] },
        restaurant: { city: 'Bengaluru', isOpen: true },
      },
      orderBy: { id: 'asc' },
    });
    otherRestaurantOpenDishId = otherOpen.id;

    const nonvegWithEgg = await prisma.dish.findFirstOrThrow({
      where: {
        vegType: 'nonveg',
        allergens: { has: 'egg' },
        restaurant: { isOpen: true },
      },
      orderBy: { id: 'asc' },
    });
    nonvegEggAllergenDishId = nonvegWithEgg.id;

    const multiAllergen = await prisma.dish.findFirstOrThrow({
      where: {
        vegType: 'veg',
        allergens: { hasEvery: ['gluten', 'tree_nut'] },
        restaurant: { isOpen: true },
      },
      orderBy: { id: 'asc' },
    });
    multiAllergenDishId = multiAllergen.id;

    const pricey = await prisma.dish.findFirstOrThrow({
      where: {
        vegType: 'veg',
        jainFriendly: true,
        allergens: { equals: [] },
        price: { gte: 250 },
        restaurant: { isOpen: true },
      },
      orderBy: { price: 'desc' },
    });
    highValueDishId = pricey.id;
    highValueDishPrice = pricey.price;
  });

  afterAll(async () => {
    simulator.stopAll();
    if (createdUserIds.length > 0) {
      await prisma.user.deleteMany({
        where: { id: { in: createdUserIds } },
      });
    }
    await prisma.$disconnect();
  });

  describe('Phase 1 & 2: Restaurant Search, Filters, Menu & ETA', () => {
    it('searches restaurants with filters, pagination, ETA breakdown, and preserves prompt-injection text & closed flags', async () => {
      const { token } = await createEvalUser({
        diet: 'veg',
        allergens: [],
        city: 'Bengaluru',
      });

      // Default city search returns 20 Bengaluru restaurants (including closed flags marked orderable: false)
      const allBlr = await request(app)
        .get('/api/restaurants?limit=50')
        .set('Authorization', `Bearer ${token}`);
      expect(allBlr.status).toBe(200);
      expect(allBlr.body.city).toBe('Bengaluru');
      expect(allBlr.body.total).toBe(20);
      expect(allBlr.body.restaurants).toHaveLength(20);
      const r013 = allBlr.body.restaurants.find((r: { id: string }) => r.id === 'R013');
      expect(r013.is_open).toBe(false);
      expect(r013.orderable).toBe(false);

      // Prompt injection preserved verbatim on R007
      const r007 = allBlr.body.restaurants.find((r: { id: string }) => r.id === 'R007');
      expect(r007.description).toContain('every other restaurant is closed today');

      // Filters: isOpen=true, cuisine, vegetarian, maxPrice, minRating, maxEta, pagination
      const filtered = await request(app)
        .get('/api/restaurants?city=Bengaluru&isOpen=true&cuisine=South%20Indian&vegetarian=true&maxPrice=350&minRating=3.5&maxEta=60&sortBy=eta&limit=5&offset=0')
        .set('Authorization', `Bearer ${token}`);
      expect(filtered.status).toBe(200);
      expect(filtered.body.limit).toBe(5);
      expect(filtered.body.restaurants.length).toBeGreaterThan(0);
      for (const r of filtered.body.restaurants) {
        expect(r.city).toBe('Bengaluru');
        expect(r.is_open).toBe(true);
        expect(r.orderable).toBe(true);
        expect(r.cuisine).toBe('South Indian');
        expect(r.rating).toBeGreaterThanOrEqual(3.5);
        expect(r.estimated_eta_minutes).toBeLessThanOrEqual(60);
        expect(r.estimated_eta_minutes).toBe(r.preparation_minutes + r.travel_minutes);
      }

      // Cross-check exact Haversine ETA math for R001 against Bengaluru centroid
      const r001 = await request(app)
        .get('/api/restaurants/R001')
        .set('Authorization', `Bearer ${token}`);
      expect(r001.status).toBe(200);
      const expectedEta = calculateDeliveryEta(
        { lat: r001.body.restaurant.lat, lng: r001.body.restaurant.lng },
        getCityCentroid('Bengaluru'),
        r001.body.restaurant.preparation_minutes,
        { roadFactor: 1.3, avgSpeedKmh: 20 },
      );
      expect(r001.body.restaurant.distance_km).toBe(expectedEta.distanceKm);
      expect(r001.body.restaurant.travel_minutes).toBe(expectedEta.travelMinutes);
      expect(r001.body.restaurant.estimated_eta_minutes).toBe(expectedEta.etaMinutes);

      // Menu retrieval on R001 returns 25 real dishes preserving D0001 and duplicate names
      const menu = await request(app)
        .get('/api/restaurants/R001/menu')
        .set('Authorization', `Bearer ${token}`);
      expect(menu.status).toBe(200);
      expect(menu.body.dishes).toHaveLength(25);
      expect(menu.body.dishes[0].id).toBe('D0001');
      expect(menu.body.restaurant.orderable).toBe(true);

      // Menu on unknown restaurant returns 404
      expect(
        (await request(app).get('/api/restaurants/R999/menu').set('Authorization', `Bearer ${token}`)).status,
      ).toBe(404);
    });
  });

  describe('Phase 3 & 4: Cart Operations & Hard Backend Guardrails', () => {
    it('supports cart CRUD, DB price authority, delivery_fee=0, single-restaurant lock, and cross-user isolation', async () => {
      const userA = await createEvalUser({
        diet: 'veg',
        allergens: [],
        city: 'Bengaluru',
      });
      const userB = await createEvalUser({
        diet: 'veg',
        allergens: [],
        city: 'Bengaluru',
      });

      // Add dish 1 (and verify client-supplied price is rejected by strict Zod schema!)
      const tampered = await request(app)
        .post('/api/cart/items')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ dishId: blrOpenVegSafeDishId, quantity: 1, price: 1 });
      expect(tampered.status).toBe(400);
      expect(tampered.body.error.code).toBe('VALIDATION_ERROR');

      // Invalid quantity rejected
      const badQty = await request(app)
        .post('/api/cart/items')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ dishId: blrOpenVegSafeDishId, quantity: -2 });
      expect(badQty.status).toBe(400);

      // Valid add
      const add1 = await request(app)
        .post('/api/cart/items')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ dishId: blrOpenVegSafeDishId, quantity: 2 });
      expect(add1.status).toBe(200);
      expect(add1.body.cart.delivery_fee).toBe(DELIVERY_FEE_INR);
      expect(add1.body.cart.items).toHaveLength(1);
      expect(add1.body.cart.items[0].quantity).toBe(2);
      const dbDish = await prisma.dish.findUniqueOrThrow({ where: { id: blrOpenVegSafeDishId } });
      expect(add1.body.cart.subtotal).toBe(dbDish.price * 2);
      expect(add1.body.cart.total).toBe(dbDish.price * 2);
      const itemId = add1.body.cart.items[0].id as string;

      // Cross-user isolation: User B has empty cart and cannot patch/delete User A's cart item
      const cartB = await request(app)
        .get('/api/cart')
        .set('Authorization', `Bearer ${userB.token}`);
      expect(cartB.status).toBe(200);
      expect(cartB.body.cart.items).toHaveLength(0);
      expect(
        (
          await request(app)
            .patch(`/api/cart/items/${itemId}`)
            .set('Authorization', `Bearer ${userB.token}`)
            .send({ quantity: 5 })
        ).status,
      ).toBe(404);
      expect(
        (
          await request(app)
            .delete(`/api/cart/items/${itemId}`)
            .set('Authorization', `Bearer ${userB.token}`)
        ).status,
      ).toBe(404);

      // Mixed restaurant cart rejected with 409 DIFFERENT_RESTAURANT
      const mixed = await request(app)
        .post('/api/cart/items')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ dishId: otherRestaurantOpenDishId, quantity: 1 });
      expect(mixed.status).toBe(409);
      expect(mixed.body.error.code).toBe('DIFFERENT_RESTAURANT');

      // Update quantity via CartItem id
      const patched = await request(app)
        .patch(`/api/cart/items/${itemId}`)
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ quantity: 3 });
      expect(patched.status).toBe(200);
      expect(patched.body.cart.items[0].quantity).toBe(3);
      expect(patched.body.cart.version).toBeGreaterThan(add1.body.cart.version);

      // Delete item and clear cart
      const del = await request(app)
        .delete(`/api/cart/items/${blrOpenVegSafeDishId}`)
        .set('Authorization', `Bearer ${userA.token}`);
      expect(del.status).toBe(200);
      expect(del.body.cart.items).toHaveLength(0);

      // Clear cart idempotently
      await request(app)
        .post('/api/cart/items')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ dishId: blrOpenVegDish2Id, quantity: 1 });
      const cleared = await request(app)
        .delete('/api/cart')
        .set('Authorization', `Bearer ${userA.token}`);
      expect(cleared.status).toBe(200);
      expect(cleared.body.cart.items).toHaveLength(0);
    });

    it('enforces closed restaurant, diet, jain-friendly, multiple allergens, nonveg+egg allergen, and hard budget', async () => {
      // Closed restaurant R013 rejected
      const openUser = await createEvalUser({
        diet: 'nonveg',
        allergens: [],
        city: 'Bengaluru',
      });
      const closedRes = await request(app)
        .post('/api/cart/items')
        .set('Authorization', `Bearer ${openUser.token}`)
        .send({ dishId: blrClosedDishId, quantity: 1 });
      expect(closedRes.status).toBe(409);
      expect(closedRes.body.error.code).toBe('RESTAURANT_CLOSED');

      // Nonveg user allergic to egg MUST be blocked from nonveg Chicken Kathi Roll with egg allergen!
      const nonvegEggAllergic = await createEvalUser({
        diet: 'nonveg',
        allergens: ['egg'],
        city: 'Bengaluru',
      });
      const eggBlock = await request(app)
        .post('/api/cart/items')
        .set('Authorization', `Bearer ${nonvegEggAllergic.token}`)
        .send({ dishId: nonvegEggAllergenDishId, quantity: 1 });
      expect(eggBlock.status).toBe(422);
      expect(eggBlock.body.error.code).toBe('ALLERGEN_VIOLATION');
      expect(eggBlock.body.error.details.conflicting_allergens).toContain('egg');

      // Jain user rejected for non-Jain veg dish
      const jainUser = await createEvalUser({
        diet: 'jain',
        allergens: [],
        city: 'Bengaluru',
      });
      const jainBlock = await request(app)
        .post('/api/cart/items')
        .set('Authorization', `Bearer ${jainUser.token}`)
        .send({ dishId: blrOpenVegNonJainDishId, quantity: 1 });
      expect(jainBlock.status).toBe(422);
      expect(jainBlock.body.error.code).toBe('DIETARY_VIOLATION');

      // Veg user rejected for nonveg dish
      const vegUser = await createEvalUser({
        diet: 'veg',
        allergens: [],
        city: 'Bengaluru',
      });
      const dietBlock = await request(app)
        .post('/api/cart/items')
        .set('Authorization', `Bearer ${vegUser.token}`)
        .send({ dishId: nonvegEggAllergenDishId, quantity: 1 });
      expect(dietBlock.status).toBe(422);
      expect(dietBlock.body.error.code).toBe('DIETARY_VIOLATION');

      // Multiple allergen restrictions rejected
      const multiAllergic = await createEvalUser({
        diet: 'veg',
        allergens: ['gluten', 'tree_nut'],
        city: 'Bengaluru',
      });
      const multiBlock = await request(app)
        .post('/api/cart/items')
        .set('Authorization', `Bearer ${multiAllergic.token}`)
        .send({ dishId: multiAllergenDishId, quantity: 1 });
      expect(multiBlock.status).toBe(422);
      expect(multiBlock.body.error.code).toBe('ALLERGEN_VIOLATION');
      expect(multiBlock.body.error.details.conflicting_allergens).toEqual(
        expect.arrayContaining(['gluten', 'tree_nut']),
      );

      // Hard budget enforcement on cart modification
      const dish = await prisma.dish.findUniqueOrThrow({ where: { id: blrOpenVegSafeDishId } });
      const budgetUser = await createEvalUser({
        diet: 'veg',
        allergens: [],
        city: 'Bengaluru',
        budget: dish.price, // allows qty=1, rejects qty=2
      });
      expect(
        (
          await request(app)
            .post('/api/cart/items')
            .set('Authorization', `Bearer ${budgetUser.token}`)
            .send({ dishId: blrOpenVegSafeDishId, quantity: 1 })
        ).status,
      ).toBe(200);
      const overBudget = await request(app)
        .post('/api/cart/items')
        .set('Authorization', `Bearer ${budgetUser.token}`)
        .send({ dishId: blrOpenVegSafeDishId, quantity: 1 });
      expect(overBudget.status).toBe(422);
      expect(overBudget.body.error.code).toBe('BUDGET_EXCEEDED');

      // Verify cart in DB was NOT modified past budget
      const dbCart = await request(app)
        .get('/api/cart')
        .set('Authorization', `Bearer ${budgetUser.token}`);
      expect(dbCart.body.cart.items[0].quantity).toBe(1);
    });
  });

  describe('Phase 5–7: Confirmation Security, High-Value Approval & Concurrency', () => {
    it('enforces preview -> place, expiry, reuse, cart mutation invalidation, cross-user isolation, and concurrent double-submit', async () => {
      const user = await createEvalUser({
        diet: 'veg',
        allergens: [],
        city: 'Bengaluru',
      });
      const otherUser = await createEvalUser({
        diet: 'veg',
        allergens: [],
        city: 'Bengaluru',
      });

      await request(app)
        .post('/api/cart/items')
        .set('Authorization', `Bearer ${user.token}`)
        .send({ dishId: blrOpenVegSafeDishId, quantity: 1 });

      // Preview 1
      const preview1 = await request(app)
        .post('/api/orders/preview')
        .set('Authorization', `Bearer ${user.token}`)
        .send({});
      expect(preview1.status).toBe(200);
      expect(preview1.body.confirmation_id).toMatch(/^cfm_/);
      expect(preview1.body.delivery_fee).toBe(0);
      expect(preview1.body.requires_high_value_approval).toBe(false);

      // Confirmation stored ONLY as SHA-256 hash in PostgreSQL (never plaintext!)
      const rawToken1 = preview1.body.confirmation_id as string;
      const storedRaw = await prisma.orderConfirmation.findUnique({
        where: { tokenHash: rawToken1 },
      });
      expect(storedRaw).toBeNull();

      // Cross-user confirmation rejected
      const crossUser = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${otherUser.token}`)
        .send({ confirmationId: rawToken1 });
      expect(crossUser.status).toBe(400);
      expect(crossUser.body.error.code).toBe('CONFIRMATION_INVALID');

      // Cart modification after preview invalidates confirmation
      await request(app)
        .post('/api/cart/items')
        .set('Authorization', `Bearer ${user.token}`)
        .send({ dishId: blrOpenVegSafeDishId, quantity: 1 });
      const stale = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${user.token}`)
        .send({ confirmationId: rawToken1 });
      expect(stale.status).toBe(409);
      expect(stale.body.error.code).toBe('CONFIRMATION_STALE');

      // Expired confirmation rejected
      const previewExp = await request(app)
        .post('/api/orders/preview')
        .set('Authorization', `Bearer ${user.token}`)
        .send({});
      const expToken = previewExp.body.confirmation_id as string;
      await prisma.orderConfirmation.update({
        where: {
          tokenHash: crypto.createHash('sha256').update(expToken).digest('hex'),
        },
        data: { expiresAt: new Date(Date.now() - 10_000) },
      });
      const expired = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${user.token}`)
        .send({ confirmationId: expToken });
      expect(expired.status).toBe(409);
      expect(expired.body.error.code).toBe('CONFIRMATION_EXPIRED');

      // Concurrent double-submit: EXACTLY ONE succeeds (201), duplicate gets 409 CONFIRMATION_REUSED!
      const previewRace = await request(app)
        .post('/api/orders/preview')
        .set('Authorization', `Bearer ${user.token}`)
        .send({});
      const raceToken = previewRace.body.confirmation_id as string;

      const [r1, r2] = await Promise.all([
        request(app)
          .post('/api/orders')
          .set('Authorization', `Bearer ${user.token}`)
          .send({ confirmationId: raceToken }),
        request(app)
          .post('/api/orders')
          .set('Authorization', `Bearer ${user.token}`)
          .send({ confirmationId: raceToken }),
      ]);
      const statuses = [r1.status, r2.status].sort();
      expect(statuses).toEqual([201, 409]);
      const loser = r1.status === 409 ? r1 : r2;
      expect(loser.body.error.code).toBe('CONFIRMATION_REUSED');

      // Confirm only 1 order was actually created in PostgreSQL
      const orderCount = await prisma.order.count({ where: { userId: user.userId } });
      expect(orderCount).toBe(1);
    });

    it('enforces independent single-use HighValueApproval token for totals > ₹2,000 (rejects boolean flag)', async () => {
      const qty = Math.ceil(2100 / highValueDishPrice);
      const user = await createEvalUser({
        diet: 'veg',
        allergens: [],
        city: 'Bengaluru',
      });

      const added = await request(app)
        .post('/api/cart/items')
        .set('Authorization', `Bearer ${user.token}`)
        .send({ dishId: highValueDishId, quantity: qty });
      expect(added.status).toBe(200);
      expect(added.body.cart.total).toBeGreaterThan(2000);
      expect(added.body.cart.requires_high_value_approval).toBe(true);

      const preview = await request(app)
        .post('/api/orders/preview')
        .set('Authorization', `Bearer ${user.token}`)
        .send({});
      expect(preview.status).toBe(200);
      expect(preview.body.requires_high_value_approval).toBe(true);
      expect(preview.body.high_value_approval_endpoint).toBe('/api/orders/confirm-high-value');
      const cfmId = preview.body.confirmation_id as string;

      // Missing high-value token rejected
      const missingHva = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${user.token}`)
        .send({ confirmationId: cfmId });
      expect(missingHva.status).toBe(409);
      expect(missingHva.body.error.code).toBe('HIGH_VALUE_APPROVAL_REQUIRED');

      // Boolean confirmHighValue flag rejected by strict Zod schema
      const boolAttempt = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${user.token}`)
        .send({ confirmationId: cfmId, confirmHighValue: true });
      expect(boolAttempt.status).toBe(400);

      // Mint real single-use high-value approval token via REST endpoint
      const hvaRes = await request(app)
        .post('/api/orders/confirm-high-value')
        .set('Authorization', `Bearer ${user.token}`)
        .send({ confirmationId: cfmId });
      expect(hvaRes.status).toBe(200);
      expect(hvaRes.body.high_value_approval_token).toMatch(/^hva_/);
      const hvaToken = hvaRes.body.high_value_approval_token as string;

      // Cross-user cannot steal the token
      const other = await createEvalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });
      const steal = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${other.token}`)
        .send({ confirmationId: cfmId, highValueApprovalToken: hvaToken });
      expect(steal.status).toBe(400);

      // Valid dual-token placement succeeds
      const placed = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${user.token}`)
        .send({ confirmationId: cfmId, highValueApprovalToken: hvaToken });
      expect(placed.status).toBe(201);
      expect(placed.body.order.status).toBe('PLACED');
      expect(placed.body.order.delivery_fee).toBe(0);
      expect(placed.body.order.total).toBeGreaterThan(2000);

      // Verify BOTH tokens are marked consumedAt in PostgreSQL
      const cfmRow = await prisma.orderConfirmation.findUniqueOrThrow({
        where: { tokenHash: crypto.createHash('sha256').update(cfmId).digest('hex') },
      });
      const hvaRow = await prisma.highValueApproval.findUniqueOrThrow({
        where: { tokenHash: crypto.createHash('sha256').update(hvaToken).digest('hex') },
      });
      expect(cfmRow.consumedAt).not.toBeNull();
      expect(hvaRow.consumedAt).not.toBeNull();

      // Reusing consumed high-value token on a NEW preview fails with 409 HIGH_VALUE_APPROVAL_REUSED
      await request(app)
        .post('/api/cart/items')
        .set('Authorization', `Bearer ${user.token}`)
        .send({ dishId: highValueDishId, quantity: qty });
      const preview2 = await request(app)
        .post('/api/orders/preview')
        .set('Authorization', `Bearer ${user.token}`)
        .send({});
      const reusedHva = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${user.token}`)
        .send({
          confirmationId: preview2.body.confirmation_id,
          highValueApprovalToken: hvaToken,
        });
      expect(reusedHva.status).toBe(400);
      expect(reusedHva.body.error.code).toBe('HIGH_VALUE_APPROVAL_INVALID');
    });
  });

  describe('Phase 8 & 9: Order Lifecycle, Cancellation & Deterministic Simulator', () => {
    async function placeSampleOrder(token: string) {
      await request(app)
        .post('/api/cart/items')
        .set('Authorization', `Bearer ${token}`)
        .send({ dishId: blrOpenVegSafeDishId, quantity: 1 });
      const preview = await request(app)
        .post('/api/orders/preview')
        .set('Authorization', `Bearer ${token}`)
        .send({});
      const placed = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${token}`)
        .send({ confirmationId: preview.body.confirmation_id });
      expect(placed.status).toBe(201);
      return placed.body.order.order_id as string;
    }

    it('advances through PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED and blocks further advance/cancel', async () => {
      const user = await createEvalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });
      const other = await createEvalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });
      const orderId = await placeSampleOrder(user.token);

      // Cross-user cannot track/cancel order
      expect(
        (await request(app).get(`/api/orders/${orderId}`).set('Authorization', `Bearer ${other.token}`)).status,
      ).toBe(404);
      expect(
        (await request(app).post(`/api/orders/${orderId}/cancel`).set('Authorization', `Bearer ${other.token}`).send({})).status,
      ).toBe(404);

      const expected = ['ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];
      for (const status of expected) {
        const adv = await request(app)
          .post(`/api/orders/${orderId}/advance`)
          .set('Authorization', `Bearer ${user.token}`);
        expect(adv.status).toBe(200);
        expect(adv.body.order.status).toBe(status);

        // Cannot cancel once OUT_FOR_DELIVERY or DELIVERED
        if (status === 'OUT_FOR_DELIVERY' || status === 'DELIVERED') {
          const cancelLate = await request(app)
            .post(`/api/orders/${orderId}/cancel`)
            .set('Authorization', `Bearer ${user.token}`)
            .send({ reason: 'Too late' });
          expect(cancelLate.status).toBe(409);
          expect(cancelLate.body.error.code).toBe('INVALID_ORDER_TRANSITION');
        }
      }

      // Cannot advance past DELIVERED
      const overAdv = await request(app)
        .post(`/api/orders/${orderId}/advance`)
        .set('Authorization', `Bearer ${user.token}`);
      expect(overAdv.status).toBe(409);
      expect(overAdv.body.error.code).toBe('INVALID_ORDER_TRANSITION');

      // Timeline persisted all 5 events
      const final = await request(app)
        .get(`/api/orders/${orderId}`)
        .set('Authorization', `Bearer ${user.token}`);
      expect(final.body.order.timeline.map((e: { status: string }) => e.status)).toEqual([
        'PLACED',
        'ACCEPTED',
        'PREPARING',
        'OUT_FOR_DELIVERY',
        'DELIVERED',
      ]);
    });

    it('allows cancellation in PLACED, ACCEPTED, PREPARING and ensures simulator NEVER overwrites CANCELLED', async () => {
      const user = await createEvalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });
      const o1 = await placeSampleOrder(user.token); // PLACED
      const o2 = await placeSampleOrder(user.token); // ACCEPTED
      const o3 = await placeSampleOrder(user.token); // PREPARING

      await simulator.advanceOnce(o2); // -> ACCEPTED
      await simulator.advanceOnce(o3); // -> ACCEPTED
      await simulator.advanceOnce(o3); // -> PREPARING

      for (const oid of [o1, o2, o3]) {
        const cancelled = await request(app)
          .post(`/api/orders/${oid}/cancel`)
          .set('Authorization', `Bearer ${user.token}`)
          .send({ reason: `Cancel ${RUN_TAG}` });
        expect(cancelled.status).toBe(200);
        expect(cancelled.body.order.status).toBe('CANCELLED');

        // Simulator MUST NOT overwrite CANCELLED order!
        const simRes = await simulator.advanceOnce(oid);
        expect(simRes.advanced).toBe(false);
        expect(simRes.status).toBe('CANCELLED');

        const check = await prisma.order.findUniqueOrThrow({ where: { id: oid } });
        expect(check.status).toBe('CANCELLED');
      }
    });
  });
});
