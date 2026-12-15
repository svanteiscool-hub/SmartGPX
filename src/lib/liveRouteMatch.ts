import type { GpsPosition, RoutePoint } from '../types';
import { angleDifference, bearing, haversineDistance } from './geoUtils';
import { projectOntoSegment } from './routeMatching';

export interface LiveRouteMatch {
  /** Last vertex actually reached, not the closest rounded vertex. */
  index: number;
  alongRouteM: number;
  point: Pick<RoutePoint, 'lat' | 'lon'>;
  raw: GpsPosition;
}

const INITIAL_FORWARD_M = 24;
const MAX_FORWARD_M = 120;
const MAX_FIX_ACCURACY_M = 25;

/** Match only the physically reachable part of the current GPX leg. A road
 * visit is identified by its position in the sequence, even on identical geometry. */
export function matchLiveRoute(
  route: { points: RoutePoint[]; cumulativeDistances: number[] },
  fix: GpsPosition,
  progressIndex: number,
  previous: LiveRouteMatch | null,
): LiveRouteMatch | null {
  const { points, cumulativeDistances: dists } = route;
  if (points.length < 2 || !Number.isFinite(fix.accuracy) || fix.accuracy < 0 ||
      fix.accuracy > MAX_FIX_ACCURACY_M) return null;

  const anchor = previous?.alongRouteM ?? dists[progressIndex] ?? 0;
  const tolerance = Math.min(16, Math.max(8, fix.accuracy + 3));
  const elapsed = previous ? (fix.timestamp - previous.raw.timestamp) / 1000 : 0;
  const moved = previous
    ? haversineDistance(previous.raw.lat, previous.raw.lon, fix.lat, fix.lon)
    : 0;
  const speed = fix.speedMps ?? 0;

  // Don't commit GPS jitter at a standstill; check displacement from the last
  // committed fix so slow rolling movement isn't lost across several samples.
  if (previous && speed < 1 && moved < Math.max(2, Math.min(6, fix.accuracy)) &&
      haversineDistance(fix.lat, fix.lon, previous.point.lat, previous.point.lon) <= tolerance) {
    return previous;
  }

  const advance = previous
    ? Math.min(MAX_FORWARD_M, 10 + Math.max(0, elapsed) * 32,
      10 + Math.max(moved * 1.4, Math.min(speed * Math.max(0, elapsed), moved * 2 + 4)))
    : INITIAL_FORWARD_M;
  const heading = speed >= 2 ? fix.heading : null;
  let best: LiveRouteMatch | null = null;
  let bestScore = Infinity;
  for (let i = Math.max(0, progressIndex - 1); i + 1 < points.length; i++) {
    const start = dists[i];
    const end = dists[i + 1];
    if (start > anchor + advance) break;
    // Equal distances can also indicate a discontinuity between pen strokes.
    if (!(end > start) || end < anchor - 5) continue;
    const a = points[i];
    const b = points[i + 1];
    const proj = projectOntoSegment(fix.lat, fix.lon, a, b, i);
    if (proj.distanceM > tolerance) continue;
    const along = start + (end - start) * proj.t;
    // On resume there may be no live anchor yet, and a sparse GPX may have
    // saved the start of a long segment. Allow recovery on that segment only.
    if (along < anchor - 5 || (along > anchor + advance && (previous || i !== progressIndex))) continue;
    if (heading !== null && Math.abs(angleDifference(heading, bearing(a.lat, a.lon, b.lat, b.lon))) > 105) {
      continue;
    }

    // Bias to continuity when two nearby legs are both plausible. Exact
    // overlaps keep the earlier pass unless movement/course supports the next.
    const score = proj.distanceM + Math.abs(along - anchor) * 0.3;
    if (score >= bestScore) continue;
    if (along < anchor) {
      if (!previous || haversineDistance(fix.lat, fix.lon, previous.point.lat, previous.point.lon) > tolerance) continue;
      best = previous;
    } else {
      const finish = i + 2 === points.length && end - along <= 2 &&
        haversineDistance(fix.lat, fix.lon, b.lat, b.lon) <= tolerance;
      best = {
        index: finish || proj.t === 1 ? i + 1 : i,
        alongRouteM: finish ? end : along,
        point: finish ? b : proj,
        raw: fix,
      };
    }
    bestScore = score;
  }
  // No trustworthy match: leave the GPS marker raw and don't advance the route.
  return best;
}
