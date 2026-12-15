/**
 * Scenario tests for turn detection:
 * (a) tight residential 90° turn
 * (b) wide main-street 90° turn with 30m arc radius
 * (c) roundabout straight-through
 * (d) gentle S-curve
 */
import { buildCumulativeDistances, bearing, angleDifference } from '../src/lib/geoUtils.ts';
import { detectTurns } from '../src/lib/turnDetection.ts';

const M_PER_DEG_LAT = 111320;
const LAT = 59.0;
const LON = 18.0;

function mToLat(m: number): number {
  return m / M_PER_DEG_LAT;
}

function mToLon(m: number, lat = LAT): number {
  return m / (M_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180));
}

/** Move from (lat, lon) by distance along heading (deg, 0=north) */
function advance(
  lat: number,
  lon: number,
  headingDeg: number,
  distM: number,
): { lat: number; lon: number } {
  const rad = (headingDeg * Math.PI) / 180;
  return {
    lat: lat + mToLat(distM * Math.cos(rad)),
    lon: lon + mToLon(distM * Math.sin(rad), lat),
  };
}

function addSegment(
  points: { lat: number; lon: number }[],
  startLat: number,
  startLon: number,
  headingDeg: number,
  lengthM: number,
  stepM: number,
): { lat: number; lon: number } {
  let lat = startLat;
  let lon = startLon;
  const steps = Math.max(2, Math.ceil(lengthM / stepM));
  const actualStep = lengthM / steps;
  for (let i = 0; i <= steps; i++) {
    if (i > 0) {
      const next = advance(lat, lon, headingDeg, actualStep);
      lat = next.lat;
      lon = next.lon;
    }
    points.push({ lat, lon });
  }
  return { lat, lon };
}

function addArc(
  points: { lat: number; lon: number }[],
  startLat: number,
  startLon: number,
  startHeadingDeg: number,
  turnDeg: number,
  radiusM: number,
  stepM: number,
): { lat: number; lon: number; heading: number } {
  const turnRad = (turnDeg * Math.PI) / 180;
  const arcLen = Math.abs(turnRad) * radiusM;
  const steps = Math.max(3, Math.ceil(arcLen / stepM));
  const stepTurn = turnDeg / steps;

  // Center of circle is radiusM to the right of start for positive (right) turn
  const perpHeading = startHeadingDeg + (turnDeg > 0 ? 90 : -90);
  const center = advance(startLat, startLon, perpHeading, radiusM);

  let lat = startLat;
  let lon = startLon;
  let heading = startHeadingDeg;

  for (let i = 1; i <= steps; i++) {
    heading = startHeadingDeg + stepTurn * i;
    const angleFromCenter = heading - (turnDeg > 0 ? 90 : -90);
    const rad = (angleFromCenter * Math.PI) / 180;
    lat = center.lat + mToLat(radiusM * Math.cos(rad));
    lon = center.lon + mToLon(radiusM * Math.sin(rad), center.lat);
    points.push({ lat, lon });
  }

  return { lat, lon, heading: startHeadingDeg + turnDeg };
}

/** (a) Tight residential 90° left turn — small radius, dense points */
function makeResidentialTurn(stepM = 1.5): { lat: number; lon: number }[] {
  const points: { lat: number; lon: number }[] = [];
  let lat = LAT;
  let lon = LON;
  ({ lat, lon } = addSegment(points, lat, lon, 0, 120, stepM));
  ({ lat, lon } = addArc(points, lat, lon, 0, -90, 8, stepM));
  addSegment(points, lat, lon, 270, 120, stepM);
  return points;
}

/** (b) Wide main-street 90° right turn — 30m arc radius, sparser points */
function makeMainStreetTurn(stepM = 8): { lat: number; lon: number }[] {
  const points: { lat: number; lon: number }[] = [];
  let lat = LAT;
  let lon = LON;
  ({ lat, lon } = addSegment(points, lat, lon, 0, 150, stepM));
  ({ lat, lon } = addArc(points, lat, lon, 0, 90, 30, stepM));
  addSegment(points, lat, lon, 90, 150, stepM);
  return points;
}

/** (c) Roundabout — straight through (minimal net heading change) */
function makeRoundaboutThrough(stepM = 2): { lat: number; lon: number }[] {
  const points: { lat: number; lon: number }[] = [];
  let lat = LAT;
  let lon = LON;
  ({ lat, lon } = addSegment(points, lat, lon, 0, 100, stepM));
  ({ lat, lon } = addArc(points, lat, lon, 0, 180, 25, stepM));
  ({ lat, lon } = addArc(points, lat, lon, 180, 180, 25, stepM));
  addSegment(points, lat, lon, 0, 100, stepM);
  return points;
}

/** (d) Gentle S-curve — continuous same-direction-ish bend */
function makeGentleSCurve(stepM = 2): { lat: number; lon: number }[] {
  const points: { lat: number; lon: number }[] = [];
  let lat = LAT;
  let lon = LON;
  ({ lat, lon } = addSegment(points, lat, lon, 0, 80, stepM));
  ({ lat, lon } = addArc(points, lat, lon, 0, 35, 60, stepM));
  ({ lat, lon } = addArc(points, lat, lon, 35, -35, 60, stepM));
  addSegment(points, lat, lon, 0, 80, stepM);
  return points;
}

function debugManeuverAngle(
  points: { lat: number; lon: number }[],
  cd: number[],
  legM: number,
  gapM: number,
): void {
  const total = cd.at(-1) ?? 0;
  let best = { dist: 0, angle: 0 };
  for (let d = legM + 35; d <= total - legM - 35; d += 5) {
    // simplified bearing at distance
    const interp = (dist: number) => {
      let lo = 1;
      let hi = cd.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if ((cd[mid] ?? 0) < dist) lo = mid + 1;
        else hi = mid;
      }
      const i = lo;
      const segLen = (cd[i] ?? 0) - (cd[i - 1] ?? 0);
      const t = segLen ? (dist - (cd[i - 1] ?? 0)) / segLen : 0;
      return {
        lat: points[i - 1].lat + t * (points[i].lat - points[i - 1].lat),
        lon: points[i - 1].lon + t * (points[i].lon - points[i - 1].lon),
      };
    };
    const a = interp(d - legM);
    const b = interp(d - gapM);
    const c = interp(d + gapM);
    const e = interp(d + legM);
    const before = bearing(a.lat, a.lon, b.lat, b.lon);
    const after = bearing(c.lat, c.lon, e.lat, e.lon);
    const ang = Math.abs(angleDifference(before, after));
    if (ang > best.angle) best = { dist: d, angle: ang };
  }
  console.log(`  peak angle (leg=${legM}m gap=${gapM}m): ${best.angle.toFixed(1)}° at ${best.dist.toFixed(0)}m`);
}

interface Scenario {
  name: string;
  points: { lat: number; lon: number }[];
  expectTurn: boolean;
}

const scenarios: Scenario[] = [
  { name: '(a) residential 90° tight', points: makeResidentialTurn(), expectTurn: true },
  { name: '(b) main-street 90° wide R30', points: makeMainStreetTurn(), expectTurn: true },
  { name: '(c) roundabout straight-through', points: makeRoundaboutThrough(), expectTurn: false },
  { name: '(d) gentle S-curve', points: makeGentleSCurve(), expectTurn: false },
];

let passed = 0;
let failed = 0;

for (const s of scenarios) {
  const cd = buildCumulativeDistances(s.points);
  const turns = detectTurns(s.points, cd);
  const ok = (turns.length > 0) === s.expectTurn;
  console.log(
    `${ok ? 'PASS' : 'FAIL'} ${s.name}: turns=${turns.length}`,
    turns.map((t) => `${t.direction} ${t.angle.toFixed(0)}°@${cd[t.index].toFixed(0)}m`),
  );
  debugManeuverAngle(s.points, cd, 40, 8);
  debugManeuverAngle(s.points, cd, 18, 5);
  if (ok) passed++;
  else failed++;
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
