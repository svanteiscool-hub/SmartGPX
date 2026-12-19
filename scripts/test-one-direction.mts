import assert from 'node:assert/strict';
import { buildDoubleCoverTour, buildSingleCoverTour, buildManualTour, resolveManualArcs } from '../src/lib/doubleCoverTour';
import { cycleOneDirection, graphForOneDirection, parseOneDirectionMarks } from '../src/lib/oneDirectionRoads';
import { routeToGpx } from '../src/lib/gpxWriter';
import { connectRoadPoints } from '../src/lib/manualRoute';
import { arcPiece, forwardArc, RoadGraph } from '../src/lib/roadGraph';
import type { RoadWay } from '../src/lib/editorRoadSnap';

assert.equal(cycleOneDirection(undefined), 1);
assert.equal(cycleOneDirection(1), -1);
assert.equal(cycleOneDirection(-1), undefined);
assert.deepEqual(parseOneDirectionMarks({ '1:0': 1, '2:1': -1, bad: 0 }), { '1:0': 1, '2:1': -1 });

const pt = (x: number, y: number) => ({ lon: 18 + x / 1000, lat: 59 + y / 1000 });
const coords = [[0, 0], [1, 0], [2, 0], [3, 0], [1, 1], [2, 1]];
const links: Array<[number, number]> = [[0, 1], [1, 2], [2, 3], [1, 4], [4, 5], [5, 2]];
const points = coords.map(([x, y]) => pt(x, y));
const ways: RoadWay[] = links.map(([a, b], i) => ({
  id: i + 1, nodes: [a, b], points: [points[a], points[b]],
}));
const graph = new RoadGraph(ways);
const selected = graph.pieces.map((p) => p.id);
const marked = graph.pieces[3]; // 1→4
const marks = { [marked.id]: 1 as const };

for (const build of [buildDoubleCoverTour, buildSingleCoverTour]) {
  const tour = build(graph, selected, 0, undefined, {
    version: 0, veinMode: 'manual', manualVeinIds: selected.slice(0, 3), oneDirection: marks,
  });
  assert(tour, `${build.name} should build with a one-direction street`);
  assert.deepEqual(tour.unreachablePieceIds, []);
  const reverse = forwardArc(marked.index) + 1;
  assert.equal(tour.arcs.includes(reverse), false, `${build.name} drove the marked street backwards`);
  assert(tour.arcs.includes(forwardArc(marked.index)), `${build.name} should drive the marked street in the chosen direction`);
}

const flipped = buildDoubleCoverTour(graph, selected, 0, undefined, {
  version: 0, veinMode: 'manual', manualVeinIds: selected.slice(0, 3),
  oneDirection: { [marked.id]: -1 },
});
assert(flipped);
assert.equal(flipped.arcs.includes(forwardArc(marked.index)), false);
assert(flipped.arcs.includes(forwardArc(marked.index) + 1));

const routed = graphForOneDirection(graph, marks);
assert.equal(routed.arcAllowed(forwardArc(marked.index)), true);
assert.equal(routed.arcAllowed(forwardArc(marked.index) + 1), false);
const blocked = connectRoadPoints(routed, { pieceId: marked.id, fraction: 1 }, { pieceId: marked.id, fraction: 0 });
assert(blocked?.every((step) => step.pieceId !== marked.id || !step.reverse),
  'manual routing must not reverse a one-direction street');
const allowed = connectRoadPoints(routed, { pieceId: marked.id, fraction: 0 }, { pieceId: marked.id, fraction: 1 });
assert(allowed?.length);
const manual = buildManualTour(routed, allowed!, 'side');
assert(manual);
assert.equal(manual.arcs.some((arc) => arcPiece(arc) === marked.index && (arc & 1) === 1), false);
assert.equal(resolveManualArcs(routed, [{ pieceId: marked.id, reverse: true, from: 1, to: 0 }]), null);

const exported = routeToGpx('One direction', allowed!.length ? graph.pieces[marked.index].points : [], {
  oneDirection: marks,
});
assert.match(exported, /oneDirection&quot;:\{&quot;4:1&quot;:1\}/);

console.log('One-direction roads: cycle, routing, reverse refusal, and manual drive passed.');
