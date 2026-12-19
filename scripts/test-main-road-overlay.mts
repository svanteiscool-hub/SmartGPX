import assert from 'node:assert/strict';
import { buildDoubleCoverTour, buildSingleCoverTour } from '../src/lib/doubleCoverTour';
import { applyMainRoadPaint, pickupWithoutMain, streetsForBuild } from '../src/lib/mainRoadSelection';
import { arcPiece, RoadGraph } from '../src/lib/roadGraph';
import type { RoadWay } from '../src/lib/editorRoadSnap';

const selected = new Set(['side-a', 'main-1', 'main-2']);
const painted = applyMainRoadPaint(selected, new Set(), ['main-1', 'main-2'], true);
assert.deepEqual([...painted.selected].sort(), ['side-a']);
assert.deepEqual([...painted.mainRoad].sort(), ['main-1', 'main-2']);
assert.deepEqual([...pickupWithoutMain(['side-a', 'main-1'], ['main-1'])], ['side-a']);
assert.deepEqual(streetsForBuild(painted.selected, painted.mainRoad).sort(), ['main-1', 'main-2', 'side-a']);
const unpainted = applyMainRoadPaint(painted.selected, painted.mainRoad, ['main-1'], false);
assert(unpainted.selected.has('main-1') && !unpainted.mainRoad.has('main-1'));

const pt = (x: number, y: number) => ({ lon: 18 + x / 1000, lat: 59 + y / 1000 });
function makeGraph(links: Array<[number, number]>, coords: Array<[number, number]>) {
  const points = coords.map(([x, y]) => pt(x, y));
  const ways: RoadWay[] = links.map(([a, b], i) => ({
    id: i + 1, nodes: [a, b], points: [points[a], points[b]],
  }));
  return new RoadGraph(ways);
}

/** After leaving the painted main road, the route may rejoin it only at that same node. */
function paintedPassages(graph: RoadGraph, arcs: number[], mainIds: Set<string>) {
  const main = new Set(graph.pieces.filter((p) => mainIds.has(p.id)).map((p) => p.index));
  const bad: string[] = [];
  let leftAt: number | null = null;
  let onMain = arcs.length > 0 && main.has(arcPiece(arcs[0]));
  for (const arc of arcs) {
    const start = graph.arcStart(arc);
    const isMain = main.has(arcPiece(arc));
    if (!isMain && onMain) {
      leftAt = start;
      onMain = false;
    } else if (isMain && !onMain) {
      if (leftAt !== null && start !== leftAt) bad.push(`left ${leftAt} rejoined ${start}`);
      leftAt = null;
      onMain = true;
    }
  }
  return bad;
}

function drivenIds(graph: RoadGraph, arcs: number[]) {
  return new Set(arcs.map((arc) => graph.pieces[arcPiece(arc)].id));
}

// Overlay: side streets and a T-shaped main road were click-selected, then the
// main road was painted pink. Blue pickup ids no longer include the main road.
{
  const graph = makeGraph(
    [[0, 1], [1, 2], [2, 3], [1, 4], [4, 5], [0, 6], [6, 7], [7, 2], [4, 8]],
    [[0, 0], [1, 0], [2, 0], [3, 0], [1, 1], [1, 2], [0, 1], [2, 1], [1, 3]],
  );
  const all = graph.pieces.map((p) => p.id);
  const main = all.slice(0, 5);
  const overlay = applyMainRoadPaint(new Set(all), new Set(), main, true);
  assert.equal([...overlay.selected].some((id) => overlay.mainRoad.has(id)), false);

  for (const build of [buildDoubleCoverTour, buildSingleCoverTour]) {
    const tour = build(graph, streetsForBuild(overlay.selected, overlay.mainRoad), 0, undefined, {
      version: 0, veinMode: 'manual', manualVeinIds: [...overlay.mainRoad],
    });
    assert(tour, 'overlay T-shaped main road should build');
    assert.deepEqual(tour.unreachablePieceIds, []);
    const driven = drivenIds(graph, tour.arcs);
    for (const id of main) assert(driven.has(id), `painted main piece ${id} must be driven`);
    assert.deepEqual(paintedPassages(graph, tour.arcs, overlay.mainRoad), [],
      `${build.name} used the painted main road as a through passage`);
    // Painting only through manualVeinIds, with blue ids already overridden.
    const fromOverride = build(graph, [...overlay.selected], 0, undefined, {
      version: 0, veinMode: 'manual', manualVeinIds: [...overlay.mainRoad],
    });
    assert(fromOverride);
    assert.deepEqual(paintedPassages(graph, fromOverride.arcs, overlay.mainRoad), []);
  }
}

// Straight painted main road with a reconnecting side loop still builds.
{
  const graph = makeGraph(
    [[0, 1], [1, 2], [2, 3], [1, 4], [4, 5], [5, 2]],
    [[0, 0], [1, 0], [2, 0], [3, 0], [1, 1], [2, 1]],
  );
  const selectedIds = graph.pieces.map((p) => p.id);
  const main = new Set(selectedIds.slice(0, 3));
  const overlay = applyMainRoadPaint(new Set(selectedIds), new Set(), main, true);
  const tour = buildDoubleCoverTour(graph, [...overlay.selected], 0, undefined, {
    version: 0, veinMode: 'manual', manualVeinIds: [...overlay.mainRoad],
  });
  assert(tour);
  assert.deepEqual(tour.unreachablePieceIds, []);
  for (const id of main) assert(drivenIds(graph, tour.arcs).has(id));
  assert.deepEqual(paintedPassages(graph, tour.arcs, overlay.mainRoad), []);
}

// Start in the middle of a painted chain. The other painted arm is still the
// main road, but side streets on it follow Right → Straight → Left → Back.
// The planner must not drive that arm to its end before leaving the pink road.
{
  const graph = makeGraph(
    [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5],
      [1, 6], [3, 7], [4, 8],
      [1, 9], [3, 10], [4, 11]],
    [[0, 0], [1, 0], [2, 0], [3, 0], [4, 0], [5, 0],
      [1, -1], [3, -1], [4, -1],
      [1, 1], [3, 1], [4, 1]],
  );
  const selectedIds = graph.pieces.map((p) => p.id);
  const main = new Set(selectedIds.slice(0, 5));
  const overlay = applyMainRoadPaint(new Set(selectedIds), new Set(), main, true);
  const westEnd = 0;
  const eastVeinSides = new Set(selectedIds.slice(6, 8));
  const westSouth = selectedIds[5];
  const westNorth = selectedIds[8];

  for (const build of [buildDoubleCoverTour, buildSingleCoverTour]) {
    const tour = build(graph, streetsForBuild(overlay.selected, overlay.mainRoad), 2, undefined, {
      version: 0, veinMode: 'manual', manualVeinIds: [...overlay.mainRoad],
    });
    assert(tour, 'mid-start painted main road should build');
    assert.deepEqual(tour.unreachablePieceIds, []);
    assert.deepEqual(paintedPassages(graph, tour.arcs, overlay.mainRoad), []);

    let sawVeinSide = false;
    let reachedWestBeforeSide = false;
    let westOutboundNorth = -1;
    let westEndVisit = -1;
    let westReturnSouth = -1;
    for (const [i, arc] of tour.arcs.entries()) {
      const id = graph.pieces[arcPiece(arc)].id;
      if (eastVeinSides.has(id)) sawVeinSide = true;
      if (graph.arcEnd(arc) === westEnd && !sawVeinSide) reachedWestBeforeSide = true;
      if (id === westNorth && westOutboundNorth < 0) westOutboundNorth = i;
      if (graph.arcEnd(arc) === westEnd && westEndVisit < 0) westEndVisit = i;
      if (id === westSouth && westReturnSouth < 0) westReturnSouth = i;
    }
    assert.equal(reachedWestBeforeSide, false,
      `${build.name} drove the other painted arm to its end before any side street`);
    assert(westOutboundNorth >= 0 && westEndVisit >= 0 && westReturnSouth >= 0);
    assert(westOutboundNorth < westEndVisit,
      `${build.name} skipped the right-hand street on the leftover painted arm`);
    assert(westReturnSouth > westEndVisit,
      `${build.name} took the opposite painted-arm street before the return`);
  }
}

console.log('Main road overlay: paint overrides blue selection and painted branches are not through passages.');
