/**
 * Builds double-cover tours on real Nacka streets and checks the rules:
 * every selected street serviced once in each direction, connected, legal, back at start.
 *
 *   npm run check-tour
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RoadSnapIndex, type RoadWay } from '../src/lib/editorRoadSnap';
import {
  RoadGraph,
  arcPiece,
  distanceToPolyline,
  forwardArc,
  pointAtDistance,
} from '../src/lib/roadGraph';
import {
  addDrawnStreet,
  buildEditedGraph,
  cutUnderBrush,
  EMPTY_EDITS,
  inheritSelection,
  piecesUnderBrush,
} from '../src/lib/editorEdits';
import { buildDoubleCoverTour } from '../src/lib/doubleCoverTour';
import { buildCumulativeDistances } from '../src/lib/geoUtils';
import { updateProgress } from '../src/lib/progressEngine';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cachePath = resolve(root, 'node_modules/.cache/nacka-ways.json');

async function loadWays(): Promise<RoadWay[]> {
  if (existsSync(cachePath)) {
    return JSON.parse(readFileSync(cachePath, 'utf8')) as RoadWay[];
  }
  const index = new RoadSnapIndex();
  const ok = await index.ensureNackaKommun();
  if (!ok) throw new Error(index.lastError ?? 'Could not load streets');
  mkdirSync(dirname(cachePath), { recursive: true });
  writeFileSync(cachePath, JSON.stringify(index.getWays()));
  return index.getWays();
}

/** Grow a connected cluster of two-way pieces from a seed. */
function cluster(graph: RoadGraph, seed: number, size: number): string[] {
  const picked = new Set<number>([seed]);
  const queue = [seed];
  while (queue.length > 0 && picked.size < size) {
    const piece = graph.pieces[queue.shift()!];
    for (const node of [piece.fromNode, piece.toNode]) {
      for (const arc of graph.outgoingArcs(node)) {
        const next = arcPiece(arc);
        if (picked.has(next) || graph.pieces[next].oneway !== 0) continue;
        if (picked.size >= size) break;
        picked.add(next);
        queue.push(next);
      }
    }
  }
  return [...picked].map((i) => graph.pieces[i].id);
}

let failures = 0;
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? ` — ${detail}` : ''}`);
}

function verify(graph: RoadGraph, label: string, selected: string[]): void {
  const tour = buildDoubleCoverTour(graph, selected);
  if (!tour) {
    check(label, false, 'no tour');
    return;
  }

  let connected = true;
  let legal = true;
  tour.arcs.forEach((arc, i) => {
    if (!graph.arcAllowed(arc)) legal = false;
    if (i > 0 && graph.arcEnd(tour.arcs[i - 1]) !== graph.arcStart(arc)) connected = false;
  });

  const transit = new Set(tour.transitArcIndices);
  const counts = new Map<number, number>();
  for (const [i, arc] of tour.arcs.entries()) {
    if (!transit.has(i)) counts.set(arc, (counts.get(arc) ?? 0) + 1);
  }

  const skipped = new Set(tour.skippedOnewayIds);
  let exactlyOnce = true;
  for (const id of selected) {
    if (skipped.has(id)) continue;
    const piece = graph.getPiece(id)!;
    const f = counts.get(forwardArc(piece.index)) ?? 0;
    const b = counts.get(forwardArc(piece.index) + 1) ?? 0;
    if (f !== 1 || b !== 1) exactlyOnce = false;
  }

  const selectedDegree = new Map<number, number>();
  for (const id of selected) {
    if (skipped.has(id)) continue;
    const piece = graph.getPiece(id)!;
    for (const node of [piece.fromNode, piece.toNode]) {
      selectedDegree.set(node, (selectedDegree.get(node) ?? 0) + 1);
    }
  }
  const deadEnds = [...selectedDegree.values()].filter((d) => d === 1).length;

  const first = tour.arcs[0];
  const last = tour.arcs[tour.arcs.length - 1];
  const closed =
    graph.arcStart(first) === tour.startNode && graph.arcEnd(last) === tour.startNode;

  check(
    label,
    connected && legal && exactlyOnce && closed,
    `${selected.length} picked, ${tour.arcs.length} drives, ${(tour.lengthM / 1000).toFixed(1)} km, ` +
      `${tour.uTurns} U-turns (${deadEnds} unavoidable), ${tour.connectorPieceIds.length} connector pieces, ` +
      `${tour.skippedOnewayIds.length} one-way skipped, ${tour.unreachablePieceIds.length} unreachable` +
      (connected ? '' : ' [gap]') +
      (legal ? '' : ' [wrong way on one-way]') +
      (exactlyOnce ? '' : ' [street not exactly once each way]') +
      (closed ? '' : ' [does not end at start]'),
  );
}

const ways = await loadWays();
const graph = new RoadGraph(ways);
console.log(`${ways.length} ways, ${graph.pieces.length} street pieces\n`);

const twoWay = graph.pieces.filter((p) => p.oneway === 0 && p.name).map((p) => p.index);
let seed = 12345;
const random = () => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
};
const pick = () => twoWay[Math.floor(random() * twoWay.length)];

verify(graph, 'single street piece', cluster(graph, pick(), 1));
for (const size of [5, 40, 200, 800]) {
  verify(graph, `connected area of ${size}`, cluster(graph, pick(), size));
}
for (let i = 0; i < 3; i++) {
  verify(graph, `three separate areas #${i + 1}`, [
    ...cluster(graph, pick(), 30),
    ...cluster(graph, pick(), 30),
    ...cluster(graph, pick(), 30),
  ]);
}
const withOneway = cluster(graph, pick(), 60);
const oneway = graph.pieces.find((p) => p.oneway !== 0);
if (oneway) withOneway.push(oneway.id);
verify(graph, 'area plus a one-way street', withOneway);

// Editor pen and eraser.
{
  const t0 = performance.now();
  const plain = buildEditedGraph(ways, EMPTY_EDITS);
  console.log(`\nrebuild with edits: ${Math.round(performance.now() - t0)} ms`);

  const area = new Set(cluster(plain, pick(), 30));
  const long = [...area]
    .map((id) => plain.getPiece(id)!)
    .sort((a, b) => b.lengthM - a.lengthM)[0];

  // Pen: dead-end street from the middle of the longest piece, 60 m sideways.
  const mid = pointAtDistance(long.points, long.lengthM / 2);
  const stroke = Array.from({ length: 13 }, (_, i) => ({ lat: mid.lat + i * 0.000045, lon: mid.lon }));
  const pen = addDrawnStreet(EMPTY_EDITS, plain, stroke, 15);
  check('pen: stroke starting on a street is accepted', pen !== null);
  if (pen) {
    const penGraph = buildEditedGraph(ways, pen.edits);
    const sel = inheritSelection(plain, penGraph, area);
    const drawnPieces = (penGraph.piecesByWay.get(pen.wayId) ?? []).map((i) => penGraph.pieces[i].id);
    drawnPieces.forEach((id) => sel.add(id));
    check(
      'pen: split street keeps its selection',
      [...sel].filter((id) => !drawnPieces.includes(id)).length === area.size + 1,
      `${area.size} before, ${sel.size - drawnPieces.length} after`,
    );
    verify(penGraph, 'pen: dead-end drawn street in the route', [...sel]);

    // Pen: a street joining two existing streets.
    const other = [...area].map((id) => penGraph.getPiece(id)).find((p) => p && p.index !== long.index);
    if (other) {
      const a = pointAtDistance(other.points, other.lengthM / 2);
      const bridge = Array.from({ length: 10 }, (_, i) => ({
        lat: a.lat + ((mid.lat - a.lat) * i) / 9,
        lon: a.lon + ((mid.lon - a.lon) * i) / 9,
      }));
      const joined = addDrawnStreet(pen.edits, penGraph, bridge, 15);
      check('pen: stroke between two streets connects both ends', joined !== null);
      if (joined) {
        const jGraph = buildEditedGraph(ways, joined.edits);
        const jSel = inheritSelection(penGraph, jGraph, sel);
        (jGraph.piecesByWay.get(joined.wayId) ?? []).forEach((i) => jSel.add(jGraph.pieces[i].id));
        verify(jGraph, 'pen: connecting drawn street in the route', [...jSel]);
      }
    }
  }
  check('pen: stroke far from any street is refused', addDrawnStreet(EMPTY_EDITS, plain, [
    { lat: 59.27, lon: 18.32 }, { lat: 59.2703, lon: 18.32 },
  ], 15) === null);

  // Eraser: wipe 20 m across the middle of the longest piece.
  const brush = [mid, { lat: mid.lat + 0.00001, lon: mid.lon }];
  const cutEdits = cutUnderBrush(EMPTY_EDITS, plain, area, brush, 10);
  const cutGraph = buildEditedGraph(ways, cutEdits);
  const cutSel = inheritSelection(plain, cutGraph, area);
  for (const id of piecesUnderBrush(cutGraph, cutSel, brush, 10)) cutSel.delete(id);
  const erasedTour = buildDoubleCoverTour(cutGraph, cutSel);
  const drivesErased =
    erasedTour?.arcs.some((arc) => {
      const piece = cutGraph.pieces[arcPiece(arc)];
      const m = pointAtDistance(piece.points, piece.lengthM / 2);
      return piece.wayId === long.wayId && distanceToPolyline(m.lat, m.lon, brush) < 5;
    }) ?? true;
  check(
    'eraser: erased middle is not driven, rest still is',
    !drivesErased && cutSel.size === area.size + 1,
    `${cutEdits.cuts.length} cuts, ${cutSel.size} pieces selected`,
  );
  verify(cutGraph, 'eraser: route after erasing', [...cutSel]);
}

// Driving app: an out-and-back street must be followed in the right direction.
{
  const out = Array.from({ length: 11 }, (_, i) => ({ lat: 59.3, lon: 18.1 + i * 0.0002 }));
  const points = [...out, ...out.slice(0, -1).reverse()];
  const route = { points, cumulativeDistances: buildCumulativeDistances(points), hasTimestamps: false };
  const turnIndex = out.length - 1;
  const gpsLon = 18.1 + 6 * 0.0002;

  // Recorded routes: return pass ~3 m beside the outbound one, GPS noise nearer the return pass.
  const recorded = [...out, ...out.slice(0, -1).reverse().map((p) => ({ lat: p.lat + 0.00003, lon: p.lon }))];
  const recordedRoute = { points: recorded, cumulativeDistances: buildCumulativeDistances(recorded), hasTimestamps: false };
  const noisyLat = 59.300025;
  const blind = updateProgress(2, noisyLat, gpsLon, recordedRoute);
  const outbound = updateProgress(2, noisyLat, gpsLon, recordedRoute, undefined, { headingDeg: 90, speedMps: 8 });
  check('heading: without it, noise jumps to the return pass (the old bug)', blind > turnIndex, `index ${blind}`);
  check('heading: outbound GPS stays on outbound pass', outbound < turnIndex, `index ${outbound}`);

  const returning = updateProgress(turnIndex, 59.3, gpsLon, route, undefined, { headingDeg: 270, speedMps: 8 });
  check('heading: returning GPS moves onto return pass', returning > turnIndex, `index ${returning}`);

  // Standing still with a stale "wrong" heading must not block outbound progress.
  const slow = updateProgress(2, 59.3, gpsLon, route, undefined, { headingDeg: 270, speedMps: 0.5 });
  check('heading: ignored when nearly standing still', slow === 6, `index ${slow}`);
}

console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
