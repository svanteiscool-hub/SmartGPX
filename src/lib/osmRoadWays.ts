import type { AreaBounds } from './nackaBounds';

export interface RoadWay {
  id: number;
  points: Array<{ lat: number; lon: number }>;
  /** OSM node ids, parallel to `points` (shared ids = intersections). */
  nodes?: number[];
  name?: string;
  /** 1 = one-way along node order, -1 = one-way against it, 0 = two-way. */
  oneway?: -1 | 0 | 1;
  highway?: string;
  maxspeedKph?: number;
  /** Absent from the original bundled graph. Used when restoring old drafts. */
  routingAddition?: boolean;
}

export const THROUGH_HIGHWAYS = '^(motorway|trunk|primary|secondary|tertiary)(_link)?$';
/** Keep the base snapshot separate from the ramp supplement for old drafts. */
export const BASE_HIGHWAYS = '^(motorway|trunk|primary|secondary|tertiary|residential|unclassified|living_street|service)$';
const ALL_HIGHWAYS = '^(motorway|trunk|primary|secondary|tertiary)(_link)?$|^(residential|unclassified|living_street|service)$';

export function roadWayQuery(bounds: AreaBounds, filter = ALL_HIGHWAYS, timeout = 45): string {
  const { minLat, minLon, maxLat, maxLon } = bounds;
  return `[out:json][timeout:${timeout}];way["highway"~"${filter}"](${minLat},${minLon},${maxLat},${maxLon});out geom;`;
}

function parseOneway(tags: Record<string, string>): -1 | 0 | 1 {
  const value = tags.oneway;
  if (value === 'yes' || value === 'true' || value === '1') return 1;
  if (value === '-1' || value === 'reverse') return -1;
  if (value === 'no' || value === 'false' || value === '0') return 0;
  return tags.junction === 'roundabout' || tags.junction === 'circular' ||
    tags.highway === 'motorway' || tags.highway === 'motorway_link' ? 1 : 0;
}

function readSpeed(value: string | undefined): number | undefined {
  const match = /^(\d+(?:\.\d+)?)\s*(mph|km\/h|kph)?$/i.exec(value?.trim() ?? '');
  if (!match) return undefined;
  const speed = Number(match[1]) * (match[2]?.toLowerCase() === 'mph' ? 1.609344 : 1);
  return speed > 0 ? speed : undefined;
}

export function parseOverpassWays(json: unknown): RoadWay[] {
  if (!json || typeof json !== 'object') return [];
  const elements = (json as { elements?: unknown[] }).elements;
  if (!Array.isArray(elements)) return [];
  const ways: RoadWay[] = [];
  for (const element of elements) {
    if (!element || typeof element !== 'object') continue;
    const raw = element as {
      type?: string;
      id?: number;
      geometry?: Array<{ lat?: number; lon?: number }>;
      nodes?: number[];
      tags?: Record<string, string>;
    };
    if (raw.type !== 'way' || !raw.id || !Array.isArray(raw.geometry)) continue;
    const hasNodes = Array.isArray(raw.nodes) && raw.nodes.length === raw.geometry.length;
    const points: RoadWay['points'] = [];
    const nodes: number[] = [];
    raw.geometry.forEach((point, i) => {
      if (!Number.isFinite(point?.lat) || !Number.isFinite(point?.lon)) return;
      points.push({ lat: point.lat!, lon: point.lon! });
      if (hasNodes) nodes.push(raw.nodes![i]);
    });
    if (points.length < 2) continue;
    const tags = raw.tags ?? {};
    ways.push({
      id: raw.id,
      points,
      nodes: hasNodes ? nodes : undefined,
      name: tags.name,
      oneway: parseOneway(tags),
      highway: tags.highway,
      maxspeedKph: readSpeed(tags['maxspeed:hgv']) ?? readSpeed(tags.maxspeed),
    });
  }
  return ways;
}

/** Enrich the original ways without replacing their geometry or node order.
 * The added ways connect to them only at shared OSM nodes, never by proximity. */
export function mergeThroughRoads(base: RoadWay[], through: RoadWay[]): RoadWay[] {
  const known = new Set(base.map(({ id }) => id));
  const byId = new Map(through.map((way) => [way.id, way]));
  return [
    ...base.map((way) => {
      const tags = byId.get(way.id);
      return tags ? { ...way, highway: tags.highway ?? way.highway, maxspeedKph: tags.maxspeedKph ?? way.maxspeedKph } : way;
    }),
    ...through.filter((way) => !known.has(way.id)).map((way) => ({ ...way, routingAddition: true })),
  ];
}
