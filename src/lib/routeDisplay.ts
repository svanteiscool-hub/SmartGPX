import type { SavedRoute } from '../types';
import {
  getAlongRouteMFromGpsPosition,
  getProgressAlongRouteM,
} from './routeGeometry';
import {
  splitPointsAtDrawJumps,
  splitRouteSegments,
} from './editorDraw';
import {
  getRemainingSegment,
  getTraveledSegmentFromDistance,
  getUpcomingSegment,
  getUpcomingSegmentFromDistance,
} from './geoUtils';
import { normalizeSegmentLanes } from './editorRoadSnap';
import { getLaneStrokeColor, ROUTE_COLORS } from './palette';
import { coverageToPointGroups } from './routeCoverage';

/** Distance from route start that auto-disables look-ahead when not yet driving (meters) */
export const AUTO_LOOK_AHEAD_OFF_M = 2000;

/** Progress indices at or below this are treated as "at route start" for preview mode */
export const ROUTE_START_PROGRESS_THRESHOLD = 5;

export interface RouteDisplayConfig {
  /** Full route shown dimly in background */
  fullPoints: SavedRoute['points'];
  /** Highlighted route segment */
  activePoints: SavedRoute['points'];
  /** Portion already traveled (behind GPS) */
  traveledPoints: SavedRoute['points'];
  /** Whether to draw dim full-route background */
  showFullBackground: boolean;
  /** Whether look-ahead distance limit is currently active */
  lookAheadActive: boolean;
  /** Why look-ahead is off, if applicable */
  lookAheadOffReason: 'manual' | 'far-from-start' | null;
  /** Traveled segment split at pen-stroke jumps */
  traveledPointGroups?: SavedRoute['points'][];
}

export function getDrawnRouteSvgGroups(
  route: SavedRoute,
  fullPoints: SavedRoute['points'],
  activePoints: SavedRoute['points'],
): {
  fullPointGroups?: SavedRoute['points'][];
  fullPointGroupColors?: string[];
  activePointGroups?: SavedRoute['points'][];
  activePointGroupColors?: string[];
} {
  const coverage = coverageToPointGroups(fullPoints, route.coverageSegments);
  if (coverage) {
    return {
      fullPointGroups: coverage.groups,
      fullPointGroupColors: coverage.colors,
    };
  }

  if (!route.drawSegmentStarts || route.drawSegmentStarts.length === 0) {
    return {};
  }

  const lanes = normalizeSegmentLanes(
    route.drawSegmentStarts,
    route.drawSegmentLanes,
  );
  const allSegments = splitRouteSegments(fullPoints, route.drawSegmentStarts);
  const fullPointGroups: SavedRoute['points'][] = [];
  const fullPointGroupColors: string[] = [];

  for (let i = 0; i < allSegments.length; i++) {
    const group = allSegments[i];
    if (group.length >= 2) {
      fullPointGroups.push(group);
      fullPointGroupColors.push(getLaneStrokeColor(lanes[i] ?? 0));
    }
  }

  const activeSegments = splitRouteSegments(activePoints, route.drawSegmentStarts);
  const activePointGroups: SavedRoute['points'][] = [];
  const activePointGroupColors: string[] = [];

  for (let i = 0; i < activeSegments.length; i++) {
    const group = activeSegments[i];
    if (group.length >= 2) {
      activePointGroups.push(group);
      activePointGroupColors.push(
        i === 0 ? ROUTE_COLORS.active : getLaneStrokeColor(lanes[i] ?? 0),
      );
    }
  }

  return {
    fullPointGroups,
    fullPointGroupColors:
      fullPointGroupColors.length > 0 ? fullPointGroupColors : undefined,
    activePointGroups:
      activePointGroups.length > 0 ? activePointGroups : undefined,
    activePointGroupColors:
      activePointGroupColors.length > 1 ? activePointGroupColors : undefined,
  };
}

function buildTraveledDisplay(
  route: SavedRoute,
  progressDistM: number,
  livePosition?: { lat: number; lon: number } | null,
): Pick<RouteDisplayConfig, 'traveledPoints' | 'traveledPointGroups'> {
  if (progressDistM <= 0) {
    return { traveledPoints: [] };
  }

  const traveledPoints = getTraveledSegmentFromDistance(
    route.points,
    route.cumulativeDistances,
    progressDistM,
    livePosition ?? undefined,
  );

  const traveledPointGroups =
    traveledPoints.length >= 2 && route.drawSegmentStarts
      ? splitPointsAtDrawJumps(
          traveledPoints,
          route.cumulativeDistances,
        ).filter((group) => group.length >= 2)
      : undefined;

  return { traveledPoints, traveledPointGroups };
}

export function getRouteDisplayConfig(
  route: SavedRoute,
  progressIndex: number,
  lookAheadMeters: number,
  lookAheadEnabled: boolean,
  distFromRouteStart: number | null,
  options?: {
    skipFarFromStartCheck?: boolean;
    /** Extend active line at least this many meters ahead (junction clusters) */
    minActiveAheadM?: number | null;
    /** Live along-route distance — draws active line from GPS, not just GPX vertex */
    progressDistM?: number | null;
    /** Confirmed live match. Keep the line on the GPX even if the device fix is off-route. */
    liveProgressDistM?: number;
    /** Live map position prepended to the active line */
    livePosition?: { lat: number; lon: number } | null;
    /** Project live GPS onto route for line start (sim / time travel) */
    useGpsProjectedDistance?: boolean;
  },
): RouteDisplayConfig {
  const atRouteBeginning = progressIndex <= ROUTE_START_PROGRESS_THRESHOLD;
  const farFromStart =
    !options?.skipFarFromStartCheck &&
    atRouteBeginning &&
    distFromRouteStart !== null &&
    distFromRouteStart > AUTO_LOOK_AHEAD_OFF_M;

  const lookAheadActive = lookAheadEnabled && !farFromStart;

  const resolveProgressDistM = (): number => {
    if (options?.liveProgressDistM !== undefined) return options.liveProgressDistM;
    if (options?.useGpsProjectedDistance && options.livePosition) {
      return getAlongRouteMFromGpsPosition(
        route,
        options.livePosition.lat,
        options.livePosition.lon,
        progressIndex,
      );
    }
    if (options?.livePosition) {
      return getProgressAlongRouteM(
        route,
        progressIndex,
        options.livePosition.lat,
        options.livePosition.lon,
      );
    }
    return (
      options?.progressDistM ?? route.cumulativeDistances[progressIndex] ?? 0
    );
  };

  const progressDistM = resolveProgressDistM();
  const livePosition = options?.liveProgressDistM === undefined ? options?.livePosition : null;
  const traveled = buildTraveledDisplay(route, progressDistM, livePosition);

  if (!lookAheadActive) {
    const remaining = getRemainingSegment(route.points, progressIndex);
    const activePoints =
      remaining.length >= 2 ? remaining : route.points;

    return {
      fullPoints: route.points,
      activePoints,
      ...traveled,
      showFullBackground: true,
      lookAheadActive: false,
      lookAheadOffReason: farFromStart ? 'far-from-start' : 'manual',
    };
  }

  const activeLookAheadM = Math.max(
    lookAheadMeters,
    options?.minActiveAheadM ?? 0,
  );

  const startDistM = progressDistM;

  const activePoints = options?.liveProgressDistM !== undefined &&
    startDistM >= (route.cumulativeDistances.at(-1) ?? 0)
    ? []
    : livePosition || options?.liveProgressDistM !== undefined
      ? getUpcomingSegmentFromDistance(
          route.points,
          route.cumulativeDistances,
          startDistM,
          activeLookAheadM,
          livePosition ?? undefined,
        )
      : getUpcomingSegment(
          route.points,
          route.cumulativeDistances,
          progressIndex,
          activeLookAheadM,
        );

  return {
    fullPoints: route.points,
    activePoints,
    ...traveled,
    showFullBackground: true,
    lookAheadActive: true,
    lookAheadOffReason: null,
  };
}

/** Points to fit camera to — prefer active segment, fall back to full route */
export function getFitPoints(config: RouteDisplayConfig): SavedRoute['points'] {
  if (config.activePoints.length >= 2) return config.activePoints;
  if (config.fullPoints.length >= 2) return config.fullPoints;
  return config.activePoints;
}

/** Remaining route from current progress (for manual "show route ahead") */
export function getRouteAheadFromProgress(
  route: SavedRoute,
  progressIndex: number,
): SavedRoute['points'] {
  return getRemainingSegment(route.points, progressIndex);
}
