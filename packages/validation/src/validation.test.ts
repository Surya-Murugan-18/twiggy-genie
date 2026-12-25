import { describe, expect, it } from 'vitest';
import {
  addCartItemSchema,
  datasetDishSchema,
  datasetRestaurantSchema,
  evalTokenRequestSchema,
  placeOrderSchema,
} from './index.js';

describe('validation schemas', () => {
  it('accepts spice_level 0..5 and rejects 6 or -1', () => {
    const base = {
      id: 'D0013',
      restaurant_id: 'R001',
      name: 'Idli Sambar (Regular)',
      veg_type: 'veg',
      jain_friendly: true,
      allergens: ['Gluten', 'gluten'],
      price: 150,
      prep_minutes: 12,
      rating: 4.2,
    };
    expect(datasetDishSchema.parse({ ...base, spice_level: 0 }).spice_level).toBe(0);
    expect(datasetDishSchema.parse({ ...base, spice_level: 5 }).allergens).toEqual(['gluten']);
    expect(() => datasetDishSchema.parse({ ...base, spice_level: 6 })).toThrow();
    expect(() => datasetDishSchema.parse({ ...base, spice_level: -1 })).toThrow();
  });

  it('validates official restaurant records including price_band 1..4', () => {
    const parsed = datasetRestaurantSchema.parse({
      id: 'R001',
      name: 'Chaat Hub 1',
      city: 'Bengaluru',
      cuisine: 'South Indian',
      description: 'South Indian favourites in Bengaluru, cooked fresh.',
      lat: 13.04221,
      lng: 77.61355,
      rating: 4.7,
      open_hours: '10:00-23:00',
      is_open: true,
      price_band: 2,
    });
    expect(parsed.id).toBe('R001');
  });

  it('rejects unknown cities in evalTokenRequestSchema (Decision #3)', () => {
    expect(
      evalTokenRequestSchema.parse({
        diet: 'veg',
        allergens: ['Peanut'],
        city: 'chennai',
        budget: 500,
      }),
    ).toEqual({
      diet: 'veg',
      allergens: ['peanut'],
      city: 'Chennai',
      budget: 500,
    });

    expect(() =>
      evalTokenRequestSchema.parse({
        diet: 'veg',
        allergens: [],
        city: 'Atlantis',
      }),
    ).toThrow();
  });

  it('rejects client-supplied price or userId or confirmHighValue boolean', () => {
    expect(() =>
      addCartItemSchema.parse({ dishId: 'D0001', quantity: 1, price: 1 }),
    ).toThrow();
    expect(() =>
      placeOrderSchema.parse({ confirmationId: 'cfm_abc', confirmHighValue: true }),
    ).toThrow();
    expect(() =>
      placeOrderSchema.parse({ confirmationId: 'cfm_abc', userId: 'usr_evil' }),
    ).toThrow();
    expect(
      placeOrderSchema.parse({
        confirmationId: 'cfm_abc',
        highValueApprovalToken: 'hva_xyz',
      }),
    ).toEqual({
      confirmationId: 'cfm_abc',
      highValueApprovalToken: 'hva_xyz',
    });
  });

  it('allows quantity=0 only when mode is "set"', () => {
    expect(
      addCartItemSchema.parse({ dishId: 'D0001', quantity: 0, mode: 'set' }).quantity,
    ).toBe(0);
    expect(() =>
      addCartItemSchema.parse({ dishId: 'D0001', quantity: 0, mode: 'increment' }),
    ).toThrow();
  });
});
