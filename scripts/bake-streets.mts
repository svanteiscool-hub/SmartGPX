/**
 * Bake municipality street centerlines into public/streets/*.json
 * so the editor does not depend on live Overpass at runtime.
 *
 * Usage: npx tsx scripts/bake-streets.mts [nacka|tyreso|all]
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  AREA_FETCH_TILES_BY_ID,
  SERVICE_AREA_LABELS,
  type AreaBounds,
  type ServiceAreaId,
} from '../src/lib/nackaBounds.ts';
import { BASE_HIGHWAYS, parseOverpassWays, roadWayQuery, type RoadWay } from '../src/lib/osmRoadWays.ts';

const ROOT = resolve(import.meta.dirname, '..');
const OUT_DIR = resolve(ROOT, 'public/streets');

const ENDPOINTS = [
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass-api.de/api/interpreter',
] as const;

type Ring = Array<[number, number]>;
type Polygon = Ring[];
type MultiPolygon = Polygon[];

async function loadBoundary(areaId: ServiceAreaId): Promise<MultiPolygon> {
  const path = resolve(ROOT, 'public/boundaries', `${areaId}.geojson`);
  const raw = JSON.parse(await readFile(path, 'utf8')) as {
    features?: Array<{ geometry?: { type?: string; coordinates?: unknown } }>;
  };
  const feature = raw.features?.[0];
  const geometry = feature?.geometry;
  if (!geometry?.coordinates) {
    throw new Error(`Missing boundary geometry for ${areaId}`);
  }
  if (geometry.type === 'Polygon') {
    return [geometry.coordinates as Polygon];
  }
  if (geometry.type === 'MultiPolygon') {
    return geometry.coordinates as MultiPolygon;
  }
  throw new Error(`Unsupported boundary geometry for ${areaId}: ${geometry.type}`);
}

function pointOnSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): boolean {
  const cross = (py - ay) * (bx - ax) - (px - ax) * (by - ay);
  if (Math.abs(cross) > 1e-10) return false;
  const dot = (px - ax) * (bx - ax) + (py - ay) * (by - ay);
  if (dot < 0) return false;
  const lenSq = (bx - ax) ** 2 + (by - ay) ** 2;
  return dot <= lenSq;
}

function pointInRing(lon: number, lat: number, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (pointOnSegment(lon, lat, xi, yi, xj, yj)) return true;
    const intersects =
      yi > lat !== yj > lat &&
      lon < ((xj - xi) * (lat - yi)) / (yj - yi || Number.EPSILON) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

function pointInPolygon(lon: number, lat: number, polygon: Polygon): boolean {
  if (!polygon[0] || !pointInRing(lon, lat, polygon[0])) return false;
  for (let i = 1; i < polygon.length; i++) {
    if (pointInRing(lon, lat, polygon[i])) return false;
  }
  return true;
}

function pointInMultiPolygon(lon: number, lat: number, polygons: MultiPolygon): boolean {
  return polygons.some((polygon) => pointInPolygon(lon, lat, polygon));
}

function clipWaysToBoundary(ways: RoadWay[], boundary: MultiPolygon): RoadWay[] {
  return ways.filter((way) =>
    way.points.some((point) => pointInMultiPolygon(point.lon, point.lat, boundary)),
  );
}

async function fetchTile(bounds: AreaBounds): Promise<RoadWay[]> {
  const query = roadWayQuery(bounds, BASE_HIGHWAYS, 60);
  let lastError = 'unknown';
  for (const endpoint of ENDPOINTS) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 90000);
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': 'SmartGPX/1.0 (street bake)',
          Accept: 'application/json',
        },
        body: `data=${encodeURIComponent(query)}`,
        signal: controller.signal,
      });
      if (!response.ok) {
        lastError = `${endpoint}: HTTP ${response.status}`;
        continue;
      }
      const ways = parseOverpassWays(await response.json());
      if (ways.length === 0) {
        lastError = `${endpoint}: empty`;
        continue;
      }
      return ways;
    } catch (error) {
      lastError =
        error instanceof Error ? error.message : String(error);
    } finally {
      clearTimeout(timeout);
    }
  }
  throw new Error(lastError);
}

async function bakeArea(areaId: ServiceAreaId): Promise<void> {
  const tiles = AREA_FETCH_TILES_BY_ID[areaId];
  const boundary = await loadBoundary(areaId);
  const byId = new Map<number, RoadWay>();
  console.log(`Baking ${SERVICE_AREA_LABELS[areaId]} (${tiles.length} tiles)…`);

  for (let i = 0; i < tiles.length; i++) {
    const tile = tiles[i];
    process.stdout.write(`  tile ${i + 1}/${tiles.length}… `);
    try {
      const ways = clipWaysToBoundary(await fetchTile(tile), boundary);
      for (const way of ways) byId.set(way.id, way);
      console.log(`ok (${ways.length} in boundary, total ${byId.size})`);
    } catch (error) {
      console.log(`fail (${error instanceof Error ? error.message : error})`);
    }
    // Be polite to public Overpass mirrors.
    await new Promise((r) => setTimeout(r, 1500));
  }

  if (byId.size === 0) {
    throw new Error(`No ways baked for ${areaId}`);
  }

  const outPath = resolve(OUT_DIR, `${areaId}.json`);
  await writeFile(outPath, JSON.stringify([...byId.values()]));
  console.log(`Wrote ${outPath} (${byId.size} ways)`);
}

async function main() {
  const arg = (process.argv[2] ?? 'all').toLowerCase();
  const areas: ServiceAreaId[] =
    arg === 'all'
      ? ['nacka', 'tyreso']
      : arg === 'nacka' || arg === 'tyreso'
        ? [arg]
        : [];
  if (areas.length === 0) {
    throw new Error('Usage: npx tsx scripts/bake-streets.mts [nacka|tyreso|all]');
  }
  await mkdir(OUT_DIR, { recursive: true });
  for (const area of areas) {
    await bakeArea(area);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
