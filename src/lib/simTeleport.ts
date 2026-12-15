import type { SavedRoute } from '../types';
import { findGlobalRouteMatches } from './routeMatching';

const SIM_TELEPORT_MAX_OFFSET_M = 100;

/** Snap a map click to the nearest point on the route for simulation teleport. */
export function findSimTeleportTarget(
  lat: number,
  lon: number,
  route: SavedRoute,
): { index: number; cumulativeDistM: number } | null {
  const matches = findGlobalRouteMatches(
    lat,
    lon,
    route.points,
    route.cumulativeDistances,
    SIM_TELEPORT_MAX_OFFSET_M,
  );
  if (matches.length === 0) return null;
  return {
    index: matches[0].index,
    cumulativeDistM: matches[0].cumulativeDistM,
  };
}
