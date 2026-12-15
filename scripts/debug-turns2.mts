import { buildCumulativeDistances } from '../src/lib/geoUtils.ts';
import { detectTurns } from '../src/lib/turnDetection.ts';

const m = 111320;
const dLat = 1.1 / m;
const dLon = 1.1 / (m * Math.cos((59 * Math.PI) / 180));

function make(steps: number, j = 0) {
  const pts: { lat: number; lon: number }[] = [];
  for (let i = 0; i < steps; i++) {
    pts.push({ lat: 59 + i * dLat + Math.sin(i * 0.7) * j, lon: 18 + Math.cos(i * 0.5) * j });
  }
  const lat = pts[steps - 1].lat;
  for (let i = 1; i < steps; i++) {
    pts.push({ lat, lon: 18 + i * dLon + Math.sin(i * 0.9) * j });
  }
  return pts;
}

for (const j of [0, 0.000002, 0.00001, 0.00005, 0.0001]) {
  const pts = make(200, j);
  const cd = buildCumulativeDistances(pts);
  console.log('jitter', j, 'turns', detectTurns(pts, cd).length);
}

// Simulate sparse GPX (points every 5-10m only)
function makeSparse(steps: number) {
  const dense = make(steps);
  return dense.filter((_, i) => i % 5 === 0);
}

const sparse = makeSparse(200);
const cd2 = buildCumulativeDistances(sparse);
console.log('sparse points', sparse.length, 'turns', detectTurns(sparse, cd2).length);
