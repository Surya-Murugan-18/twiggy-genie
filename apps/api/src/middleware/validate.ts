import type { NextFunction, Request, Response } from 'express';
import { ZodError, type ZodTypeAny } from '@twiggy/validation';
import { ERROR_CODES } from '@twiggy/shared';
import { AppError } from '../lib/errors.js';

export function validateBody<TSchema extends ZodTypeAny>(schema: TSchema) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    try {
      req.body = schema.parse(req.body);
      next();
    } catch (err) {
      if (err instanceof ZodError) {
        next(
          new AppError(
            ERROR_CODES.VALIDATION_ERROR,
            400,
            'Request body validation failed.',
            {
              issues: err.issues.map((issue) => ({
                path: issue.path.join('.'),
                message: issue.message,
              })),
            },
          ),
        );
        return;
      }
      next(err);
    }
  };
}
