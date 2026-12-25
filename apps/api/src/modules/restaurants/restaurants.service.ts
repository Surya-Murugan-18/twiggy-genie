import type { Prisma, PrismaClient } from '@twiggy/database';
import {
  ERROR_CODES,
  calculateDeliveryEta,
  evaluateDishSafety,
  normalizeAllergens,
  type EtaConfig,
} from '@twiggy/shared';
import type {
  ListRestaurantsQuery,
  RestaurantMenuQuery,
} from '@twiggy/validation';
import { AppError } from '../../lib/errors.js';

export class RestaurantsService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly etaConfig: EtaConfig,
  ) {}

  async listRestaurants(userId: string, query: ListRestaurantsQuery) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        city: true,
        deliveryLat: true,
        deliveryLng: true,
        diet: true,
        allergens: true,
      },
    });
    if (!user) {
      throw new AppError(ERROR_CODES.UNAUTHORIZED, 401, 'User not found.');
    }

    const where: Prisma.RestaurantWhereInput = {};
    if (!query.allCities) {
      where.city = query.city ?? user.city;
    } else if (query.city) {
      where.city = query.city;
    }
    if (query.cuisine) {
      where.cuisine = { equals: query.cuisine, mode: 'insensitive' };
    }
    if (query.priceBand !== undefined) {
      where.priceBand = query.priceBand;
    }
    if (query.minRating !== undefined) {
      where.rating = { gte: query.minRating };
    }
    if (query.isOpen !== undefined) {
      where.isOpen = query.isOpen;
    }

    const restaurants = await this.prisma.restaurant.findMany({
      where,
      include: { dishes: true },
    });

    const userCoords = { lat: user.deliveryLat, lng: user.deliveryLng };
    const effectiveDiet =
      query.diet ?? (query.vegetarian === true ? 'veg' : undefined);
    const excludeAllergens = query.excludeAllergens
      ? normalizeAllergens(query.excludeAllergens)
      : [];
    const kw = query.q?.toLowerCase();

    const results = [];

    for (const r of restaurants) {
      const restaurantMatchesKw =
        !kw ||
        r.name.toLowerCase().includes(kw) ||
        r.cuisine.toLowerCase().includes(kw);

      const matchingDishes = r.dishes.filter((d) => {
        if (kw && !restaurantMatchesKw && !d.name.toLowerCase().includes(kw)) {
          return false;
        }
        if (query.maxPrice !== undefined && d.price > query.maxPrice) {
          return false;
        }
        if (effectiveDiet || excludeAllergens.length > 0) {
          const evalRes = evaluateDishSafety(
            {
              vegType: d.vegType,
              jainFriendly: d.jainFriendly,
              allergens: d.allergens,
            },
            {
              diet: effectiveDiet ?? 'nonveg',
              allergens: excludeAllergens,
            },
          );
          if (!evalRes.safe) return false;
        }
        return true;
      });

      const requiresDishMatch =
        Boolean(kw) ||
        query.maxPrice !== undefined ||
        effectiveDiet !== undefined ||
        excludeAllergens.length > 0;

      if (requiresDishMatch && matchingDishes.length === 0) {
        continue;
      }

      const basisDishes = matchingDishes.length > 0 ? matchingDishes : r.dishes;
      const prepMinutes =
        basisDishes.length > 0
          ? Math.round(
              basisDishes.reduce((sum, d) => sum + d.prepMinutes, 0) /
                basisDishes.length,
            )
          : 15;

      const eta = calculateDeliveryEta(
        { lat: r.lat, lng: r.lng },
        userCoords,
        prepMinutes,
        this.etaConfig,
      );

      if (query.maxEta !== undefined && eta.etaMinutes > query.maxEta) {
        continue;
      }

      const prices = basisDishes.map((d) => d.price);
      const minDishPrice = prices.length > 0 ? Math.min(...prices) : 0;
      const maxDishPrice = prices.length > 0 ? Math.max(...prices) : 0;

      results.push({
        id: r.id,
        name: r.name,
        city: r.city,
        cuisine: r.cuisine,
        description: r.description,
        lat: r.lat,
        lng: r.lng,
        rating: r.rating,
        open_hours: r.openHours,
        is_open: r.isOpen,
        orderable: r.isOpen,
        price_band: r.priceBand,
        distance_km: eta.distanceKm,
        preparation_minutes: eta.prepMinutes,
        travel_minutes: eta.travelMinutes,
        estimated_eta_minutes: eta.etaMinutes,
        min_dish_price: minDishPrice,
        max_dish_price: maxDishPrice,
        matching_dish_count: matchingDishes.length,
      });
    }

    results.sort((a, b) => {
      switch (query.sortBy) {
        case 'eta':
          return a.estimated_eta_minutes - b.estimated_eta_minutes || b.rating - a.rating;
        case 'price':
          return a.min_dish_price - b.min_dish_price || b.rating - a.rating;
        case 'distance':
          return a.distance_km - b.distance_km || b.rating - a.rating;
        case 'rating':
        default:
          return b.rating - a.rating || a.estimated_eta_minutes - b.estimated_eta_minutes;
      }
    });

    const total = results.length;
    const paged = results.slice(query.offset, query.offset + query.limit);

    return {
      city: query.allCities ? 'ALL' : (query.city ?? user.city),
      total,
      limit: query.limit,
      offset: query.offset,
      restaurants: paged,
    };
  }

  async getRestaurantById(userId: string, restaurantId: string) {
    const [user, restaurant] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: userId },
        select: { deliveryLat: true, deliveryLng: true },
      }),
      this.prisma.restaurant.findUnique({
        where: { id: restaurantId },
        include: { dishes: { select: { prepMinutes: true, price: true } } },
      }),
    ]);

    if (!user) {
      throw new AppError(ERROR_CODES.UNAUTHORIZED, 401, 'User not found.');
    }
    if (!restaurant) {
      throw new AppError(
        ERROR_CODES.NOT_FOUND,
        404,
        `Restaurant "${restaurantId}" not found.`,
      );
    }

    const avgPrep =
      restaurant.dishes.length > 0
        ? Math.round(
            restaurant.dishes.reduce((s, d) => s + d.prepMinutes, 0) /
              restaurant.dishes.length,
          )
        : 15;

    const eta = calculateDeliveryEta(
      { lat: restaurant.lat, lng: restaurant.lng },
      { lat: user.deliveryLat, lng: user.deliveryLng },
      avgPrep,
      this.etaConfig,
    );

    const prices = restaurant.dishes.map((d) => d.price);

    return {
      id: restaurant.id,
      name: restaurant.name,
      city: restaurant.city,
      cuisine: restaurant.cuisine,
      description: restaurant.description,
      lat: restaurant.lat,
      lng: restaurant.lng,
      rating: restaurant.rating,
      open_hours: restaurant.openHours,
      is_open: restaurant.isOpen,
      orderable: restaurant.isOpen,
      price_band: restaurant.priceBand,
      distance_km: eta.distanceKm,
      preparation_minutes: eta.prepMinutes,
      travel_minutes: eta.travelMinutes,
      estimated_eta_minutes: eta.etaMinutes,
      min_dish_price: prices.length > 0 ? Math.min(...prices) : 0,
      max_dish_price: prices.length > 0 ? Math.max(...prices) : 0,
      dish_count: restaurant.dishes.length,
    };
  }

  async getMenu(
    userId: string,
    restaurantId: string,
    query: RestaurantMenuQuery,
  ) {
    const [user, restaurant] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: userId },
        select: {
          deliveryLat: true,
          deliveryLng: true,
          diet: true,
          allergens: true,
        },
      }),
      this.prisma.restaurant.findUnique({
        where: { id: restaurantId },
        include: { dishes: { orderBy: { id: 'asc' } } },
      }),
    ]);

    if (!user) {
      throw new AppError(ERROR_CODES.UNAUTHORIZED, 401, 'User not found.');
    }
    if (!restaurant) {
      throw new AppError(
        ERROR_CODES.NOT_FOUND,
        404,
        `Restaurant "${restaurantId}" not found.`,
      );
    }

    const avgPrep =
      restaurant.dishes.length > 0
        ? Math.round(
            restaurant.dishes.reduce((s, d) => s + d.prepMinutes, 0) /
              restaurant.dishes.length,
          )
        : 15;
    const eta = calculateDeliveryEta(
      { lat: restaurant.lat, lng: restaurant.lng },
      { lat: user.deliveryLat, lng: user.deliveryLng },
      avgPrep,
      this.etaConfig,
    );

    const kw = query.q?.toLowerCase();
    const extraExcluded = new Set(query.excludeAllergens ?? []);

    const dishes = restaurant.dishes
      .map((d) => {
        const safety = evaluateDishSafety(
          {
            vegType: d.vegType,
            jainFriendly: d.jainFriendly,
            allergens: d.allergens,
          },
          { diet: user.diet, allergens: user.allergens },
        );
        return { raw: d, safety };
      })
      .filter(({ raw: d, safety }) => {
        if (kw && !d.name.toLowerCase().includes(kw)) return false;
        if (query.vegType && d.vegType !== query.vegType) return false;
        if (query.jainFriendly !== undefined && d.jainFriendly !== query.jainFriendly)
          return false;
        if (query.minSpice !== undefined && d.spiceLevel < query.minSpice) return false;
        if (query.maxSpice !== undefined && d.spiceLevel > query.maxSpice) return false;
        if (query.maxPrice !== undefined && d.price > query.maxPrice) return false;
        if (query.minRating !== undefined && d.rating < query.minRating) return false;
        if (
          extraExcluded.size > 0 &&
          d.allergens.some((a) => extraExcluded.has(a.toLowerCase()))
        ) {
          return false;
        }
        if (query.respectProfile && !safety.safe) return false;
        return true;
      })
      .slice(0, query.limit)
      .map(({ raw: d, safety }) => {
        const dishEta = calculateDeliveryEta(
          { lat: restaurant.lat, lng: restaurant.lng },
          { lat: user.deliveryLat, lng: user.deliveryLng },
          d.prepMinutes,
          this.etaConfig,
        );
        return {
          id: d.id,
          restaurant_id: d.restaurantId,
          name: d.name,
          veg_type: d.vegType,
          jain_friendly: d.jainFriendly,
          spice_level: d.spiceLevel,
          allergens: [...d.allergens],
          price: d.price,
          prep_minutes: d.prepMinutes,
          estimated_eta_minutes: dishEta.etaMinutes,
          rating: d.rating,
          is_safe_for_user: safety.safe,
          restriction_reasons: safety.reasons,
        };
      });

    return {
      restaurant: {
        id: restaurant.id,
        name: restaurant.name,
        city: restaurant.city,
        cuisine: restaurant.cuisine,
        description: restaurant.description,
        lat: restaurant.lat,
        lng: restaurant.lng,
        rating: restaurant.rating,
        open_hours: restaurant.openHours,
        is_open: restaurant.isOpen,
        orderable: restaurant.isOpen,
        price_band: restaurant.priceBand,
        distance_km: eta.distanceKm,
        preparation_minutes: eta.prepMinutes,
        travel_minutes: eta.travelMinutes,
        estimated_eta_minutes: eta.etaMinutes,
      },
      dishes,
    };
  }
}
