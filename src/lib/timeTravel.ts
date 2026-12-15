import { bearing } from './geoUtils';
import { progressFromSimulation } from './progressEngine';
import type { GpsPosition, SavedRoute } from '../types';

/** ~75 km/h — 50% faster than the base 50 km/h review speed */
export const TIME_TRAVEL_PLAY_SPEED_MPS = (50 * 1.5) / 3.6;

export function indexAtDistance(
  cumulativeDistances: number[],
  routeLength: number,
  targetDist: number,
): number {
  if (routeLength <= 0) return 0;
  const total = cumulativeDistances[routeLength - 1] ?? 0;
  const clamped = Math.max(0, Math.min(total, targetDist));

  let lo = 0;
  let hi = routeLength - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if ((cumulativeDistances[mid] ?? 0) <= clamped) lo = mid;
    else hi = mid - 1;
  }
  return progressFromSimulation(lo, routeLength);
}

export function positionAtDistance(
  route: SavedRoute,
  targetDist: number,
): GpsPosition {
  const { points, cumulativeDistances } = route;
  const routeLength = points.length;
  if (routeLength === 0) {
    return {
      lat: 0,
      lon: 0,
      accuracy: 5,
      heading: 0,
      speedMps: 0,
      timestamp: Date.now(),
    };
  }
  if (routeLength === 1) {
    const pt = points[0];
    return {
      lat: pt.lat,
      lon: pt.lon,
      accuracy: 5,
      heading: 0,
      speedMps: 0,
      timestamp: Date.now(),
    };
  }

  const total = cumulativeDistances[routeLength - 1] ?? 0;
  const clamped = Math.max(0, Math.min(total, targetDist));

  if (clamped <= 0) {
    const pt = points[0];
    const next = points[1];
    return {
      lat: pt.lat,
      lon: pt.lon,
      accuracy: 5,
      heading: bearing(pt.lat, pt.lon, next.lat, next.lon),
      speedMps: TIME_TRAVEL_PLAY_SPEED_MPS,
      timestamp: Date.now(),
    };
  }

  if (clamped >= total) {
    return positionAtRouteIndex(route, routeLength - 1);
  }

  let lo = 0;
  let hi = routeLength - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if ((cumulativeDistances[mid] ?? 0) <= clamped) lo = mid;
    else hi = mid - 1;
  }

  const segStart = lo;
  const segEnd = Math.min(segStart + 1, routeLength - 1);
  const d0 = cumulativeDistances[segStart] ?? 0;
  const d1 = cumulativeDistances[segEnd] ?? d0;
  const segLen = d1 - d0;
  const t = segLen > 0 ? (clamped - d0) / segLen : 0;

  const p0 = points[segStart];
  const p1 = points[segEnd];
  const lat = p0.lat + (p1.lat - p0.lat) * t;
  const lon = p0.lon + (p1.lon - p0.lon) * t;

  return {
    lat,
    lon,
    accuracy: 5,
    heading: bearing(p0.lat, p0.lon, p1.lat, p1.lon),
    speedMps: TIME_TRAVEL_PLAY_SPEED_MPS,
    timestamp: Date.now(),
  };
}

export function positionAtRouteIndex(
  route: SavedRoute,
  index: number,
): GpsPosition {
  const clamped = progressFromSimulation(index, route.points.length);
  const pt = route.points[clamped] ?? route.points[0];
  const nextIndex = Math.min(clamped + 1, route.points.length - 1);
  const prevIndex = Math.max(clamped - 1, 0);
  const nextPt = route.points[nextIndex];
  const prevPt = route.points[prevIndex];

  const heading =
    clamped < route.points.length - 1
      ? bearing(pt.lat, pt.lon, nextPt.lat, nextPt.lon)
      : bearing(prevPt.lat, prevPt.lon, pt.lat, pt.lon);

  return {
    lat: pt.lat,
    lon: pt.lon,
    accuracy: 5,
    heading,
    speedMps: 0,
    timestamp: Date.now(),
  };
}
