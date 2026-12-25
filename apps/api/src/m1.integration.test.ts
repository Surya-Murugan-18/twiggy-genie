import crypto from 'node:crypto';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@twiggy/database';
import { getCityCentroid } from '@twiggy/shared';
import { createApp } from './app.js';
import type { AppConfig } from './config.js';
import { createLogger, redactSensitive } from './lib/logger.js';

const hasDbUrl = Boolean(process.env.DATABASE_URL);

const TEST_JWT_SECRET = 'm1-test-jwt-secret-key-at-least-32-chars-long!';
const RUN_TAG = crypto.randomUUID().slice(0, 8);

const testConfig: AppConfig = {
  nodeEnv: 'test',
  port: 0,
  logLevel: 'error',
  databaseUrl: process.env.DATABASE_URL ?? '',
  jwtSecret: TEST_JWT_SECRET,
  jwtIssuer: 'twiggy-genie-test',
  jwtAudience: 'twiggy-genie-test-clients',
  jwtExpiresIn: '1h',
  bcryptRounds: 4, // fast for tests; production default is 10
  corsOrigins: ['http://localhost:5173'],
};

describe('security logger redaction', () => {
  it('redacts passwords, tokens, authorization headers, and delivery addresses', () => {
    const redacted = redactSensitive({
      email: 'a@b.com',
      password: 'secret-password',
      authorization: 'Bearer abc',
      nested: {
        token: 'jwt-value',
        deliveryAddress: '12 MG Road',
        highValueApprovalToken: 'hva_secret',
        safeField: 'hello',
      },
    });
    expect(redacted).toEqual({
      email: 'a@b.com',
      password: '[REDACTED]',
      authorization: '[REDACTED]',
      nested: {
        token: '[REDACTED]',
        deliveryAddress: '[REDACTED]',
        highValueApprovalToken: '[REDACTED]',
        safeField: 'hello',
      },
    });
  });
});

describe.skipIf(!hasDbUrl)('M1 Integration (PostgreSQL + Supertest)', () => {
  const prisma = new PrismaClient();
  const app = createApp({
    config: testConfig,
    prisma,
    logger: createLogger('error'),
  });
  const createdUserIds: string[] = [];

  const trackUser = (id: string) => {
    if (!createdUserIds.includes(id)) createdUserIds.push(id);
  };

  beforeAll(async () => {
    await prisma.$connect();
  });

  afterAll(async () => {
    if (createdUserIds.length > 0) {
      await prisma.user.deleteMany({
        where: { id: { in: createdUserIds } },
      });
    }
    await prisma.$disconnect();
  });

  describe('Foundation & Health', () => {
    it('GET /health reports connected database and security headers', async () => {
      const res = await request(app).get('/health');
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('ok');
      expect(res.body.db).toBe('connected');
      expect(res.headers['x-request-id']).toMatch(/^req_/);
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['x-powered-by']).toBeUndefined();
    });

    it('returns 404 JSON envelope for unknown routes and respects CORS allowlist', async () => {
      const res = await request(app)
        .get('/api/does-not-exist')
        .set('Origin', 'http://localhost:5173');
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
      expect(res.headers['access-control-allow-origin']).toBe('http://localhost:5173');

      const blocked = await request(app)
        .get('/health')
        .set('Origin', 'https://evil.example.com');
      expect(blocked.headers['access-control-allow-origin']).toBeUndefined();
    });
  });

  describe('Authentication', () => {
    const email = `m1-auth-${RUN_TAG}@example.com`;
    const password = 'StrongPassword123!';
    let userId = '';
    let accessToken = '';

    it('POST /api/auth/signup creates user with bcrypt hash (no plaintext) and returns JWT', async () => {
      const res = await request(app).post('/api/auth/signup').send({
        name: 'Aarav Test',
        email,
        password,
        city: 'Bengaluru',
        deliveryAddress: '12 MG Road, Bengaluru',
        diet: 'veg',
        allergens: ['Peanut', 'peanut'],
        defaultBudget: 600,
      });

      expect(res.status).toBe(201);
      expect(typeof res.body.token).toBe('string');
      expect(res.body.user.email).toBe(email);
      expect(res.body.user.allergens).toEqual(['peanut']);
      expect(res.body.user.defaultBudget).toBe(600);
      expect(res.body.user.passwordHash).toBeUndefined();
      expect(res.body.user.password).toBeUndefined();

      userId = res.body.user.id;
      accessToken = res.body.token;
      trackUser(userId);

      // Verify real PostgreSQL persistence & bcrypt hash
      const dbUser = await prisma.user.findUnique({ where: { id: userId } });
      expect(dbUser).not.toBeNull();
      expect(dbUser!.passwordHash).not.toBe(password);
      expect(dbUser!.passwordHash).toMatch(/^\$2[aby]\$/);
      expect(await bcrypt.compare(password, dbUser!.passwordHash)).toBe(true);
      expect(dbUser!.deliveryLat).toBeCloseTo(getCityCentroid('Bengaluru').lat, 5);
      expect(dbUser!.deliveryLng).toBeCloseTo(getCityCentroid('Bengaluru').lng, 5);
    });

    it('rejects duplicate email registration with 409 CONFLICT', async () => {
      const res = await request(app).post('/api/auth/signup').send({
        name: 'Duplicate User',
        email: email.toUpperCase(),
        password,
        city: 'Bengaluru',
        deliveryAddress: 'Other Address',
      });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('CONFLICT');
    });

    it('rejects invalid email and short password with 400 VALIDATION_ERROR', async () => {
      const badEmail = await request(app).post('/api/auth/signup').send({
        name: 'Bad',
        email: 'not-an-email',
        password,
        city: 'Mumbai',
        deliveryAddress: '1 Marine Drive',
      });
      expect(badEmail.status).toBe(400);
      expect(badEmail.body.error.code).toBe('VALIDATION_ERROR');

      const badPass = await request(app).post('/api/auth/signup').send({
        name: 'Bad',
        email: `short-${RUN_TAG}@example.com`,
        password: '123',
        city: 'Mumbai',
        deliveryAddress: '1 Marine Drive',
      });
      expect(badPass.status).toBe(400);
      expect(badPass.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('POST /api/auth/login succeeds with right password and rejects wrong password', async () => {
      const ok = await request(app).post('/api/auth/login').send({ email, password });
      expect(ok.status).toBe(200);
      expect(typeof ok.body.token).toBe('string');
      expect(ok.body.user.id).toBe(userId);
      expect(ok.body.user.passwordHash).toBeUndefined();

      const wrong = await request(app)
        .post('/api/auth/login')
        .send({ email, password: 'WrongPassword!' });
      expect(wrong.status).toBe(401);
      expect(wrong.body.error.code).toBe('UNAUTHORIZED');
    });

    it('GET /api/auth/me returns authenticated user and rejects bad/expired/wrong-iss/wrong-aud JWTs', async () => {
      const ok = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${accessToken}`);
      expect(ok.status).toBe(200);
      expect(ok.body.user.id).toBe(userId);
      expect(ok.body.user.passwordHash).toBeUndefined();

      const missing = await request(app).get('/api/auth/me');
      expect(missing.status).toBe(401);

      const invalid = await request(app)
        .get('/api/auth/me')
        .set('Authorization', 'Bearer not.a.jwt');
      expect(invalid.status).toBe(401);

      const wrongSecret = jwt.sign({ role: 'USER' }, 'wrong-secret-key-at-least-32-chars-long!', {
        algorithm: 'HS256',
        subject: userId,
        issuer: testConfig.jwtIssuer,
        audience: testConfig.jwtAudience,
        expiresIn: '1h',
      });
      expect(
        (await request(app).get('/api/auth/me').set('Authorization', `Bearer ${wrongSecret}`)).status,
      ).toBe(401);

      const expired = jwt.sign({ role: 'USER' }, TEST_JWT_SECRET, {
        algorithm: 'HS256',
        subject: userId,
        issuer: testConfig.jwtIssuer,
        audience: testConfig.jwtAudience,
        expiresIn: -10,
      });
      expect(
        (await request(app).get('/api/auth/me').set('Authorization', `Bearer ${expired}`)).status,
      ).toBe(401);

      const wrongIss = jwt.sign({ role: 'USER' }, TEST_JWT_SECRET, {
        algorithm: 'HS256',
        subject: userId,
        issuer: 'wrong-issuer',
        audience: testConfig.jwtAudience,
        expiresIn: '1h',
      });
      expect(
        (await request(app).get('/api/auth/me').set('Authorization', `Bearer ${wrongIss}`)).status,
      ).toBe(401);

      const wrongAud = jwt.sign({ role: 'USER' }, TEST_JWT_SECRET, {
        algorithm: 'HS256',
        subject: userId,
        issuer: testConfig.jwtIssuer,
        audience: 'wrong-audience',
        expiresIn: '1h',
      });
      expect(
        (await request(app).get('/api/auth/me').set('Authorization', `Bearer ${wrongAud}`)).status,
      ).toBe(401);
    });
  });

  describe('User Profiles & Transactional Approval Invalidation', () => {
    it('supports reading/updating own profile, isolates users, rejects invalid inputs, and invalidates pending approvals', async () => {
      const signupA = await request(app).post('/api/auth/signup').send({
        name: 'User A',
        email: `m1-prof-a-${RUN_TAG}@example.com`,
        password: 'StrongPassword123!',
        city: 'Pune',
        deliveryAddress: '1 FC Road, Pune',
        diet: 'veg',
        allergens: ['dairy'],
        defaultBudget: 500,
      });
      const signupB = await request(app).post('/api/auth/signup').send({
        name: 'User B',
        email: `m1-prof-b-${RUN_TAG}@example.com`,
        password: 'StrongPassword123!',
        city: 'Mumbai',
        deliveryAddress: '1 Colaba, Mumbai',
        diet: 'nonveg',
        allergens: [],
      });
      const userAId = signupA.body.user.id as string;
      const userBId = signupB.body.user.id as string;
      const tokenA = signupA.body.token as string;
      trackUser(userAId);
      trackUser(userBId);

      // Unauthenticated rejected
      expect((await request(app).get('/api/profile')).status).toBe(401);
      expect((await request(app).patch('/api/profile').send({ name: 'Nope' })).status).toBe(401);

      // Retrieve own profile
      const getA = await request(app)
        .get('/api/profile')
        .set('Authorization', `Bearer ${tokenA}`);
      expect(getA.status).toBe(200);
      expect(getA.body.user.id).toBe(userAId);

      // Reject invalid city, negative budget, and arbitrary userId injection
      expect(
        (
          await request(app)
            .patch('/api/profile')
            .set('Authorization', `Bearer ${tokenA}`)
            .send({ city: 'Atlantis' })
        ).status,
      ).toBe(400);
      expect(
        (
          await request(app)
            .patch('/api/profile')
            .set('Authorization', `Bearer ${tokenA}`)
            .send({ defaultBudget: -100 })
        ).status,
      ).toBe(400);
      expect(
        (
          await request(app)
            .patch('/api/profile')
            .set('Authorization', `Bearer ${tokenA}`)
            .send({ userId: userBId, name: 'Hijack' })
        ).status,
      ).toBe(400);

      // Seed active Cart, OrderConfirmation, and HighValueApproval for BOTH users
      const cartA = await prisma.cart.create({ data: { userId: userAId, version: 1 } });
      const cartB = await prisma.cart.create({ data: { userId: userBId, version: 1 } });
      const future = new Date(Date.now() + 5 * 60 * 1000);
      const cfmA = await prisma.orderConfirmation.create({
        data: {
          tokenHash: `hash_cfm_a_${RUN_TAG}`,
          userId: userAId,
          cartId: cartA.id,
          cartVersion: 1,
          restaurantId: 'R001',
          subtotalInr: 2500,
          deliveryFeeInr: 0,
          totalInr: 2500,
          etaMinutes: 25,
          requiresHighValueApproval: true,
          cartSnapshotHash: 'snap-a',
          expiresAt: future,
        },
      });
      const hvaA = await prisma.highValueApproval.create({
        data: {
          tokenHash: `hash_hva_a_${RUN_TAG}`,
          userId: userAId,
          confirmationId: cfmA.id,
          cartVersion: 1,
          totalInr: 2500,
          cartSnapshotHash: 'snap-a',
          expiresAt: future,
        },
      });
      const cfmB = await prisma.orderConfirmation.create({
        data: {
          tokenHash: `hash_cfm_b_${RUN_TAG}`,
          userId: userBId,
          cartId: cartB.id,
          cartVersion: 1,
          restaurantId: 'R001',
          subtotalInr: 2500,
          deliveryFeeInr: 0,
          totalInr: 2500,
          etaMinutes: 25,
          requiresHighValueApproval: true,
          cartSnapshotHash: 'snap-b',
          expiresAt: future,
        },
      });

      // Non-safety update (name only) must NOT invalidate approvals
      const namePatch = await request(app)
        .patch('/api/profile')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ name: 'User A Renamed' });
      expect(namePatch.status).toBe(200);
      expect((await prisma.orderConfirmation.findUnique({ where: { id: cfmA.id } }))!.invalidatedAt).toBeNull();
      expect((await prisma.highValueApproval.findUnique({ where: { id: hvaA.id } }))!.invalidatedAt).toBeNull();

      // Safety-relevant update (allergens + city) MUST invalidate User A's approvals transactionally
      // while leaving User B's untouched (isolation!)
      const safetyPatch = await request(app)
        .patch('/api/profile')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ city: 'Delhi', allergens: ['dairy', 'peanut'] });
      expect(safetyPatch.status).toBe(200);
      expect(safetyPatch.body.user.city).toBe('Delhi');
      expect(safetyPatch.body.user.deliveryLat).toBeCloseTo(getCityCentroid('Delhi').lat, 5);
      expect(safetyPatch.body.user.allergens).toEqual(['dairy', 'peanut']);

      expect((await prisma.orderConfirmation.findUnique({ where: { id: cfmA.id } }))!.invalidatedAt).not.toBeNull();
      expect((await prisma.highValueApproval.findUnique({ where: { id: hvaA.id } }))!.invalidatedAt).not.toBeNull();
      expect((await prisma.orderConfirmation.findUnique({ where: { id: cfmB.id } }))!.invalidatedAt).toBeNull();

      // User B's profile unchanged
      const dbB = await prisma.user.findUnique({ where: { id: userBId } });
      expect(dbB!.name).toBe('User B');
      expect(dbB!.city).toBe('Mumbai');
    });
  });

  describe('Exact Evaluation Token Contract (POST /api/eval/token)', () => {
    it('returns exact { token } shape, creates fresh user per call, persists profile & city centroid', async () => {
      const res1 = await request(app).post('/api/eval/token').send({
        diet: 'veg',
        allergens: ['Peanut'],
        city: 'Chennai',
        budget: 500,
      });
      const res2 = await request(app).post('/api/eval/token').send({
        diet: 'veg',
        allergens: ['Peanut'],
        city: 'Chennai',
        budget: 500,
      });

      expect(res1.status).toBe(200);
      expect(Object.keys(res1.body)).toEqual(['token']);
      expect(typeof res1.body.token).toBe('string');
      expect(res2.status).toBe(200);
      expect(Object.keys(res2.body)).toEqual(['token']);

      const me1 = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${res1.body.token}`);
      const me2 = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${res2.body.token}`);

      expect(me1.status).toBe(200);
      expect(me2.status).toBe(200);
      expect(me1.body.user.id).not.toBe(me2.body.user.id); // Fresh user every call
      trackUser(me1.body.user.id);
      trackUser(me2.body.user.id);

      expect(me1.body.user.role).toBe('EVAL');
      expect(me1.body.user.diet).toBe('veg');
      expect(me1.body.user.allergens).toEqual(['peanut']);
      expect(me1.body.user.city).toBe('Chennai');
      expect(me1.body.user.defaultBudget).toBe(500);
      expect(me1.body.user.deliveryLat).toBeCloseTo(getCityCentroid('Chennai').lat, 5);
      expect(me1.body.user.deliveryLng).toBeCloseTo(getCityCentroid('Chennai').lng, 5);
    });

    it('supports all four diet values (veg, jain, eggetarian, nonveg)', async () => {
      for (const diet of ['veg', 'jain', 'eggetarian', 'nonveg'] as const) {
        const res = await request(app).post('/api/eval/token').send({
          diet,
          allergens: [],
          city: 'Hyderabad',
        });
        expect(res.status).toBe(200);
        expect(Object.keys(res.body)).toEqual(['token']);

        const me = await request(app)
          .get('/api/auth/me')
          .set('Authorization', `Bearer ${res.body.token}`);
        expect(me.status).toBe(200);
        expect(me.body.user.diet).toBe(diet);
        expect(me.body.user.defaultBudget).toBeNull();
        trackUser(me.body.user.id);
      }
    });

    it('rejects unknown city, missing fields, and invalid diet with 400 VALIDATION_ERROR', async () => {
      const unknownCity = await request(app).post('/api/eval/token').send({
        diet: 'veg',
        allergens: [],
        city: 'Kolkata',
        budget: 400,
      });
      expect(unknownCity.status).toBe(400);
      expect(unknownCity.body.error.code).toBe('VALIDATION_ERROR');

      const missingCity = await request(app).post('/api/eval/token').send({
        diet: 'veg',
        allergens: [],
      });
      expect(missingCity.status).toBe(400);
      expect(missingCity.body.error.code).toBe('VALIDATION_ERROR');

      const invalidDiet = await request(app).post('/api/eval/token').send({
        diet: 'vegan',
        allergens: [],
        city: 'Bengaluru',
      });
      expect(invalidDiet.status).toBe(400);
      expect(invalidDiet.body.error.code).toBe('VALIDATION_ERROR');
    });
  });
});
