/**
 * Bake stops (and optional geometry) from a saved-route JSON dump into a preset file.
 *
 * 1. In the app: place stars on Måndag/Tisdag
 * 2. In DevTools console:
 *      copy(JSON.parse(localStorage.getItem('gpx-route-player-state')).routes.find(r => r.id === 'preset-mandag'))
 * 3. Save clipboard to tmp/mandag-live.json
 * 4. Run:
 *      npx tsx scripts/bake-preset-from-live.mts mandag tmp/mandag-live.json
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SavedRoute } from '../src/types/index.ts';

function main() {
  const [stem, livePath] = process.argv.slice(2);
  if (!stem || !livePath) {
    console.error(
      'Usage: npx tsx scripts/bake-preset-from-live.mts <mandag|tisdag> <live-route.json>',
    );
    process.exit(1);
  }

  const root = fileURLToPath(new URL('..', import.meta.url));
  const presetPath = join(root, 'public', 'presets', `${stem}.json`);
  const absLive = resolve(livePath);
  if (!existsSync(presetPath)) throw new Error(`Missing preset ${presetPath}`);
  if (!existsSync(absLive)) throw new Error(`Missing live dump ${absLive}`);

  const preset = JSON.parse(readFileSync(presetPath, 'utf8')) as SavedRoute;
  const live = JSON.parse(readFileSync(absLive, 'utf8')) as SavedRoute;

  const next: SavedRoute = {
    ...preset,
    stops: (live.stops ?? []).map((s) => ({ ...s })),
    visitedStopIds: [],
  };

  // If the user edited roads in the editor and saved over the preset id,
  // prefer that geometry when it looks like a real track.
  if (Array.isArray(live.points) && live.points.length >= 2) {
    const liveDist = live.cumulativeDistances?.at(-1) ?? 0;
    const presetDist = preset.cumulativeDistances?.at(-1) ?? 0;
    if (live.points.length !== preset.points.length || Math.abs(liveDist - presetDist) > 50) {
      next.points = live.points.map((p) => ({ ...p }));
      next.cumulativeDistances = [...(live.cumulativeDistances ?? [])];
      next.rawPoints = (live.rawPoints ?? live.points).map((p) => ({ ...p }));
      next.rawCumulativeDistances = [
        ...(live.rawCumulativeDistances ?? live.cumulativeDistances ?? []),
      ];
      next.drawSegmentStarts = live.drawSegmentStarts;
      next.drawSegmentTimes = live.drawSegmentTimes;
      next.drawSegmentLanes = live.drawSegmentLanes;
      next.manualTurns = live.manualTurns;
      next.isEditedVersion = live.isEditedVersion;
      next.routeStartPoint = live.routeStartPoint;
      console.log('Updated geometry from live route');
    }
  }

  writeFileSync(presetPath, JSON.stringify(next));
  console.log(
    `Baked ${next.stops?.length ?? 0} stop(s) into ${presetPath}`,
  );
}

main();
