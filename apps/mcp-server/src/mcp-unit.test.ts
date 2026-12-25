import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import jwt from 'jsonwebtoken';
import { describe, expect, it } from 'vitest';
import { verifyBearerHeader } from './lib/jwt.js';
import { redactSensitive } from './lib/logger.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const cfg = {
  jwtSecret: 'mcp-unit-test-secret-at-least-32-chars-long!',
  jwtIssuer: 'twiggy-genie-unit',
  jwtAudience: 'twiggy-genie-unit-clients',
};

describe('MCP server architecture & security invariants', () => {
  it('has zero Prisma or database package imports in apps/mcp-server', () => {
    const pkgJson = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, '../package.json'), 'utf8'),
    ) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const allDeps = {
      ...(pkgJson.dependencies ?? {}),
      ...(pkgJson.devDependencies ?? {}),
    };
    expect(allDeps['@prisma/client']).toBeUndefined();
    expect(allDeps['prisma']).toBeUndefined();
    expect(allDeps['@twiggy/database']).toBeUndefined();
  });

  it('redacts bearer tokens, authorization headers, and approval tokens from logs', () => {
    const out = redactSensitive({
      authorization: 'Bearer secret.jwt.token',
      bearerToken: 'secret.jwt.token',
      confirmationId: 'cfm_abc',
      highValueApprovalToken: 'hva_xyz',
      deliveryAddress: '12 MG Road',
      tool: 'place_order',
      ok: true,
    });
    expect(out).toEqual({
      authorization: '[REDACTED]',
      bearerToken: '[REDACTED]',
      confirmationId: '[REDACTED]',
      highValueApprovalToken: '[REDACTED]',
      deliveryAddress: '[REDACTED]',
      tool: 'place_order',
      ok: true,
    });
  });

  it('validates Bearer JWT strictly (scheme, signature, issuer, audience, exp, role)', () => {
    const valid = jwt.sign({ role: 'EVAL' }, cfg.jwtSecret, {
      algorithm: 'HS256',
      subject: 'usr_123',
      issuer: cfg.jwtIssuer,
      audience: cfg.jwtAudience,
      expiresIn: '1h',
    });
    expect(verifyBearerHeader(`Bearer ${valid}`, cfg)).toEqual({
      userId: 'usr_123',
      role: 'EVAL',
      bearerToken: valid,
    });

    expect(() => verifyBearerHeader(undefined, cfg)).toThrow();
    expect(() => verifyBearerHeader('Basic abc', cfg)).toThrow();
    expect(() => verifyBearerHeader('Bearer ', cfg)).toThrow();
    expect(() => verifyBearerHeader('Bearer invalid.jwt.here', cfg)).toThrow();

    const expired = jwt.sign({ role: 'USER' }, cfg.jwtSecret, {
      algorithm: 'HS256',
      subject: 'usr_123',
      issuer: cfg.jwtIssuer,
      audience: cfg.jwtAudience,
      expiresIn: -10,
    });
    expect(() => verifyBearerHeader(`Bearer ${expired}`, cfg)).toThrow();

    const wrongIss = jwt.sign({ role: 'USER' }, cfg.jwtSecret, {
      algorithm: 'HS256',
      subject: 'usr_123',
      issuer: 'other-issuer',
      audience: cfg.jwtAudience,
      expiresIn: '1h',
    });
    expect(() => verifyBearerHeader(`Bearer ${wrongIss}`, cfg)).toThrow();

    const wrongAud = jwt.sign({ role: 'USER' }, cfg.jwtSecret, {
      algorithm: 'HS256',
      subject: 'usr_123',
      issuer: cfg.jwtIssuer,
      audience: 'other-audience',
      expiresIn: '1h',
    });
    expect(() => verifyBearerHeader(`Bearer ${wrongAud}`, cfg)).toThrow();

    const wrongRole = jwt.sign({ role: 'ADMIN' }, cfg.jwtSecret, {
      algorithm: 'HS256',
      subject: 'usr_123',
      issuer: cfg.jwtIssuer,
      audience: cfg.jwtAudience,
      expiresIn: '1h',
    });
    expect(() => verifyBearerHeader(`Bearer ${wrongRole}`, cfg)).toThrow();
  });
});
