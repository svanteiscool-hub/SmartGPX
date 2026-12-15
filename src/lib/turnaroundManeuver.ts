import type { SavedRoute, TurnHint } from '../types';
import { getMatchingGeometry, getProgressAlongRouteM } from './routeGeometry';
import { getRoutePositionAtDistance } from './stopUtils';
import { WRONG_TURN_OFF_TRACK_M } from './wrongTurnDetection';

/** Along-route distance past the turn point before hiding the marker (meters) */
export const TURNAROUND_COMMIT_M = 100;

export interface TurnaroundAnchor {
  turnIndex: number;
  cumulativeDistM: number;
  lat: number;
  lon: number;
}

export function resolveTurnaroundAnchor(
  route: SavedRoute,
  hint: TurnHint,
): TurnaroundAnchor {
  const matching = getMatchingGeometry(route);
  const matchRoute = {
    ...route,
    points: matching.points,
    cumulativeDistances: matching.cumulativeDistances,
  };
  const cumulativeDistM =
    hint.cumulativeDistM ?? matching.cumulativeDistances[hint.index] ?? 0;
  const onRoute = getRoutePositionAtDistance(matchRoute, cumulativeDistM);

  return {
    turnIndex: hint.index,
    cumulativeDistM: onRoute.cumulativeDistM,
    lat: onRoute.lat,
    lon: onRoute.lon,
  };
}

/** Start showing the turn-around pin when early off-route / wrong-turn near the maneuver. */
export function shouldActivateTurnaroundAnchor(
  turnHint: TurnHint | null,
  wrongTurnActive: boolean,
  distFromRoute: number | null,
  options?: { simBackingUp?: boolean },
): boolean {
  if (!turnHint || turnHint.direction !== 'turn-around') return false;
  if (options?.simBackingUp) return true;
  if (wrongTurnActive) return true;
  return distFromRoute !== null && distFromRoute > WRONG_TURN_OFF_TRACK_M;
}

/** Hide the pin once the playhead has moved this far past the turn on the return leg. */
export function isTurnaroundManeuverComplete(
  anchor: TurnaroundAnchor,
  progressDistM: number,
): boolean {
  return progressDistM >= anchor.cumulativeDistM + TURNAROUND_COMMIT_M;
}

export function getNavigationProgressDistM(
  route: SavedRoute,
  progressIndex: number,
  lat?: number,
  lon?: number,
): number {
  return getProgressAlongRouteM(route, progressIndex, lat, lon);
}
