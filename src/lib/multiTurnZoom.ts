import type { SavedRoute, TurnHint } from '../types';
import type { DetectedTurn } from './turnDetection';
import { getNextTurnHintsOnRoute, getUpcomingTurnHints, TURN_ALERT_LEAD_M } from './turnDetection';
import { getMatchingGeometry } from './routeGeometry';
import { getRoutePositionAtDistance } from './stopUtils';
import { getNavigationProgressDistM } from './turnaroundManeuver';
import { createTrackBounds, type TrackBounds, type TrackLngLat, type TrackMap } from './trackMap';

/** Along-route span for grouping imminent turns into one expanded follow view (meters) */
export const MULTI_TURN_CLUSTER_RADIUS_M = 200;

/** How many upcoming direction points to scan for a multi-turn cluster */
export const MULTI_TURN_OVERVIEW_WINDOW = 3;

/** Max maneuvers listed in junction briefing */
export const JUNCTION_BRIEFING_MAX_TURNS = 4;

/** Distance past the last turn before resuming normal follow zoom (meters) */
export const MULTI_TURN_OVERVIEW_EXIT_BUFFER_M = 20;

/** Max time to stay in zoomed-out multi-turn overview before returning (ms) */
export const MULTI_TURN_OVERVIEW_MAX_MS = 4000;

/** Extra zoom levels pulled back so turn geometry is never clipped */
export const MULTI_TURN_OVERVIEW_ZOOM_BIAS = 1.1;

/** Route points this far before/after the cluster are included in the overview frame */
export const MULTI_TURN_ROUTE_BUFFER_M = 50;

const OVERVIEW_PADDING = { top: 140, bottom: 280, left: 90, right: 90 };

export interface MultiTurnCluster {
  hints: TurnHint[];
  positions: Array<{ lat: number; lon: number }>;
}

function clusterDistances(
  hints: TurnHint[],
  cumulativeDistances: number[],
): number[] {
  return hints.map(
    (h) => h.cumulativeDistM ?? cumulativeDistances[h.index] ?? 0,
  );
}

function extendBoundsWithRouteSegment(
  bounds: TrackBounds,
  route: SavedRoute,
  minDistM: number,
  maxDistM: number,
): void {
  const matching = getMatchingGeometry(route);
  const { points, cumulativeDistances } = matching;
  const lo = minDistM - MULTI_TURN_ROUTE_BUFFER_M;
  const hi = maxDistM + MULTI_TURN_ROUTE_BUFFER_M;

  for (let i = 0; i < points.length; i++) {
    const distM = cumulativeDistances[i] ?? 0;
    if (distM < lo || distM > hi) continue;
    const p = points[i];
    if (!Number.isFinite(p.lat) || !Number.isFinite(p.lon)) continue;
    bounds.extend([p.lon, p.lat]);
  }
}

/**
 * True when 2+ of the next {@link MULTI_TURN_OVERVIEW_WINDOW} direction points
 * fall within {@link MULTI_TURN_CLUSTER_RADIUS_M} of the nearest upcoming turn.
 */
export function getImminentMultiTurnCluster(
  turns: DetectedTurn[],
  route: SavedRoute,
  progressIndex: number,
  progressDistM: number,
): MultiTurnCluster | null {
  const matching = getMatchingGeometry(route);
  const window = getNextTurnHintsOnRoute(
    turns,
    progressIndex,
    matching.cumulativeDistances,
    progressDistM,
    MULTI_TURN_OVERVIEW_WINDOW,
  );

  if (window.length < 2) return null;

  const dists = clusterDistances(window, matching.cumulativeDistances);
  const firstDist = dists[0] ?? progressDistM;
  const hints = window.filter((_h, i) => {
    const d = dists[i] ?? firstDist;
    return d - firstDist <= MULTI_TURN_CLUSTER_RADIUS_M;
  });

  if (hints.length < 2) return null;

  const nearestAhead = hints[0]?.distanceFromProgress ?? Infinity;
  if (nearestAhead > TURN_ALERT_LEAD_M) return null;

  const matchRoute = {
    ...route,
    points: matching.points,
    cumulativeDistances: matching.cumulativeDistances,
  };

  const positions = hints.map((h) => {
    const cumulativeDistM =
      h.cumulativeDistM ?? matching.cumulativeDistances[h.index] ?? 0;
    const pos = getRoutePositionAtDistance(matchRoute, cumulativeDistM);
    return { lat: pos.lat, lon: pos.lon };
  });

  return { hints, positions };
}

export function getImminentMultiTurnClusterForNavigation(
  turns: DetectedTurn[],
  route: SavedRoute,
  progressIndex: number,
  lat: number,
  lon: number,
): MultiTurnCluster | null {
  const progressDistM = getNavigationProgressDistM(
    route,
    progressIndex,
    lat,
    lon,
  );
  return getImminentMultiTurnCluster(
    turns,
    route,
    progressIndex,
    progressDistM,
  );
}

/** Fit camera to turn points plus the connecting route segment (no GPS position). */
export function cameraForTurnClusterOverview(
  map: TrackMap,
  route: SavedRoute,
  cluster: MultiTurnCluster,
  maxZoom: number,
): { center: TrackLngLat; zoom: number } | null {
  if (cluster.positions.length === 0) return null;

  const matching = getMatchingGeometry(route);
  const dists = clusterDistances(cluster.hints, matching.cumulativeDistances);
  const minDist = Math.min(...dists);
  const maxDist = Math.max(...dists);

  const first = cluster.positions[0];
  const bounds = createTrackBounds([first.lon, first.lat]);
  for (const p of cluster.positions) {
    bounds.extend([p.lon, p.lat]);
  }
  extendBoundsWithRouteSegment(bounds, route, minDist, maxDist);

  const camera = map.cameraForBounds(bounds, {
    padding: OVERVIEW_PADDING,
    maxZoom: maxZoom - MULTI_TURN_OVERVIEW_ZOOM_BIAS,
  });
  if (!camera?.center || camera.zoom === undefined) return null;

  return {
    center: { lng: camera.center.lng, lat: camera.center.lat },
    zoom: Math.max(0, camera.zoom - MULTI_TURN_OVERVIEW_ZOOM_BIAS),
  };
}

export function isPastMultiTurnCluster(
  cluster: MultiTurnCluster,
  route: SavedRoute,
  progressDistM: number,
): boolean {
  const matching = getMatchingGeometry(route);
  const dists = clusterDistances(cluster.hints, matching.cumulativeDistances);
  const lastDist = Math.max(...dists);
  return progressDistM > lastDist + MULTI_TURN_OVERVIEW_EXIT_BUFFER_M;
}

export function multiTurnClusterKey(cluster: MultiTurnCluster): string {
  return cluster.hints.map((h) => h.index).join('-');
}

/** Upcoming turns within the next span along the route — for briefing + route line extension. */
export function getJunctionManeuverSequence(
  turns: DetectedTurn[],
  route: SavedRoute,
  progressIndex: number,
  progressDistM: number,
  spanM = MULTI_TURN_CLUSTER_RADIUS_M,
  maxCount = JUNCTION_BRIEFING_MAX_TURNS,
): TurnHint[] {
  const matching = getMatchingGeometry(route);
  const window = getUpcomingTurnHints(
    turns,
    progressIndex,
    matching.cumulativeDistances,
    progressDistM,
    maxCount,
  );

  if (window.length < 2) return [];

  const dists = clusterDistances(window, matching.cumulativeDistances);
  const firstDist = dists[0] ?? progressDistM;
  const hints = window.filter((_h, i) => {
    const d = dists[i] ?? firstDist;
    return d - firstDist <= spanM;
  });

  return hints.length >= 2 ? hints : [];
}

/** Along-route distance through which the active line should stay visible at junctions. */
export function getJunctionRouteExtendDistM(
  turns: DetectedTurn[],
  route: SavedRoute,
  progressIndex: number,
  progressDistM: number,
): number | null {
  const sequence = getJunctionManeuverSequence(
    turns,
    route,
    progressIndex,
    progressDistM,
  );
  if (sequence.length < 2) return null;

  const matching = getMatchingGeometry(route);
  const dists = clusterDistances(sequence, matching.cumulativeDistances);
  const lastDist = Math.max(...dists);
  return lastDist + MULTI_TURN_ROUTE_BUFFER_M - progressDistM;
}

/** Stable active-line extension for a fixed multi-turn cluster (overview mode). */
export function getMultiTurnClusterActiveAheadM(
  cluster: MultiTurnCluster,
  route: SavedRoute,
  progressDistM: number,
): number {
  const matching = getMatchingGeometry(route);
  const dists = clusterDistances(cluster.hints, matching.cumulativeDistances);
  const lastDist = Math.max(...dists);
  return Math.max(0, lastDist + MULTI_TURN_ROUTE_BUFFER_M - progressDistM);
}
