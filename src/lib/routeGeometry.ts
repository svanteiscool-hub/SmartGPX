import type { RoutePoint, SavedRoute } from '../types';
import { buildCumulativeDistances } from './geoUtils';
import { findSequentialForwardMatch, projectOntoSegment } from './routeMatching';
import type { ProgressRouteContext } from './progressEngine';

export interface RouteGeometry {
  points: RoutePoint[];
  cumulativeDistances: number[];
}

/** Original uploaded GPX — used for GPS matching and turn ordering on loops. */
export function getRawGeometry(route: SavedRoute): RouteGeometry {
  const points = route.rawPoints ?? route.points;
  const cumulativeDistances =
    route.rawCumulativeDistances?.length === points.length
      ? route.rawCumulativeDistances
      : buildCumulativeDistances(points);
  return { points, cumulativeDistances };
}

/** Map display / navigation path — edited geometry when present, else raw. */
export function getDisplayGeometry(route: SavedRoute): RouteGeometry {
  return {
    points: route.points,
    cumulativeDistances: route.cumulativeDistances,
  };
}

/** Progress engine and simulation follow the simplified navigable path on edited routes. */
export function getMatchingGeometry(route: SavedRoute): RouteGeometry {
  return getDisplayGeometry(route);
}

export function usesManualTurns(route: SavedRoute): boolean {
  return Boolean(route.isEditedVersion && (route.manualTurns?.length ?? 0) > 0);
}

/** Route shape consumed by simulation — simplified path in editor and edited nav. */
export function getProgressRouteContext(route: SavedRoute): ProgressRouteContext {
  const { points, cumulativeDistances } = getMatchingGeometry(route);
  return {
    points,
    cumulativeDistances,
    hasTimestamps: route.hasTimestamps,
  };
}

/** Route shape consumed by simulation. */
export function routeForSimulation(route: SavedRoute): SavedRoute {
  if (!route.isEditedVersion && !route.rawPoints) return route;

  const geometry = route.isEditedVersion
    ? getDisplayGeometry(route)
    : getRawGeometry(route);

  return {
    ...route,
    points: geometry.points,
    cumulativeDistances: geometry.cumulativeDistances,
  };
}

/** Interpolated along-route distance at the current playhead / GPS position. */
export function getProgressAlongRouteM(
  route: SavedRoute,
  progressIndex: number,
  lat?: number,
  lon?: number,
): number {
  const { points, cumulativeDistances } = getMatchingGeometry(route);
  const base = cumulativeDistances[progressIndex] ?? 0;

  if (
    lat === undefined ||
    lon === undefined ||
    progressIndex >= points.length - 1
  ) {
    return base;
  }

  const proj = projectOntoSegment(
    lat,
    lon,
    points[progressIndex],
    points[progressIndex + 1],
    progressIndex,
  );
  const segLen =
    (cumulativeDistances[progressIndex + 1] ?? 0) - base;

  return base + segLen * proj.t;
}

/** Closest along-route distance for a GPS fix — used for route line + sim display sync. */
export function getAlongRouteMFromGpsPosition(
  route: SavedRoute,
  lat: number,
  lon: number,
  progressIndex?: number,
): number {
  const { points, cumulativeDistances } = getMatchingGeometry(route);
  if (points.length < 2) return 0;

  if (progressIndex !== undefined && route.hasTimestamps) {
    const match = findSequentialForwardMatch(
      lat,
      lon,
      points,
      cumulativeDistances,
      {
        currentProgress: progressIndex,
        forwardMeters: 250,
        backwardMeters: 30,
        maxOffsetMeters: 80,
        enforceTimestamps: true,
      },
    );
    if (match) {
      const seg = Math.min(match.index, points.length - 2);
      const proj = projectOntoSegment(
        lat,
        lon,
        points[seg],
        points[seg + 1],
        seg,
      );
      const d0 = cumulativeDistances[seg] ?? 0;
      const d1 = cumulativeDistances[seg + 1] ?? d0;
      return d0 + (d1 - d0) * proj.t;
    }
  }

  let bestSeg = 0;
  let bestProj = projectOntoSegment(lat, lon, points[0], points[1], 0);

  for (let i = 1; i < points.length - 1; i++) {
    const proj = projectOntoSegment(lat, lon, points[i], points[i + 1], i);
    if (proj.distanceM < bestProj.distanceM) {
      bestProj = proj;
      bestSeg = i;
    }
  }

  const d0 = cumulativeDistances[bestSeg] ?? 0;
  const d1 = cumulativeDistances[bestSeg + 1] ?? d0;
  return d0 + (d1 - d0) * bestProj.t;
}
