import { buildCumulativeDistances } from '../src/lib/geoUtils.ts';
import { detectTurns } from '../src/lib/turnDetection.ts';

function makeLRoute(steps = 80, stepM = 1.1) {
  const points: { lat: number; lon: number }[] = [];
  const mPerDegLat = 111320;
  const dLat = stepM / mPerDegLat;
  const dLon = stepM / (mPerDegLat * Math.cos((59 * Math.PI) / 180));
  for (let i = 0; i < steps; i++) points.push({ lat: 59.0 + i * dLat, lon: 18.0 });
  const lat = points[points.length - 1].lat;
  for (let i = 1; i < steps; i++) points.push({ lat, lon: 18.0 + i * dLon });
  return points;
}

function jitter(points: { lat: number; lon: number }[], amount = 0.000002) {
  return points.map((p, i) => ({
    lat: p.lat + Math.sin(i * 0.7) * amount,
    lon: p.lon + Math.cos(i * 0.5) * amount,
  }));
}

function makeGradualBend(steps = 120, totalDeg = 45) {
  const points: { lat: number; lon: number }[] = [];
  const mPerDegLat = 111320;
  const stepM = 1.5;
  let lat = 59.0;
  let lon = 18.0;
  let heading = 0;
  const turnPerStep = totalDeg / steps;
  for (let i = 0; i < steps; i++) {
    points.push({ lat, lon });
    const rad = (heading * Math.PI) / 180;
    lat += (stepM / mPerDegLat) * Math.cos(rad);
    lon += (stepM / (mPerDegLat * Math.cos((lat * Math.PI) / 180))) * Math.sin(rad);
    heading += turnPerStep;
  }
  return points;
}

function makeRoundaboutArc(steps = 40, radiusM = 25) {
  const points: { lat: number; lon: number }[] = [];
  const mPerDegLat = 111320;
  const lat0 = 59.0;
  const lon0 = 18.0;
  for (let i = 0; i <= steps; i++) {
    const t = (i / steps) * Math.PI * 0.5;
    const lat = lat0 + (radiusM / mPerDegLat) * Math.sin(t);
    const lon = lon0 + (radiusM / (mPerDegLat * Math.cos((lat0 * Math.PI) / 180))) * (1 - Math.cos(t));
    points.push({ lat, lon });
  }
  const last = points[points.length - 1];
  for (let i = 1; i <= 80; i++) {
    points.push({
      lat: last.lat,
      lon: last.lon + (i * 1.1) / (mPerDegLat * Math.cos((last.lat * Math.PI) / 180)),
    });
  }
  return points;
}

let failed = 0;

function expect(name: string, turns: ReturnType<typeof detectTurns>, min: number, max: number) {
  const ok = turns.length >= min && turns.length <= max;
  console.log(ok ? 'OK' : 'FAIL', name, '→', turns.length, 'turn(s)', turns.map((t) => t.direction));
  if (!ok) failed++;
}

for (const [name, pts, min, max] of [
  ['clean L-turn', makeLRoute(), 1, 1],
  ['jitter L-turn', jitter(makeLRoute()), 1, 1],
  ['short route', makeLRoute(30), 0, 0],
  ['gradual 45° bend', makeGradualBend(), 0, 0],
  ['roundabout arc + straight', makeRoundaboutArc(), 0, 0],
] as const) {
  const cd = buildCumulativeDistances(pts);
  expect(name, detectTurns(pts, cd), min, max);
}

if (failed > 0) {
  process.exit(1);
}

console.log('All turn detection checks passed.');
