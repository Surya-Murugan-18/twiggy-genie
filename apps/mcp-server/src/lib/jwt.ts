import jwt from 'jsonwebtoken';
import type { UserRole } from '@twiggy/shared';
import type { McpConfig } from '../config.js';

export interface VerifiedMcpAuth {
  userId: string;
  role: UserRole;
  bearerToken: string;
}

interface RawClaims {
  sub?: unknown;
  role?: unknown;
}

export class McpAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'McpAuthError';
  }
}

/**
 * Extracts and verifies the Bearer JWT without touching PostgreSQL.
 * Identity is strictly derived from verified JWT `sub`.
 * Downstream Commerce API re-verifies the token and confirms user existence.
 */
export function verifyBearerHeader(
  header: string | undefined,
  config: Pick<McpConfig, 'jwtSecret' | 'jwtIssuer' | 'jwtAudience'>,
): VerifiedMcpAuth {
  if (!header) {
    throw new McpAuthError('Missing Authorization header.');
  }

  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match || !match[1]) {
    throw new McpAuthError('Authorization header must use Bearer scheme.');
  }

  const bearerToken = match[1].trim();
  if (!bearerToken) {
    throw new McpAuthError('Bearer token is empty.');
  }

  try {
    const decoded = jwt.verify(bearerToken, config.jwtSecret, {
      algorithms: ['HS256'],
      issuer: config.jwtIssuer,
      audience: config.jwtAudience,
    });

    if (typeof decoded === 'string') {
      throw new McpAuthError('Invalid access token payload.');
    }

    const claims = decoded as RawClaims;
    if (typeof claims.sub !== 'string' || claims.sub.trim().length === 0) {
      throw new McpAuthError('Access token is missing subject claim.');
    }
    if (claims.role !== 'USER' && claims.role !== 'EVAL') {
      throw new McpAuthError('Access token has invalid role claim.');
    }

    return {
      userId: claims.sub,
      role: claims.role,
      bearerToken,
    };
  } catch (err) {
    if (err instanceof McpAuthError) throw err;
    throw new McpAuthError('Invalid or expired access token.');
  }
}
