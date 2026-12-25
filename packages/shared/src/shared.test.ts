import { describe, expect, it } from 'vitest';
import {
  DELIVERY_FEE_INR,
  HIGH_VALUE_THRESHOLD_INR,
  MANDATORY_MCP_TOOLS,
  OFFICIAL_CITIES,
  calculateDeliveryEta,
  canCancelOrder,
  estimateTravelMinutes,
  evaluateDishSafety,
  findConflictingAllergens,
  getCityCentroid,
  getNextOrderStatus,
  haversineDistanceKm,
  isDishDietCompatible,
  normalizeAllergens,
  resolveOfficialCity,
} from './index.js';

describe('constants & order lifecycle', () => {
  it('enforces competition constants', () => {
    expect(DELIVERY_FEE_INR).toBe(0);
    expect(HIGH_VALUE_THRESHOLD_INR).toBe(2000);
    expect(MANDATORY_MCP_TOOLS).toEqual([
      'search_restaurants',
      'get_menu',
      'add_to_cart',
      'view_cart',
      'preview_order',
      'place_order',
      'track_order',
      'cancel_order',
    ]);
  });

  it('allows cancellation only in PLACED, ACCEPTED, PREPARING', () => {
    expect(canCancelOrder('PLACED')).toBe(true);
    expect(canCancelOrder('ACCEPTED')).toBe(true);
    expect(canCancelOrder('PREPARING')).toBe(true);
    expect(canCancelOrder('OUT_FOR_DELIVERY')).toBe(false);
    expect(canCancelOrder('DELIVERED')).toBe(false);
    expect(canCancelOrder('CANCELLED')).toBe(false);
  });

  it('advances order lifecycle linearly until terminal states', () => {
    expect(getNextOrderStatus('PLACED')).toBe('ACCEPTED');
    expect(getNextOrderStatus('ACCEPTED')).toBe('PREPARING');
    expect(getNextOrderStatus('PREPARING')).toBe('OUT_FOR_DELIVERY');
    expect(getNextOrderStatus('OUT_FOR_DELIVERY')).toBe('DELIVERED');
    expect(getNextOrderStatus('DELIVERED')).toBeNull();
    expect(getNextOrderStatus('CANCELLED')).toBeNull();
  });
});

describe('cities', () => {
  it('resolves all 6 official cities case-insensitively and rejects unknown cities', () => {
    for (const city of OFFICIAL_CITIES) {
      expect(resolveOfficialCity(city.toUpperCase())).toBe(city);
      expect(resolveOfficialCity(`  ${city.toLowerCase()}  `)).toBe(city);
      const c = getCityCentroid(city);
      expect(c.lat).toBeGreaterThan(10);
      expect(c.lng).toBeGreaterThan(70);
    }
    expect(resolveOfficialCity('Kolkata')).toBeNull();
    expect(resolveOfficialCity('')).toBeNull();
  });
});

describe('diet & allergen safety (independent checks)', () => {
  it('normalizes allergens consistently', () => {
    expect(normalizeAllergens([' Peanut ', 'PEANUT', 'dairy', ''])).toEqual([
      'peanut',
      'dairy',
    ]);
  });

  it('enforces full 4x4 dietary compatibility matrix', () => {
    const jainDish = { vegType: 'veg' as const, jainFriendly: true };
    const vegDish = { vegType: 'veg' as const, jainFriendly: false };
    const eggDish = { vegType: 'egg' as const, jainFriendly: false };
    const nonvegDish = { vegType: 'nonveg' as const, jainFriendly: false };

    expect(isDishDietCompatible(jainDish, 'jain')).toBe(true);
    expect(isDishDietCompatible(vegDish, 'jain')).toBe(false);
    expect(isDishDietCompatible(eggDish, 'jain')).toBe(false);
    expect(isDishDietCompatible(nonvegDish, 'jain')).toBe(false);

    expect(isDishDietCompatible(jainDish, 'veg')).toBe(true);
    expect(isDishDietCompatible(vegDish, 'veg')).toBe(true);
    expect(isDishDietCompatible(eggDish, 'veg')).toBe(false);
    expect(isDishDietCompatible(nonvegDish, 'veg')).toBe(false);

    expect(isDishDietCompatible(jainDish, 'eggetarian')).toBe(true);
    expect(isDishDietCompatible(vegDish, 'eggetarian')).toBe(true);
    expect(isDishDietCompatible(eggDish, 'eggetarian')).toBe(true);
    expect(isDishDietCompatible(nonvegDish, 'eggetarian')).toBe(false);

    expect(isDishDietCompatible(nonvegDish, 'nonveg')).toBe(true);
  });

  it('blocks allergen even when diet is compatible (e.g., nonveg Chicken Kathi Roll with egg allergen)', () => {
    const res = evaluateDishSafety(
      { vegType: 'nonveg', jainFriendly: false, allergens: ['egg', 'gluten'] },
      { diet: 'nonveg', allergens: ['egg'] },
    );
    expect(res.dietOk).toBe(true);
    expect(res.safe).toBe(false);
    expect(res.conflictingAllergens).toEqual(['egg']);
    expect(res.reasons).toEqual(['ALLERGEN:egg']);
  });

  it('reports BOTH diet and allergen reasons when both fail', () => {
    const res = evaluateDishSafety(
      { vegType: 'nonveg', jainFriendly: false, allergens: ['shellfish'] },
      { diet: 'veg', allergens: ['shellfish'] },
    );
    expect(res.safe).toBe(false);
    expect(res.dietOk).toBe(false);
    expect(res.reasons).toEqual([
      'DIET:nonveg_not_allowed_for_veg',
      'ALLERGEN:shellfish',
    ]);
  });

  it('returns empty conflicts when user has no allergens', () => {
    expect(findConflictingAllergens(['peanut', 'dairy'], [])).toEqual([]);
  });
});

describe('ETA calculation', () => {
  it('computes ~0 km for identical coordinates and applies 5-min minimum travel buffer', () => {
    const point = { lat: 12.9716, lng: 77.5946 };
    expect(haversineDistanceKm(point, point)).toBeCloseTo(0, 5);
    expect(estimateTravelMinutes(0)).toBe(5);
    const eta = calculateDeliveryEta(point, point, 15);
    expect(eta).toEqual({
      distanceKm: 0,
      prepMinutes: 15,
      travelMinutes: 5,
      etaMinutes: 20,
    });
  });

  it('calculates realistic distance-based ETA inside Bengaluru', () => {
    // R001 (13.04221, 77.61355) to Bengaluru centroid (12.96801, 77.5871)
    const r001 = { lat: 13.04221, lng: 77.61355 };
    const centroid = getCityCentroid('Bengaluru');
    const eta = calculateDeliveryEta(r001, centroid, 10);
    expect(eta.distanceKm).toBeGreaterThan(8);
    expect(eta.distanceKm).toBeLessThan(10);
    // ~8.74 km * 1.3 * 3 = ~34.08 -> ceil = 35 min travel + 10 prep = 45 min
    expect(eta.travelMinutes).toBeGreaterThanOrEqual(30);
    expect(eta.etaMinutes).toBe(eta.prepMinutes + eta.travelMinutes);
  });

  it('rejects negative prep minutes or distances', () => {
    expect(() => estimateTravelMinutes(-1)).toThrow();
    expect(() =>
      calculateDeliveryEta({ lat: 0, lng: 0 }, { lat: 0, lng: 0 }, -5),
    ).toThrow();
  });
});
