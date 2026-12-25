import bcrypt from 'bcrypt';
import type { PrismaClient } from '@twiggy/database';
import {
  ERROR_CODES,
  getCityCentroid,
  type OfficialCity,
} from '@twiggy/shared';
import type { AppConfig } from '../../config.js';
import { AppError } from '../../lib/errors.js';
import { signAccessToken } from '../../lib/jwt.js';
import { toPublicUser, type PublicUserDto } from '../../lib/user-dto.js';

export interface SignupInput {
  name: string;
  email: string;
  password: string;
  city: OfficialCity;
  deliveryAddress: string;
  deliveryLat?: number;
  deliveryLng?: number;
  diet: 'veg' | 'jain' | 'eggetarian' | 'nonveg';
  allergens: string[];
  defaultBudget?: number | null;
}

export interface LoginInput {
  email: string;
  password: string;
}

export interface AuthResult {
  token: string;
  user: PublicUserDto;
}

export class AuthService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly config: AppConfig,
  ) {}

  async signup(input: SignupInput): Promise<AuthResult> {
    const existing = await this.prisma.user.findUnique({
      where: { email: input.email },
      select: { id: true },
    });
    if (existing) {
      throw new AppError(
        ERROR_CODES.CONFLICT,
        409,
        'An account with this email already exists.',
      );
    }

    const centroid = getCityCentroid(input.city);
    const passwordHash = await bcrypt.hash(input.password, this.config.bcryptRounds);

    let created;
    try {
      created = await this.prisma.user.create({
        data: {
          name: input.name,
          email: input.email,
          passwordHash,
          role: 'USER',
          city: input.city,
          deliveryAddress: input.deliveryAddress,
          deliveryLat: input.deliveryLat ?? centroid.lat,
          deliveryLng: input.deliveryLng ?? centroid.lng,
          diet: input.diet,
          allergens: input.allergens,
          defaultBudget: input.defaultBudget ?? null,
        },
      });
    } catch (err) {
      // Handle race condition on unique email constraint (Prisma P2002)
      if (
        typeof err === 'object' &&
        err !== null &&
        'code' in err &&
        (err as { code?: string }).code === 'P2002'
      ) {
        throw new AppError(
          ERROR_CODES.CONFLICT,
          409,
          'An account with this email already exists.',
        );
      }
      throw err;
    }

    const token = signAccessToken(created.id, created.role, this.config);
    return { token, user: toPublicUser(created) };
  }

  async login(input: LoginInput): Promise<AuthResult> {
    const user = await this.prisma.user.findUnique({
      where: { email: input.email },
    });

    if (!user) {
      throw new AppError(
        ERROR_CODES.UNAUTHORIZED,
        401,
        'Invalid email or password.',
      );
    }

    const valid = await bcrypt.compare(input.password, user.passwordHash);
    if (!valid) {
      throw new AppError(
        ERROR_CODES.UNAUTHORIZED,
        401,
        'Invalid email or password.',
      );
    }

    const token = signAccessToken(user.id, user.role, this.config);
    return { token, user: toPublicUser(user) };
  }

  async getCurrentUser(userId: string): Promise<PublicUserDto> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });
    if (!user) {
      throw new AppError(ERROR_CODES.UNAUTHORIZED, 401, 'User not found.');
    }
    return toPublicUser(user);
  }
}
