import assert from 'node:assert/strict';
import { buildDoubleCoverTour, buildSingleCoverTour } from '../src/lib/doubleCoverTour';
import type { RoadWay } from '../src/lib/editorRoadSnap';
import { arcPiece, arcReverse, forwardArc, RoadGraph } from '../src/lib/roadGraph';

const points = [
  [-2, 0], [0, 0], [0, 3], [0, 5], // vein bends left at node 1
  [0, -2], [2, -2], [2, -4], [4, -2], [2, 0], [-2, 2], [-2, 3],
].map(([x, y]) => ({ lon: x / 1000, lat: y / 1000 }));
const links = [
  [0, 1], [1, 2], [2, 3], // vein
  [1, 4], // right-hand entry
  [4, 5], [5, 6], [6, 4], // loop
  [5, 7], // dead end
  [5, 2], // reaches the crossing but must turn around there
  [1, 8], // straight side street
  [1, 9], [2, 10], // opposite side: visit on the return
];
const ways: RoadWay[] = links.map(([a, b], i) => ({
  id: i + 1,
  nodes: [a, b],
  points: [points[a], points[b]],
}));
const graph = new RoadGraph(ways);
const selected = graph.pieces.map(({ id }) => id);
const options = { version: 0, veinMode: 'manual' as const, manualVeinIds: selected.slice(0, 3) };
const arc = (piece: number) => forwardArc(piece);

for (const build of [buildDoubleCoverTour, buildSingleCoverTour]) {
  const tour = build(graph, selected, 0, undefined, options);
  assert(tour);
  assert.deepEqual(tour.unreachablePieceIds, []);
  assert.equal(graph.arcEnd(tour.arcs.at(-1)!), tour.startNode);
  for (const [i, step] of tour.arcs.entries()) {
    assert(graph.arcAllowed(step));
    if (i > 0) assert.equal(graph.arcStart(step), graph.arcEnd(tour.arcs[i - 1]));
  }
  assert.deepEqual(tour.arcs.filter((step) => arcPiece(step) < 3),
    [arc(0), arc(1), arc(2), arcReverse(arc(2)), arcReverse(arc(1)), arcReverse(arc(0))]);
  // The straight branch and the entire right pocket are finished before the
  // second vein piece. A different vein junction never becomes an exit.
  const pocketEnd = tour.arcs.indexOf(arc(1));
  assert.deepEqual(tour.arcs.slice(0, 2), [arc(0), arc(3)]);
  assert.deepEqual(tour.arcs.slice(pocketEnd - 3, pocketEnd),
    [arcReverse(arc(3)), arc(9), arcReverse(arc(9))]);
  for (const piece of [7, 8]) {
    const crossing = tour.arcs.indexOf(arc(piece));
    assert(crossing > 0 && crossing < pocketEnd);
    assert.equal(tour.arcs[crossing + 1], arcReverse(arc(piece)));
  }
  for (const piece of [10, 11]) {
    assert(tour.arcs.indexOf(arc(piece)) > tour.arcs.indexOf(arcReverse(arc(2))));
  }
  for (const piece of graph.pieces) {
    const steps = tour.arcs.filter((step) => arcPiece(step) === piece.index);
    if (tour.mode === 'side') {
      assert.deepEqual(steps.sort((a, b) => a - b),
        [arc(piece.index), arcReverse(arc(piece.index))], piece.id);
    } else {
      const expected = [4, 5, 6].includes(piece.index) ? 1 : 2;
      assert.equal(steps.length, expected, piece.id);
    }
  }
}

// Two ordered lassos: finish the first spine in both directions before even
// using the unselected road that links the areas.
{
  const locations = [-3, -2, 2, 3].map((x) => ({ lon: x / 1000, lat: 0 }));
  const graph = new RoadGraph(locations.slice(1).map((point, i) => ({
    id: i + 1, nodes: [i, i + 1], points: [locations[i], point],
  })));
  const lasso = (id: string, west: number, east: number) => ({
    id,
    ring: [
      { lat: -0.001, lon: west }, { lat: -0.001, lon: east },
      { lat: 0.001, lon: east }, { lat: 0.001, lon: west },
    ],
  });
  const selected = [graph.pieces[0].id, graph.pieces[2].id];
  const result = buildDoubleCoverTour(graph, selected, 1, undefined, {
    version: 0, areas: [lasso('1', -0.004, -0.001), lasso('2', 0.001, 0.004)],
  });
  assert(result);
  assert.deepEqual(result.unreachablePieceIds, []);
  assert.deepEqual(result.arcs, [1, 0, 2, 4, 5]);
  assert.deepEqual(result.connectorPieceIds, [graph.pieces[1].id]);
}

// An isolated pocket has separate one-way roads in and out. Its link must
// not reverse a one-way or add a third pass along the vein.
{
  const graph = new RoadGraph([
    { id: 1, nodes: [0, 1], points: [points[0], points[1]] },
    { id: 2, nodes: [0, 9], points: [points[0], points[9]], oneway: 1 },
    { id: 3, nodes: [9, 0], points: [points[9], points[0]], oneway: 1 },
    { id: 4, nodes: [9, 10], points: [points[9], points[10]] },
  ]);
  const selected = [graph.pieces[0].id, graph.pieces[3].id];
  const result = buildDoubleCoverTour(graph, selected, 0, undefined, {
    version: 0, veinMode: 'manual', manualVeinIds: [selected[0]],
  });
  assert(result);
  assert.deepEqual(result.unreachablePieceIds, []);
  assert.deepEqual(result.arcs, [0, 1, 2, 6, 7, 4]);
}
console.log('Pocket routing: both modes, priority, loops, dead ends, vein crossings, and area order passed.');
