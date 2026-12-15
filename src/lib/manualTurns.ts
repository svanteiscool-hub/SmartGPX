import type { ManualTurn, SavedRoute } from '../types';
import type { DetectedTurn } from './turnDetection';
import { getDisplayGeometry } from './routeGeometry';
import { findNearestRoutePosition, getRoutePositionAtDistance } from './stopUtils';

export type ManualTurnDirection = ManualTurn['direction'];

export function createManualTurn(
  routeIndex: number,
  cumulativeDistM: number,
  lat: number,
  lon: number,
  direction: ManualTurnDirection,
  placedAtCumulativeDistM = cumulativeDistM,
): ManualTurn {
  return {
    id: crypto.randomUUID(),
    lat,
    lon,
    routeIndex,
    cumulativeDistM,
    placedAtCumulativeDistM,
    direction,
    createdAt: Date.now(),
  };
}

export function sortManualTurns(turns: ManualTurn[]): ManualTurn[] {
  return [...turns].sort(
    (a, b) =>
      a.cumulativeDistM - b.cumulativeDistM ||
      a.routeIndex - b.routeIndex ||
      a.createdAt - b.createdAt,
  );
}

/** Replace any turn at the same playhead distance, or add a new one. */
export function upsertManualTurnAtIndex(
  turns: ManualTurn[],
  routeIndex: number,
  cumulativeDistM: number,
  lat: number,
  lon: number,
  direction: ManualTurnDirection,
): ManualTurn[] {
  const withoutSamePlacement = turns.filter(
    (t) => Math.abs(t.placedAtCumulativeDistM - cumulativeDistM) > 0.5,
  );
  return sortManualTurns([
    ...withoutSamePlacement,
    createManualTurn(
      routeIndex,
      cumulativeDistM,
      lat,
      lon,
      direction,
      cumulativeDistM,
    ),
  ]);
}

export function removeManualTurn(turns: ManualTurn[], turnId: string): ManualTurn[] {
  return turns.filter((t) => t.id !== turnId);
}

export function updateManualTurnDirection(
  turns: ManualTurn[],
  turnId: string,
  direction: ManualTurnDirection,
): ManualTurn[] {
  return sortManualTurns(
    turns.map((t) => (t.id === turnId ? { ...t, direction } : t)),
  );
}

export function manualTurnsToDetected(turns: ManualTurn[]): DetectedTurn[] {
  return sortManualTurns(turns).map((turn) => ({
    index: turn.routeIndex,
    direction: turn.direction,
    angle: turn.direction === 'turn-around' ? 180 : 90,
    cumulativeDistM: turn.cumulativeDistM,
  }));
}

export function normalizeManualTurns(
  turns: ManualTurn[] | undefined,
  route: SavedRoute,
): ManualTurn[] {
  if (!turns?.length) return [];

  const { points, cumulativeDistances } = getDisplayGeometry(route);
  const matchRoute = {
    ...route,
    points,
    cumulativeDistances,
  };

  return sortManualTurns(
    turns
      .map((turn) => {
        const anchor =
          turn.placedAtCumulativeDistM ??
          turn.cumulativeDistM ??
          0;
        const projected = getRoutePositionAtDistance(matchRoute, anchor);

        return {
          ...turn,
          id: turn.id || crypto.randomUUID(),
          lat: projected.lat,
          lon: projected.lon,
          routeIndex: projected.routeIndex,
          cumulativeDistM: projected.cumulativeDistM,
          placedAtCumulativeDistM: projected.cumulativeDistM,
          direction: turn.direction,
          createdAt: Number(turn.createdAt) || Date.now(),
        };
      })
      .filter((turn) =>
        ['left', 'right', 'turn-around'].includes(turn.direction),
      ),
  );
}

export function cloneManualTurns(turns: ManualTurn[] | undefined): ManualTurn[] {
  return (turns ?? []).map((turn) => ({ ...turn, id: crypto.randomUUID() }));
}

export function formatManualTurnLabel(direction: ManualTurnDirection): string {
  switch (direction) {
    case 'left':
      return 'Left';
    case 'right':
      return 'Right';
    case 'turn-around':
      return 'Turn around';
  }
}

export function getManualTurnAtIndex(
  turns: ManualTurn[],
  routeIndex: number,
): ManualTurn | null {
  return turns.find((t) => t.routeIndex === routeIndex) ?? null;
}

/** Place a turn at the simulated playhead position (lat/lon on the route line). */
export function createManualTurnAtPlayheadPosition(
  route: SavedRoute,
  lat: number,
  lon: number,
  direction: ManualTurnDirection,
): ManualTurn {
  const { points, cumulativeDistances } = getDisplayGeometry(route);
  const matchRoute = {
    ...route,
    points,
    cumulativeDistances,
  };
  const nearest = findNearestRoutePosition(lat, lon, matchRoute);
  const onRoute = getRoutePositionAtDistance(
    matchRoute,
    nearest.cumulativeDistM,
  );

  return createManualTurn(
    onRoute.routeIndex,
    onRoute.cumulativeDistM,
    onRoute.lat,
    onRoute.lon,
    direction,
    onRoute.cumulativeDistM,
  );
}

/** Snap a playhead distance to an exact on-route marker position. */
export function createManualTurnAtPlayhead(
  route: SavedRoute,
  playheadCumulativeDistM: number,
  direction: ManualTurnDirection,
): ManualTurn {
  const { points, cumulativeDistances } = getDisplayGeometry(route);
  const matchRoute = {
    ...route,
    points,
    cumulativeDistances,
  };
  const onRoute = getRoutePositionAtDistance(
    matchRoute,
    playheadCumulativeDistM,
  );

  return createManualTurn(
    onRoute.routeIndex,
    onRoute.cumulativeDistM,
    onRoute.lat,
    onRoute.lon,
    direction,
    onRoute.cumulativeDistM,
  );
}
