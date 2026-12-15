import type { Map, GeoJSONSource } from 'maplibre-gl';
import * as maplibregl from 'maplibre-gl';
import type { RoutePoint } from '../types';
import { ROUTE_COLORS } from './palette';
import { toLineCoordinates } from './geoUtils';

const FULL_SOURCE_ID = 'route-full-source';
const ACTIVE_SOURCE_ID = 'route-active-source';

export interface RouteDrawResult {
  fullPointCount: number;
  activePointCount: number;
  coordCount: number;
}

/** Reduce point count for smooth rendering on large GPX files */
export function simplifyForDisplay(
  points: RoutePoint[],
  maxPoints = 8000,
): RoutePoint[] {
  if (points.length <= maxPoints) return points;

  const step = Math.ceil(points.length / maxPoints);
  const simplified: RoutePoint[] = [];

  for (let i = 0; i < points.length; i += step) {
    simplified.push(points[i]);
  }

  const last = points[points.length - 1];
  if (simplified[simplified.length - 1] !== last) {
    simplified.push(last);
  }

  return simplified;
}

function normalizePoint(p: RoutePoint): RoutePoint {
  const raw = p as RoutePoint & { lng?: number };
  return {
    lat: Number(p.lat),
    lon: Number(p.lon ?? raw.lng),
    ele: p.ele !== undefined ? Number(p.ele) : undefined,
  };
}

function toCoords(points: RoutePoint[]): [number, number][] {
  const normalized = points.map(normalizePoint);
  let coords = toLineCoordinates(normalized).filter(
    ([lon, lat]) =>
      Number.isFinite(lon) &&
      Number.isFinite(lat) &&
      Math.abs(lat) <= 90 &&
      Math.abs(lon) <= 180,
  );

  if (coords.length === 1) {
    const [lon, lat] = coords[0];
    coords = [
      [lon, lat],
      [lon + 0.00005, lat + 0.00005],
    ];
  }

  return coords;
}

function setSourceData(map: Map, sourceId: string, points: RoutePoint[]): number {
  const source = map.getSource(sourceId) as GeoJSONSource | undefined;
  if (!source) return 0;

  const coords = toCoords(points);
  if (coords.length < 2) {
    source.setData({
      type: 'Feature',
      properties: {},
      geometry: { type: 'LineString', coordinates: [] },
    });
    return 0;
  }

  source.setData({
    type: 'Feature',
    properties: {},
    geometry: { type: 'LineString', coordinates: coords },
  });

  return coords.length;
}

/** Add full-route (dim) + active-route (bright) layers */
export function setupRouteLayers(map: Map): void {
  if (!map.getSource(FULL_SOURCE_ID)) {
    map.addSource(FULL_SOURCE_ID, {
      type: 'geojson',
      data: { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [] } },
    });

    map.addLayer({
      id: 'route-full-line',
      type: 'line',
      source: FULL_SOURCE_ID,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': ROUTE_COLORS.fullDim,
        'line-width': 5,
        'line-opacity': 0.55,
      },
    });
  }

  if (!map.getSource(ACTIVE_SOURCE_ID)) {
    map.addSource(ACTIVE_SOURCE_ID, {
      type: 'geojson',
      data: { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [] } },
    });

    map.addLayer({
      id: 'route-active-casing',
      type: 'line',
      source: ACTIVE_SOURCE_ID,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': ROUTE_COLORS.activeCasing,
        'line-width': 14,
        'line-opacity': 1,
      },
    });

    map.addLayer({
      id: 'route-active-line',
      type: 'line',
      source: ACTIVE_SOURCE_ID,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': ROUTE_COLORS.active,
        'line-width': 8,
        'line-opacity': 1,
      },
    });
  }
}

/**
 * Draw route on map.
 * - fullPoints: entire route shown dimly (context) when look-ahead is ON
 * - activePoints: highlighted section (or full route when look-ahead OFF)
 */
export function updateRouteDisplay(
  map: Map,
  fullPoints: RoutePoint[],
  activePoints: RoutePoint[],
  showFullBackground: boolean,
): RouteDrawResult {
  const fullSimplified = simplifyForDisplay(fullPoints);
  const activeSimplified = simplifyForDisplay(activePoints);

  const fullCoords = showFullBackground
    ? setSourceData(map, FULL_SOURCE_ID, fullSimplified)
    : (setSourceData(map, FULL_SOURCE_ID, []), 0);

  const activeCoords = setSourceData(map, ACTIVE_SOURCE_ID, activeSimplified);

  return {
    fullPointCount: fullSimplified.length,
    activePointCount: activeSimplified.length,
    coordCount: Math.max(fullCoords, activeCoords),
  };
}

/** Fit the map camera to show route points */
export function fitMapToRoutePoints(
  map: Map,
  points: RoutePoint[],
  includeGps?: { lon: number; lat: number } | null,
): void {
  const coords = toCoords(simplifyForDisplay(points));
  if (coords.length === 0) return;

  const bounds = new maplibregl.LngLatBounds(coords[0], coords[0]);
  for (const coord of coords) {
    bounds.extend(coord);
  }

  if (includeGps) {
    bounds.extend([includeGps.lon, includeGps.lat]);
  }

  map.fitBounds(bounds, {
    padding: { top: 100, bottom: 220, left: 40, right: 40 },
    maxZoom: 17,
    duration: 900,
  });
}

/** @deprecated use updateRouteDisplay */
export function updateRouteLine(map: Map, points: RoutePoint[]): boolean {
  const result = updateRouteDisplay(map, [], points, false);
  return result.coordCount >= 2;
}
