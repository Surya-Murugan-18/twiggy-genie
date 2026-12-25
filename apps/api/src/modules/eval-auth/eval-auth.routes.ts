import { Router } from 'express';
import { evalTokenRequestSchema } from '@twiggy/validation';
import { validateBody } from '../../middleware/validate.js';
import type { EvalAuthService } from './eval-auth.service.js';

export function createEvalAuthRouter(evalAuthService: EvalAuthService): Router {
  const router = Router();

  /**
   * Exact competition evaluation contract: POST /api/eval/token -> { "token": "..." }
   */
  router.post('/token', validateBody(evalTokenRequestSchema), async (req, res) => {
    const result = await evalAuthService.issueEvalToken(req.body);
    res.status(200).json({ token: result.token });
  });

  return router;
}
