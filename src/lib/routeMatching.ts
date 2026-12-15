import type { RoutePoint } from '../types';
import { angleDifference, bearing, haversineDistance } from './geoUtils';

export interface SegmentProjection {
  /** Distance from GPS point to projected point on segment (meters) */
  distanceM: number;
  /** 0 = at segment start, 1 = at segment end */
  t: number;
  /** Best matching point index for this segment */
  pointIndex: number;
  /** Projected coordinates on the segment */
  lat: number;
  lon: number;
}

/**
 * Project a GPS position onto a line segment (planar approximation).
 * Accurate enough for short road segments.
 */
export function projectOntoSegment(
  lat: number,
  lon: number,
  a: RoutePoint,
  b: RoutePoint,
  segmentStartIndex: number,
): SegmentProjection {
  const dx = b.lon - a.lon;
  const dy = b.lat - a.lat;
  // Degrees of longitude are shorter than degrees of latitude, especially
  // on diagonal streets at high latitudes.
  const lonScale = Math.cos(((a.lat + b.lat) * Math.PI) / 360);
  const lonWeight = lonScale * lonScale;
  const lenSq = dx * dx * lonWeight + dy * dy;

  if (lenSq === 0) {
    return {
      distanceM: haversineDistance(lat, lon, a.lat, a.lon),
      t: 0,
      pointIndex: segmentStartIndex,
      lat: a.lat,
      lon: a.lon,
    };
  }

  const t = Math.max(
    0,
    Math.min(1, ((lon - a.lon) * dx * lonWeight + (lat - a.lat) * dy) / lenSq),
  );

  const projLat = a.lat + t * dy;
  const projLon = a.lon + t * dx;

  return {
    distanceM: haversineDistance(lat, lon, projLat, projLon),
    t,
    pointIndex: t >= 0.55 ? segmentStartIndex + 1 : segmentStartIndex,
    lat: projLat,
    lon: projLon,
  };
}

export interface ForwardMatchOptions {
  /** How far ahead along the GPX to search (meters) */
  forwardMeters: number;
  /** How far behind current progress to search (meters) — for manual override only */
  backwardMeters?: number;
  /** Max GPS offset from route to accept a match (meters) */
  maxOffsetMeters: number;
  /** Current progress index — search stays sequential from here */
  currentProgress: number;
  /** If true, GPX timestamps must increase along matched indices */
  enforceTimestamps?: boolean;
  /** GPS timestamp for time validation */
  gpsTimestamp?: number;
  /**
   * Current driving direction. Route segments pointing the other way are
   * ignored, so the return pass on the same street is never matched early.
   */
  headingDeg?: number;
}

/** Segments differing more than this from the driving direction are skipped. */
const MAX_HEADING_DIFF_DEG = 100;

export interface ForwardMatchResult {
  index: number;
  distanceM: number;
}

/**
 * Find the best matching point along the GPX **sequentially forward**
 * from current progress. Never jumps to a spatially closer point on a
 * different part of a self-crossing route.
 */
export function findSequentialForwardMatch(
  lat: number,
  lon: number,
  points: RoutePoint[],
  cumulativeDistances: number[],
  options: ForwardMatchOptions,
): ForwardMatchResult | null {
  if (points.length < 2) return null;

  const {
    forwardMeters,
    backwardMeters = 0,
    maxOffsetMeters,
    currentProgress,
    enforceTimestamps,
    headingDeg,
  } = options;

  const currentDist = cumulativeDistances[currentProgress] ?? 0;
  const minDist = currentDist - backwardMeters;
  const maxDist = currentDist + forwardMeters;

  const progressTime = points[currentProgress]?.time;

  let bestIndex = currentProgress;
  let bestDistance = Infinity;

  for (let i = 0; i < points.length - 1; i++) {
    const segStart = cumulativeDistances[i] ?? 0;
    const segEnd = cumulativeDistances[i + 1] ?? segStart;

    if (segEnd < minDist) continue;
    if (segStart > maxDist) break;

    // Timestamp monotonicity: skip segments before current GPX time
    if (enforceTimestamps && progressTime !== undefined) {
      const segTime = points[i + 1]?.time;
      if (segTime !== undefined && segTime < progressTime - 5000) continue;
    }

    if (headingDeg !== undefined && segEnd - segStart > 1) {
      const a = points[i];
      const b = points[i + 1];
      const segBearing = bearing(a.lat, a.lon, b.lat, b.lon);
      if (Math.abs(angleDifference(headingDeg, segBearing)) > MAX_HEADING_DIFF_DEG) continue;
    }

    const proj = projectOntoSegment(lat, lon, points[i], points[i + 1], i);

    if (proj.distanceM < bestDistance) {
      bestDistance = proj.distanceM;
      bestIndex = proj.pointIndex;
    }
  }

  if (bestDistance > maxOffsetMeters) return null;

  return { index: bestIndex, distanceM: bestDistance };
}

/** Default garbage-truck speed when GPS/GPX speed unavailable (~30 km/h) */
export const DEFAULT_DRIVING_SPEED_MPS = 8;

/**
 * Estimate current driving speed from GPX timestamps near progress,
 * or from GPS movement between updates.
 */
export function estimateSpeedMps(
  route: { points: RoutePoint[]; cumulativeDistances: number[]; hasTimestamps: boolean },
  progressIndex: number,
  gpsSpeed?: number,
): number {
  if (gpsSpeed !== undefined && gpsSpeed > 0.5) {
    return Math.min(gpsSpeed, 25);
  }

  if (route.hasTimestamps) {
    const lookAhead = Math.min(progressIndex + 10, route.points.length - 1);
    const p0 = route.points[progressIndex];
    const p1 = route.points[lookAhead];
    if (p0?.time && p1?.time && p1.time > p0.time) {
      const dist =
        (route.cumulativeDistances[lookAhead] ?? 0) -
        (route.cumulativeDistances[progressIndex] ?? 0);
      const speed = dist / ((p1.time - p0.time) / 1000);
      if (speed > 0.5 && speed < 25) return speed;
    }
  }

  return DEFAULT_DRIVING_SPEED_MPS;
}

/** Distance from GPS to route segment near current progress (sequential) */
export function distanceToRouteAtProgress(
  lat: number,
  lon: number,
  points: RoutePoint[],
  cumulativeDistances: number[],
  progressIndex: number,
): number {
  const match = findSequentialForwardMatch(
    lat,
    lon,
    points,
    cumulativeDistances,
    {
      currentProgress: progressIndex,
      forwardMeters: 150,
      backwardMeters: 50,
      maxOffsetMeters: 500,
    },
  );
  return match?.distanceM ?? Infinity;
}

export interface RouteMatchCandidate {
  index: number;
  distanceM: number;
  cumulativeDistM: number;
}

/**
 * Find all segments on the route within maxOffset of the GPS position.
 * Used for manual hard-reset and alternate-branch selection.
 */
export function findGlobalRouteMatches(
  lat: number,
  lon: number,
  points: RoutePoint[],
  cumulativeDistances: number[],
  maxOffsetMeters: number,
): RouteMatchCandidate[] {
  if (points.length < 2) return [];

  const raw: RouteMatchCandidate[] = [];

  for (let i = 0; i < points.length - 1; i++) {
    const proj = projectOntoSegment(lat, lon, points[i], points[i + 1], i);
    if (proj.distanceM <= maxOffsetMeters) {
      raw.push({
        index: proj.pointIndex,
        distanceM: proj.distanceM,
        cumulativeDistM: cumulativeDistances[proj.pointIndex] ?? 0,
      });
    }
  }

  raw.sort((a, b) => a.distanceM - b.distanceM);

  // Keep best match per nearby index cluster and per distinct along-route location
  const deduped: RouteMatchCandidate[] = [];
  for (const candidate of raw) {
    const tooCloseIndex = deduped.some(
      (d) => Math.abs(d.index - candidate.index) <= 5,
    );
    if (tooCloseIndex) continue;

    const tooCloseAlong = deduped.some(
      (d) =>
        Math.abs(d.cumulativeDistM - candidate.cumulativeDistM) < 30 &&
        Math.abs(d.index - candidate.index) <= 5,
    );
    if (tooCloseAlong) continue;

    deduped.push(candidate);
  }

  return deduped;
}
