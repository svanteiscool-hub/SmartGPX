/**
 * Snap a double-lane GPS GPX onto OSM road centerlines and write a home preset.
 *
 * Usage:
 *   npx tsx scripts/snap-gpx-preset.mts "path/to/file.gpx"
 */
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RoadSnapIndex } from '../src/lib/editorRoadSnap.ts';
import { haversineDistance, buildCumulativeDistances } from '../src/lib/geoUtils.ts';
import { snapStrokeToRoads } from '../src/lib/snapStrokeToRoads.ts';
import type { RoutePoint, SavedRoute } from '../src/types/index.ts';

const CHUNK_POINTS = 350;
const CHUNK_OVERLAP = 25;
const STITCH_JOIN_M = 18;

function parseGpxText(gpxText: string): { name: string; points: RoutePoint[] } {
  const nameMatch =
    gpxText.match(/<trk>\s*<name>([^<]+)<\/name>/i) ??
    gpxText.match(/<metadata>\s*<name>([^<]+)<\/name>/i) ??
    gpxText.match(/<name>([^<]+)<\/name>/i);
  const name = nameMatch?.[1]?.trim() || 'Snapped route';

  const points: RoutePoint[] = [];
  const re =
    /<trkpt\s+lat="([^"]+)"\s+lon="([^"]+)"[^>]*>([\s\S]*?)<\/trkpt>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(gpxText)) !== null) {
    const lat = Number(match[1]);
    const lon = Number(match[2]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const body = match[3];
    const eleMatch = body.match(/<ele>([^<]+)<\/ele>/i);
    const timeMatch = body.match(/<time>([^<]+)<\/time>/i);
    const ele = eleMatch ? Number(eleMatch[1]) : undefined;
    const time = timeMatch ? Date.parse(timeMatch[1].trim()) : undefined;
    points.push({
      lat,
      lon,
      ele: Number.isFinite(ele) ? ele : undefined,
      time: time !== undefined && !Number.isNaN(time) ? time : undefined,
    });
  }

  if (points.length < 2) {
    throw new Error('No track points found in GPX');
  }

  return { name, points };
}

function dedupeRoute(points: RoutePoint[]): RoutePoint[] {
  const out: RoutePoint[] = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (last && haversineDistance(last.lat, last.lon, p.lat, p.lon) < 1.2) {
      continue;
    }
    out.push(p);
  }
  return out;
}

function snapTrackInChunks(
  points: RoutePoint[],
  snapIndex: RoadSnapIndex,
): RoutePoint[] {
  const out: RoutePoint[] = [];

  for (let start = 0; start < points.length - 1; ) {
    const end = Math.min(points.length, start + CHUNK_POINTS);
    const chunk = points.slice(start, end);
    const result = snapStrokeToRoads(chunk, snapIndex);

    const snapped =
      result.ok && result.points.length >= 2 ? result.points : chunk;

    if (out.length === 0) {
      out.push(...snapped);
    } else {
      let joinAt = 0;
      const tip = out[out.length - 1];
      for (let i = 0; i < snapped.length; i++) {
        if (
          haversineDistance(tip.lat, tip.lon, snapped[i].lat, snapped[i].lon) <=
          STITCH_JOIN_M
        ) {
          joinAt = i + 1;
        } else if (joinAt > 0) {
          break;
        }
      }
      out.push(...snapped.slice(Math.max(1, joinAt)));
    }

    if (end >= points.length) break;
    start = Math.max(start + 1, end - CHUNK_OVERLAP);
    if (start % (CHUNK_POINTS * 2) < CHUNK_POINTS) {
      console.log(
        `  snapped ${Math.min(end, points.length)}/${points.length} raw points → ${out.length} centerline`,
      );
    }
  }

  return dedupeRoute(out);
}

async function main() {
  const inputPath = process.argv[2];
  if (!inputPath) {
    console.error('Usage: npx tsx scripts/snap-gpx-preset.mts <file.gpx>');
    process.exit(1);
  }

  const abs = resolve(inputPath);
  console.log(`Reading ${abs}`);
  const text = readFileSync(abs, 'utf8');
  const { name, points } = parseGpxText(text);
  console.log(`Parsed "${name}" — ${points.length} GPS points`);

  const snapIndex = new RoadSnapIndex();
  console.log('Loading Nacka OSM roads…');
  const ok = await snapIndex.ensureNackaKommun((done, total) => {
    console.log(`  Overpass tiles ${done}/${total}`);
  });
  if (!ok || !snapIndex.hasRoads) {
    throw new Error(
      `Failed to load street data: ${snapIndex.lastError ?? 'unknown'}`,
    );
  }
  console.log(`Loaded ${snapIndex.wayCount} ways`);

  console.log('Snapping to shared road centerline…');
  const snapped = snapTrackInChunks(points, snapIndex);
  console.log(`Done: ${points.length} → ${snapped.length} points`);

  // Thin raw GPS for storage — keep enough for progress matching without bloating localStorage
  const rawThinned: RoutePoint[] = [{ ...points[0] }];
  for (const p of points) {
    const last = rawThinned[rawThinned.length - 1];
    if (haversineDistance(last.lat, last.lon, p.lat, p.lon) >= 18) {
      rawThinned.push({ lat: p.lat, lon: p.lon, time: p.time, ele: p.ele });
    }
  }
  const end = points[points.length - 1];
  if (
    haversineDistance(
      rawThinned[rawThinned.length - 1].lat,
      rawThinned[rawThinned.length - 1].lon,
      end.lat,
      end.lon,
    ) > 1
  ) {
    rawThinned.push({ lat: end.lat, lon: end.lon, time: end.time, ele: end.ele });
  }

  const rawDistances = buildCumulativeDistances(rawThinned);
  const distances = buildCumulativeDistances(snapped);
  const route: SavedRoute = {
    id: 'preset-fredag-hel',
    name: `${name} (centerline)`,
    points: snapped,
    cumulativeDistances: distances,
    rawPoints: rawThinned,
    rawCumulativeDistances: rawDistances,
    hasTimestamps: points.some((p) => p.time !== undefined),
    createdAt: Date.now(),
    isEditedVersion: true,
    routeStartPoint: snapped[0]
      ? { lat: snapped[0].lat, lon: snapped[0].lon }
      : undefined,
  };

  const root = fileURLToPath(new URL('..', import.meta.url));
  const outDir = join(root, 'public', 'presets');
  mkdirSync(outDir, { recursive: true });
  const outFile = join(outDir, 'fredag-hel.json');
  writeFileSync(outFile, JSON.stringify(route));
  console.log(`Wrote ${outFile} (${(Buffer.byteLength(JSON.stringify(route)) / 1024).toFixed(0)} KB)`);
  console.log(`Source file: ${basename(abs)}`);
  console.log(
    `Distance raw ${(rawDistances.at(-1)! / 1000).toFixed(1)} km → snapped ${(distances.at(-1)! / 1000).toFixed(1)} km`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
