import { angleDifference, haversineDistance } from './geoUtils';
import { arcPiece, arcReverse, forwardArc, type LatLon, type RoadGraph } from './roadGraph';
import type { ManualDriveStep, PlowMode } from '../types';
import { collectPocket, planOpenPocketWalk, planPocketCircuit, turnRank } from './pocketCircuit';
import { graphForOneDirection } from './oneDirectionRoads';
import { manualVisitSlices, sameRoadPoint, stepBounds, stepGeometry, stepPoint } from './manualRoute';

export interface DoubleCoverTour {
  /** Driving order; each area closes at its vein entry before the next link. */
  points: LatLon[];
  arcs: number[];
  /** Index in `points` where each arc starts / ends. */
  arcStartIndex: number[];
  arcEndIndex: number[];
  startNode: number;
  lengthM: number;
  uTurns: number;
  /** Extra streets added to reach separate groups of selected streets. */
  connectorPieceIds: string[];
  /** Arc positions driven to reach another pickup circuit, not scheduled pickup passes. */
  transitArcIndices: number[];
  /** Selected one-way streets that cannot be driven both ways (left out). */
  skippedOnewayIds: string[];
  /** Selected streets that could not be reached legally from the start. */
  unreachablePieceIds: string[];
  mode: PlowMode;
  requiredPasses: 1 | 2;
  /** Pink main vein — the spine the plow always returns to. */
  veinArcs: number[];
  veinPoints: LatLon[];
  /** Manual tours split their arcs at repeat boundaries; pass count per slice. */
  manualPasses?: number[];
}

export type TourBuildProgress = (message: string, progress01: number) => void;

/** Revalidate saved directions and continuity against the loaded street graph. */
export function resolveManualArcs(graph: RoadGraph, steps: readonly ManualDriveStep[]): number[] | null {
  const arcs: number[] = [];
  for (const [index, step] of steps.entries()) {
    const piece = graph.getPiece(step.pieceId);
    if (!piece) return null;
    const arc = forwardArc(piece.index) + Number(step.reverse);
    const [from, to] = stepBounds(step);
    if (!graph.arcAllowed(arc) || !(from >= 0 && from <= 1 && to >= 0 && to <= 1) ||
      from === to || (from > to) !== step.reverse ||
      (index > 0 && !sameRoadPoint(graph, stepPoint(steps[index - 1], 'end'), stepPoint(step, 'start')))) return null;
    arcs.push(arc);
  }
  return arcs;
}

export function buildManualTour(graph: RoadGraph, steps: readonly ManualDriveStep[], mode: PlowMode) {
  const arcs = resolveManualArcs(graph, steps);
  if (!arcs?.length) return null;
  const visits = manualVisitSlices(steps);
  const tour = finalizeTour(graph, visits.map((visit) => arcs[visit.stepIndex]), graph.arcStart(arcs[0]),
    new Set(), [], [], mode, mode === 'side' ? 2 : 1, visits);
  tour.manualPasses = visits.map((visit) => visit.count);
  tour.uTurns = arcs.filter((arc, i) => i > 0 && (arcs[i - 1] === arcReverse(arc) ||
    (arcs[i - 1] !== arc && isUTurn(graph, arcs[i - 1], arc)))).length;
  return tour;
}

export type VeinMode = 'auto' | 'manual';

/** Ordered area drawn with the Area pen (ring may be open; builder closes it). */
export interface PlanAreaInput {
  id: string;
  ring: LatLon[];
}

/** Bump `version` (New version) to force a different approach to the same streets. */
export interface TourExploreOptions {
  version: number;
  /** Prefer a tour different from this vein signature when possible. */
  avoidSignature?: string;
  /** Piece ids the user painted as the pink main vein (optional). */
  manualVeinIds?: readonly string[];
  /** Drawn areas in run order. Empty = one implicit area over the whole selection. */
  areas?: readonly PlanAreaInput[];
  /** Auto-pick a spine inside each area, or use painted main roads. */
  veinMode?: VeinMode;
  /** User marks that a piece may be driven in only one direction. */
  oneDirection?: Record<string, 1 | -1>;
}

/** Full drive signature. */
export function tourSignature(tour: DoubleCoverTour): string {
  return tour.arcs.join(',');
}

/** Main-vein signature — New version cycles distinct veins. */
export function veinSignature(tour: DoubleCoverTour): string {
  return (tour.veinArcs ?? []).join(',');
}

type CoverMode = 'back' | 'side';

const UTURN_SOFT_PENALTY_M = 90;
/** Soft U-turn penalty when connector search is scored in travel seconds. */
const UTURN_SOFT_PENALTY_S = 12;

/** Selected pieces that can be driven both ways. */
export function drivableSelection(graph: RoadGraph, selectedIds: Iterable<string>): {
  pieces: number[];
  skippedOnewayIds: string[];
} {
  const pieces: number[] = [];
  const skippedOnewayIds: string[] = [];
  for (const id of selectedIds) {
    const piece = graph.getPiece(id);
    if (!piece) continue;
    if (piece.oneway !== 0) skippedOnewayIds.push(id);
    else pieces.push(piece.index);
  }
  return { pieces, skippedOnewayIds };
}

function selectedPieces(graph: RoadGraph, selectedIds: Iterable<string>): number[] {
  const pieces: number[] = [];
  for (const id of selectedIds) {
    const piece = graph.getPiece(id);
    if (piece) pieces.push(piece.index);
  }
  return pieces;
}

/** Painted main-road pieces stay in the tour even after they override blue selection. */
function withManualMainPieces(
  graph: RoadGraph,
  pieces: number[],
  explore: TourExploreOptions | undefined,
): number[] {
  const veinMode = explore?.veinMode ?? (explore?.manualVeinIds?.length ? 'manual' : 'auto');
  if (veinMode !== 'manual' || !explore?.manualVeinIds?.length) return pieces;
  const next = new Set(pieces);
  for (const id of explore.manualVeinIds) {
    const piece = graph.getPiece(id);
    if (piece && piece.oneway === 0) next.add(piece.index);
  }
  return [...next];
}

function manualPaintedPieces(
  graph: RoadGraph,
  areaPieces: number[],
  explore: TourExploreOptions | undefined,
): Set<number> | undefined {
  const veinMode = explore?.veinMode ?? (explore?.manualVeinIds?.length ? 'manual' : 'auto');
  if (veinMode !== 'manual' || !explore?.manualVeinIds?.length) return undefined;
  const ids = new Set(explore.manualVeinIds);
  const painted = new Set(
    areaPieces.filter((index) => ids.has(graph.pieces[index].id) && graph.pieces[index].oneway === 0),
  );
  return painted.size > 0 ? painted : undefined;
}

/** Closest intersection/end node of a selected piece to a clicked point. */
export function nearestSelectedNode(
  graph: RoadGraph,
  selectedIds: Iterable<string>,
  lat: number,
  lon: number,
): number | null {
  let best: number | null = null;
  let bestDist = Infinity;
  for (const index of drivableSelection(graph, selectedIds).pieces) {
    const piece = graph.pieces[index];
    for (const node of [piece.fromNode, piece.toNode]) {
      const c = graph.nodeCoords.get(node)!;
      const d = haversineDistance(lat, lon, c.lat, c.lon);
      if (d < bestDist) {
        bestDist = d;
        best = node;
      }
    }
  }
  return best;
}

function turnCost(graph: RoadGraph, incomingArc: number, outgoingArc: number): number {
  if (outgoingArc === arcReverse(incomingArc)) return 100;
  const delta = angleDifference(graph.arcEndBearing(incomingArc), graph.arcStartBearing(outgoingArc));
  if (Math.abs(delta) > 150) return 50;
  if (delta >= 25) return 0;
  if (delta > -25) return 1;
  return 2;
}

export function isUTurn(graph: RoadGraph, incomingArc: number, outgoingArc: number): boolean {
  return turnCost(graph, incomingArc, outgoingArc) >= 50;
}

function legalOutgoing(graph: RoadGraph, node: number): number[] {
  return graph.outgoingArcs(node).filter((arc) => graph.arcAllowed(arc));
}

function yieldToUi(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function findPathShortestSoftUTurn(
  graph: RoadGraph,
  startNode: number,
  viaArc: number,
  isGoal: (node: number, arrivedVia: number) => boolean,
  drivenPieces: ReadonlySet<number>,
  /** Hard-forbid arcs (e.g. reverse main-vein during outbound). */
  isForbidden: ((arc: number) => boolean) | null = null,
  /** Roads with scheduled pickups used by a link, after exhausting link-only options. */
  isServiceRoad?: (arc: number) => boolean,
  /** Default length (m). Island connectors use travel seconds so motorways win. */
  arcCost: (arc: number) => number = (arc) => graph.pieces[arcPiece(arc)].lengthM,
  uTurnPenalty: number = UTURN_SOFT_PENALTY_M,
): number[] | null {
  type State = { node: number; via: number; cost: number; servicePasses: number; arcs: number[] };
  const heap: State[] = [];
  const best = new Map<string, State>();
  const compare = (a: State, b: State) => a.servicePasses - b.servicePasses || a.cost - b.cost;

  const push = (state: State) => {
    const key = `${state.node}:${state.via}`;
    const prev = best.get(key);
    if (prev !== undefined && compare(prev, state) <= 0) return;
    best.set(key, state);
    heap.push(state);
  };

  push({ node: startNode, via: viaArc, cost: 0, servicePasses: 0, arcs: [] });

  while (heap.length > 0) {
    let bestIdx = 0;
    for (let i = 1; i < heap.length; i++) {
      if (compare(heap[i], heap[bestIdx]) < 0) bestIdx = i;
    }
    const [state] = heap.splice(bestIdx, 1);
    const key = `${state.node}:${state.via}`;
    if (best.get(key) !== state) continue;

    if (state.arcs.length > 0 && isGoal(state.node, state.via)) {
      return state.arcs;
    }

    for (const arc of legalOutgoing(graph, state.node)) {
      if (isForbidden?.(arc)) continue;
      const pieceIndex = arcPiece(arc);
      const turnPenalty =
        state.via >= 0 && isUTurn(graph, state.via, arc) ? uTurnPenalty : 0;
      const revisitPenalty = drivenPieces.has(pieceIndex) ? 1e-6 : 0;
      push({
        node: graph.arcEnd(arc),
        via: arc,
        cost: state.cost + arcCost(arc) + turnPenalty + revisitPenalty,
        servicePasses: state.servicePasses + Number(isServiceRoad?.(arc) ?? false),
        arcs: [...state.arcs, arc],
      });
    }
  }

  return null;
}

/** Ray-cast point-in-polygon. Ring may be open or closed. */
export function pointInRing(lat: number, lon: number, ring: readonly LatLon[]): boolean {
  if (ring.length < 3) return false;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const yi = ring[i].lat;
    const xi = ring[i].lon;
    const yj = ring[j].lat;
    const xj = ring[j].lon;
    const intersect =
      yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi + 0.0) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function pieceMid(graph: RoadGraph, pieceIndex: number): LatLon {
  const pts = graph.pieces[pieceIndex].points;
  return pts[Math.floor(pts.length / 2)] ?? pts[0];
}

function piecesInRing(graph: RoadGraph, pieces: number[], ring: readonly LatLon[]): number[] {
  return pieces.filter((index) => {
    const mid = pieceMid(graph, index);
    return pointInRing(mid.lat, mid.lon, ring);
  });
}

function finalizeTour(
  graph: RoadGraph,
  arcs: number[],
  startNode: number,
  connectorPieces: ReadonlySet<number>,
  skippedOnewayIds: string[],
  unreachablePieceIds: string[],
  mode: PlowMode,
  requiredPasses: 1 | 2,
  visits?: ReturnType<typeof manualVisitSlices>,
): DoubleCoverTour {
  const points: LatLon[] = [];
  const arcStartIndex: number[] = [];
  const arcEndIndex: number[] = [];
  let lengthM = 0;
  let uTurns = 0;
  arcs.forEach((arc, i) => {
    const piece = graph.pieces[arcPiece(arc)];
    const visit = visits?.[i];
    const pts = visit ? stepGeometry(piece, visit.from, visit.to) : graph.arcPoints(arc);
    arcStartIndex.push(i === 0 ? 0 : points.length - 1);
    if (i === 0) {
      points.push(...pts);
    } else {
      const prev = points[points.length - 1];
      const first = pts[0];
      const joins =
        prev &&
        first &&
        Math.abs(prev.lat - first.lat) < 1e-9 &&
        Math.abs(prev.lon - first.lon) < 1e-9;
      points.push(...(joins ? pts.slice(1) : pts));
    }
    arcEndIndex.push(points.length - 1);
    lengthM += piece.lengthM * (visit ? Math.abs(visit.to - visit.from) : 1);
    if (!visits && i > 0 && isUTurn(graph, arcs[i - 1], arc)) uTurns++;
  });

  return {
    points,
    arcs,
    arcStartIndex,
    arcEndIndex,
    startNode,
    lengthM,
    uTurns,
    connectorPieceIds: [...connectorPieces].map((index) => graph.pieces[index].id),
    transitArcIndices: [],
    skippedOnewayIds,
    unreachablePieceIds,
    mode,
    requiredPasses,
    veinArcs: [],
    veinPoints: [],
  };
}

function veinPointsFromArcs(graph: RoadGraph, veinArcs: number[]): LatLon[] {
  const points: LatLon[] = [];
  for (let i = 0; i < veinArcs.length; i++) {
    const pts = graph.arcPoints(veinArcs[i]);
    if (i === 0) points.push(...pts);
    else points.push(...pts.slice(1));
  }
  return points;
}

function attachVein(
  tour: DoubleCoverTour,
  graph: RoadGraph,
  veinArcs: number[],
): DoubleCoverTour {
  return {
    ...tour,
    veinArcs,
    veinPoints: veinPointsFromArcs(graph, veinArcs),
  };
}

function resolveStartNode(
  graph: RoadGraph,
  pieces: number[],
  requestedStartNode?: number | null,
): number {
  const firstPiece = graph.pieces[pieces[0]];
  const ok =
    requestedStartNode != null &&
    pieces.some((index) => {
      const piece = graph.pieces[index];
      return piece.fromNode === requestedStartNode || piece.toNode === requestedStartNode;
    });
  if (ok) return requestedStartNode!;
  if (firstPiece.oneway === 1) return firstPiece.fromNode;
  if (firstPiece.oneway === -1) return firstPiece.toNode;
  return firstPiece.fromNode;
}

/** BFS path on the selected street subgraph only. */
function pathOnSelected(
  graph: RoadGraph,
  pieceSet: ReadonlySet<number>,
  startNode: number,
  endNode: number,
): number[] | null {
  if (startNode === endNode) return [];
  const prev = new Map<number, { node: number; arc: number }>();
  const queue = [startNode];
  const seen = new Set<number>([startNode]);

  while (queue.length > 0) {
    const node = queue.shift()!;
    for (const arc of legalOutgoing(graph, node)) {
      const pieceIndex = arcPiece(arc);
      if (!pieceSet.has(pieceIndex)) continue;
      const next = graph.arcEnd(arc);
      if (seen.has(next)) continue;
      seen.add(next);
      prev.set(next, { node, arc });
      if (next === endNode) {
        const arcs: number[] = [];
        let cur = endNode;
        while (cur !== startNode) {
          const step = prev.get(cur)!;
          arcs.push(step.arc);
          cur = step.node;
        }
        arcs.reverse();
        return arcs;
      }
      queue.push(next);
    }
  }
  return null;
}

function distancesOnSelected(
  graph: RoadGraph,
  pieceSet: ReadonlySet<number>,
  startNode: number,
): Map<number, number> {
  const dist = new Map<number, number>([[startNode, 0]]);
  const queue = [startNode];
  while (queue.length > 0) {
    const node = queue.shift()!;
    const base = dist.get(node)!;
    for (const arc of legalOutgoing(graph, node)) {
      if (!pieceSet.has(arcPiece(arc))) continue;
      const next = graph.arcEnd(arc);
      if (dist.has(next)) continue;
      dist.set(next, base + graph.pieces[arcPiece(arc)].lengthM);
      queue.push(next);
    }
  }
  return dist;
}

/** Build a main-vein walk that stays on the user-painted main roads. */
function veinsFromManual(
  graph: RoadGraph,
  pieces: number[],
  startNode: number,
  manualIds: ReadonlySet<string>,
): number[][] {
  const mainPieces = pieces.filter((i) => manualIds.has(graph.pieces[i].id));
  if (mainPieces.length === 0) return [];
  const mainSet = new Set(mainPieces);
  const allSet = new Set(pieces);

  let veinStart = startNode;
  const startOnMain = mainPieces.some((i) => {
    const p = graph.pieces[i];
    return p.fromNode === startNode || p.toNode === startNode;
  });
  if (!startOnMain) {
    const pathIn = findPathShortestSoftUTurn(
      graph,
      startNode,
      -1,
      (n) =>
        mainPieces.some((i) => {
          const p = graph.pieces[i];
          return p.fromNode === n || p.toNode === n;
        }),
      new Set(),
    );
    const viaSelected = (() => {
      const dist = distancesOnSelected(graph, allSet, startNode);
      let bestNode: number | null = null;
      let bestD = Infinity;
      for (const i of mainPieces) {
        const p = graph.pieces[i];
        for (const n of [p.fromNode, p.toNode]) {
          const d = dist.get(n);
          if (d !== undefined && d < bestD) {
            bestD = d;
            bestNode = n;
          }
        }
      }
      return bestNode;
    })();
    if (viaSelected != null) veinStart = viaSelected;
    else if (pathIn && pathIn.length > 0) veinStart = graph.arcEnd(pathIn[pathIn.length - 1]);
  }

  const dist = distancesOnSelected(graph, mainSet, veinStart);
  const nodesByFar = [...dist.entries()]
    .filter(([n]) => n !== veinStart)
    .sort((a, b) => b[1] - a[1])
    .map(([n]) => n);

  const veins: number[][] = [];
  const seen = new Set<string>();
  const add = (arcs: number[] | null) => {
    if (!arcs || arcs.length === 0) return;
    const key = arcs.join(',');
    if (seen.has(key)) return;
    seen.add(key);
    veins.push(arcs);
  };

  for (const target of nodesByFar) add(pathOnSelected(graph, mainSet, veinStart, target));
  for (let i = 0; i < nodesByFar.length; i += Math.max(1, Math.floor(nodesByFar.length / 12))) {
    add(pathOnSelected(graph, mainSet, veinStart, nodesByFar[i]));
  }
  return veins;
}

function collectVeinCandidates(
  graph: RoadGraph,
  pieces: number[],
  startNode: number,
  manualVeinIds?: readonly string[],
): number[][] {
  if (manualVeinIds && manualVeinIds.length > 0) {
    const manual = veinsFromManual(graph, pieces, startNode, new Set(manualVeinIds));
    if (manual.length > 0) return manual;
  }

  const pieceSet = new Set(pieces);
  const dist = distancesOnSelected(graph, pieceSet, startNode);
  const nodesByFar = [...dist.entries()]
    .filter(([n]) => n !== startNode)
    .sort((a, b) => b[1] - a[1])
    .map(([n]) => n);

  const veins: number[][] = [];
  const seenKeys = new Set<string>();
  const addVein = (arcs: number[] | null) => {
    if (!arcs || arcs.length === 0) return;
    const key = arcs.join(',');
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    veins.push(arcs);
  };

  for (const target of nodesByFar) {
    addVein(pathOnSelected(graph, pieceSet, startNode, target));
  }
  for (let i = 0; i < nodesByFar.length; i += Math.max(1, Math.floor(nodesByFar.length / 25))) {
    addVein(pathOnSelected(graph, pieceSet, startNode, nodesByFar[i]));
  }

  let pad = 0;
  while (veins.length < 8 && nodesByFar.length > 0 && pad < 20) {
    addVein(pathOnSelected(graph, pieceSet, startNode, nodesByFar[pad % nodesByFar.length]));
    pad++;
  }
  return veins;
}

function buildAlongMainVeinRslb(
  graph: RoadGraph,
  pieces: number[],
  startNode: number,
  veinArcs: number[],
  cover: CoverMode,
  paintedMain?: ReadonlySet<number>,
): { arcs: number[]; transit: number[]; connectorPieces: Set<number>; unreachablePieceIds: string[] } | null {
  if (veinArcs.length === 0 || pieces.length === 0) return null;

  const selected = new Set(pieces);
  const pathPieces = new Set(veinArcs.map(arcPiece));
  // Every painted main-road piece is a wall, including branches the longest
  // path did not use. Those leftovers must not become ordinary through-streets.
  const veinPieces = paintedMain && paintedMain.size > 0 ? new Set(paintedMain) : pathPieces;
  for (const piece of pathPieces) veinPieces.add(piece);
  const pending = new Set(pieces.filter((piece) =>
    !veinPieces.has(piece) && graph.pieces[piece].oneway === 0));
  const veinNodes = new Set<number>();
  for (const piece of veinPieces) {
    veinNodes.add(graph.pieces[piece].fromNode);
    veinNodes.add(graph.pieces[piece].toNode);
  }
  const unusedPainted = new Set([...veinPieces].filter((piece) => !pathPieces.has(piece)));

  const connectorPieces = new Set<number>();
  const arcs: number[] = [];
  const transit: number[] = [];
  let node = startNode;
  const append = (steps: number[], isTransit = false) => {
    for (const arc of steps) {
      if (isTransit) transit.push(arcs.length);
      arcs.push(arc);
      if (!selected.has(arcPiece(arc))) connectorPieces.add(arcPiece(arc));
      node = graph.arcEnd(arc);
    }
  };

  const veinStart = graph.arcStart(veinArcs[0]);
  if (node !== veinStart) {
    const approach = findPathShortestSoftUTurn(graph, node, -1, (n) => n === veinStart, new Set(),
      (arc) => veinPieces.has(arcPiece(arc)), (arc) => selected.has(arcPiece(arc)));
    if (!approach) return null;
    append(approach, true);
  }

  const failed = new Set<number>();
  const service = (edges: ReturnType<typeof collectPocket>, heading: number) => {
    let driven: number[] | null = null;
    try {
      driven = planPocketCircuit(graph, edges, cover, heading);
    } catch {
      driven = planOpenPocketWalk(graph, edges, cover, heading);
    }
    const covered = new Set((driven ?? []).map(arcPiece));
    if (!driven?.length || edges.some(({ arc }) => !covered.has(arcPiece(arc)))) {
      for (const { arc } of edges) {
        const piece = arcPiece(arc);
        pending.delete(piece);
        failed.add(piece);
      }
      return;
    }
    append(driven);
    for (const { arc } of edges) pending.delete(arcPiece(arc));
  };
  // Painted leftovers stay main-road walls, but they are still a spine: side
  // streets follow Right → Straight → Left → Back instead of a drive to the
  // end of the pink road and a sweep of every pocket on the way back.
  const unusedPaintedPath = () => {
    const path: number[] = [];
    const taken = new Set<number>();
    let at = node;
    while (true) {
      const dist = distancesOnSelected(graph, unusedPainted, at);
      let best: number | undefined;
      let bestScore = -1;
      for (const arc of graph.outgoingArcs(at)) {
        const piece = arcPiece(arc);
        if (!unusedPainted.has(piece) || taken.has(piece) || !graph.arcAllowed(arc)) continue;
        const score = (dist.get(graph.arcEnd(arc)) ?? 0) + graph.pieces[piece].lengthM;
        if (score > bestScore || (score === bestScore && (best === undefined || arc < best))) {
          best = arc;
          bestScore = score;
        }
      }
      if (best === undefined) break;
      taken.add(arcPiece(best));
      path.push(best);
      at = graph.arcEnd(best);
    }
    return path;
  };
  const followSpine = (spineArcs: number[], skipPaintedOnFirstVisit: boolean) => {
    if (spineArcs.length === 0) return;
    const visits = [
      { heading: graph.arcStartBearing(spineArcs[0]), next: spineArcs[0] },
      ...spineArcs.slice(1).map((next, i) => ({
        heading: graph.arcEndBearing(spineArcs[i]), next,
      })),
    ];
    const last = spineArcs.at(-1)!;
    const reverse = spineArcs.map(arcReverse).reverse();
    visits.push({ heading: graph.arcEndBearing(last), next: -1 });
    if (graph.arcAllowed(reverse[0])) {
      visits.push({ heading: graph.arcStartBearing(reverse[0]), next: reverse[0] });
      reverse.slice(1).forEach((next, i) =>
        visits.push({ heading: graph.arcEndBearing(reverse[i]), next }));
      visits.push({ heading: graph.arcEndBearing(reverse.at(-1)!), next: -1 });
    }

    // Junction decisions use the heading on the vein, not the heading the truck
    // happens to have after returning from a side street.
    const lastVisit = new Map<number, number>();
    const hasRightOrStraightVisit = new Set<number>();
    let visitNode = node;
    for (const [i, { heading, next }] of visits.entries()) {
      lastVisit.set(visitNode, i);
      for (const arc of graph.outgoingArcs(visitNode)) {
        if (pending.has(arcPiece(arc)) && turnRank(graph, heading, arc) <= 1) {
          hasRightOrStraightVisit.add(arc);
        }
      }
      if (next >= 0) visitNode = graph.arcEnd(next);
    }
    for (const [i, { heading, next }] of visits.entries()) {
      const entries = graph.outgoingArcs(node)
        .filter((arc) => pending.has(arcPiece(arc)))
        .map((arc) => ({ arc, rank: turnRank(graph, heading, arc) }))
        // On sharp bends a side road can be left/back on both legs. Leave
        // those entries for the final visit rather than revisiting the vein.
        .filter(({ rank, arc }) => rank <= 1 ||
          (lastVisit.get(node) === i && !hasRightOrStraightVisit.has(arc)))
        .sort((a, b) => a.rank - b.rank || a.arc - b.arc);
      for (const { arc } of entries) {
        if (pending.has(arcPiece(arc))) {
          service(collectPocket(graph, node, pending, veinNodes, arc), heading);
        }
      }
      if (!(skipPaintedOnFirstVisit && i === 0)) coverUnusedPainted();
      if (next >= 0 && graph.arcStart(next) === node && graph.arcAllowed(next)) append([next]);
    }
  };
  const coverUnusedPainted = () => {
    let guard = 0;
    while (unusedPainted.size > 0 && guard++ <= veinPieces.size + 1) {
      const path = unusedPaintedPath();
      if (path.length === 0) return;
      const from = node;
      for (const arc of path) unusedPainted.delete(arcPiece(arc));
      followSpine(path, false);
      if (node !== from) return;
    }
  };
  followSpine(veinArcs, true);
  coverUnusedPainted();

  while (unusedPainted.size > 0) {
    const targets = new Set<number>();
    for (const piece of unusedPainted) {
      targets.add(graph.pieces[piece].fromNode);
      targets.add(graph.pieces[piece].toNode);
    }
    const out = findPathShortestSoftUTurn(graph, node, arcs.at(-1) ?? -1,
      (n) => targets.has(n), new Set(),
      (arc) => unusedPainted.has(arcPiece(arc)), (arc) => selected.has(arcPiece(arc)));
    if (!out?.length) break;
    append(out, true);
    const before = unusedPainted.size;
    coverUnusedPainted();
    const back = findPathShortestSoftUTurn(graph, node, arcs.at(-1) ?? -1,
      (n) => n === graph.arcStart(out[0]), new Set(),
      (arc) => unusedPainted.has(arcPiece(arc)), (arc) => selected.has(arcPiece(arc)));
    if (back?.length) append(back, true);
    if (unusedPainted.size === before) break;
  }

  // A genuinely separate selection may need a connector. Plan the connector
  // out and back before committing it; never use it to bypass the vein wall.
  const hasWork = (n: number) => graph.outgoingArcs(n).some((arc) => pending.has(arcPiece(arc)));
  const islandLink = (allowServiced: boolean) => {
    const canLink = (arc: number) => {
      const piece = arcPiece(arc);
      return !pending.has(piece) && !veinPieces.has(piece) &&
        (allowServiced || !selected.has(piece));
    };
    const canReturn = new Set([node]);
    const queue = [node];
    for (let i = 0; i < queue.length; i++) {
      for (const reverse of graph.outgoingArcs(queue[i])) {
        const incoming = arcReverse(reverse);
        const from = graph.arcStart(incoming);
        if (canReturn.has(from) || !canLink(incoming) || !graph.arcAllowed(incoming)) continue;
        canReturn.add(from);
        queue.push(from);
      }
    }
    const forbidden = (arc: number) => !canLink(arc);
    const isServiceRoad = (arc: number) => selected.has(arcPiece(arc));
    // Score transfers by travel time so available motorways beat short local detours.
    const travelCost = (arc: number) => graph.pieces[arcPiece(arc)].travelSeconds;
    const out = findPathShortestSoftUTurn(graph, node, arcs.at(-1) ?? -1,
      (n) => canReturn.has(n) && hasWork(n), new Set(), forbidden, isServiceRoad,
      travelCost, UTURN_SOFT_PENALTY_S);
    if (!out?.length) return null;
    const end = graph.arcEnd(out.at(-1)!);
    const back = findPathShortestSoftUTurn(
      graph, end, -1, (n) => n === node, new Set(), forbidden, isServiceRoad,
      travelCost, UTURN_SOFT_PENALTY_S);
    return back ? { out, back, end } : null;
  };
  const relocated = new Set<number>();
  let islandGuard = 0;
  while (pending.size > 0 && islandGuard++ < pieces.length + 8) {
    const link = hasWork(node) ? { out: [], back: [], end: node } :
      islandLink(false) ?? islandLink(true);
    if (!link) {
      // Stay on the painted main road until a junction can reach the island
      // without entering the main road at one node and leaving at another.
      if (relocated.has(node)) break;
      relocated.add(node);
      const hop = findPathShortestSoftUTurn(graph, node, arcs.at(-1) ?? -1,
        (n) => n !== node && veinNodes.has(n) && !relocated.has(n), new Set(),
        (arc) => !veinPieces.has(arcPiece(arc)), (arc) => selected.has(arcPiece(arc)));
      if (!hop?.length) break;
      append(hop, true);
      continue;
    }
    const entry = veinNodes.has(link.end)
      ? graph.outgoingArcs(link.end).find((arc) => pending.has(arcPiece(arc)))
      : undefined;
    const edges = collectPocket(graph, link.end, pending, veinNodes, entry);
    if (edges.length === 0) break;
    append(link.out, true);
    const arrival = arcs.at(-1);
    service(edges, arrival === undefined ? 0 : graph.arcEndBearing(arrival));
    append(link.back, true);
  }
  const driven = new Set(arcs.map(arcPiece));
  const unreachablePieceIds = pieces
    .filter((piece) => pending.has(piece) || failed.has(piece) || graph.pieces[piece].oneway !== 0 ||
      (veinPieces.has(piece) && !driven.has(piece)))
    .map((piece) => graph.pieces[piece].id);
  return { arcs, transit, connectorPieces, unreachablePieceIds };
}

function pickVeinForArea(
  graph: RoadGraph,
  areaPieces: number[],
  startNode: number,
  explore: TourExploreOptions | undefined,
): number[] | null {
  const veinMode = explore?.veinMode ?? (explore?.manualVeinIds?.length ? 'manual' : 'auto');
  const manualIds =
    veinMode === 'manual' && explore?.manualVeinIds?.length
      ? explore.manualVeinIds
      : undefined;

  const twoWay = areaPieces.filter((piece) => graph.pieces[piece].oneway === 0);
  if (twoWay.length === 0) return null;
  const spineStart = resolveStartNode(graph, twoWay, startNode);
  const veins = collectVeinCandidates(graph, twoWay, spineStart, manualIds);
  if (veins.length === 0) return null;

  const version = Math.max(0, explore?.version ?? 0);
  const avoid = explore?.avoidSignature;
  let pool = veins;
  if (avoid) {
    const filtered = veins.filter((v) => v.join(',') !== avoid);
    if (filtered.length > 0) pool = filtered;
  }
  // Prefer longer spines first for stable beginner behavior, then rotate by version.
  pool = [...pool].sort((a, b) => {
    const len = (v: number[]) => v.reduce((s, arc) => s + graph.pieces[arcPiece(arc)].lengthM, 0);
    return len(b) - len(a);
  });
  return pool[version % pool.length] ?? pool[0] ?? null;
}

function buildOrderedAreasTour(
  graph: RoadGraph,
  pieces: number[],
  startNode: number,
  cover: CoverMode,
  explore: TourExploreOptions | undefined,
  skippedOnewayIds: string[],
): DoubleCoverTour | null {
  if (pieces.length === 0) return null;

  const areas = explore?.areas?.filter((a) => a.ring.length >= 3) ?? [];
  const groups: number[][] = [];
  const assigned = new Set<number>();

  for (const area of areas) {
    const inside = piecesInRing(graph, pieces, area.ring).filter((p) => !assigned.has(p));
    if (inside.length === 0) continue;
    for (const p of inside) assigned.add(p);
    groups.push(inside);
  }
  const leftover = pieces.filter((p) => !assigned.has(p));
  if (leftover.length > 0) groups.push(leftover);
  if (groups.length === 0) groups.push(pieces);

  const allArcs: number[] = [];
  const transitArcIndices: number[] = [];
  const allConnectors = new Set<number>();
  const allUnreachable: string[] = [];
  const allVeinArcs: number[] = [];
  const selected = new Set(pieces);
  let node = startNode;

  for (const areaPieces of groups) {
    const destinations = new Set<number>();
    for (const i of areaPieces) {
      const piece = graph.pieces[i];
      if (piece.oneway !== 0) continue;
      destinations.add(piece.fromNode);
      destinations.add(piece.toNode);
    }
    const marked = explore?.oneDirection ?? {};
    const link = destinations.size > 0
      ? graph.shortestPath([node], (n) => destinations.has(n), undefined, (arc) => {
        const seconds = graph.pieces[arcPiece(arc)].travelSeconds;
        return marked[graph.pieces[arcPiece(arc)].id] ? seconds * 0.25 : seconds;
      })
      : null;
    if (!link) {
      allUnreachable.push(...areaPieces.map((i) => graph.pieces[i].id));
      continue;
    }
    const areaStart = link.endNode;
    const veinArcs = pickVeinForArea(graph, areaPieces, areaStart, explore);
    if (!veinArcs) {
      allUnreachable.push(...areaPieces.map((i) => graph.pieces[i].id));
      continue;
    }

    const plan = buildAlongMainVeinRslb(
      graph, areaPieces, areaStart, veinArcs, cover, manualPaintedPieces(graph, areaPieces, explore),
    );
    if (!plan || plan.arcs.length === 0) {
      allUnreachable.push(...areaPieces.map((i) => graph.pieces[i].id));
      continue;
    }

    for (const arc of link.arcs) {
      transitArcIndices.push(allArcs.length);
      allArcs.push(arc);
      if (!selected.has(arcPiece(arc))) allConnectors.add(arcPiece(arc));
    }
    for (const index of plan.transit) transitArcIndices.push(allArcs.length + index);
    for (const arc of plan.arcs) {
      allArcs.push(arc);
      node = graph.arcEnd(arc);
    }
    for (const c of plan.connectorPieces) {
      if (!selected.has(c)) allConnectors.add(c);
    }
    allUnreachable.push(...plan.unreachablePieceIds);
    allVeinArcs.push(...veinArcs);
  }

  if (allArcs.length === 0) return null;

  const base = finalizeTour(
    graph,
    allArcs,
    startNode,
    allConnectors,
    skippedOnewayIds,
    [...new Set(allUnreachable)],
    cover === 'side' ? 'side' : 'back',
    cover === 'side' ? 2 : 1,
  );
  return { ...attachVein(base, graph, allVeinArcs), transitArcIndices };
}

export function buildDoubleCoverTour(
  graph: RoadGraph,
  selectedIds: Iterable<string>,
  requestedStartNode?: number | null,
  _planStyle?: unknown,
  explore?: TourExploreOptions,
): DoubleCoverTour | null {
  const routed = graphForOneDirection(graph, explore?.oneDirection ?? {});
  const { pieces, skippedOnewayIds } = drivableSelection(routed, selectedIds);
  const withMain = withManualMainPieces(routed, pieces, explore);
  if (withMain.length === 0) return null;
  const startNode = resolveStartNode(routed, withMain, requestedStartNode);
  return buildOrderedAreasTour(routed, withMain, startNode, 'side', explore, skippedOnewayIds);
}

export async function buildSingleCoverTourAsync(
  graph: RoadGraph,
  selectedIds: Iterable<string>,
  requestedStartNode?: number | null,
  onProgress?: TourBuildProgress,
  _planStyle?: unknown,
  explore?: TourExploreOptions,
): Promise<DoubleCoverTour | null> {
  const routed = graphForOneDirection(graph, explore?.oneDirection ?? {});
  const pieces = withManualMainPieces(routed, selectedPieces(routed, selectedIds), explore);
  if (pieces.length === 0) return null;
  onProgress?.('Building RSLB route…', 0.2);
  await yieldToUi();
  const startNode = resolveStartNode(routed, pieces, requestedStartNode);
  onProgress?.('Clearing areas…', 0.6);
  await yieldToUi();
  const tour = buildOrderedAreasTour(routed, pieces, startNode, 'back', explore, []);
  onProgress?.('Route ready', 1);
  return tour;
}

export function buildSingleCoverTour(
  graph: RoadGraph,
  selectedIds: Iterable<string>,
  requestedStartNode?: number | null,
  _planStyle?: unknown,
  explore?: TourExploreOptions,
): DoubleCoverTour | null {
  const routed = graphForOneDirection(graph, explore?.oneDirection ?? {});
  const pieces = withManualMainPieces(routed, selectedPieces(routed, selectedIds), explore);
  if (pieces.length === 0) return null;
  const startNode = resolveStartNode(routed, pieces, requestedStartNode);
  return buildOrderedAreasTour(routed, pieces, startNode, 'back', explore, []);
}
