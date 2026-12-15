import assert from 'node:assert/strict';
import { buildManualTour, resolveManualArcs } from '../src/lib/doubleCoverTour';
import { areaColor, movePlanArea, parseManualSteps, parsePlanAreas } from '../src/lib/editorPlanAreas';
import { routeToGpx } from '../src/lib/gpxWriter';
import { addDrawnStreet, buildEditedGraph, EMPTY_EDITS, parseEditorEdits } from '../src/lib/editorEdits';
import { connectRoadPoints, lastLegStart, manualVisitSlices, remapManualRoute, reverseLastLeg, roadPointLocation,
  snapRoadPoint, stepBounds, stepPoint } from '../src/lib/manualRoute';
import { haversineDistance } from '../src/lib/geoUtils';
import { buildCoverageFromTour } from '../src/lib/routeCoverage';
import { RoadGraph } from '../src/lib/roadGraph';

const ring = [{ lat: 59, lon: 18 }, { lat: 59.01, lon: 18 }, { lat: 59, lon: 18.01 }];
const areas = parsePlanAreas([{ id: 'legacy', ring }, { id: 'north', ring, number: 4 }]);
assert(areas);
assert.deepEqual(areas.map(({ number }) => number), [1, 4]);
const reordered = movePlanArea(areas, 'north', 0);
assert.deepEqual(reordered, [areas[1], areas[0]]);
assert.notEqual(areaColor(1), areaColor(4));
assert.deepEqual(parsePlanAreas(JSON.parse(JSON.stringify(reordered))), reordered);
assert.equal(movePlanArea(areas, 'north', 1), areas);

const nodes = [ring[0], ring[1], { lat: 59.01, lon: 18.01 }, { lat: 59.02, lon: 18 }];
const graph = new RoadGraph([
  { id: 1, nodes: [0, 1], points: [nodes[0], nodes[1]] },
  { id: 2, nodes: [1, 2], points: [nodes[1], nodes[2]] },
  { id: 3, nodes: [1, 3], points: [nodes[1], nodes[3]], oneway: 1 },
]);
const step = (index: number, reverse = false) => ({ pieceId: graph.pieces[index].id, reverse });
const steps = [step(0), step(1), step(1, true), step(2)];
const tour = buildManualTour(graph, steps, 'side');
assert(tour);
assert.deepEqual(tour.arcs, [0, 2, 3, 4]);
assert.deepEqual(tour.points, [nodes[0], nodes[1], nodes[2], nodes[1], nodes[3]]);
assert.deepEqual(tour.connectorPieceIds, []);
assert.equal(tour.uTurns, 1);
assert.equal(resolveManualArcs(graph, [step(1), step(2)]), null);
assert.equal(resolveManualArcs(graph, [step(2, true)]), null);
assert.equal(resolveManualArcs(graph, [{ pieceId: 'removed', reverse: false }]), null);
assert.equal(buildManualTour(graph, [], 'back'), null);
assert.deepEqual(parseManualSteps(steps), steps);
assert.equal(parseManualSteps([{ pieceId: '1', reverse: 'true' }]), undefined);

const fromGpx = (gpx: string) => JSON.parse(gpx.match(/<smartgpx:meta[^>]*>(.*?)<\/smartgpx:meta>/)![1]
  .replaceAll('&quot;', '"'));
assert.deepEqual(fromGpx(routeToGpx('Manual drive', tour.points, { manualSteps: steps })).manualSteps, steps);
assert.deepEqual(fromGpx(routeToGpx('Automatic drive', tour.points, { planAreas: reordered })).planAreas, reordered);

// A U-shaped street crosses multiple intersections. The shortcut is shorter
// but does not collect the length of the street the user chose.
const locations = [[0, 0], [0, 4], [2, 4], [2, 0], [-1, 4], [3, 0], [2, -1], [4, -1]]
  .map(([x, y]) => ({ lon: 18 + x / 1000, lat: 59 + y / 1000 }));
const way = (id: number, nodes: number[], name: string, oneway: 0 | 1 | -1 = 0) =>
  ({ id, nodes, name, oneway, points: nodes.map((node) => locations[node]) });
const streetGraph = new RoadGraph([
  way(10, [0, 1, 2], 'Oak Street'), way(11, [2, 3], 'Oak Street'),
  way(12, [0, 3], 'Shortcut'), way(13, [1, 4], 'Side Road'),
  way(14, [3, 5], 'Drop-off', 1), way(15, [6, 7], 'Disconnected'),
]);
const pos = (pieceId: string, fraction: number) => ({ pieceId, fraction });
const oakStart = pos('10:0', 0);
const oakEnd = pos('11:2', 1);
const oak = connectRoadPoints(streetGraph, oakStart, oakEnd);
assert(oak);
assert.deepEqual(oak.map((s) => s.pieceId), ['10:0', '10:1', '11:2']);
assert.deepEqual(oak.map((s) => s.endOfLeg), [false, false, true]);
assert.equal(lastLegStart(oak), 0);
assert.deepEqual(connectRoadPoints(streetGraph, pos('10:0', 1), pos('10:1', 0)), []);
const drop = connectRoadPoints(streetGraph, oakStart, pos('14:3', 0.5));
assert(drop);
assert.deepEqual(drop.map((s) => s.pieceId), ['12:0', '14:3']);
assert.equal(reverseLastLeg(streetGraph, drop).length, 0);
assert.equal(connectRoadPoints(streetGraph, pos('14:3', 0.5), oakStart), null);
assert.equal(connectRoadPoints(streetGraph, oakStart, pos('15:6', 0.5)), null);
assert.equal(reverseLastLeg(streetGraph, oak).length, 3);

const start = pos('10:0', 0.2);
const end = pos('10:0', 0.9);
const halfway = pos('10:0', 0.5);
const out = connectRoadPoints(streetGraph, start, end)!;
const back = connectRoadPoints(streetGraph, end, halfway)!;
assert.deepEqual(out.map(stepBounds), [[0.2, 0.9]]);
assert.deepEqual(back.map(stepBounds), [[0.9, 0.5]]);
assert.deepEqual(manualVisitSlices([...out, ...back]).map(({ from, to, count }) => [from, to, count]),
  [[0.2, 0.5, 1], [0.5, 0.9, 1], [0.9, 0.5, 2]]);
const partial = buildManualTour(streetGraph, [...out, ...back], 'side');
assert(partial);
assert.deepEqual(partial.points[0], roadPointLocation(streetGraph, start));
assert.deepEqual(partial.points.at(-1), roadPointLocation(streetGraph, halfway));
assert.deepEqual(buildCoverageFromTour(streetGraph, partial).map((mark) => [mark.startIndex, mark.endIndex, mark.role]),
  [[0, 2, 'cover'], [2, 3, 'repeat']]);
assert.deepEqual(parseManualSteps(fromGpx(routeToGpx('Partial drive', partial.points,
  { manualSteps: [...out, ...back] })).manualSteps), [...out, ...back]);
const cut = roadPointLocation(streetGraph, start)!;
assert.deepEqual(snapRoadPoint(streetGraph, cut.lat, cut.lon, 12), start);
assert.deepEqual(stepPoint(back[0], 'end'), halfway);
assert.equal(resolveManualArcs(streetGraph, [...out, { ...back[0], from: 0.8 }]), null);

// Draw a road into the middle of a piece already driven in both directions.
const fixedWays = [way(10, [0, 1, 2], 'Oak Street'), way(11, [2, 3], 'Oak Street'), way(13, [1, 4], 'Side Road')];
const beforePen = buildEditedGraph(fixedWays, EMPTY_EDITS);
const oldSteps = [...out, ...back];
const join = roadPointLocation(beforePen, pos('10:0', 0.65))!;
const pen = addDrawnStreet(EMPTY_EDITS, beforePen, [join, { lat: join.lat, lon: join.lon + .001 }], 8);
assert(pen);
const afterPen = buildEditedGraph(fixedWays, pen.edits);
const remapped = remapManualRoute(beforePen, afterPen, oldSteps, start);
assert(remapped && remapped.start);
assert.equal(remapped.steps.length, 4);
assert.equal(remapped.steps.filter((s) => s.endOfLeg).length, 2);
const remappedTour = buildManualTour(afterPen, remapped.steps, 'side');
assert(remappedTour);
assert(Math.abs(remappedTour.lengthM - partial.lengthM) < 0.01);
for (const [a, b] of [[remappedTour.points[0], partial.points[0]], [remappedTour.points.at(-1)!, partial.points.at(-1)!]]) {
  assert(haversineDistance(a.lat, a.lon, b.lat, b.lon) < 0.01);
}
const drawnPiece = afterPen.pieces[afterPen.piecesByWay.get(pen.wayId)![0]];
const newLeg = connectRoadPoints(afterPen, stepPoint(remapped.steps.at(-1)!, 'end'), pos(drawnPiece.id, 0.8));
assert(newLeg?.some((s) => s.pieceId === drawnPiece.id));
const fullSteps = [...remapped.steps, ...newLeg];
const penTour = buildManualTour(afterPen, fullSteps, 'side');
assert(penTour);
const penMeta = fromGpx(routeToGpx('Drawn road', penTour.points, { manualSteps: fullSteps, editorEdits: pen.edits }));
const restoredEdits = parseEditorEdits(penMeta.editorEdits);
assert(restoredEdits);
assert.deepEqual(buildManualTour(buildEditedGraph(fixedWays, restoredEdits), parseManualSteps(penMeta.manualSteps)!, 'side')?.points, penTour.points);
assert(remapManualRoute(afterPen, beforePen, remapped.steps, remapped.start));
assert.equal(remapManualRoute(afterPen, beforePen, fullSteps, remapped.start), null);
const startOnly = remapManualRoute(beforePen, afterPen, [], pos('10:0', .8))?.start;
assert(startOnly && startOnly.pieceId !== '10:0');
console.log('Editor tools: checkpoint geometry, repeat coverage, Pen remapping, and drawn-road GPX round-trip passed.');
