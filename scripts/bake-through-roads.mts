/**
 * Refresh bundled highway/ramp geometry without replacing local pickup streets.
 * Download https://download.bbbike.org/osm/bbbike/Stockholm/Stockholm.osm.pbf
 * (© OpenStreetMap contributors, ODbL), then:
 *   npx tsx scripts/bake-through-roads.mts Stockholm.osm.pbf
 */
import { createReadStream } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { OSMTransform } from 'osm-pbf-parser-node';
import { SERVICE_AREA_BOUNDS, type AreaBounds } from '../src/lib/nackaBounds.ts';
import { parseOverpassWays, THROUGH_HIGHWAYS } from '../src/lib/osmRoadWays.ts';

const extract = process.argv[2];
if (!extract) throw new Error('Usage: npx tsx scripts/bake-through-roads.mts Stockholm.osm.pbf');

const bounds: AreaBounds = {
  minLat: SERVICE_AREA_BOUNDS.minLat - 0.015,
  minLon: SERVICE_AREA_BOUNDS.minLon - 0.025,
  maxLat: SERVICE_AREA_BOUNDS.maxLat + 0.015,
  maxLon: SERVICE_AREA_BOUNDS.maxLon + 0.025,
};
const throughHighway = new RegExp(THROUGH_HIGHWAYS);
type OsmNode = { type: 'node'; id: number; lat: number; lon: number };
type OsmWay = { type: 'way'; id: number; refs: number[]; tags: Record<string, string> };
async function forEachElement(visit: (element: OsmNode | OsmWay) => void): Promise<void> {
  const parser = new OSMTransform({
    withTags: { node: false, relation: false, way: ['highway', 'name', 'oneway', 'junction', 'maxspeed', 'maxspeed:hgv'] },
  });
  await pipeline(createReadStream(extract), parser, async (batches) => {
    for await (const batch of batches as AsyncIterable<(OsmNode | OsmWay)[]>) batch.forEach(visit);
  });
}
const candidateWays: OsmWay[] = [];
const wantedNodes = new Set<number>();
await forEachElement((element) => {
  if (element.type !== 'way' || !throughHighway.test(element.tags?.highway ?? '')) return;
  candidateWays.push(element);
  element.refs.forEach((id) => wantedNodes.add(id));
});

const nodes = new Map<number, { lat: number; lon: number }>();
await forEachElement((element) => {
  if (element.type === 'node' && wantedNodes.has(element.id)) {
    nodes.set(element.id, { lat: +element.lat.toFixed(7), lon: +element.lon.toFixed(7) });
  }
});
const elements = candidateWays.flatMap(({ id, type, tags, refs }) => {
  const geometry = refs.map((node) => nodes.get(node));
  if (geometry.some((p) => !p) || !geometry.some((p) => p &&
    p.lat >= bounds.minLat && p.lat <= bounds.maxLat && p.lon >= bounds.minLon && p.lon <= bounds.maxLon)) return [];
  return [{ id, type, tags, nodes: refs, geometry }];
});
const ways = parseOverpassWays({ elements });
if (!ways.some((way) => way.highway === 'motorway_link')) throw new Error('No motorway ramps returned');
ways.sort((a, b) => a.id - b.id);
await writeFile(new URL('../public/streets/through-roads-v1.json', import.meta.url), JSON.stringify(ways) + '\n');
console.log(`Bundled ${ways.length} OpenStreetMap ways, including ${ways.filter((w) => w.highway?.endsWith('_link')).length} ramps.`);
