import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { buildDoubleCoverTour, buildSingleCoverTour, resolveManualArcs } from '../src/lib/doubleCoverTour.ts';
import { inheritSelection } from '../src/lib/editorEdits.ts';
import { remapManualRoute, stepBounds, stepGeometry } from '../src/lib/manualRoute.ts';
import { mergeThroughRoads, parseOverpassWays, roadWayQuery, type RoadWay } from '../src/lib/osmRoadWays.ts';
import { arcPiece, arcReverse, pointAtDistance, RoadGraph } from '../src/lib/roadGraph.ts';

const point = (x: number, y = 0) => ({ lat: y / 111_195, lon: x / 111_195 });
const lasso = (id: string, west: number, east: number) => ({
  id, ring: [point(west, -20), point(east, -20), point(east, 20), point(west, 20)],
});

test('area transfers use the faster highway and ramps without changing either pickup circuit', () => {
  const pts = [point(0), point(-25), point(1000), point(1025), point(100, 160), point(900, 160)];
  const way = (id: number, a: number, b: number, highway: string, oneway?: 0 | 1): RoadWay =>
    ({ id, nodes: [a, b], points: [pts[a], pts[b]], highway, oneway });
  const graph = new RoadGraph([
    way(1, 0, 1, 'residential'), way(2, 2, 3, 'residential'), way(3, 0, 2, 'residential'),
    way(4, 0, 4, 'motorway_link', 1), way(5, 4, 5, 'motorway', 1), way(6, 5, 2, 'motorway_link', 1),
  ]);
  const wayIds = (arcs: number[]) => arcs.map((arc) => graph.pieces[arcPiece(arc)].wayId);
  assert.deepEqual(wayIds(graph.shortestPath([0], (node) => node === 2)!.arcs), [3]);
  assert.deepEqual(wayIds(graph.fastestPath(0, (node) => node === 2)!.arcs), [4, 5, 6]);
  assert.deepEqual(wayIds(graph.fastestPath(2, (node) => node === 0)!.arcs), [3]);

  const explore = { version: 0, areas: [lasso('one', -30, 10), lasso('two', 990, 1030)] };
  for (const build of [buildDoubleCoverTour, buildSingleCoverTour]) {
    const tour = build(graph, ['1:0', '2:2'], 0, undefined, explore);
    assert.ok(tour);
    assert.deepEqual(wayIds(tour.arcs), [1, 1, 4, 5, 6, 2, 2]);
    assert.deepEqual(tour.transitArcIndices, [2, 3, 4]);
    assert.deepEqual(tour.connectorPieceIds, ['4:0', '5:4', '6:5']);
  }

  // Same two clusters with no Area pens still take the motorway out (and may
  // return on the two-way local road because the motorway is one-way).
  for (const build of [buildDoubleCoverTour, buildSingleCoverTour]) {
    const tour = build(graph, ['1:0', '2:2'], 0, undefined, { version: 0, areas: [] });
    assert.ok(tour);
    assert.ok(['4:0', '5:4', '6:5'].every((id) => tour.connectorPieceIds.includes(id)));
    const transitWays = wayIds(tour.transitArcIndices.map((i) => tour.arcs[i]));
    assert.ok(transitWays.includes(5), 'motorway used on the island transfer');
  }
});

test('both live and bundled importers preserve link classes, indicated speeds, and one-way directions', () => {
  assert.match(roadWayQuery({ minLat: 0, minLon: 0, maxLat: 1, maxLon: 1 }), /motorway.*\(_link\)\?/);
  const make = (id: number, tags: Record<string, string>) =>
    ({ id, tags, type: 'way', nodes: [1, 2], geometry: [point(0), point(100)] });
  const ways = parseOverpassWays({ elements: [
    make(1, { highway: 'motorway_link', oneway: '-1', maxspeed: '50' }),
    make(2, { highway: 'motorway_link', oneway: 'no', maxspeed: '30 mph' }),
    make(3, { highway: 'motorway_link', maxspeed: '90', 'maxspeed:hgv': '70' }),
  ] });
  assert.deepEqual(ways.map(({ oneway }) => oneway), [-1, 0, 1]);
  assert.deepEqual(ways.map(({ maxspeedKph }) => Math.round(maxspeedKph!)), [50, 48, 70]);
  assert.deepEqual(ways.map(({ highway }) => highway), Array(3).fill('motorway_link'));
});

test('a newly connected ramp split preserves an older selection and manual drive geometry', () => {
  const base: RoadWay[] = [{ id: 1, nodes: [10, 11, 12], points: [point(0), point(50), point(100)] }];
  const ramp: RoadWay = { id: 2, nodes: [11, 13], points: [point(50), point(100, 20)], highway: 'trunk_link', oneway: 1 };
  const before = new RoadGraph(base);
  const after = new RoadGraph(mergeThroughRoads(base, [ramp]));
  assert.deepEqual([...inheritSelection(before, after, new Set(['1:10']))], ['1:10', '1:11']);
  const steps = [{ pieceId: '1:10', from: 0.9, to: 0.25, reverse: true, endOfLeg: true }];
  const remapped = remapManualRoute(before, after, steps, null);
  assert.ok(remapped && resolveManualArcs(after, remapped.steps));
  assert.deepEqual(remapped.steps.map(({ pieceId }) => pieceId), ['1:11', '1:10']);
  const original = stepGeometry(before.getPiece(steps[0].pieceId)!, ...stepBounds(steps[0]));
  const first = remapped.steps[0];
  const last = remapped.steps.at(-1)!;
  const start = stepGeometry(after.getPiece(first.pieceId)!, ...stepBounds(first))[0];
  const end = stepGeometry(after.getPiece(last.pieceId)!, ...stepBounds(last)).at(-1)!;
  assert.ok(Math.abs(start.lon - original[0].lon) < 1e-10);
  assert.ok(Math.abs(end.lon - original.at(-1)!.lon) < 1e-10);
});

test('the shipped street data connects real motorway ramps to highway and local-road nodes', async () => {
  const load = async (name: string): Promise<RoadWay[]> =>
    JSON.parse(await readFile(new URL(`../public/streets/${name}.json`, import.meta.url), 'utf8'));
  const through = await load('through-roads-v1');
  for (const area of ['nacka', 'tyreso']) {
    const base = await load(area);
    const localNodes = new Set(base.filter((way) => way.oneway !== 1 && way.oneway !== -1)
      .flatMap((way) => way.nodes ?? []));
    const ways = mergeThroughRoads(base, through);
    const graph = new RoadGraph(ways);
    const highways = new Set(through.filter((way) => way.highway === 'motorway').flatMap((way) => way.nodes ?? []));
    const links = new Set(through.filter((way) => way.highway === 'motorway_link').map(({ id }) => id));
    const reachable = (nodes: Set<number>, reverse: boolean) => {
      const queue = [...nodes];
      const seen = new Set(nodes);
      for (let i = 0; i < queue.length; i++) {
        for (const arc of graph.outgoingArcs(queue[i])) {
          if (!graph.arcAllowed(reverse ? arcReverse(arc) : arc)) continue;
          const end = graph.arcEnd(arc);
          if (seen.has(end)) continue;
          seen.add(end);
          queue.push(end);
        }
      }
      return seen;
    };
    const fromLocal = reachable(localNodes, false);
    const toHighway = reachable(highways, true);
    assert.ok(graph.pieces.some((piece) => links.has(piece.wayId) && [piece.index * 2, piece.index * 2 + 1]
      .some((arc) => graph.arcAllowed(arc) && fromLocal.has(graph.arcStart(arc)) && toHighway.has(graph.arcEnd(arc)))),
    `${area}: a real ramp connects the bundled local graph to the motorway`);

    if (area === 'nacka') {
      // Järnvägsgatan to Kanholmsvägen: the connector can use Värmdöleden
      // between two pickup areas, not just reach an isolated motorway node.
      const selected = ['47150399:287764028', '495018505:7294888721'];
      const streets = selected.map((id) => graph.getPiece(id)!);
      assert.ok(streets.every(Boolean));
      const areas = streets.map((piece, i) => {
        const { lat, lon } = pointAtDistance(piece.points, piece.lengthM / 2);
        const ring = [
          { lat: lat - 0.001, lon: lon - 0.001 }, { lat: lat - 0.001, lon: lon + 0.001 },
          { lat: lat + 0.001, lon: lon + 0.001 }, { lat: lat + 0.001, lon: lon - 0.001 },
        ];
        return { id: String(i), ring };
      });
      for (const explore of [{ version: 0, areas }, { version: 0, areas: [] }]) {
        const tour = buildDoubleCoverTour(graph, selected, streets[0].fromNode, undefined, explore);
        assert.ok(tour);
        assert.deepEqual(tour.unreachablePieceIds, []);
        assert.ok(tour.connectorPieceIds.some((id) => links.has(graph.getPiece(id)!.wayId)),
          `nacka explore areas=${explore.areas.length}: motorway ramp in connector`);
        assert.ok(tour.connectorPieceIds.some((id) => {
          const piece = graph.getPiece(id)!;
          return through.some((way) => way.id === piece.wayId && way.highway === 'motorway');
        }), `nacka explore areas=${explore.areas.length}: motorway carriageway in connector`);
      }
    }
  }
});
