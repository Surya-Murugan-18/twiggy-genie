import type { Coordinates } from './cities.js';
import {
  ETA_AVG_SPEED_KMH,
  ETA_MIN_TRAVEL_MINUTES,
  ETA_ROAD_FACTOR,
} from './constants.js';

const EARTH_RADIUS_KM = 6371;

function toRadians(deg: number): number {
  return (deg * Math.PI) / 180;
}

/**
 * Great-circle Haversine distance between two coordinates in kilometers.
 */
export function haversineDistanceKm(a: Coordinates, b: Coordinates): number {
  const dLat = toRadians(b.lat - a.lat);
  const dLng = toRadians(b.lng - a.lng);
  const lat1 = toRadians(a.lat);
  const lat2 = toRadians(b.lat);

  const sinDLat = Math.sin(dLat / 2);
  const sinDLng = Math.sin(dLng / 2);
  const h =
    sinDLat * sinDLat +
    Math.cos(lat1) * Math.cos(lat2) * sinDLng * sinDLng;

  const c = 2 * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
  return EARTH_RADIUS_KM * c;
}

export interface EtaConfig {
  roadFactor?: number;
  avgSpeedKmh?: number;
  minTravelMinutes?: number;
}

/**
 * Travel time in integer minutes using configurable road factor (default 1.3x)
 * and urban average speed (default 20 km/h).
 */
export function estimateTravelMinutes(
  distanceKm: number,
  config: EtaConfig = {},
): number {
  if (!Number.isFinite(distanceKm) || distanceKm < 0) {
    throw new Error('distanceKm must be a finite non-negative number');
  }
  const roadFactor = config.roadFactor ?? ETA_ROAD_FACTOR;
  const avgSpeedKmh = config.avgSpeedKmh ?? ETA_AVG_SPEED_KMH;
  const minTravelMinutes = config.minTravelMinutes ?? ETA_MIN_TRAVEL_MINUTES;
  if (!Number.isFinite(avgSpeedKmh) || avgSpeedKmh <= 0) {
    throw new Error('avgSpeedKmh must be a finite positive number');
  }
  const minutesPerKm = 60 / avgSpeedKmh;
  const raw = distanceKm * roadFactor * minutesPerKm;
  return Math.max(minTravelMinutes, Math.ceil(raw));
}

export interface EtaBreakdown {
  distanceKm: number;
  prepMinutes: number;
  travelMinutes: number;
  etaMinutes: number;
}

/**
 * Delivery ETA = prepMinutes + distance-based travelMinutes.
 */
export function calculateDeliveryEta(
  restaurantCoords: Coordinates,
  userCoords: Coordinates,
  prepMinutes: number,
  config: EtaConfig = {},
): EtaBreakdown {
  if (!Number.isFinite(prepMinutes) || prepMinutes < 0) {
    throw new Error('prepMinutes must be a finite non-negative number');
  }
  const rawDistance = haversineDistanceKm(restaurantCoords, userCoords);
  const distanceKm = Number(rawDistance.toFixed(2));
  const travelMinutes = estimateTravelMinutes(rawDistance, config);
  const roundedPrep = Math.ceil(prepMinutes);
  return {
    distanceKm,
    prepMinutes: roundedPrep,
    travelMinutes,
    etaMinutes: roundedPrep + travelMinutes,
  };
}
