import type { RoutePoint } from '../types';
import type { RoadSnapIndex } from './editorRoadSnap';
import { haversineDistance } from './geoUtils';
import {
  collapseTrackToRoadCenterline,
  repairPolylineChords,
} from './roadCenterline';

export type SnapStrokeResult =
  | { ok: true; points: RoutePoint[]; detail: string }
  | { ok: false; points: RoutePoint[]; error: string };

function dedupeStroke(points: RoutePoint[]): RoutePoint[] {
  const out: RoutePoint[] = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (last && haversineDistance(last.lat, last.lon, p.lat, p.lon) < 0.6) {
      continue;
    }
    out.push(p);
  }
  return out;
}

/**
 * Snap one freehand stroke onto the OSM road centerline.
 * Uses the local Overpass road index only — no OSRM rematch.
 */
export function snapStrokeToRoads(
  points: RoutePoint[],
  snapIndex: RoadSnapIndex | null,
): SnapStrokeResult {
  if (points.length < 2) {
    return { ok: false, points: [...points], error: 'Need at least 2 points' };
  }

  if (!snapIndex?.hasRoads) {
    return {
      ok: false,
      points: [...points],
      error: 'Street data not loaded yet',
    };
  }

  const collapsed = collapseTrackToRoadCenterline(points, snapIndex);
  if (!collapsed.ok || collapsed.points.length < 2) {
    return {
      ok: false,
      points: [...points],
      error: collapsed.ok ? 'Snap produced too few points' : collapsed.error,
    };
  }

  let working = repairPolylineChords(collapsed.points, snapIndex, 11);
  working = dedupeStroke(working);

  if (working.length < 2) {
    return {
      ok: false,
      points: [...points],
      error: 'Snap produced too few points',
    };
  }

  return {
    ok: true,
    points: working,
    detail: 'Snapped stroke to street centerline',
  };
}
