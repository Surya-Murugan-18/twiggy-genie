import type { NextFunction, Request, Response } from 'express';
import { ERROR_CODES, type ApiErrorBody } from '@twiggy/shared';
import { AppError } from '../lib/errors.js';
import type { Logger } from '../lib/logger.js';

export function notFoundHandler(req: Request, res: Response): void {
  const body: ApiErrorBody = {
    error: {
      code: ERROR_CODES.NOT_FOUND,
      message: `Route ${req.method} ${req.path} not found.`,
      requestId: req.requestId,
    },
  };
  res.status(404).json(body);
}

export function createErrorHandler(logger: Logger) {
  return (
    err: unknown,
    req: Request,
    res: Response,
    _next: NextFunction,
  ): void => {
    if (err instanceof AppError) {
      const body: ApiErrorBody = {
        error: {
          code: err.code,
          message: err.message,
          ...(err.details ? { details: err.details } : {}),
          requestId: req.requestId,
        },
      };
      res.status(err.statusCode).json(body);
      return;
    }

    // Handle malformed JSON bodies from express.json()
    if (
      typeof err === 'object' &&
      err !== null &&
      'type' in err &&
      (err as { type?: string }).type === 'entity.parse.failed'
    ) {
      const body: ApiErrorBody = {
        error: {
          code: ERROR_CODES.VALIDATION_ERROR,
          message: 'Malformed JSON request body.',
          requestId: req.requestId,
        },
      };
      res.status(400).json(body);
      return;
    }

    logger.error('Unhandled request error', {
      requestId: req.requestId,
      method: req.method,
      path: req.path,
      errorName: err instanceof Error ? err.name : typeof err,
      errorMessage: err instanceof Error ? err.message : 'Unknown error',
    });

    const body: ApiErrorBody = {
      error: {
        code: ERROR_CODES.INTERNAL_ERROR,
        message: 'An unexpected internal error occurred.',
        requestId: req.requestId,
      },
    };
    res.status(500).json(body);
  };
}
