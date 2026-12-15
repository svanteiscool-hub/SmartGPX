import type { RoutePoint } from '../types';

import { haversineDistance } from './geoUtils';

export type RouteFetchResult =
  | { ok: true; points: RoutePoint[]; fromCache: boolean }
  | { ok: false; points: RoutePoint[]; error: string };

const OSRM_ENDPOINTS = import.meta.env?.DEV
  ? [
      '/api/osrm/route/v1/driving',
      'https://router.project-osrm.org/route/v1/driving',
    ]
  : ['https://router.project-osrm.org/route/v1/driving'];

const ROUTE_CACHE = new Map<string, RoutePoint[]>();

function routeCacheKey(from: RoutePoint, to: RoutePoint): string {
  return `${from.lon.toFixed(6)},${from.lat.toFixed(6)};${to.lon.toFixed(6)},${to.lat.toFixed(6)}`;
}

function straightLinePoints(from: RoutePoint, to: RoutePoint): RoutePoint[] {
  return [
    { lat: from.lat, lon: from.lon },
    { lat: to.lat, lon: to.lon },
  ];
}

function parseOsrmCoordinates(json: unknown): RoutePoint[] | null {
  if (!json || typeof json !== 'object') return null;
  const routes = (json as { routes?: unknown[] }).routes;
  if (!Array.isArray(routes) || routes.length === 0) return null;

  const geometry = (routes[0] as { geometry?: { coordinates?: unknown[] } })
    .geometry;
  const coordinates = geometry?.coordinates;
  if (!Array.isArray(coordinates) || coordinates.length < 2) return null;

  const points: RoutePoint[] = [];
  for (const coord of coordinates) {
    if (!Array.isArray(coord) || coord.length < 2) continue;
    const lon = Number(coord[0]);
    const lat = Number(coord[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    points.push({ lat, lon });
  }

  return points.length >= 2 ? points : null;
}

/** Fetch a driving route between two waypoints; falls back to a straight segment. */
export async function fetchRoadRoute(
  from: RoutePoint,
  to: RoutePoint,
): Promise<RouteFetchResult> {
  const key = routeCacheKey(from, to);
  const cached = ROUTE_CACHE.get(key);
  if (cached) {
    return { ok: true, points: cached.map((p) => ({ ...p })), fromCache: true };
  }

  const path = `${from.lon},${from.lat};${to.lon},${to.lat}`;
  const query = '?overview=full&geometries=geojson&steps=false';

  for (const base of OSRM_ENDPOINTS) {
    const url = `${base}/${path}${query}`;
    try {
      const response = await fetch(url);
      if (!response.ok) continue;
      const json = await response.json();
      const routed = parseOsrmCoordinates(json);
      if (!routed) continue;
      ROUTE_CACHE.set(key, routed.map((p) => ({ ...p })));
      return {
        ok: true,
        points: routed.map((p) => ({ ...p })),
        fromCache: false,
      };
    } catch {
      // try next endpoint
    }
  }

  const fallback = straightLinePoints(from, to);
  return {
    ok: false,
    points: fallback,
    error: 'Could not reach routing service — using straight line',
  };
}

/** Drop duplicate start and route end; append the user waypoint. */
export function appendRoutedSegment(
  points: RoutePoint[],
  routed: RoutePoint[],
  newWaypoint: RoutePoint,
  baseTime: number,
): RoutePoint[] {
  const next = [...points];
  let time = baseTime;
  const last = next.at(-1);

  let startIdx = 0;
  if (
    last &&
    routed.length >= 2 &&
    haversineDistance(last.lat, last.lon, routed[0].lat, routed[0].lon) < 2
  ) {
    startIdx = 1;
  }

  for (let i = startIdx; i < routed.length - 1; i++) {
    time += 1;
    next.push({ lat: routed[i].lat, lon: routed[i].lon, time });
  }

  time += 1;
  next.push({ ...newWaypoint, isWaypoint: true, time });
  return next;
}

export function lastWaypointIndexInSegment(
  points: RoutePoint[],
  segmentStart: number,
): number {
  for (let i = points.length - 1; i >= segmentStart; i--) {
    if (points[i].isWaypoint || i === segmentStart) return i;
  }
  return segmentStart;
}
