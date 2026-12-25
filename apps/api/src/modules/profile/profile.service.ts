import type { PrismaClient } from '@twiggy/database';
import {
  ERROR_CODES,
  getCityCentroid,
  type OfficialCity,
} from '@twiggy/shared';
import { AppError } from '../../lib/errors.js';
import { toPublicUser, type PublicUserDto } from '../../lib/user-dto.js';

export interface UpdateProfileInput {
  name?: string;
  deliveryAddress?: string;
  city?: OfficialCity;
  deliveryLat?: number;
  deliveryLng?: number;
  diet?: 'veg' | 'jain' | 'eggetarian' | 'nonveg';
  allergens?: string[];
  defaultBudget?: number | null;
}

export interface UpdateProfileResult {
  user: PublicUserDto;
  invalidatedConfirmations: number;
  invalidatedHighValueApprovals: number;
}

const SAFETY_RELEVANT_KEYS: readonly (keyof UpdateProfileInput)[] = [
  'deliveryAddress',
  'city',
  'deliveryLat',
  'deliveryLng',
  'diet',
  'allergens',
  'defaultBudget',
];

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const setA = new Set(a);
  return b.every((item) => setA.has(item));
}

export class ProfileService {
  constructor(private readonly prisma: PrismaClient) {}

  async getProfile(userId: string): Promise<PublicUserDto> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });
    if (!user) {
      throw new AppError(ERROR_CODES.NOT_FOUND, 404, 'User profile not found.');
    }
    return toPublicUser(user);
  }

  async updateProfile(
    userId: string,
    input: UpdateProfileInput,
  ): Promise<UpdateProfileResult> {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.user.findUnique({
        where: { id: userId },
      });
      if (!existing) {
        throw new AppError(ERROR_CODES.NOT_FOUND, 404, 'User profile not found.');
      }

      // If city changes and explicit lat/lng were NOT provided, update to new city centroid.
      const cityChanged =
        input.city !== undefined && input.city !== existing.city;
      const centroid =
        cityChanged &&
        input.deliveryLat === undefined &&
        input.deliveryLng === undefined &&
        input.city !== undefined
          ? getCityCentroid(input.city)
          : null;

      const data: Parameters<typeof tx.user.update>[0]['data'] = {};
      if (input.name !== undefined) data.name = input.name;
      if (input.deliveryAddress !== undefined)
        data.deliveryAddress = input.deliveryAddress;
      if (input.city !== undefined) data.city = input.city;
      if (input.deliveryLat !== undefined) {
        data.deliveryLat = input.deliveryLat;
      } else if (centroid) {
        data.deliveryLat = centroid.lat;
      }
      if (input.deliveryLng !== undefined) {
        data.deliveryLng = input.deliveryLng;
      } else if (centroid) {
        data.deliveryLng = centroid.lng;
      }
      if (input.diet !== undefined) data.diet = input.diet;
      if (input.allergens !== undefined) data.allergens = input.allergens;
      if (input.defaultBudget !== undefined)
        data.defaultBudget = input.defaultBudget;

      const safetyChanged = SAFETY_RELEVANT_KEYS.some((key) => {
        const val = input[key];
        if (val === undefined) return false;
        if (key === 'allergens') {
          return !arraysEqual(existing.allergens, val as string[]);
        }
        return existing[key] !== val;
      });

      const updated =
        Object.keys(data).length > 0
          ? await tx.user.update({ where: { id: userId }, data })
          : existing;

      let invalidatedConfirmations = 0;
      let invalidatedHighValueApprovals = 0;

      if (safetyChanged) {
        const now = new Date();
        const [cfmRes, hvaRes] = await Promise.all([
          tx.orderConfirmation.updateMany({
            where: {
              userId,
              consumedAt: null,
              invalidatedAt: null,
            },
            data: { invalidatedAt: now },
          }),
          tx.highValueApproval.updateMany({
            where: {
              userId,
              consumedAt: null,
              invalidatedAt: null,
            },
            data: { invalidatedAt: now },
          }),
        ]);
        invalidatedConfirmations = cfmRes.count;
        invalidatedHighValueApprovals = hvaRes.count;
      }

      return {
        user: toPublicUser(updated),
        invalidatedConfirmations,
        invalidatedHighValueApprovals,
      };
    });
  }
}
