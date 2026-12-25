import { Router, type RequestHandler } from 'express';
import { updateProfileSchema } from '@twiggy/validation';
import { validateBody } from '../../middleware/validate.js';
import type { ProfileService } from './profile.service.js';

export function createProfileRouter(
  profileService: ProfileService,
  requireAuth: RequestHandler,
): Router {
  const router = Router();

  router.use(requireAuth);

  router.get('/', async (req, res) => {
    const user = await profileService.getProfile(req.auth!.userId);
    res.status(200).json({ user });
  });

  router.patch('/', validateBody(updateProfileSchema), async (req, res) => {
    const result = await profileService.updateProfile(req.auth!.userId, req.body);
    res.status(200).json({ user: result.user });
  });

  return router;
}
