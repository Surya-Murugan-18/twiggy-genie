import crypto from 'node:crypto';
import bcrypt from 'bcrypt';
import type { PrismaClient } from '@twiggy/database';
import { getCityCentroid, type OfficialCity } from '@twiggy/shared';
import type { AppConfig } from '../../config.js';
import { signAccessToken } from '../../lib/jwt.js';

export interface EvalTokenInput {
  diet: 'veg' | 'jain' | 'eggetarian' | 'nonveg';
  allergens: string[];
  city: OfficialCity;
  budget?: number;
}

export class EvalAuthService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly config: AppConfig,
  ) {}

  /**
   * Creates a brand-new isolated EVAL user for every call and returns ONLY { token }.
   */
  async issueEvalToken(input: EvalTokenInput): Promise<{ token: string }> {
    const centroid = getCityCentroid(input.city);
    const uniqueId = crypto.randomUUID();
    const email = `eval-${uniqueId}@twiggy.local`;
    // Random unguessable password hashed with bcrypt — never stored plaintext.
    const randomPassword = crypto.randomBytes(32).toString('base64url');
    const passwordHash = await bcrypt.hash(
      randomPassword,
      this.config.bcryptRounds,
    );

    const user = await this.prisma.user.create({
      data: {
        name: `Eval User ${uniqueId.slice(0, 8)}`,
        email,
        passwordHash,
        role: 'EVAL',
        city: input.city,
        deliveryAddress: `${input.city} Central Evaluation Address`,
        deliveryLat: centroid.lat,
        deliveryLng: centroid.lng,
        diet: input.diet,
        allergens: input.allergens,
        defaultBudget: input.budget ?? null,
      },
      select: { id: true, role: true },
    });

    const token = signAccessToken(user.id, user.role, this.config);
    return { token };
  }
}
