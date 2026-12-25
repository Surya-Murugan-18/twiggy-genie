import type { User } from '@twiggy/database';
import type { Diet, UserRole } from '@twiggy/shared';

export interface PublicUserDto {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  city: string;
  deliveryAddress: string;
  deliveryLat: number;
  deliveryLng: number;
  diet: Diet;
  allergens: string[];
  defaultBudget: number | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * Explicit allowlist serializer so passwordHash or internal secrets can never leak.
 */
export function toPublicUser(user: User): PublicUserDto {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    city: user.city,
    deliveryAddress: user.deliveryAddress,
    deliveryLat: user.deliveryLat,
    deliveryLng: user.deliveryLng,
    diet: user.diet,
    allergens: [...user.allergens],
    defaultBudget: user.defaultBudget,
    createdAt: user.createdAt.toISOString(),
    updatedAt: user.updatedAt.toISOString(),
  };
}
