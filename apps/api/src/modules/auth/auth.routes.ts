import { Router, type RequestHandler } from 'express';
import { loginSchema, signupSchema } from '@twiggy/validation';
import { validateBody } from '../../middleware/validate.js';
import type { AuthService } from './auth.service.js';

export function createAuthRouter(
  authService: AuthService,
  requireAuth: RequestHandler,
): Router {
  const router = Router();

  router.post('/signup', validateBody(signupSchema), async (req, res) => {
    const result = await authService.signup(req.body);
    res.status(201).json(result);
  });

  router.post('/login', validateBody(loginSchema), async (req, res) => {
    const result = await authService.login(req.body);
    res.status(200).json(result);
  });

  router.get('/me', requireAuth, async (req, res) => {
    const user = await authService.getCurrentUser(req.auth!.userId);
    res.status(200).json({ user });
  });

  return router;
}
