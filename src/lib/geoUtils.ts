import type { RoutePoint } from '../types';

const EARTH_RADIUS_M = 6_371_000;

/** Haversine distance between two coordinates in meters */
export function haversineDistance(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(a));
}

/** Bearing from point A to B in degrees (0 = north, clockwise) */
export function bearing(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const toDeg = (rad: number) => (rad * 180) / Math.PI;
  const dLon = toRad(lon2 - lon1);
  const y = Math.sin(dLon) * Math.cos(toRad(lat2));
  const x =
    Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
    Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(dLon);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

/** Shortest signed angle difference in degrees (-180 to 180) */
export function angleDifference(from: number, to: number): number {
  let diff = to - from;
  while (diff > 180) diff -= 360;
  while (diff < -180) diff += 360;
  return diff;
}

/** Move a point lateral to a road bearing (positive = right side) */
export function offsetLateralM(
  lat: number,
  lon: number,
  roadBearingDeg: number,
  lateralM: number,
): { lat: number; lon: number } {
  if (Math.abs(lateralM) < 1e-6) return { lat, lon };
  const perp = ((roadBearingDeg + 90) * Math.PI) / 180;
  const dLat = ((lateralM / EARTH_RADIUS_M) * (180 / Math.PI)) * Math.cos(perp);
  const dLon =
    ((lateralM / EARTH_RADIUS_M) * (180 / Math.PI)) * Math.sin(perp) /
    Math.cos((lat * Math.PI) / 180);
  return { lat: lat + dLat, lon: lon + dLon };
}

/**
 * Find the index of the closest point on the route to the given GPS position.
 * Uses brute-force search — acceptable for routes with thousands of points.
 */
export function findClosestPointIndex(
  lat: number,
  lon: number,
  points: RoutePoint[],
): number {
  if (points.length === 0) return 0;

  let closestIndex = 0;
  let minDist = Infinity;

  for (let i = 0; i < points.length; i++) {
    const d = haversineDistance(lat, lon, points[i].lat, points[i].lon);
    if (d < minDist) {
      minDist = d;
      closestIndex = i;
    }
  }

  return closestIndex;
}

/** Build cumulative distance array for a route */
export function buildCumulativeDistances(points: RoutePoint[]): number[] {
  const distances = [0];
  for (let i = 1; i < points.length; i++) {
    const seg = haversineDistance(
      points[i - 1].lat,
      points[i - 1].lon,
      points[i].lat,
      points[i].lon,
    );
    distances.push(distances[i - 1] + seg);
  }
  return distances;
}

/** Interpolate a point along the segment between two route points at a target distance */
function interpolateAtDistance(
  points: RoutePoint[],
  cumulativeDistances: number[],
  targetDist: number,
): RoutePoint {
  for (let i = 1; i < points.length; i++) {
    if (cumulativeDistances[i] >= targetDist) {
      const segLen = cumulativeDistances[i] - cumulativeDistances[i - 1];
      if (segLen === 0) return points[i];
      const t = (targetDist - cumulativeDistances[i - 1]) / segLen;
      return {
        lat: points[i - 1].lat + t * (points[i].lat - points[i - 1].lat),
        lon: points[i - 1].lon + t * (points[i].lon - points[i - 1].lon),
      };
    }
  }
  return points[points.length - 1];
}

/** Route polyline from start to an along-route distance (inclusive tip). */
export function buildSegmentToDistance(
  points: RoutePoint[],
  cumulativeDistances: number[],
  endDistM: number,
): RoutePoint[] {
  if (points.length === 0) return [];
  if (endDistM <= 0) return [{ ...points[0] }];

  const total = cumulativeDistances[cumulativeDistances.length - 1] ?? 0;
  const clampedEnd = Math.min(Math.max(endDistM, 0), total);
  const segment: RoutePoint[] = [{ ...points[0] }];

  for (let i = 1; i < points.length; i++) {
    const dist = cumulativeDistances[i] ?? 0;
    if (dist >= clampedEnd) {
      segment.push(
        interpolateAtDistance(points, cumulativeDistances, clampedEnd),
      );
      break;
    }
    segment.push({ ...points[i] });
  }

  return segment.length >= 2
    ? segment
    : points.slice(0, Math.min(2, points.length)).map((p) => ({ ...p }));
}

/**
 * Extract the upcoming route segment from progress index forward by lookAheadMeters.
 * Only the future portion of the route is returned for display.
 */
export function getUpcomingSegment(
  points: RoutePoint[],
  cumulativeDistances: number[],
  progressIndex: number,
  lookAheadMeters: number,
): RoutePoint[] {
  if (points.length === 0) return [];

  const startDist = cumulativeDistances[progressIndex] ?? 0;
  const endDist = startDist + lookAheadMeters;

  const segment: RoutePoint[] = [points[progressIndex]];

  for (let i = progressIndex + 1; i < points.length; i++) {
    if (cumulativeDistances[i] >= endDist) {
      segment.push(interpolateAtDistance(points, cumulativeDistances, endDist));
      break;
    }
    segment.push(points[i]);
  }

  return segment;
}

/** Upcoming segment from an exact along-route distance, starting at a live position. */
export function getUpcomingSegmentFromDistance(
  points: RoutePoint[],
  cumulativeDistances: number[],
  startDistM: number,
  lookAheadMeters: number,
  startPoint?: RoutePoint,
): RoutePoint[] {
  if (points.length === 0) return [];

  const endDist = startDistM + lookAheadMeters;
  const segment: RoutePoint[] = [
    startPoint ?? interpolateAtDistance(points, cumulativeDistances, startDistM),
  ];

  let i = 0;
  while (i < points.length - 1 && (cumulativeDistances[i + 1] ?? 0) <= startDistM) {
    i++;
  }

  for (let j = i + 1; j < points.length; j++) {
    if ((cumulativeDistances[j] ?? 0) >= endDist) {
      segment.push(interpolateAtDistance(points, cumulativeDistances, endDist));
      break;
    }
    segment.push(points[j]);
  }

  return segment.length >= 2
    ? segment
    : points.slice(0, Math.min(2, points.length));
}

/** Traveled segment from route start to an along-route distance, ending at a live position. */
export function getTraveledSegmentFromDistance(
  points: RoutePoint[],
  cumulativeDistances: number[],
  endDistM: number,
  endPoint?: RoutePoint,
): RoutePoint[] {
  if (points.length === 0) return [];
  if (endDistM <= 0) return [];

  const segment: RoutePoint[] = [points[0]];

  for (let j = 1; j < points.length; j++) {
    if ((cumulativeDistances[j] ?? 0) >= endDistM) {
      segment.push(
        endPoint ?? interpolateAtDistance(points, cumulativeDistances, endDistM),
      );
      break;
    }
    segment.push(points[j]);
  }

  return segment.length >= 2
    ? segment
    : points.slice(0, Math.min(2, points.length));
}

/**
 * All route points from current progress to the end.
 * Used when look-ahead distance is temporarily disabled.
 */
export function getRemainingSegment(
  points: RoutePoint[],
  progressIndex: number,
): RoutePoint[] {
  if (points.length === 0) return [];
  const start = Math.min(progressIndex, points.length - 1);
  return points.slice(start);
}

/** Fit map bounds to a set of route points */
export function getBoundsForPoints(
  points: RoutePoint[],
): [[number, number], [number, number]] | null {
  if (points.length === 0) return null;

  let minLon = points[0].lon;
  let maxLon = points[0].lon;
  let minLat = points[0].lat;
  let maxLat = points[0].lat;

  for (const p of points) {
    minLon = Math.min(minLon, p.lon);
    maxLon = Math.max(maxLon, p.lon);
    minLat = Math.min(minLat, p.lat);
    maxLat = Math.max(maxLat, p.lat);
  }

  return [[minLon, minLat], [maxLon, maxLat]];
}

export function toLineCoordinates(
  points: RoutePoint[],
): [number, number][] {
  return points.map((p) => [p.lon, p.lat]);
}

/** Smooth a GPS position using exponential moving average */
export function smoothPosition(
  prev: { lat: number; lon: number } | null,
  next: { lat: number; lon: number },
  alpha = 0.35,
): { lat: number; lon: number } {
  if (!prev) return next;
  return {
    lat: prev.lat + alpha * (next.lat - prev.lat),
    lon: prev.lon + alpha * (next.lon - prev.lon),
  };
}

/** Distance in meters from a GPS position to the nearest point on the route */
export function distanceToRoute(
  lat: number,
  lon: number,
  points: RoutePoint[],
): number {
  if (points.length === 0) return Infinity;
  const idx = findClosestPointIndex(lat, lon, points);
  const nearest = points[idx];
  return haversineDistance(lat, lon, nearest.lat, nearest.lon);
}

/** Format meters as a human-readable distance string */
export function formatDistance(meters: number): string {
  if (meters >= 1000) {
    return `${(meters / 1000).toFixed(1)} km`;
  }
  return `${Math.round(meters)} m`;
}
