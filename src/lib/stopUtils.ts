import type { RouteStop, SavedRoute } from '../types';
import { haversineDistance } from './geoUtils';
import { projectOntoSegment } from './routeMatching';

/** GPS distance to count as arrived at a stop (meters) */
export const STOP_ARRIVAL_RADIUS_M = 100;

export function findNearestRoutePosition(
  lat: number,
  lon: number,
  route: SavedRoute,
): { routeIndex: number; cumulativeDistM: number } {
  const { points, cumulativeDistances } = route;
  if (points.length === 0) {
    return { routeIndex: 0, cumulativeDistM: 0 };
  }

  if (points.length === 1) {
    return { routeIndex: 0, cumulativeDistM: 0 };
  }

  let bestIndex = 0;
  let bestDistance = Infinity;
  let bestCumulative = 0;

  for (let i = 0; i < points.length - 1; i++) {
    const proj = projectOntoSegment(lat, lon, points[i], points[i + 1], i);
    if (proj.distanceM >= bestDistance) continue;

    const segLen =
      (cumulativeDistances[i + 1] ?? 0) - (cumulativeDistances[i] ?? 0);
    bestDistance = proj.distanceM;
    bestIndex = proj.pointIndex;
    bestCumulative = (cumulativeDistances[i] ?? 0) + segLen * proj.t;
  }

  return { routeIndex: bestIndex, cumulativeDistM: bestCumulative };
}

/** Max distance a manual turn can be moved from its placement point (meters) */
export const MANUAL_TURN_MAX_OFFSET_M = 30;

export function getRoutePositionAtDistance(
  route: SavedRoute,
  distanceM: number,
): {
  routeIndex: number;
  cumulativeDistM: number;
  lat: number;
  lon: number;
} {
  const { points, cumulativeDistances } = route;
  if (points.length === 0) {
    return { routeIndex: 0, cumulativeDistM: 0, lat: 0, lon: 0 };
  }

  if (points.length === 1) {
    const point = points[0];
    return {
      routeIndex: 0,
      cumulativeDistM: 0,
      lat: point.lat,
      lon: point.lon,
    };
  }

  const total = cumulativeDistances[cumulativeDistances.length - 1] ?? 0;
  const clamped = Math.max(0, Math.min(distanceM, total));

  let lo = 0;
  let hi = points.length - 2;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if ((cumulativeDistances[mid] ?? 0) <= clamped) lo = mid;
    else hi = mid - 1;
  }

  const i = lo;
  const startDist = cumulativeDistances[i] ?? 0;
  const endDist = cumulativeDistances[i + 1] ?? startDist;
  const segLen = endDist - startDist;
  const t = segLen > 0 ? (clamped - startDist) / segLen : 0;
  const a = points[i];
  const b = points[i + 1];

  return {
    routeIndex: t >= 0.55 ? i + 1 : i,
    cumulativeDistM: clamped,
    lat: a.lat + t * (b.lat - a.lat),
    lon: a.lon + t * (b.lon - a.lon),
  };
}

/**
 * Keep a turn on the route within ±maxOffsetM of its placement anchor.
 * Never jumps to distant route segments.
 */
export function constrainTurnOnRoute(
  lat: number,
  lon: number,
  route: SavedRoute,
  anchorCumulativeDistM: number,
  maxOffsetM = MANUAL_TURN_MAX_OFFSET_M,
): {
  routeIndex: number;
  cumulativeDistM: number;
  lat: number;
  lon: number;
} {
  const { points, cumulativeDistances } = route;
  if (points.length <= 1) {
    return getRoutePositionAtDistance(route, 0);
  }

  const total = cumulativeDistances[cumulativeDistances.length - 1] ?? 0;
  const minDist = Math.max(0, anchorCumulativeDistM - maxOffsetM);
  const maxDist = Math.min(total, anchorCumulativeDistM + maxOffsetM);

  let bestIndex = 0;
  let bestDistance = Infinity;
  let bestCumulative = anchorCumulativeDistM;
  let bestLat = lat;
  let bestLon = lon;

  for (let i = 0; i < points.length - 1; i++) {
    const segStartDist = cumulativeDistances[i] ?? 0;
    const segEndDist = cumulativeDistances[i + 1] ?? 0;
    if (segEndDist < minDist || segStartDist > maxDist) continue;

    const proj = projectOntoSegment(lat, lon, points[i], points[i + 1], i);
    const segLen = segEndDist - segStartDist;
    let cumulative = segStartDist + segLen * proj.t;
    cumulative = Math.max(minDist, Math.min(maxDist, cumulative));

    const t = segLen > 0 ? (cumulative - segStartDist) / segLen : 0;
    const snapLat = points[i].lat + t * (points[i + 1].lat - points[i].lat);
    const snapLon = points[i].lon + t * (points[i + 1].lon - points[i].lon);
    const distanceM = haversineDistance(lat, lon, snapLat, snapLon);

    if (distanceM >= bestDistance) continue;

    bestDistance = distanceM;
    bestIndex = t >= 0.55 ? i + 1 : i;
    bestCumulative = cumulative;
    bestLat = snapLat;
    bestLon = snapLon;
  }

  if (bestDistance === Infinity) {
    return getRoutePositionAtDistance(route, anchorCumulativeDistM);
  }

  return {
    routeIndex: bestIndex,
    cumulativeDistM: bestCumulative,
    lat: bestLat,
    lon: bestLon,
  };
}

export function createRouteStop(
  lat: number,
  lon: number,
  name: string,
  route: SavedRoute,
): RouteStop {
  const trimmed = name.trim();
  const { routeIndex, cumulativeDistM } = findNearestRoutePosition(lat, lon, route);

  return {
    id: crypto.randomUUID(),
    name: trimmed,
    lat,
    lon,
    routeIndex,
    cumulativeDistM,
    createdAt: Date.now(),
  };
}

/** First unvisited stop the driver has reached (GPS proximity + along-route progress). */
export function getArrivedStop(
  stops: RouteStop[],
  lat: number,
  lon: number,
  progressDistM: number,
  visitedStopIds: string[],
): RouteStop | null {
  if (stops.length === 0) return null;

  const visited = new Set(visitedStopIds);
  const sorted = [...stops].sort(
    (a, b) => a.cumulativeDistM - b.cumulativeDistM || a.createdAt - b.createdAt,
  );

  for (const stop of sorted) {
    if (visited.has(stop.id)) continue;
    // Skip stops far ahead on the route; GPS can still reach them before index catches up.
    if (stop.cumulativeDistM > progressDistM + STOP_ARRIVAL_RADIUS_M * 3) continue;

    const dist = haversineDistance(lat, lon, stop.lat, stop.lon);
    if (dist <= STOP_ARRIVAL_RADIUS_M) {
      return stop;
    }
  }

  return null;
}

export function isWithinStopArrivalRadius(
  lat: number,
  lon: number,
  stop: RouteStop,
): boolean {
  return (
    haversineDistance(lat, lon, stop.lat, stop.lon) <= STOP_ARRIVAL_RADIUS_M
  );
}
