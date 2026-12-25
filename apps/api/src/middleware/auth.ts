import type { NextFunction, Request, Response } from 'express';
import type { PrismaClient } from '@twiggy/database';
import { ERROR_CODES } from '@twiggy/shared';
import type { AppConfig } from '../config.js';
import { AppError } from '../lib/errors.js';
import { verifyAccessToken } from '../lib/jwt.js';

export function createAuthMiddleware(config: AppConfig, prisma: PrismaClient) {
  return async (
    req: Request,
    _res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const header = req.header('authorization');
      if (!header) {
        throw new AppError(
          ERROR_CODES.UNAUTHORIZED,
          401,
          'Missing Authorization header.',
        );
      }

      const match = /^Bearer\s+(.+)$/i.exec(header.trim());
      if (!match || !match[1]) {
        throw new AppError(
          ERROR_CODES.UNAUTHORIZED,
          401,
          'Authorization header must use Bearer scheme.',
        );
      }

      const verified = verifyAccessToken(match[1].trim(), config);

      // Verify user still exists in PostgreSQL (rejects tokens for deleted users).
      const userExists = await prisma.user.findUnique({
        where: { id: verified.userId },
        select: { id: true, role: true },
      });
      if (!userExists) {
        throw new AppError(
          ERROR_CODES.UNAUTHORIZED,
          401,
          'Authenticated user no longer exists.',
        );
      }

      // Derive identity exclusively from verified JWT sub & DB record.
      req.auth = {
        userId: userExists.id,
        role: userExists.role,
      };
      next();
    } catch (err) {
      next(err);
    }
  };
}
