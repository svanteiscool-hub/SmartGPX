/**
 * Concatenate Del 1 + Del 2 GPX into a home-menu preset.
 * Keeps raw GPS as-is (both passes on the same street stay as drawn).
 * No road snap / OSRM — opens a segment break between the parts so you
 * can join them yourself in the editor.
 *
 * Usage:
 *   npx tsx scripts/merge-gpx-preset.mts <id> <name> <del1.gpx> <del2.gpx>
 */
import { readFileSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCumulativeDistances, haversineDistance } from '../src/lib/geoUtils.ts';
import type { RoutePoint, RouteStop, SavedRoute } from '../src/types/index.ts';

/** Light thin only — keep parallel GPS tracks visible. */
const THIN_M = 5;

function parseGpxText(gpxText: string): RoutePoint[] {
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
  if (points.length < 2) throw new Error('No track points found in GPX');
  return points;
}

function thinPoints(points: RoutePoint[], minM: number): RoutePoint[] {
  if (points.length === 0) return [];
  const out: RoutePoint[] = [{ ...points[0] }];
  for (let i = 1; i < points.length; i++) {
    const p = points[i];
    const last = out[out.length - 1];
    if (haversineDistance(last.lat, last.lon, p.lat, p.lon) >= minM) {
      out.push({ ...p });
    }
  }
  const end = points[points.length - 1];
  const tip = out[out.length - 1];
  if (haversineDistance(tip.lat, tip.lon, end.lat, end.lon) > 1) {
    out.push({ ...end });
  }
  return out;
}

async function main() {
  const [id, name, del1Path, del2Path] = process.argv.slice(2);
  if (!id || !name || !del1Path || !del2Path) {
    console.error(
      'Usage: npx tsx scripts/merge-gpx-preset.mts <id> <name> <del1.gpx> <del2.gpx>',
    );
    process.exit(1);
  }

  const abs1 = resolve(del1Path);
  const abs2 = resolve(del2Path);
  if (!existsSync(abs1) || !existsSync(abs2)) {
    throw new Error(`Missing GPX file(s):\n  ${abs1}\n  ${abs2}`);
  }

  const part1 = thinPoints(parseGpxText(readFileSync(abs1, 'utf8')), THIN_M);
  const part2 = thinPoints(parseGpxText(readFileSync(abs2, 'utf8')), THIN_M);

  const from = part1[part1.length - 1];
  const to = part2[0];
  const gapM = haversineDistance(from.lat, from.lon, to.lat, to.lon);
  console.log(
    `Gap Del1→Del2: ${gapM.toFixed(0)} m — leaving open (no OSRM / no snap)`,
  );

  // Raw GPS only. Segment break at Del2 so the viewer does not draw a chord.
  const combined = [...part1, ...part2];
  const drawSegmentStarts = [0, part1.length];
  const distances = buildCumulativeDistances(combined);
  // Zero-distance jump at segment boundary (same as editor segment-aware distances)
  for (let i = part1.length; i < distances.length; i++) {
    // rebuild properly below
  }

  const jumpAware: number[] = [0];
  for (let i = 1; i < combined.length; i++) {
    if (i === part1.length) {
      jumpAware.push(jumpAware[i - 1]);
      continue;
    }
    jumpAware.push(
      jumpAware[i - 1] +
        haversineDistance(
          combined[i - 1].lat,
          combined[i - 1].lon,
          combined[i].lat,
          combined[i].lon,
        ),
    );
  }

  const root = fileURLToPath(new URL('..', import.meta.url));
  const outDir = join(root, 'public', 'presets');
  mkdirSync(outDir, { recursive: true });
  const fileStem = id.replace(/^preset-/, '');
  const outFile = join(outDir, `${fileStem}.json`);

  let existingStops: RouteStop[] = [];
  if (existsSync(outFile)) {
    try {
      const prev = JSON.parse(readFileSync(outFile, 'utf8')) as SavedRoute;
      existingStops = prev.stops ?? [];
    } catch {
      /* ignore */
    }
  }

  const route: SavedRoute = {
    id: id.startsWith('preset-') ? id : `preset-${id}`,
    name,
    points: combined,
    cumulativeDistances: jumpAware,
    rawPoints: combined.map((p) => ({ ...p })),
    rawCumulativeDistances: [...jumpAware],
    hasTimestamps: combined.some((p) => p.time !== undefined),
    createdAt: Date.now(),
    stops: existingStops,
    visitedStopIds: [],
    drawSegmentStarts,
    drawSegmentTimes: [
      combined[0]?.time ?? Date.now(),
      combined[part1.length]?.time ?? Date.now(),
    ],
    drawSegmentLanes: [0, 0],
    routeStartPoint: combined[0]
      ? { lat: combined[0].lat, lon: combined[0].lon }
      : undefined,
  };

  const json = JSON.stringify(route);
  writeFileSync(outFile, json);

  console.log(
    `Wrote ${outFile}\n  ${part1.length}+${part2.length} pts (raw GPS), ${(jumpAware.at(-1)! / 1000).toFixed(1)} km, ${(Buffer.byteLength(json) / 1024).toFixed(0)} KB, stops=${existingStops.length}`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
