import type { RoutePoint } from '../types';
import { angleDifference, bearing, haversineDistance } from './geoUtils';

/** Minimum spacing between kept points on straight sections (meters). */
export const EDITOR_SIMPLIFY_MIN_SPACING_M = 12;

/** Keep vertices where the path turns at least this much (degrees). */
export const EDITOR_SIMPLIFY_MIN_TURN_DEG = 25;

function turnAngleAt(points: RoutePoint[], index: number): number {
  if (index <= 0 || index >= points.length - 1) return 0;

  const inbound = bearing(
    points[index - 1].lat,
    points[index - 1].lon,
    points[index].lat,
    points[index].lon,
  );
  const outbound = bearing(
    points[index].lat,
    points[index].lon,
    points[index + 1].lat,
    points[index + 1].lon,
  );

  return Math.abs(angleDifference(inbound, outbound));
}

/**
 * Thin a dense GPX track: keep clear turns, drop GPS jitter and micro-backtracking.
 * Straights are sampled at `minSpacingM`; corners above `minTurnAngleDeg` are kept.
 */
export function simplifyRoutePoints(
  points: RoutePoint[],
  options?: {
    minSpacingM?: number;
    minTurnAngleDeg?: number;
  },
): RoutePoint[] {
  if (points.length <= 2) return points.map((p) => ({ ...p }));

  const minSpacing = options?.minSpacingM ?? EDITOR_SIMPLIFY_MIN_SPACING_M;
  const minTurn = options?.minTurnAngleDeg ?? EDITOR_SIMPLIFY_MIN_TURN_DEG;

  const kept: RoutePoint[] = [{ ...points[0] }];

  for (let i = 1; i < points.length - 1; i++) {
    const last = kept[kept.length - 1];
    const candidate = points[i];
    const dist = haversineDistance(
      last.lat,
      last.lon,
      candidate.lat,
      candidate.lon,
    );
    const turn = turnAngleAt(points, i);

    if (turn >= minTurn || dist >= minSpacing) {
      kept.push({ ...candidate });
    }
  }

  const end = points[points.length - 1];
  const lastKept = kept[kept.length - 1];
  if (
    Math.abs(lastKept.lat - end.lat) > 1e-7 ||
    Math.abs(lastKept.lon - end.lon) > 1e-7
  ) {
    kept.push({ ...end });
  }

  return kept.length >= 2 ? kept : points.slice(0, 2).map((p) => ({ ...p }));
}

/**
 * Thin a dense drawn/uploaded track without merging separate pen strokes.
 */
export function simplifyRoutePointsPerSegment(
  points: RoutePoint[],
  segmentStarts: number[] | undefined,
  options?: {
    minSpacingM?: number;
    minTurnAngleDeg?: number;
  },
): RoutePoint[] {
  if (points.length <= 2) return points.map((p) => ({ ...p }));

  const starts = segmentStarts?.length ? segmentStarts : [0];
  const simplified: RoutePoint[] = [];

  for (let i = 0; i < starts.length; i++) {
    const from = starts[i];
    const to = i + 1 < starts.length ? starts[i + 1] : points.length;
    const slice = points.slice(from, to);
    if (slice.length === 0) continue;

    const thinned = simplifyRoutePoints(slice, options);
    if (simplified.length === 0) {
      simplified.push(...thinned);
      continue;
    }

    const last = simplified[simplified.length - 1];
    const first = thinned[0];
    if (
      last &&
      first &&
      Math.abs(last.lat - first.lat) < 1e-7 &&
      Math.abs(last.lon - first.lon) < 1e-7
    ) {
      simplified.push(...thinned.slice(1));
    } else {
      simplified.push(...thinned);
    }
  }

  return simplified.length >= 2
    ? simplified
    : points.slice(0, 2).map((p) => ({ ...p }));
}
