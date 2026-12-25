import jwt from 'jsonwebtoken';
import { ERROR_CODES, type UserRole } from '@twiggy/shared';
import type { AppConfig } from '../config.js';
import { AppError } from './errors.js';

export interface AccessTokenClaims {
  sub: string;
  role: UserRole;
  iat?: number;
  exp?: number;
  iss?: string;
  aud?: string | string[];
}

export interface VerifiedAuth {
  userId: string;
  role: UserRole;
}

export function signAccessToken(
  userId: string,
  role: UserRole,
  config: Pick<AppConfig, 'jwtSecret' | 'jwtIssuer' | 'jwtAudience' | 'jwtExpiresIn'>,
): string {
  return jwt.sign({ role }, config.jwtSecret, {
    algorithm: 'HS256',
    subject: userId,
    issuer: config.jwtIssuer,
    audience: config.jwtAudience,
    expiresIn: config.jwtExpiresIn as jwt.SignOptions['expiresIn'],
  });
}

export function verifyAccessToken(
  token: string,
  config: Pick<AppConfig, 'jwtSecret' | 'jwtIssuer' | 'jwtAudience'>,
): VerifiedAuth {
  try {
    const decoded = jwt.verify(token, config.jwtSecret, {
      algorithms: ['HS256'],
      issuer: config.jwtIssuer,
      audience: config.jwtAudience,
    });

    if (typeof decoded === 'string') {
      throw new AppError(ERROR_CODES.UNAUTHORIZED, 401, 'Invalid access token payload.');
    }

    const claims = decoded as AccessTokenClaims;
    if (typeof claims.sub !== 'string' || claims.sub.trim().length === 0) {
      throw new AppError(ERROR_CODES.UNAUTHORIZED, 401, 'Access token is missing subject.');
    }
    if (claims.role !== 'USER' && claims.role !== 'EVAL') {
      throw new AppError(ERROR_CODES.UNAUTHORIZED, 401, 'Access token has invalid role.');
    }

    return { userId: claims.sub, role: claims.role };
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(ERROR_CODES.UNAUTHORIZED, 401, 'Invalid or expired access token.');
  }
}
