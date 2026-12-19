import assert from 'node:assert/strict';
import { buildDoubleCoverTour, buildSingleCoverTour } from '../src/lib/doubleCoverTour';
import { applyMainRoadPaint, pickupWithoutMain, restoreManualMainRoad, streetsForBuild } from '../src/lib/mainRoadSelection';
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

// Manual → Auto: the pink main road is removed, and those pieces return as
// ordinary blue pickups. Auto then chooses a main road on that selection.
// Leaving the painted stretch unselected would make Auto treat it as a gap.
{
  const paintedOnly = applyMainRoadPaint(new Set(['side-a']), new Set(), ['main-1', 'main-2'], true);
  assert.deepEqual([...paintedOnly.selected], ['side-a']);
  const restoredPaintedOnly = restoreManualMainRoad(paintedOnly.selected, paintedOnly.mainRoad);
  assert.deepEqual([...restoredPaintedOnly.mainRoad], []);
  assert.deepEqual([...restoredPaintedOnly.selected].sort(), ['main-1', 'main-2', 'side-a']);

  const graph = makeGraph(
    [[0, 1], [1, 2], [2, 3], [3, 4], [1, 5], [3, 6]],
    [[0, 0], [1, 0], [2, 0], [3, 0], [4, 0], [1, 1], [3, 1]],
  );
  const all = graph.pieces.map((p) => p.id);
  const west = all[0];
  const main = all.slice(1, 3);
  const east = all[3];
  const sides = [all[4], all[5]];
  const overlay = applyMainRoadPaint(new Set(all), new Set(), main, true);
  assert.equal(overlay.selected.has(main[0]) || overlay.selected.has(main[1]), false);

  const autoWithoutRestore = streetsForBuild(overlay.selected, []);
  assert.equal(autoWithoutRestore.includes(main[0]) || autoWithoutRestore.includes(main[1]), false);

  const restored = restoreManualMainRoad(overlay.selected, overlay.mainRoad);
  assert.deepEqual([...restored.mainRoad], []);
  for (const id of main) {
    assert(restored.selected.has(id), `Auto must restore painted piece ${id} as a blue pickup`);
  }
  assert(restored.selected.has(west) && restored.selected.has(east));
  for (const id of sides) assert(restored.selected.has(id));

  for (const build of [buildDoubleCoverTour, buildSingleCoverTour]) {
    const gapped = build(graph, autoWithoutRestore, 0, undefined, { version: 0, veinMode: 'auto' });
    assert(gapped, `${build.name} can still link the remaining streets through the unselected stretch`);
    for (const id of main) {
      assert(gapped.connectorPieceIds.includes(id),
        `${build.name} treated unselected former main piece ${id} as a real pickup instead of a connector`);
    }

    const tour = build(graph, streetsForBuild(restored.selected, []), 0, undefined, {
      version: 0, veinMode: 'auto',
    });
    assert(tour, 'Auto build after Manual → Auto restore should succeed');
    assert.deepEqual(tour.unreachablePieceIds, []);
    const driven = drivenIds(graph, tour.arcs);
    for (const id of main) {
      assert(driven.has(id), `restored main piece ${id} must stay in the driven selection`);
      assert.equal(tour.connectorPieceIds.includes(id), false,
        `${build.name} left restored piece ${id} as a red-white connector`);
    }
  }
}

console.log('Main road overlay: paint overrides blue selection and painted branches are not through passages.');
