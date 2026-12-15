import type { RoutePoint, SavedRoute, TurnHint } from '../types';
import { manualTurnsToDetected } from './manualTurns';
import { getRawGeometry } from './routeGeometry';
import { angleDifference, bearing } from './geoUtils';
import { DEFAULT_DRIVING_SPEED_MPS, estimateSpeedMps } from './routeMatching';

/** Minimum turn angle for a hint (intersections typically 30–90°) */
const MIN_TURN_ANGLE = 28;

/** Heading change at or above this is a turn-around (C-trucks cannot U-turn in one move) */
const TURN_AROUND_ANGLE = 135;

/** Max distance between two turns that form one truck turnaround maneuver (meters) */
const TURNAROUND_MANEUVER_MAX_SPAN_M = 180;

/** Min along-route span between the two turns in a turnaround maneuver (meters) */
const TURNAROUND_MANEUVER_MIN_SPAN_M = 15;

/** Net heading reversal required to classify a two-turn maneuver as turn-around (degrees) */
const TURNAROUND_NET_REVERSAL = 140;

/** Bearing smoothing window along the route (meters) — short GPS sample */
const BEARING_WINDOW_M = 18;

/**
 * Road-aligned bearing window: sample approach / departure along the
 * matched centerline so left/right reflects the road, not a GPX kink.
 */
const ROAD_BEARING_WINDOW_M = 42;

/** Minimum straight approach before a turn counts as an intersection turn */
const MIN_STRAIGHT_APPROACH_M = 18;

/** Minimum distance between separate turn alerts */
const MIN_TURN_SEPARATION_M = 25;

/** After a turn, the route must keep the new heading for at least this far (meters) */
const MIN_TURN_HOLD_M = 10;

/** Max bearing drift allowed while holding the new heading (degrees) */
const TURN_HOLD_BEARING_TOLERANCE = 25;

/** If the path returns this close to the old heading within the hold distance, ignore the turn */
const TURN_REVERT_TO_APPROACH_TOLERANCE = 20;

/** Show navigation instruction when this many meters before the turn */
export const TURN_ALERT_LEAD_M = 200;

/** Hide instruction when closer than this (already at the maneuver) */
const TURN_ALERT_MIN_M = 0;

/** Keep turn-around alerts visible this far past the maneuver point (meters) */
export const TURNAROUND_ALERT_TAIL_M = 120;

/** Keep map rotation on the incoming road until this far into the new road (meters) */
export const TURN_ROTATION_COMMIT_M = 10;

const TURN_CACHE_VERSION = 2;

const turnCache = new Map<string, DetectedTurn[]>();

export interface DetectedTurn {
  index: number;
  direction: 'left' | 'right' | 'turn-around';
  angle: number;
  /** Exact along-route distance for manual turns */
  cumulativeDistM?: number;
}

interface RouteTurnContext {
  points: RoutePoint[];
  cumulativeDistances: number[];
}

/**
 * Average bearing over a distance window ending at point index.
 * Smooths GPS noise and makes intersection turns easier to detect.
 */
function bearingAtWindow(
  points: RoutePoint[],
  cumulativeDistances: number[],
  endIndex: number,
  windowM: number,
  forward: boolean,
): number | null {
  const endDist = cumulativeDistances[endIndex] ?? 0;
  const targetDist = forward ? endDist + windowM : endDist - windowM;

  let otherIndex = endIndex;
  if (forward) {
    for (let i = endIndex + 1; i < points.length; i++) {
      otherIndex = i;
      if ((cumulativeDistances[i] ?? 0) >= targetDist) break;
    }
    if (otherIndex === endIndex) return null;
    return bearing(
      points[endIndex].lat,
      points[endIndex].lon,
      points[otherIndex].lat,
      points[otherIndex].lon,
    );
  }

  for (let i = endIndex - 1; i >= 0; i--) {
    otherIndex = i;
    if ((cumulativeDistances[i] ?? 0) <= targetDist) break;
  }
  if (otherIndex === endIndex) return null;
  return bearing(
    points[otherIndex].lat,
    points[otherIndex].lon,
    points[endIndex].lat,
    points[endIndex].lon,
  );
}

/** Check if approach to index is reasonably straight (not already in a curve) */
function hasStraightApproach(
  points: RoutePoint[],
  cumulativeDistances: number[],
  index: number,
): boolean {
  const dist = cumulativeDistances[index] ?? 0;
  const startDist = dist - MIN_STRAIGHT_APPROACH_M;

  let i0 = index;
  for (let i = index - 1; i >= 0; i--) {
    i0 = i;
    if ((cumulativeDistances[i] ?? 0) <= startDist) break;
  }

  if (i0 >= index) return true;

  const b1 = bearing(
    points[i0].lat,
    points[i0].lon,
    points[index].lat,
    points[index].lon,
  );
  const b2 = bearing(
    points[Math.max(0, index - 1)].lat,
    points[Math.max(0, index - 1)].lon,
    points[index].lat,
    points[index].lon,
  );

  return Math.abs(angleDifference(b1, b2)) < 15;
}

/**
 * True when the route keeps the post-turn heading for at least {@link MIN_TURN_HOLD_M}.
 * Filters brief GPX kinks (e.g. roundabout geometry) that bend then straighten again.
 */
function holdsNewBearing(
  points: RoutePoint[],
  cumulativeDistances: number[],
  turnIndex: number,
  beforeBearing: number,
  afterBearing: number,
): boolean {
  const startDist = cumulativeDistances[turnIndex] ?? 0;

  let holdIndex = turnIndex;
  for (let i = turnIndex + 1; i < points.length; i++) {
    holdIndex = i;
    if ((cumulativeDistances[i] ?? 0) - startDist >= MIN_TURN_HOLD_M) break;
  }

  const traveled = (cumulativeDistances[holdIndex] ?? 0) - startDist;
  if (traveled < MIN_TURN_HOLD_M * 0.85) {
    return false;
  }

  const bearingAfterHold = bearing(
    points[turnIndex].lat,
    points[turnIndex].lon,
    points[holdIndex].lat,
    points[holdIndex].lon,
  );

  const holdDrift = Math.abs(angleDifference(afterBearing, bearingAfterHold));
  if (holdDrift > TURN_HOLD_BEARING_TOLERANCE) {
    return false;
  }

  const revertedToApproach =
    Math.abs(angleDifference(beforeBearing, bearingAfterHold)) <=
    TURN_REVERT_TO_APPROACH_TOLERANCE;
  const stillTurned =
    Math.abs(angleDifference(beforeBearing, bearingAfterHold)) >= MIN_TURN_ANGLE;

  return stillTurned && !revertedToApproach;
}

/**
 * Classify left/right from the inbound road vs outbound road bearings.
 * Positive signed change = right (clockwise), matching navigation convention.
 */
function directionFromRoadBearings(
  approachBearing: number,
  departureBearing: number,
): 'left' | 'right' {
  return angleDifference(approachBearing, departureBearing) > 0
    ? 'right'
    : 'left';
}

function detectRawTurns(
  points: RoutePoint[],
  cumulativeDistances: number[],
): DetectedTurn[] {
  const turns: DetectedTurn[] = [];
  if (points.length < 3) return turns;

  for (let i = 1; i < points.length - 1; i++) {
    // Local kink (short window) finds the corner; road windows decide direction.
    const localBefore = bearingAtWindow(
      points,
      cumulativeDistances,
      i,
      BEARING_WINDOW_M,
      false,
    );
    const localAfter = bearingAtWindow(
      points,
      cumulativeDistances,
      i,
      BEARING_WINDOW_M,
      true,
    );
    if (localBefore === null || localAfter === null) continue;

    const localDiff = angleDifference(localBefore, localAfter);
    const localAbs = Math.abs(localDiff);
    if (localAbs < MIN_TURN_ANGLE) continue;

    const approach =
      bearingAtWindow(
        points,
        cumulativeDistances,
        i,
        ROAD_BEARING_WINDOW_M,
        false,
      ) ?? localBefore;
    const departure =
      bearingAtWindow(
        points,
        cumulativeDistances,
        i,
        ROAD_BEARING_WINDOW_M,
        true,
      ) ?? localAfter;

    const roadDiff = angleDifference(approach, departure);
    const roadAbs = Math.abs(roadDiff);
    if (roadAbs < MIN_TURN_ANGLE * 0.85) continue;

    if (roadAbs < 40 && !hasStraightApproach(points, cumulativeDistances, i)) {
      continue;
    }

    if (!holdsNewBearing(points, cumulativeDistances, i, approach, departure)) {
      continue;
    }

    turns.push({
      index: i,
      direction: directionFromRoadBearings(approach, departure),
      angle: roadAbs,
    });
  }

  return mergeNearbyTurns(turns, cumulativeDistances);
}

/**
 * Classify sharp reversals and classic C-truck turnarounds.
 *
 * Swedish garbage trucks often cannot swing in a tight circle — the GPX may
 * show turn left → short leg (reverse) → turn left again to rejoin the road
 * in the opposite direction. We merge that pattern into one "turn around" hint.
 */
function classifyTurnarounds(
  points: RoutePoint[],
  cumulativeDistances: number[],
  turns: DetectedTurn[],
): DetectedTurn[] {
  const result: DetectedTurn[] = [];
  let i = 0;

  while (i < turns.length) {
    const t1 = turns[i];

    if (t1.angle >= TURN_AROUND_ANGLE) {
      result.push({ ...t1, direction: 'turn-around' });
      i++;
      continue;
    }

    if (i + 1 < turns.length) {
      const t2 = turns[i + 1];
      const span =
        (cumulativeDistances[t2.index] ?? 0) - (cumulativeDistances[t1.index] ?? 0);

      if (
        span >= TURNAROUND_MANEUVER_MIN_SPAN_M &&
        span <= TURNAROUND_MANEUVER_MAX_SPAN_M &&
        t1.direction === t2.direction &&
        t1.direction !== 'turn-around' &&
        t2.direction !== 'turn-around'
      ) {
        const before = bearingAtWindow(
          points,
          cumulativeDistances,
          t1.index,
          BEARING_WINDOW_M,
          false,
        );
        const after = bearingAtWindow(
          points,
          cumulativeDistances,
          t2.index,
          BEARING_WINDOW_M,
          true,
        );

        if (before !== null && after !== null) {
          const netReversal = Math.abs(angleDifference(before, after));
          if (netReversal >= TURNAROUND_NET_REVERSAL) {
            result.push({
              index: t2.index,
              direction: 'turn-around',
              angle: netReversal,
            });
            i += 2;
            continue;
          }
        }
      }
    }

    result.push(t1);
    i++;
  }

  return result;
}

/**
 * Detect turns using inbound vs outbound road bearings on the path.
 * After map-matching, this follows the road centerline (not GPS kink angles).
 */
export function detectTurns(
  points: RoutePoint[],
  cumulativeDistances: number[],
): DetectedTurn[] {
  const raw = detectRawTurns(points, cumulativeDistances);
  return classifyTurnarounds(points, cumulativeDistances, raw);
}

/** Cached turn list for a route — computed once when the route is loaded */
export function getRouteTurns(
  route: RouteTurnContext & Pick<SavedRoute, 'id' | 'isEditedVersion' | 'manualTurns' | 'rawPoints' | 'rawCumulativeDistances'>,
): DetectedTurn[] {
  const manualKey =
    route.isEditedVersion && route.manualTurns?.length
      ? `:m${route.manualTurns.map((t) => `${t.routeIndex}-${t.direction}`).join(',')}`
      : '';
  const cacheKey = `${route.id}:v${TURN_CACHE_VERSION}${manualKey}`;
  const cached = turnCache.get(cacheKey);
  if (cached) return cached;

  let turns: DetectedTurn[];
  if (route.isEditedVersion && (route.manualTurns?.length ?? 0) > 0) {
    // Explicit editor turns override auto detection
    turns = manualTurnsToDetected(route.manualTurns ?? []);
  } else if (route.isEditedVersion) {
    // Matched / edited geometry is the road centerline — detect from display points
    turns = detectTurns(route.points, route.cumulativeDistances);
  } else {
    const { points, cumulativeDistances } = getRawGeometry(route as SavedRoute);
    turns = detectTurns(points, cumulativeDistances);
  }

  turnCache.set(cacheKey, turns);
  return turns;
}

export function clearRouteTurnCache(routeId?: string): void {
  if (routeId) {
    for (const key of turnCache.keys()) {
      if (key.startsWith(`${routeId}:`)) turnCache.delete(key);
    }
    return;
  }
  turnCache.clear();
}

/** Keep the sharpest turn when multiple detections cluster together */
function mergeNearbyTurns(
  turns: DetectedTurn[],
  cumulativeDistances: number[],
): DetectedTurn[] {
  if (turns.length === 0) return turns;

  const merged: DetectedTurn[] = [];
  let cluster = [turns[0]];

  for (let i = 1; i < turns.length; i++) {
    const prevDist = cumulativeDistances[cluster[cluster.length - 1].index] ?? 0;
    const dist = cumulativeDistances[turns[i].index] ?? 0;

    if (dist - prevDist < MIN_TURN_SEPARATION_M) {
      cluster.push(turns[i]);
    } else {
      merged.push(sharpestInCluster(cluster));
      cluster = [turns[i]];
    }
  }

  merged.push(sharpestInCluster(cluster));
  return merged;
}

function sharpestInCluster(cluster: DetectedTurn[]): DetectedTurn {
  return cluster.reduce((best, t) => (t.angle > best.angle ? t : best));
}

/** Format distance for navigation labels, e.g. "200 m" or "1.2 km" */
/** Human-readable navigation line shown on the map */
export function formatInstructionDistance(meters: number): string {
  if (meters >= 1000) {
    return `${(meters / 1000).toFixed(1)} km`;
  }
  // Smooth 1 m steps so the approach countdown actually ticks down.
  const rounded = Math.max(0, Math.round(meters));
  return `${rounded} m`;
}

/** Human-readable navigation line shown on the map */
export function formatTurnInstruction(hint: TurnHint): string {
  const dist = formatInstructionDistance(hint.distanceFromProgress);
  switch (hint.direction) {
    case 'left':
      return `Left in ${dist}`;
    case 'right':
      return `Right in ${dist}`;
    case 'turn-around':
      return `Turn around in ${dist}`;
  }
}

/** Direction only — no distance (used by turn alert UI) */
export function formatTurnDirection(hint: TurnHint): string {
  switch (hint.direction) {
    case 'left':
      return 'Left';
    case 'right':
      return 'Right';
    case 'turn-around':
      return 'Turn around';
  }
}

/** Fill ratio for turn alert: 0 at {@link TURN_ALERT_LEAD_M} m, 1 at 0 m */
export function turnAlertFillRatio(distanceM: number): number {
  const clamped = Math.min(TURN_ALERT_LEAD_M, Math.max(0, distanceM));
  return (TURN_ALERT_LEAD_M - clamped) / TURN_ALERT_LEAD_M;
}

/**
 * Upcoming turn hints ahead of current progress, nearest first.
 * Instructions appear within {@link TURN_ALERT_LEAD_M} meters of each maneuver.
 */
export function getUpcomingTurnHints(
  turns: DetectedTurn[],
  progressIndex: number,
  cumulativeDistances: number[],
  progressDistM?: number,
  maxCount = 2,
  reverse = false,
): TurnHint[] {
  const progressDist =
    progressDistM ?? cumulativeDistances[progressIndex] ?? 0;
  const hints: TurnHint[] = [];

  for (const turn of turns) {
    const turnDist =
      turn.cumulativeDistM ?? cumulativeDistances[turn.index] ?? 0;

    if (reverse) {
      if (turnDist >= progressDist - 0.5) continue;

      const behind = progressDist - turnDist;
      if (behind < TURN_ALERT_MIN_M || behind > TURN_ALERT_LEAD_M) continue;

      hints.push({
        index: turn.index,
        direction: turn.direction,
        distanceFromProgress: behind,
        angle: turn.angle,
        cumulativeDistM: turnDist,
      });
      continue;
    }

    if (turn.direction === 'turn-around') {
      if (turnDist > progressDist) {
        const ahead = turnDist - progressDist;
        if (ahead > TURN_ALERT_LEAD_M) continue;
      } else {
        const past = progressDist - turnDist;
        if (past > TURNAROUND_ALERT_TAIL_M) continue;
      }

      hints.push({
        index: turn.index,
        direction: turn.direction,
        distanceFromProgress: Math.abs(turnDist - progressDist),
        angle: turn.angle,
        cumulativeDistM: turnDist,
      });
      continue;
    }

    if (turnDist <= progressDist) continue;

    const ahead = turnDist - progressDist;
    if (ahead < TURN_ALERT_MIN_M || ahead > TURN_ALERT_LEAD_M) continue;

    hints.push({
      index: turn.index,
      direction: turn.direction,
      distanceFromProgress: ahead,
      angle: turn.angle,
      cumulativeDistM: turnDist,
    });
  }

  hints.sort((a, b) => a.distanceFromProgress - b.distanceFromProgress);
  return hints.slice(0, maxCount);
}

/** Next N turn maneuvers along the route, regardless of alert lead distance. */
export function getNextTurnHintsOnRoute(
  turns: DetectedTurn[],
  progressIndex: number,
  cumulativeDistances: number[],
  progressDistM?: number,
  maxCount = 4,
): TurnHint[] {
  const progressDist =
    progressDistM ?? cumulativeDistances[progressIndex] ?? 0;
  const hints: TurnHint[] = [];

  for (const turn of turns) {
    const turnDist =
      turn.cumulativeDistM ?? cumulativeDistances[turn.index] ?? 0;
    if (turnDist <= progressDist + 0.5) continue;

    hints.push({
      index: turn.index,
      direction: turn.direction,
      distanceFromProgress: turnDist - progressDist,
      angle: turn.angle,
      cumulativeDistM: turnDist,
    });
  }

  hints.sort((a, b) => a.distanceFromProgress - b.distanceFromProgress);
  return hints.slice(0, maxCount);
}

/**
 * Find the next turn hint ahead of current progress.
 * Instructions appear within {@link TURN_ALERT_LEAD_M} meters of the maneuver.
 */
export function getUpcomingTurnHint(
  turns: DetectedTurn[],
  progressIndex: number,
  cumulativeDistances: number[],
  _speedMps = DEFAULT_DRIVING_SPEED_MPS,
  progressDistM?: number,
  reverse = false,
): TurnHint | null {
  const hints = getUpcomingTurnHints(
    turns,
    progressIndex,
    cumulativeDistances,
    progressDistM,
    1,
    reverse,
  );
  return hints[0] ?? null;
}

/** Bearing of the road leg approaching a turn (before the intersection). */
export function getTurnApproachBearing(
  points: RoutePoint[],
  cumulativeDistances: number[],
  turnIndex: number,
): number | null {
  return (
    bearingAtWindow(
      points,
      cumulativeDistances,
      turnIndex,
      ROAD_BEARING_WINDOW_M,
      false,
    ) ??
    bearingAtWindow(
      points,
      cumulativeDistances,
      turnIndex,
      BEARING_WINDOW_M,
      false,
    )
  );
}

function getRouteBearingAtProgress(
  points: RoutePoint[],
  cumulativeDistances: number[],
  progressIndex: number,
): number | null {
  const smoothed = bearingAtWindow(
    points,
    cumulativeDistances,
    progressIndex,
    BEARING_WINDOW_M,
    true,
  );
  if (smoothed !== null) return smoothed;

  if (progressIndex >= points.length - 1) return null;
  const a = points[progressIndex];
  const b = points[progressIndex + 1];
  return bearing(a.lat, a.lon, b.lat, b.lon);
}

function segmentIndexAtDistance(
  cumulativeDistances: number[],
  distM: number,
): number {
  for (let i = cumulativeDistances.length - 2; i >= 0; i--) {
    if ((cumulativeDistances[i] ?? 0) <= distM) return i;
  }
  return 0;
}

/** Travel direction along the route at an along-route distance (meters). */
export function getRouteBearingAtDistance(
  points: RoutePoint[],
  cumulativeDistances: number[],
  distM: number,
): number | null {
  const segIndex = segmentIndexAtDistance(cumulativeDistances, distM);
  const smoothed = bearingAtWindow(
    points,
    cumulativeDistances,
    segIndex,
    BEARING_WINDOW_M,
    true,
  );
  if (smoothed !== null) return smoothed;

  if (segIndex >= points.length - 1) return null;
  const a = points[segIndex];
  const b = points[segIndex + 1];
  return bearing(a.lat, a.lon, b.lat, b.lon);
}

/**
 * Map / marker rotation target at the current along-route distance.
 * Keeps straight-road alignment when GPS sits between GPX vertices.
 */
export function getRotationTargetHeadingAtDist(
  points: RoutePoint[],
  cumulativeDistances: number[],
  turns: DetectedTurn[],
  progressDistM: number,
  gpsHeading: number | null,
  options?: { followRoute?: boolean },
): number | null {
  for (const turn of turns) {
    const turnDist = cumulativeDistances[turn.index] ?? 0;
    const zoneStart = turnDist - TURN_ALERT_LEAD_M;
    const zoneEnd = turnDist + TURN_ROTATION_COMMIT_M;

    if (progressDistM >= zoneStart && progressDistM < zoneEnd) {
      const approach = getTurnApproachBearing(
        points,
        cumulativeDistances,
        turn.index,
      );
      if (approach !== null) return approach;
    }
  }

  const routeBearing = getRouteBearingAtDistance(
    points,
    cumulativeDistances,
    progressDistM,
  );
  if (options?.followRoute) {
    return routeBearing ?? gpsHeading;
  }

  return gpsHeading ?? routeBearing;
}

/**
 * Map rotation target that stays on the incoming road when nearing a turn,
 * and until {@link TURN_ROTATION_COMMIT_M} meters into the new road.
 */
export function getRotationTargetHeading(
  points: RoutePoint[],
  cumulativeDistances: number[],
  turns: DetectedTurn[],
  progressIndex: number,
  gpsHeading: number | null,
  options?: { followRoute?: boolean },
): number | null {
  const progressDist = cumulativeDistances[progressIndex] ?? 0;

  for (const turn of turns) {
    const turnDist = cumulativeDistances[turn.index] ?? 0;
    const zoneStart = turnDist - TURN_ALERT_LEAD_M;
    const zoneEnd = turnDist + TURN_ROTATION_COMMIT_M;

    if (progressDist >= zoneStart && progressDist < zoneEnd) {
      const approach = getTurnApproachBearing(
        points,
        cumulativeDistances,
        turn.index,
      );
      if (approach !== null) return approach;
    }
  }

  const routeBearing = getRouteBearingAtProgress(
    points,
    cumulativeDistances,
    progressIndex,
  );
  if (options?.followRoute) {
    return routeBearing ?? gpsHeading;
  }

  return gpsHeading ?? routeBearing;
}

/** Convenience wrapper for app state */
export function getTurnHintForRoute(
  route: RouteTurnContext & { id: string; hasTimestamps: boolean },
  progressIndex: number,
  speedMps?: number,
  turns = getRouteTurns(route),
  progressDistM?: number,
): TurnHint | null {
  const speed = estimateSpeedMps(route, progressIndex, speedMps);
  return getUpcomingTurnHint(
    turns,
    progressIndex,
    route.cumulativeDistances,
    speed,
    progressDistM,
  );
}
