export const OFFICIAL_CITIES = [
  'Bengaluru',
  'Mumbai',
  'Delhi',
  'Hyderabad',
  'Pune',
  'Chennai',
] as const;

export type OfficialCity = (typeof OFFICIAL_CITIES)[number];

export interface Coordinates {
  lat: number;
  lng: number;
}

/**
 * Mean (lat, lng) of the 20 official restaurants per city in data/seed/restaurants.json.
 * Used as realistic default delivery coordinates for POST /api/eval/token users.
 */
export const CITY_CENTROIDS: Readonly<Record<OfficialCity, Coordinates>> = {
  Bengaluru: { lat: 12.96801, lng: 77.5871 },
  Mumbai: { lat: 19.05897, lng: 72.87822 },
  Delhi: { lat: 28.62248, lng: 77.21457 },
  Hyderabad: { lat: 17.38923, lng: 78.48036 },
  Pune: { lat: 18.51159, lng: 73.87447 },
  Chennai: { lat: 13.06893, lng: 80.27467 },
};

const CITY_LOOKUP = new Map<string, OfficialCity>(
  OFFICIAL_CITIES.map((city) => [city.toLowerCase(), city]),
);

/**
 * Matches a city name case-insensitively against the 6 official cities.
 * Returns null for unrecognized cities so POST /api/eval/token can reject with 400 VALIDATION_ERROR.
 */
export function resolveOfficialCity(input: string): OfficialCity | null {
  return CITY_LOOKUP.get(input.trim().toLowerCase()) ?? null;
}

export function getCityCentroid(city: OfficialCity): Coordinates {
  return CITY_CENTROIDS[city];
}
