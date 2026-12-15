import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildCumulativeDistances } from '../src/lib/geoUtils.ts';
import { ANDROID_GPS_WATCH_OPTIONS, readGpsFix } from '../src/lib/liveGps.ts';
import { matchLiveRoute, type LiveRouteMatch } from '../src/lib/liveRouteMatch.ts';
import { getRouteDisplayConfig } from '../src/lib/routeDisplay.ts';
import type { GpsPosition } from '../src/types/index.ts';

const point = (x: number, y: number) => ({
  lat: 59 + y / 111_195,
  lon: 18 + x / (111_195 * Math.cos(59 * Math.PI / 180)),
});
const route = (...xy: [number, number][]) => {
  const points = xy.map(([x, y]) => point(x, y));
  return { points, cumulativeDistances: buildCumulativeDistances(points) };
};
const fix = (
  x: number, y: number, second: number, heading: number | null = null, speedMps = 5, accuracy = 5,
): GpsPosition => ({
  ...point(x, y), timestamp: second * 1000, heading, accuracy, speedMps,
});
const near = (a: number, b: number, delta = 0.1) => assert.ok(Math.abs(a - b) < delta, `${a} ≈ ${b}`);

test('Android requests fresh, high-accuracy fixes at 1 Hz, independent of the timeout', () => {
  assert.equal(ANDROID_GPS_WATCH_OPTIONS.interval, 1000);
  assert.equal(ANDROID_GPS_WATCH_OPTIONS.minimumUpdateInterval, 1000);
  assert.equal(ANDROID_GPS_WATCH_OPTIONS.maximumAge, 0);
  assert.equal(ANDROID_GPS_WATCH_OPTIONS.enableHighAccuracy, true);
  assert.ok(ANDROID_GPS_WATCH_OPTIONS.timeout > ANDROID_GPS_WATCH_OPTIONS.interval);
});

test('fresh fixes do not lag or cut corners; duplicate and stale samples are ignored', () => {
  const coords = { latitude: 59, longitude: 18, accuracy: 3, speed: 5 };
  const first = readGpsFix(coords, 1000, null, 1020, 90)!;
  assert.equal(first.heading, 90);
  const next = readGpsFix({ ...coords, latitude: 59.0001 }, 2000, first, 2020, 0)!;
  assert.equal(next.lat, 59.0001);
  assert.equal(next.heading, 0);
  assert.equal(readGpsFix(coords, 2000, next, 2100), null);
  assert.equal(readGpsFix(coords, 1000, null, 9000), null);
  assert.equal(readGpsFix({ ...coords, speed: 0 }, 3000, next, 3020, 90)?.heading, null);
});

test('project onto a diagonal street in meters, including at Swedish latitudes', () => {
  const gpx = route([0, 0], [100, 100]);
  // (15, 7) is slightly off the road. Its perpendicular projection is (11, 11).
  const match = matchLiveRoute(gpx, fix(15, 7, 1, 45), 0, null)!;
  near(match.alongRouteM, Math.SQRT2 * 11);
  assert.ok(Math.abs(match.point.lat - point(11, 11).lat) < 0.000001);
});

test('parallel later road and exact crossing do not steal the marker', () => {
  const parallel = route([0, 0], [40, 0], [40, 6], [0, 6]);
  let match = matchLiveRoute(parallel, fix(20, 1, 1), 0, null)!;
  match = matchLiveRoute(parallel, fix(25, 4, 2), match.index, match)!;
  near(match.alongRouteM, 25);
  assert.equal(match.point.lat, point(25, 0).lat);

  const crossing = route([0, 0], [80, 0], [80, 30], [40, 30], [40, -30]);
  match = matchLiveRoute(crossing, fix(38, 0, 1), 0, null)!;
  match = matchLiveRoute(crossing, fix(40, 0, 2), match.index, match)!;
  near(match.alongRouteM, 40);
  assert.equal(match.index, 0);
});

test('follow the planned right turn before entering the return road', () => {
  const gpx = route([0, 0], [35, 0], [35, -20], [0, -20]);
  const fixes = [fix(24, 1, 1, 90), fix(32, -1, 2, 90), fix(36, -4, 3, 180),
    fix(35, -13, 4, 180), fix(32, -21, 5, 270), fix(25, -19, 6, 270)];
  let match: LiveRouteMatch | null = null;
  const visited = fixes.map((sample) => {
    match = matchLiveRoute(gpx, sample, match?.index ?? 0, match);
    assert.ok(match);
    return match.index;
  });
  assert.deepEqual(visited, [0, 0, 1, 1, 2, 2]);
});

test('dead-end return follows the planned second pass even without heading', () => {
  const gpx = route([0, 0], [20, 0], [0, 0]);
  let match: LiveRouteMatch | null = null;
  const distances = [4, 13, 19, 20, 14, 8, 0].map((x, i) => {
    match = matchLiveRoute(gpx, fix(x, 1, i + 1), match?.index ?? 0, match);
    assert.ok(match);
    return Math.round(match.alongRouteM);
  });
  assert.deepEqual(distances, [4, 13, 19, 20, 26, 32, 40]);
});

test('a stopped truck does not get pushed along by GPS jitter', () => {
  const gpx = route([0, 0], [60, 0], [60, -8], [0, -8]);
  const anchor = matchLiveRoute(gpx, fix(25, 0, 1, null, 0), 0, null)!;
  for (let second = 2; second < 20; second++) {
    const sample = fix(25 + (second % 2 ? 3 : -2), -2, second, null, 0);
    assert.equal(matchLiveRoute(gpx, sample, anchor.index, anchor), anchor);
  }
});

test('large offsets and inaccurate fixes remain raw; valid fixes recover from the last match', () => {
  const gpx = route([0, 0], [100, 0], [100, 50]);
  const anchor = matchLiveRoute(gpx, fix(10, 0, 1, 90), 0, null)!;
  assert.equal(matchLiveRoute(gpx, fix(16, 23, 2), anchor.index, anchor), null);
  assert.equal(matchLiveRoute(gpx, fix(20, 1, 3, 90, 5, 60), anchor.index, anchor), null);
  near(matchLiveRoute(gpx, fix(28, 1, 4, 90), anchor.index, anchor)!.alongRouteM, 28);
});

test('resume on a sparse GPX without advancing to a later road', () => {
  const gpx = route([0, 0], [200, 0], [200, 5], [0, 5]);
  const match = matchLiveRoute(gpx, fix(105, 4, 1), 0, null)!;
  assert.equal(match.index, 0);
  near(match.alongRouteM, 105);
  assert.equal(match.point.lat, point(105, 0).lat);
});

test('guidance and traveled line share the confirmed GPS progress even off-route', () => {
  const gpx = {
    ...route([0, 0], [60, 0], [60, 40], [0, 40]),
    id: 'drive', name: 'drive', createdAt: 0, hasTimestamps: false,
  };
  const config = getRouteDisplayConfig(gpx, 0, 50, true, 0, {
    liveProgressDistM: 25,
    livePosition: point(50, -30),
  });
  const start = config.activePoints[0];
  assert.equal(start.lat, point(25, 0).lat);
  assert.ok(Math.abs(start.lon - point(25, 0).lon) < 0.000001);
  assert.deepEqual(config.traveledPoints.at(-1), start);
});
