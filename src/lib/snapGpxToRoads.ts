import type { RoutePoint } from '../types';
import type { RoadSnapIndex } from './editorRoadSnap';
import { fetchRoadRoute } from './editorRouting';
import { haversineDistance } from './geoUtils';
import { mapMatchTrack } from './mapMatch';
import {
  collapseTrackToRoadCenterline,
  repairPolylineChords,
} from './roadCenterline';

export type SnapGpxResult =
  | { ok: true; points: RoutePoint[]; detail: string }
  | { ok: false; points: RoutePoint[]; error: string };

const OSRM_GAP_REPAIR_M = 55;

function dedupeExact(points: RoutePoint[]): RoutePoint[] {
  const out: RoutePoint[] = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (last && last.lat === p.lat && last.lon === p.lon) continue;
    if (last && haversineDistance(last.lat, last.lon, p.lat, p.lon) < 0.35) {
      continue;
    }
    out.push(p);
  }
  return out;
}

async function repairLargeGapsWithOsrm(
  points: RoutePoint[],
  onProgress?: (done: number, total: number) => void,
): Promise<RoutePoint[]> {
  if (points.length < 2) return points;
  const out: RoutePoint[] = [{ ...points[0] }];
  const total = points.length - 1;

  for (let i = 1; i < points.length; i++) {
    const from = out[out.length - 1];
    const to = points[i];
    const gap = haversineDistance(from.lat, from.lon, to.lat, to.lon);
    onProgress?.(i, total);

    if (gap < OSRM_GAP_REPAIR_M) {
      out.push({ ...to });
      continue;
    }

    const routed = await fetchRoadRoute(from, to);
    if (routed.ok && routed.points.length >= 2) {
      for (let j = 1; j < routed.points.length; j++) {
        out.push({ lat: routed.points[j].lat, lon: routed.points[j].lon });
      }
    } else {
      out.push({ ...to });
    }
  }

  return dedupeExact(out);
}

/**
 * Snap GPX onto roads:
 * - follows street curves (every OSM node along the way)
 * - both directions share the same centerline coordinates
 */
export async function snapGpxToRoads(
  points: RoutePoint[],
  snapIndex: RoadSnapIndex | null,
  onProgress?: (message: string) => void,
): Promise<SnapGpxResult> {
  if (points.length < 2) {
    return { ok: false, points: [...points], error: 'Need at least 2 points' };
  }

  if (!snapIndex?.hasRoads) {
    return {
      ok: false,
      points: [...points],
      error: 'Street data not loaded — wait and try Snap to roads again',
    };
  }

  onProgress?.('Matching GPS to roads (OSRM)…');
  const matched = await mapMatchTrack(points, (done, total) => {
    onProgress?.(`Matching GPS to roads… ${done}/${total}`);
  });

  // Prefer collapsing the denser of: OSRM result or raw GPS
  onProgress?.('Following street curves…');
  const fromOsrm =
    matched.ok && matched.points.length >= 2
      ? collapseTrackToRoadCenterline(matched.points, snapIndex)
      : null;
  const fromRaw = collapseTrackToRoadCenterline(points, snapIndex);

  let working: RoutePoint[];
  if (
    fromOsrm?.ok &&
    fromRaw.ok &&
    fromOsrm.points.length >= 2 &&
    fromRaw.points.length >= 2
  ) {
    // Pick the longer centerline — usually means more curve detail kept
    working =
      fromOsrm.points.length >= fromRaw.points.length * 0.85
        ? fromOsrm.points
        : fromRaw.points;
  } else if (fromOsrm?.ok && fromOsrm.points.length >= 2) {
    working = fromOsrm.points;
  } else if (fromRaw.ok && fromRaw.points.length >= 2) {
    working = fromRaw.points;
  } else if (matched.ok && matched.points.length >= 2) {
    working = matched.points;
  } else {
    return {
      ok: false,
      points: [...points],
      error: fromRaw.ok
        ? 'Snap failed'
        : fromRaw.error,
    };
  }

  onProgress?.('Fixing shortcuts at bends…');
  working = repairPolylineChords(working, snapIndex, 11);

  onProgress?.('Filling large gaps…');
  working = await repairLargeGapsWithOsrm(working, (done, total) => {
    if (done === total || done % 50 === 0) {
      onProgress?.(`Filling large gaps… ${done}/${total}`);
    }
  });

  // One more curve repair after gap fills (OSRM fillers → street nodes)
  onProgress?.('Final curve pass…');
  const polished = collapseTrackToRoadCenterline(working, snapIndex);
  if (polished.ok && polished.points.length >= 2) {
    working = repairPolylineChords(polished.points, snapIndex, 11);
  }

  working = dedupeExact(working);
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
    detail:
      'Snapped to street curves (one shared centerline both ways). Save when it looks right.',
  };
}

export async function snapGpxStretchToRoads(
  fullPoints: RoutePoint[],
  fromIndex: number,
  toIndex: number,
  snapIndex: RoadSnapIndex | null,
  rawPoints?: RoutePoint[],
  onProgress?: (message: string) => void,
): Promise<SnapGpxResult> {
  const a = Math.max(0, Math.min(fromIndex, toIndex));
  const b = Math.min(fullPoints.length - 1, Math.max(fromIndex, toIndex));
  if (b - a < 1) {
    return { ok: false, points: [...fullPoints], error: 'Stretch too short' };
  }

  const source =
    rawPoints && rawPoints.length === fullPoints.length
      ? rawPoints.slice(a, b + 1)
      : fullPoints.slice(a, b + 1);

  const snapped = await snapGpxToRoads(
    source.length >= 2 ? source : fullPoints.slice(a, b + 1),
    snapIndex,
    onProgress,
  );
  if (snapped.points.length < 2) {
    return {
      ok: false,
      points: [...fullPoints],
      error: snapped.ok ? 'Stretch snap failed' : snapped.error,
    };
  }

  const next = dedupeExact([
    ...fullPoints.slice(0, a).map((p) => ({ ...p })),
    ...snapped.points.map((p) => ({ ...p })),
    ...fullPoints.slice(b + 1).map((p) => ({ ...p })),
  ]);

  if (snapped.ok) {
    return { ok: true, points: next, detail: 'Stretch rematched onto roads.' };
  }
  return { ok: false, points: next, error: snapped.error };
}
