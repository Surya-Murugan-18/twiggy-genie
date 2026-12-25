import { z, ZodError, type ZodTypeAny } from 'zod';
export { z, ZodError, type ZodTypeAny };
import {
  DIETS,
  MAX_PRICE_BAND,
  MAX_SPICE_LEVEL,
  MIN_PRICE_BAND,
  MIN_SPICE_LEVEL,
  VEG_TYPES,
  normalizeAllergens,
  resolveOfficialCity,
} from '@twiggy/shared';

export const dietSchema = z.enum(DIETS);
export const vegTypeSchema = z.enum(VEG_TYPES);

export const officialCitySchema = z
  .string()
  .trim()
  .min(1, 'City is required')
  .transform((val, ctx) => {
    const resolved = resolveOfficialCity(val);
    if (!resolved) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Unsupported city "${val}". Must be one of: Bengaluru, Mumbai, Delhi, Hyderabad, Pune, Chennai.`,
      });
      return z.NEVER;
    }
    return resolved;
  });

export const allergensSchema = z
  .array(z.string().trim().min(1))
  .default([])
  .transform((list) => normalizeAllergens(list));

/** Verified dataset schema for restaurants.json (no invented fields). */
export const datasetRestaurantSchema = z.object({
  id: z.string().regex(/^R\d{3}$/, 'Expected restaurant ID like R001'),
  name: z.string().min(1),
  city: officialCitySchema,
  cuisine: z.string().min(1),
  description: z.string(),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  rating: z.number().min(0).max(5),
  open_hours: z.string().min(1),
  is_open: z.boolean(),
  price_band: z.number().int().min(MIN_PRICE_BAND).max(MAX_PRICE_BAND),
});

/** Verified dataset schema for dishes.json (spice_level 0..5 verified in official JSON!). */
export const datasetDishSchema = z.object({
  id: z.string().regex(/^D\d{4}$/, 'Expected dish ID like D0001'),
  restaurant_id: z.string().regex(/^R\d{3}$/, 'Expected restaurant ID like R001'),
  name: z.string().min(1),
  veg_type: vegTypeSchema,
  jain_friendly: z.boolean(),
  spice_level: z.number().int().min(MIN_SPICE_LEVEL).max(MAX_SPICE_LEVEL),
  allergens: allergensSchema,
  price: z.number().int().positive(),
  prep_minutes: z.number().int().positive(),
  rating: z.number().min(0).max(5),
});

export type DatasetRestaurant = z.infer<typeof datasetRestaurantSchema>;
export type DatasetDish = z.infer<typeof datasetDishSchema>;

/** Auth & Profile schemas (used in M1). */
export const signupSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    email: z.string().trim().toLowerCase().email().max(255),
    password: z.string().min(8).max(128),
    city: officialCitySchema,
    deliveryAddress: z.string().trim().min(3).max(300),
    deliveryLat: z.number().min(-90).max(90).optional(),
    deliveryLng: z.number().min(-180).max(180).optional(),
    diet: dietSchema.default('nonveg'),
    allergens: allergensSchema,
    defaultBudget: z.number().int().positive().max(1_000_000).nullable().optional(),
  })
  .strict();

export const loginSchema = z
  .object({
    email: z.string().trim().toLowerCase().email(),
    password: z.string().min(1).max(128),
  })
  .strict();

/** Exact mandatory POST /api/eval/token request contract. */
export const evalTokenRequestSchema = z
  .object({
    diet: dietSchema,
    allergens: allergensSchema,
    city: officialCitySchema,
    budget: z.number().int().positive().max(1_000_000).optional(),
  })
  .strict();

export const updateProfileSchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    deliveryAddress: z.string().trim().min(3).max(300).optional(),
    city: officialCitySchema.optional(),
    deliveryLat: z.number().min(-90).max(90).optional(),
    deliveryLng: z.number().min(-180).max(180).optional(),
    diet: dietSchema.optional(),
    allergens: z
      .array(z.string().trim().min(1))
      .transform((list) => normalizeAllergens(list))
      .optional(),
    defaultBudget: z.number().int().positive().max(1_000_000).nullable().optional(),
  })
  .strict();

/** Cart & Order request schemas (no price, userId, or address override accepted!). */
export const addCartItemSchema = z
  .object({
    dishId: z.string().trim().min(1),
    quantity: z.number().int().min(0).max(50).default(1),
    mode: z.enum(['increment', 'set']).default('increment'),
    replaceCart: z.boolean().default(false),
  })
  .strict()
  .refine((data) => data.mode === 'set' || data.quantity >= 1, {
    message: 'quantity must be at least 1 when mode is "increment"',
    path: ['quantity'],
  });

export const previewOrderSchema = z
  .object({
    notes: z.string().trim().max(200).optional(),
  })
  .strict();

export const confirmHighValueSchema = z
  .object({
    confirmationId: z.string().trim().min(1),
  })
  .strict();

/** No boolean self-approval flag — requires independent single-use token when total > ₹2,000. */
export const placeOrderSchema = z
  .object({
    confirmationId: z.string().trim().min(1),
    highValueApprovalToken: z.string().trim().min(1).optional(),
  })
  .strict();

export const cancelOrderSchema = z
  .object({
    reason: z.string().trim().max(200).optional(),
  })
  .strict();

export const updateCartItemSchema = z
  .object({
    quantity: z.number().int().min(0).max(50),
  })
  .strict();

const booleanQuerySchema = z
  .enum(['true', 'false'])
  .transform((v) => v === 'true');

const csvAllergensQuerySchema = z
  .string()
  .transform((raw) =>
    normalizeAllergens(
      raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  );

export const listRestaurantsQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  city: officialCitySchema.optional(),
  allCities: booleanQuerySchema.optional(),
  cuisine: z.string().trim().max(60).optional(),
  vegetarian: booleanQuerySchema.optional(),
  diet: dietSchema.optional(),
  excludeAllergens: csvAllergensQuerySchema.optional(),
  priceBand: z.coerce.number().int().min(MIN_PRICE_BAND).max(MAX_PRICE_BAND).optional(),
  maxPrice: z.coerce.number().int().positive().max(100_000).optional(),
  minRating: z.coerce.number().min(0).max(5).optional(),
  maxEta: z.coerce.number().int().positive().max(300).optional(),
  isOpen: booleanQuerySchema.optional(),
  sortBy: z.enum(['rating', 'eta', 'price', 'distance']).default('rating'),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  offset: z.coerce.number().int().min(0).max(500).default(0),
});

export const restaurantMenuQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  vegType: vegTypeSchema.optional(),
  jainFriendly: booleanQuerySchema.optional(),
  excludeAllergens: csvAllergensQuerySchema.optional(),
  respectProfile: booleanQuerySchema.default('false'),
  minSpice: z.coerce.number().int().min(MIN_SPICE_LEVEL).max(MAX_SPICE_LEVEL).optional(),
  maxSpice: z.coerce.number().int().min(MIN_SPICE_LEVEL).max(MAX_SPICE_LEVEL).optional(),
  maxPrice: z.coerce.number().int().positive().max(100_000).optional(),
  minRating: z.coerce.number().min(0).max(5).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export type ListRestaurantsQuery = z.infer<typeof listRestaurantsQuerySchema>;
export type RestaurantMenuQuery = z.infer<typeof restaurantMenuQuerySchema>;

export * from './mcp.js';
