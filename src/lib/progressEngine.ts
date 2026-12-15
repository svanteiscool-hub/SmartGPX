import type { RoutePoint } from '../types';
import {
  findGlobalRouteMatches,
  findSequentialForwardMatch,
  type RouteMatchCandidate,
} from './routeMatching';

/** How far ahead along the GPX sequence to search for GPS (meters) */
const GPS_FORWARD_SEARCH_M = 200;

/** Max perpendicular distance from route to accept GPS match (meters) */
const GPS_MAX_OFFSET_M = 45;

/** Max offset for manual hard-reset matching (meters) */
const CONTINUE_MAX_OFFSET_M = 150;

/** Window for second press to pick alternate branch (ms) */
const CONTINUE_ALT_WINDOW_MS = 3000;

/** Min along-route separation to treat two matches as different branches (meters) */
const CONTINUE_MIN_ROUTE_SEPARATION_M = 80;

function filterCandidatesForSelfCrossing(
  candidates: RouteMatchCandidate[],
  route: ProgressRouteContext,
  currentProgress: number,
): RouteMatchCandidate[] {
  if (candidates.length <= 1) return candidates;

  const progressDist = route.cumulativeDistances[currentProgress] ?? 0;
  const progressTime = route.points[currentProgress]?.time;

  let filtered = candidates.filter(
    (c) =>
      c.index >= currentProgress - 5 ||
      c.cumulativeDistM >= progressDist - 40,
  );
  if (filtered.length === 0) filtered = [...candidates];

  if (route.hasTimestamps && progressTime !== undefined) {
    const timeFiltered = filtered.filter((c) => {
      const t = route.points[c.index]?.time;
      return t === undefined || t >= progressTime - 5000;
    });
    if (timeFiltered.length > 0) filtered = timeFiltered;
  }

  filtered.sort((a, b) => {
    if (Math.abs(a.distanceM - b.distanceM) > 8) {
      return a.distanceM - b.distanceM;
    }
    return a.cumulativeDistM - b.cumulativeDistM;
  });

  return filtered;
}

export interface ProgressRouteContext {
  points: RoutePoint[];
  cumulativeDistances: number[];
  hasTimestamps: boolean;
}

export interface LastContinueContext {
  timestamp: number;
  selectedIndex: number;
  candidates: RouteMatchCandidate[];
}

export interface ContinueFromHereResult {
  index: number;
  candidates: RouteMatchCandidate[];
  /** True when a second tap within the window picked a different branch */
  usedAlternate: boolean;
  /** True when another branch is available on rapid re-tap */
  alternateAvailable: boolean;
}

export interface GpsMotion {
  headingDeg: number | null;
  speedMps?: number;
}

/** GPS heading is noise when crawling or standing still. */
const HEADING_MIN_SPEED_MPS = 2;

/**
 * Forward-only progress engine with sequential GPX matching.
 */
export function updateProgress(
  currentProgress: number,
  gpsLat: number,
  gpsLon: number,
  route: ProgressRouteContext,
  gpsTimestamp?: number,
  motion?: GpsMotion,
): number {
  if (route.points.length === 0) return 0;

  const headingDeg =
    motion &&
    motion.headingDeg !== null &&
    (motion.speedMps ?? 0) >= HEADING_MIN_SPEED_MPS
      ? motion.headingDeg
      : undefined;

  const match = findSequentialForwardMatch(
    gpsLat,
    gpsLon,
    route.points,
    route.cumulativeDistances,
    {
      currentProgress,
      forwardMeters: GPS_FORWARD_SEARCH_M,
      maxOffsetMeters: GPS_MAX_OFFSET_M,
      enforceTimestamps: route.hasTimestamps,
      gpsTimestamp,
      headingDeg,
    },
  );

  if (!match) return currentProgress;

  if (match.index > currentProgress) {
    return match.index;
  }

  return currentProgress;
}

function pickAlternateBranch(
  candidates: RouteMatchCandidate[],
  lastContinue: LastContinueContext,
  cumulativeDistances: number[],
): RouteMatchCandidate | null {
  const bestDist = candidates[0]?.distanceM ?? Infinity;
  const sameRoadThreshold = bestDist * 1.5 + 20;
  const sameRoad = candidates.filter((c) => c.distanceM <= sameRoadThreshold);
  const lastAlong = cumulativeDistances[lastContinue.selectedIndex] ?? 0;

  return (
    sameRoad.find((c) => {
      if (c.index === lastContinue.selectedIndex) return false;
      return (
        Math.abs(c.cumulativeDistM - lastAlong) >= CONTINUE_MIN_ROUTE_SEPARATION_M
      );
    }) ?? null
  );
}

function hasAlternateBranch(
  picked: RouteMatchCandidate,
  candidates: RouteMatchCandidate[],
): boolean {
  const threshold = picked.distanceM * 1.5 + 20;
  return candidates.some(
    (c) =>
      c.index !== picked.index &&
      c.distanceM <= threshold &&
      Math.abs(c.cumulativeDistM - picked.cumulativeDistM) >=
        CONTINUE_MIN_ROUTE_SEPARATION_M,
  );
}

/**
 * Manual hard-reset: snap progress to the closest point on the GPX route.
 * A second press within a few seconds picks an alternate branch at the same
 * location (self-crossing roads).
 */
export function continueFromHere(
  gpsLat: number,
  gpsLon: number,
  route: ProgressRouteContext,
  currentProgress: number,
  lastContinue?: LastContinueContext | null,
): ContinueFromHereResult {
  if (route.points.length === 0) {
    return {
      index: 0,
      candidates: [],
      usedAlternate: false,
      alternateAvailable: false,
    };
  }

  const candidates = findGlobalRouteMatches(
    gpsLat,
    gpsLon,
    route.points,
    route.cumulativeDistances,
    CONTINUE_MAX_OFFSET_M,
  );

  const ranked = filterCandidatesForSelfCrossing(
    candidates,
    route,
    currentProgress,
  );

  if (ranked.length === 0) {
    return {
      index: currentProgress,
      candidates: [],
      usedAlternate: false,
      alternateAvailable: false,
    };
  }

  const now = Date.now();
  if (
    lastContinue &&
    now - lastContinue.timestamp < CONTINUE_ALT_WINDOW_MS &&
    lastContinue.candidates.length > 0
  ) {
    const alternate = pickAlternateBranch(
      ranked,
      lastContinue,
      route.cumulativeDistances,
    );
    if (alternate) {
      return {
        index: alternate.index,
        candidates: ranked,
        usedAlternate: true,
        alternateAvailable: hasAlternateBranch(alternate, ranked),
      };
    }
  }

  const picked = ranked[0];
  return {
    index: picked.index,
    candidates: ranked,
    usedAlternate: false,
    alternateAvailable: hasAlternateBranch(picked, ranked),
  };
}

/** Set progress directly from simulation — bypasses sequential matching */
export function progressFromSimulation(
  simPointIndex: number,
  routeLength: number,
): number {
  if (routeLength <= 0) return 0;
  return Math.max(0, Math.min(simPointIndex, routeLength - 1));
}

/** True when progress has reached the end of the GPX route */
export function isRouteComplete(
  route: ProgressRouteContext,
  progressIndex: number,
): boolean {
  if (route.points.length <= 1) return progressIndex > 0;
  return progressIndex >= route.points.length - 1;
}
