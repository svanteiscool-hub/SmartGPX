import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildManualTour } from '../src/lib/doubleCoverTour.ts';
import { buildCumulativeDistances } from '../src/lib/geoUtils.ts';
import { stepBounds } from '../src/lib/manualRoute.ts';
import { RoadGraph, type LatLon } from '../src/lib/roadGraph.ts';
import { shortRoadSelectionGaps } from '../src/lib/roadSelectionGaps.ts';
import {
  buildSimulationOutline, projectSimulationOutline, simulationLookAheadPaths, simulationPassPaths, SIMULATION_PASS_COLORS,
} from '../src/lib/simulationOutline.ts';
import {
  createSimulationFrameBuffer, createSimulationStateFromDistance, getSimulationAlongRouteM, stepSimulation,
} from '../src/lib/routeSimulation.ts';
import type { SavedRoute } from '../src/types/index.ts';

const point = (x: number, y = 0): LatLon => ({ lat: y / 100_000, lon: x / 100_000 });
const projector = {
  project: ([lon, lat]: [number, number]) => ({ x: lon * 100_000, y: lat * 100_000 }),
  unproject: ([x, y]: [number, number]) => ({ lng: x / 100_000, lat: y / 100_000 }),
};

test('outline is blue at zero, colors the exact forward and return prefixes, and resets on seek', () => {
  const points = [point(0), point(10), point(20), point(10), point(0)];
  const distances = buildCumulativeDistances(points);
  const outline = buildSimulationOutline(points, distances);
  const projected = projectSimulationOutline(outline, projector, 100, 100);
  assert.deepEqual(SIMULATION_PASS_COLORS, ['#3b82f6', '#22c55e', '#F5C518']);
  assert.equal(projected.blue, 'M0.0 0.0L10.0 0.0L20.0 0.0');
  assert.deepEqual(simulationPassPaths(projected, 0), ['', '']);
  assert.deepEqual(simulationPassPaths(projected, distances[1] / 2), ['M0.0 0.0L5.0 0.0', '']);
  assert.deepEqual(simulationPassPaths(projected, distances[2]), [projected.blue, '']);
  assert.deepEqual(simulationPassPaths(projected, (distances[2] + distances[3]) / 2),
    [projected.blue, 'M20.0 0.0L15.0 0.0']);
  assert.deepEqual(simulationPassPaths(projected, distances[4]),
    [projected.blue, 'M20.0 0.0L10.0 0.0L0.0 0.0']);
  assert.deepEqual(simulationPassPaths(projected, distances[1]), ['M0.0 0.0L10.0 0.0', '']);
  assert.deepEqual(simulationPassPaths(projected, 0), ['', '']);
});

test('drawn color advances on visual frames between native React GPS updates', () => {
  const points = [point(0), point(40), point(0)];
  const cumulativeDistances = buildCumulativeDistances(points);
  const route: SavedRoute = { id: 'out-back', name: 'out-back', points, cumulativeDistances, hasTimestamps: false, createdAt: 0 };
  const initial = createSimulationStateFromDistance(route, cumulativeDistances[1] - 0.25);
  const buffer = createSimulationFrameBuffer(40);
  const outline = projectSimulationOutline(buildSimulationOutline(points, cumulativeDistances), projector, 100, 100);
  let state = initial;
  for (const [timestamp, delta] of [[0, 0], [16, 16]]) {
    const frame = stepSimulation(state, route, delta, { skipBackupDemo: true });
    state = frame.state;
    buffer.setFrame({ position: frame.position!, alongRouteM: getSimulationAlongRouteM(state, route) });
    assert.equal(Boolean(buffer.takeForUi(timestamp)), timestamp === 0);
    const yellow = simulationPassPaths(outline, buffer.getFrame()!.alongRouteM)[1];
    if (timestamp === 0) assert.equal(yellow, '');
    else assert.match(yellow, /^M40\.0 0\.0L39\.6 0\.0$/);
  }
});

test('look-ahead starts at the playhead, follows the next turn, and clips at route end', () => {
  const points = [point(0), point(10), point(10, 10), point(20, 10)];
  const outline = projectSimulationOutline(buildSimulationOutline(points, [0, 10, 20, 30]), projector, 100, 100);
  const guide = simulationLookAheadPaths(outline, 5, 20);
  assert.equal(guide?.body, 'M5.0 0.0L10.0 0.0L10.0 9.0');
  assert.equal(guide?.tip, 'M10.0 9.0L10.0 10.0L15.0 10.0');
  assert.match(simulationLookAheadPaths(outline, 29, 100)!.tip, /L20\.0 10\.0$/);
  assert.equal(simulationLookAheadPaths(outline, 30, 20), null);
  assert.equal(simulationLookAheadPaths(outline, 5, 0), null);
});

test('look-ahead survives a third pass and caps the amount of geometry it generates', () => {
  const repeated = [point(0), point(10), point(0), point(10)];
  const outline = projectSimulationOutline(buildSimulationOutline(repeated, [0, 10, 20, 30]), projector, 100, 100);
  assert.equal(simulationLookAheadPaths(outline, 23, 8)?.body, 'M3.0 0.0L7.9 0.0');
  const dense = Array.from({ length: 10_001 }, (_, i) => point(i / 100));
  const projection = projectSimulationOutline(buildSimulationOutline(dense, dense.map((_, i) => i / 100)), projector, 100, 100);
  const guide = simulationLookAheadPaths(projection, 0.005, 90)!;
  assert.ok((`${guide.body}${guide.tip}`.match(/L/g) ?? []).length <= 52);
  assert.match(guide.tip, /L90\.0 0\.0$/);
});

test('manual tours count only the overlapping part as a second pass', () => {
  const graph = new RoadGraph([{ id: 8, nodes: [1, 2], points: [point(0), point(80)], oneway: 0 }]);
  const tour = buildManualTour(graph, [
    { pieceId: '8:1', reverse: false, from: 0, to: 0.75 },
    { pieceId: '8:1', reverse: true, from: 0.75, to: 0.25 },
  ], 'side')!;
  const projected = projectSimulationOutline(buildSimulationOutline(tour.points, buildCumulativeDistances(tour.points)),
    projector, 100, 100);
  assert.deepEqual(simulationPassPaths(projected, Infinity),
    ['M0.0 0.0L20.0 0.0L60.0 0.0', 'M60.0 0.0L20.0 0.0']);
});

test('parallel roads and adjacent short vertices do not count as a repeat', () => {
  const points = [point(0), point(5), point(10), point(10, 4), point(5, 4), point(0, 4)];
  const projected = projectSimulationOutline(buildSimulationOutline(points, buildCumulativeDistances(points)), projector, 100, 100);
  assert.deepEqual(simulationPassPaths(projected, Infinity), [projected.blue, '']);
});

test('Auto finds the real short omitted chain, not covered connections or unrelated geometry', () => {
  const graph = new RoadGraph([{ id: 1, nodes: [1, 2, 3, 4, 5], points: [0, 40, 43, 46, 100].map((x) => point(x)), oneway: 0 }],
    new Set([2, 3, 4]));
  const whole = (pieceId: string) => ({ pieceId, from: 0, to: 1 });
  const gaps = shortRoadSelectionGaps(graph, ['1:1', '1:4'].map(whole));
  assert.equal(gaps.length, 1);
  assert.ok(Math.abs(gaps[0].center.lon * 100_000 - 43) < 0.001);
  assert.ok(gaps[0].lengthM > 6 && gaps[0].lengthM < 7);
  assert.ok(gaps[0].points.length >= 2);
  assert.ok(gaps[0].points.every((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon)));
  assert.deepEqual(shortRoadSelectionGaps(graph, ['1:1', '1:2', '1:3', '1:4'].map(whole)), []);
  assert.deepEqual(shortRoadSelectionGaps(graph, [whole('1:1')]), []);
  assert.deepEqual(graph.pieces.map((p) => p.id), ['1:1', '1:2', '1:3', '1:4']);
});

test('Manual uses exact fractional coverage and ignores touching, repeated and long spans', () => {
  const graph = new RoadGraph([{ id: 1, nodes: [1, 2], points: [point(0), point(100)], oneway: 0 }]);
  const spans = [[0, 0.40], [0.50, 1], [1, 0.5]].map(([from, to]) => ({
    pieceId: '1:1', reverse: from > to, from, to,
  }));
  const toSpan = (step: typeof spans[number]) => {
    const [from, to] = stepBounds(step);
    return { pieceId: step.pieceId, from, to };
  };
  const [gap] = shortRoadSelectionGaps(graph, spans.map(toSpan));
  assert.ok(Math.abs(gap.center.lon * 100_000 - 45) < 0.001);
  assert.deepEqual(shortRoadSelectionGaps(graph, [...spans, { ...spans[0], from: 0.40, to: 0.50 }].map(toSpan)), []);
  assert.deepEqual(shortRoadSelectionGaps(graph, [{ ...spans[0], to: 0.10 }, spans[1]].map(toSpan)), []);
  assert.equal(spans[0].to, 0.40);
});

test('visually adjacent but disconnected roads do not get a short-gap marker', () => {
  const graph = new RoadGraph([
    { id: 1, nodes: [1, 2], points: [point(0), point(30)], name: 'Road' },
    { id: 2, nodes: [3, 4], points: [point(33), point(60)], name: 'Road' },
  ]);
  assert.deepEqual(shortRoadSelectionGaps(graph, ['1:1', '2:3'].map((pieceId) => ({ pieceId, from: 0, to: 1 }))), []);
});
