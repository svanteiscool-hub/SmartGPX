import { readFileSync, writeFileSync } from 'node:fs';
import { AREA_FETCH_TILES_BY_ID, type AreaBounds } from '../src/lib/nackaBounds.ts';

const ENDPOINTS = [
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass-api.de/api/interpreter',
] as const;

const FILTER =
  '^(motorway|trunk|primary|secondary|tertiary|residential|unclassified|living_street|service)$';

interface RoadWay {
  id: number;
  points: Array<{ lat: number; lon: number }>;
  nodes?: number[];
  name?: string;
  oneway?: -1 | 0 | 1;
}

function parseWays(json: unknown): RoadWay[] {
  if (!json || typeof json !== 'object') return [];
  const elements = (json as { elements?: unknown[] }).elements ?? [];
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
    const points: Array<{ lat: number; lon: number }> = [];
    for (const node of raw.geometry) {
      const lat = Number(node.lat);
      const lon = Number(node.lon);
      if (Number.isFinite(lat) && Number.isFinite(lon)) points.push({ lat, lon });
    }
    if (points.length < 2) continue;
    const tags = raw.tags ?? {};
    let oneway: -1 | 0 | 1 = 0;
    if (tags.oneway === 'yes' || tags.oneway === '1') oneway = 1;
    else if (tags.oneway === '-1' || tags.oneway === 'reverse') oneway = -1;
    else if (tags.junction === 'roundabout' || tags.highway === 'motorway') oneway = 1;
    ways.push({
      id: raw.id,
      points,
      nodes: Array.isArray(raw.nodes) ? raw.nodes : undefined,
      name: tags.name,
      oneway,
    });
  }
  return ways;
}

async function fetchTile(bounds: AreaBounds): Promise<RoadWay[]> {
  const query = `[out:json][timeout:60];
way["highway"~"${FILTER}"](${bounds.minLat},${bounds.minLon},${bounds.maxLat},${bounds.maxLon});
out geom;`;
  let last = 'unknown';
  for (const endpoint of ENDPOINTS) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 90000);
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': 'SmartGPX/1.0',
          Accept: 'application/json',
        },
        body: `data=${encodeURIComponent(query)}`,
        signal: controller.signal,
      });
      if (!response.ok) {
        last = `${endpoint}: HTTP ${response.status}`;
        continue;
      }
      const ways = parseWays(await response.json());
      if (ways.length === 0) {
        last = `${endpoint}: empty`;
        continue;
      }
      return ways;
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    } finally {
      clearTimeout(timeout);
    }
  }
  throw new Error(last);
}

const path = 'public/streets/tyreso.json';
const byId = new Map(
  (JSON.parse(readFileSync(path, 'utf8')) as RoadWay[]).map((way) => [way.id, way]),
);
const tiles = AREA_FETCH_TILES_BY_ID.tyreso;
const failed = [3, 4, 5];

for (const index of failed) {
  process.stdout.write(`retry tile ${index + 1}/9… `);
  try {
    const ways = await fetchTile(tiles[index]);
    for (const way of ways) byId.set(way.id, way);
    console.log(`ok (${ways.length}, total ${byId.size})`);
  } catch (error) {
    console.log(`fail (${error instanceof Error ? error.message : error})`);
  }
  await new Promise((resolve) => setTimeout(resolve, 2000));
}

writeFileSync(path, JSON.stringify([...byId.values()]));
console.log(`Wrote ${path} (${byId.size} ways)`);
