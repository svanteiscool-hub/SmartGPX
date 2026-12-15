import type { RoutePoint } from '../types';
import { buildCumulativeDistances, haversineDistance } from './geoUtils';

export type MapMatchResult =
  | { ok: true; points: RoutePoint[]; fromCache: boolean }
  | { ok: false; points: RoutePoint[]; error: string };

const OSRM_MATCH_ENDPOINTS = import.meta.env?.DEV
  ? [
      '/api/osrm/match/v1/driving',
      'https://router.project-osrm.org/match/v1/driving',
    ]
  : ['https://router.project-osrm.org/match/v1/driving'];

/** Target spacing when thinning GPS before OSRM match (meters). */
export const MATCH_SAMPLE_SPACING_M = 28;

/** OSRM public demo accepts ~100 coordinates per request. */
const MATCH_CHUNK_SIZE = 80;
const MATCH_CHUNK_OVERLAP = 8;

/** GPS accuracy hint sent to OSRM (meters). */
const MATCH_RADIUS_M = 25;

const MATCH_CACHE = new Map<string, RoutePoint[]>();

function matchCacheKey(points: RoutePoint[]): string {
  if (points.length === 0) return 'empty';
  const first = points[0];
  const mid = points[Math.floor(points.length / 2)];
  const last = points[points.length - 1];
  return [
    points.length,
    first.lat.toFixed(5),
    first.lon.toFixed(5),
    mid.lat.toFixed(5),
    mid.lon.toFixed(5),
    last.lat.toFixed(5),
    last.lon.toFixed(5),
  ].join('|');
}

/** Thin a dense GPS track while preserving order and endpoints. */
export function sampleTrackForMatching(
  points: RoutePoint[],
  spacingM = MATCH_SAMPLE_SPACING_M,
): RoutePoint[] {
  if (points.length <= 2) return points.map((p) => ({ ...p }));

  const sampled: RoutePoint[] = [{ ...points[0] }];
  let last = points[0];

  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i];
    if (haversineDistance(last.lat, last.lon, p.lat, p.lon) >= spacingM) {
      sampled.push({ ...p });
      last = p;
    }
  }

  const end = points[points.length - 1];
  const lastKept = sampled[sampled.length - 1];
  if (
    lastKept.lat !== end.lat ||
    lastKept.lon !== end.lon ||
    (lastKept.time ?? 0) !== (end.time ?? 0)
  ) {
    sampled.push({ ...end });
  }

  return sampled;
}

function parseMatchCoordinates(json: unknown): RoutePoint[] | null {
  if (!json || typeof json !== 'object') return null;
  const matchings = (json as { matchings?: unknown[] }).matchings;
  if (!Array.isArray(matchings) || matchings.length === 0) return null;

  const points: RoutePoint[] = [];
  for (const matching of matchings) {
    if (!matching || typeof matching !== 'object') continue;
    const geometry = (matching as { geometry?: { coordinates?: unknown[] } })
      .geometry;
    const coordinates = geometry?.coordinates;
    if (!Array.isArray(coordinates)) continue;

    for (const coord of coordinates) {
      if (!Array.isArray(coord) || coord.length < 2) continue;
      const lon = Number(coord[0]);
      const lat = Number(coord[1]);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;

      const prev = points[points.length - 1];
      if (prev && haversineDistance(prev.lat, prev.lon, lat, lon) < 0.5) {
        continue;
      }
      points.push({ lat, lon });
    }
  }

  return points.length >= 2 ? points : null;
}

async function matchChunk(points: RoutePoint[]): Promise<RoutePoint[] | null> {
  if (points.length < 2) return null;

  const path = points.map((p) => `${p.lon},${p.lat}`).join(';');
  const radiuses = points.map(() => String(MATCH_RADIUS_M)).join(';');
  const query = `?overview=full&geometries=geojson&tidy=true&radiuses=${radiuses}`;

  for (const base of OSRM_MATCH_ENDPOINTS) {
    const url = `${base}/${path}${query}`;
    try {
      const response = await fetch(url);
      if (!response.ok) continue;
      const json = await response.json();
      const matched = parseMatchCoordinates(json);
      if (matched) return matched;
    } catch {
      // try next endpoint
    }
  }

  return null;
}

function stitchMatchedChunks(chunks: RoutePoint[][]): RoutePoint[] {
  const out: RoutePoint[] = [];

  for (const chunk of chunks) {
    if (chunk.length === 0) continue;
    if (out.length === 0) {
      out.push(...chunk.map((p) => ({ ...p })));
      continue;
    }

    let startIdx = 0;
    const last = out[out.length - 1];
    let bestDist = Infinity;
    const search = Math.min(12, chunk.length);
    for (let i = 0; i < search; i++) {
      const d = haversineDistance(
        last.lat,
        last.lon,
        chunk[i].lat,
        chunk[i].lon,
      );
      if (d < bestDist) {
        bestDist = d;
        startIdx = i;
      }
    }

    if (bestDist < 40) startIdx += 1;
    for (let i = startIdx; i < chunk.length; i++) {
      const p = chunk[i];
      const prev = out[out.length - 1];
      if (prev && haversineDistance(prev.lat, prev.lon, p.lat, p.lon) < 0.8) {
        continue;
      }
      out.push({ ...p });
    }
  }

  return out;
}

/**
 * Snap a recorded GPS track to the road network (OSRM match).
 * Preserves drive order, including double-pass revisits.
 */
export async function mapMatchTrack(
  points: RoutePoint[],
  onProgress?: (done: number, total: number) => void,
): Promise<MapMatchResult> {
  if (points.length < 2) {
    return { ok: false, points: [...points], error: 'Need at least 2 points' };
  }

  const sampled = sampleTrackForMatching(points);
  const key = matchCacheKey(sampled);
  const cached = MATCH_CACHE.get(key);
  if (cached) {
    return {
      ok: true,
      points: cached.map((p) => ({ ...p })),
      fromCache: true,
    };
  }

  const chunks: RoutePoint[][] = [];
  const windows: Array<{ start: number; end: number }> = [];
  for (let start = 0; start < sampled.length; ) {
    const end = Math.min(sampled.length, start + MATCH_CHUNK_SIZE);
    windows.push({ start, end });
    if (end >= sampled.length) break;
    start = Math.max(end - MATCH_CHUNK_OVERLAP, start + 1);
  }

  for (let w = 0; w < windows.length; w++) {
    const { start, end } = windows[w];
    const slice = sampled.slice(start, end);
    onProgress?.(w + 1, windows.length);
    if (slice.length < 2) break;

    const matched = await matchChunk(slice);
    if (matched) {
      chunks.push(matched);
    } else {
      chunks.push(slice.map((p) => ({ lat: p.lat, lon: p.lon })));
    }
  }

  const stitched = stitchMatchedChunks(chunks);
  if (stitched.length < 2) {
    return {
      ok: false,
      points: points.map((p) => ({ lat: p.lat, lon: p.lon })),
      error: 'Road matching failed — keeping original track',
    };
  }

  MATCH_CACHE.set(
    key,
    stitched.map((p) => ({ ...p })),
  );

  return { ok: true, points: stitched, fromCache: false };
}

/** Replace points between two indices (inclusive) with a rematched stretch. */
export async function mapMatchStretch(
  points: RoutePoint[],
  fromIndex: number,
  toIndex: number,
): Promise<MapMatchResult> {
  const a = Math.max(0, Math.min(fromIndex, toIndex));
  const b = Math.min(points.length - 1, Math.max(fromIndex, toIndex));
  if (b - a < 1) {
    return { ok: false, points: [...points], error: 'Stretch too short' };
  }

  const stretch = points.slice(a, b + 1);
  const matched = await mapMatchTrack(stretch);
  if (matched.points.length < 2) {
    return {
      ok: false,
      points: [...points],
      error: matched.ok ? 'Stretch too short' : matched.error,
    };
  }

  const next = [
    ...points.slice(0, a).map((p) => ({ ...p })),
    ...matched.points.map((p) => ({ ...p })),
    ...points.slice(b + 1).map((p) => ({ ...p })),
  ];

  if (!matched.ok) {
    return { ok: false, points: next, error: matched.error };
  }

  return { ok: true, points: next, fromCache: matched.fromCache };
}

export function geometryFromMatchedPoints(points: RoutePoint[]): {
  points: RoutePoint[];
  cumulativeDistances: number[];
} {
  return {
    points,
    cumulativeDistances: buildCumulativeDistances(points),
  };
}
