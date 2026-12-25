import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

declare global {
  namespace Express {
    interface Request {
      requestId?: string;
      auth?: {
        userId: string;
        role: 'USER' | 'EVAL';
      };
    }
  }
}

export function requestIdMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const incoming = req.header('x-request-id')?.trim();
  const id =
    incoming && incoming.length <= 128 && /^[a-zA-Z0-9._-]+$/.test(incoming)
      ? incoming
      : `req_${crypto.randomUUID()}`;

  req.requestId = id;
  res.setHeader('x-request-id', id);
  next();
}
