import type { RoadWay } from './editorRoadSnap';
import { haversineDistance } from './geoUtils';
import {
  distanceToPolyline,
  pointAtDistance,
  projectOntoPolyline,
  RoadGraph,
  type LatLon,
  type StreetPiece,
} from './roadGraph';

/** A split point on a street (map or drawn). */
export interface EditCut {
  node: number;
  wayId: number;
  lat: number;
  lon: number;
  /** The split uses a node the street already has; nothing to insert. */
  existing?: boolean;
}

/** A street drawn with the pen (negative id, negative node ids). */
export interface DrawnWay {
  id: number;
  points: LatLon[];
  nodes: number[];
}

export interface EditorEdits {
  cuts: EditCut[];
  drawn: DrawnWay[];
  /** Next free negative id for drawn ways and new nodes. */
  nextId: number;
}

export const EMPTY_EDITS: EditorEdits = { cuts: [], drawn: [], nextId: -1 };

export function parseEditorEdits(value: unknown): EditorEdits | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { cuts, drawn, nextId } = value as Partial<EditorEdits>;
  const validPoint = (p: LatLon | null) => p && typeof p.lat === 'number' && typeof p.lon === 'number' &&
    Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180;
  if (!Array.isArray(cuts) || !Array.isArray(drawn) || !Number.isSafeInteger(nextId) || nextId! >= 0 ||
    !cuts.every((c) => validPoint(c) && Number.isSafeInteger(c.wayId) && Number.isSafeInteger(c.node) &&
      (c.existing === undefined || typeof c.existing === 'boolean')) ||
    !drawn.every((d) => d && Number.isSafeInteger(d.id) && d.id < 0 && Array.isArray(d.points) &&
      d.points.length >= 2 && d.points.every(validPoint) && Array.isArray(d.nodes) &&
      d.nodes.length === d.points.length && d.nodes.every(Number.isSafeInteger))) return undefined;
  let free = nextId!;
  for (const cut of cuts) free = Math.min(free, cut.node - 1);
  for (const way of drawn) {
    free = Math.min(free, way.id - 1);
    for (const node of way.nodes) free = Math.min(free, node - 1);
  }
  return Number.isSafeInteger(free) ? { cuts, drawn, nextId: free } : undefined;
}

/** Splits closer than this to an existing node reuse that node. */
const SNAP_TO_NODE_M = 3;
const ERASE_STEP_M = 1;
const MIN_PEN_SPACING_M = 2;

function takeId(edits: EditorEdits): [number, EditorEdits] {
  return [edits.nextId, { ...edits, nextId: edits.nextId - 1 }];
}

/** Map streets plus drawn streets, with cut nodes inserted. */
export function applyEdits(
  baseWays: RoadWay[],
  edits: EditorEdits,
): { ways: RoadWay[]; forced: Set<number> } {
  const forced = new Set(edits.cuts.map((c) => c.node));
  const all: RoadWay[] = [
    ...baseWays,
    ...edits.drawn.map((d) => ({
      id: d.id,
      points: d.points,
      nodes: d.nodes,
      name: 'Drawn street',
      oneway: 0 as const,
    })),
  ];

  const cutsByWay = new Map<number, EditCut[]>();
  for (const cut of edits.cuts) {
    if (cut.existing) continue;
    const list = cutsByWay.get(cut.wayId);
    if (list) list.push(cut);
    else cutsByWay.set(cut.wayId, [cut]);
  }
  if (cutsByWay.size === 0) return { ways: all, forced };

  return {
    forced,
    ways: all.map((way) => {
      const cuts = cutsByWay.get(way.id);
      if (!cuts || !way.nodes) return way;
      return insertCuts(way, cuts);
    }),
  };
}

function insertCuts(way: RoadWay, cuts: EditCut[]): RoadWay {
  const placed = cuts
    .map((cut) => ({ cut, along: projectOntoPolyline(cut.lat, cut.lon, way.points).alongM }))
    .sort((a, b) => a.along - b.along);

  const points: LatLon[] = [way.points[0]];
  const nodes: number[] = [way.nodes![0]];
  let travelled = 0;
  let next = 0;
  for (let i = 1; i < way.points.length; i++) {
    const a = way.points[i - 1];
    const b = way.points[i];
    const segEnd = travelled + haversineDistance(a.lat, a.lon, b.lat, b.lon);
    while (next < placed.length && placed[next].along < segEnd) {
      const { cut } = placed[next];
      points.push({ lat: cut.lat, lon: cut.lon });
      nodes.push(cut.node);
      next++;
    }
    points.push(b);
    nodes.push(way.nodes![i]);
    travelled = segEnd;
  }
  return { ...way, points, nodes };
}

export function buildEditedGraph(baseWays: RoadWay[], edits: EditorEdits): RoadGraph {
  const { ways, forced } = applyEdits(baseWays, edits);
  return new RoadGraph(ways, forced);
}

/**
 * Split `piece` at the point nearest (lat, lon). Returns the node at the split
 * (an existing node when one is within a few meters).
 */
export function cutPieceAt(
  edits: EditorEdits,
  piece: StreetPiece,
  lat: number,
  lon: number,
): { edits: EditorEdits; node: number; point: LatLon } {
  const proj = projectOntoPolyline(lat, lon, piece.points);
  if (proj.alongM <= SNAP_TO_NODE_M) {
    return { edits, node: piece.fromNode, point: piece.points[0] };
  }
  if (proj.alongM >= piece.lengthM - SNAP_TO_NODE_M) {
    return { edits, node: piece.toNode, point: piece.points[piece.points.length - 1] };
  }

  for (let i = 1; i < piece.points.length - 1; i++) {
    const p = piece.points[i];
    if (haversineDistance(proj.lat, proj.lon, p.lat, p.lon) <= SNAP_TO_NODE_M) {
      const cut: EditCut = { node: piece.nodes[i], wayId: piece.wayId, lat: p.lat, lon: p.lon, existing: true };
      return { edits: { ...edits, cuts: [...edits.cuts, cut] }, node: piece.nodes[i], point: p };
    }
  }

  const [node, withId] = takeId(edits);
  const cut: EditCut = { node, wayId: piece.wayId, lat: proj.lat, lon: proj.lon };
  return { edits: { ...withId, cuts: [...withId.cuts, cut] }, node, point: { lat: proj.lat, lon: proj.lon } };
}

/**
 * After the graph is rebuilt, pieces that were split keep the selection of the
 * piece they came from.
 */
export function inheritSelection(
  oldGraph: RoadGraph,
  newGraph: RoadGraph,
  selected: ReadonlySet<string>,
): Set<string> {
  const next = new Set<string>();
  for (const piece of newGraph.pieces) {
    const old = oldGraph.getPiece(piece.id);
    if (old && old.fromNode === piece.fromNode && old.toNode === piece.toNode) {
      if (selected.has(piece.id)) next.add(piece.id);
      continue;
    }
    const mid = pointAtDistance(piece.points, piece.lengthM / 2);
    let parent: StreetPiece | null = null;
    let parentDist = 1;
    for (const index of oldGraph.piecesByWay.get(piece.wayId) ?? []) {
      const candidate = oldGraph.pieces[index];
      const d = distanceToPolyline(mid.lat, mid.lon, candidate.points);
      if (d < parentDist) {
        parentDist = d;
        parent = candidate;
      }
    }
    if (parent && selected.has(parent.id)) next.add(piece.id);
  }
  return next;
}

/** Drop near-duplicate points from a freehand stroke. */
export function simplifyStroke(points: LatLon[]): LatLon[] {
  const out: LatLon[] = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (!last || haversineDistance(last.lat, last.lon, p.lat, p.lon) >= MIN_PEN_SPACING_M) out.push(p);
  }
  const end = points[points.length - 1];
  if (end && out[out.length - 1] !== end && out.length > 1) out[out.length - 1] = end;
  return out;
}

/**
 * Add a pen stroke as a new street. Each end that lands on a street (within
 * `snapM`) is joined to it. Returns null when neither end touches a street.
 */
export function addDrawnStreet(
  edits: EditorEdits,
  graph: RoadGraph,
  stroke: LatLon[],
  snapM: number,
): { edits: EditorEdits; wayId: number } | null {
  const points = simplifyStroke(stroke);
  if (points.length < 2) return null;

  let next = edits;
  const attach = (p: LatLon): { node: number; point: LatLon } | null => {
    const piece = graph.nearestPiece(p.lat, p.lon, snapM);
    if (!piece) return null;
    const result = cutPieceAt(next, piece, p.lat, p.lon);
    next = result.edits;
    return { node: result.node, point: result.point };
  };

  const start = attach(points[0]);
  const end = attach(points[points.length - 1]);
  if (!start && !end) return null;

  const nodes: number[] = [];
  const finalPoints = points.map((p, i) => {
    if (i === 0 && start) {
      nodes.push(start.node);
      return start.point;
    }
    if (i === points.length - 1 && end) {
      nodes.push(end.node);
      return end.point;
    }
    const [id, withId] = takeId(next);
    next = withId;
    nodes.push(id);
    return p;
  });
  if (start && end && start.node === end.node && finalPoints.length < 3) return null;

  const [wayId, withWay] = takeId(next);
  return {
    wayId,
    edits: { ...withWay, drawn: [...withWay.drawn, { id: wayId, points: finalPoints, nodes }] },
  };
}

/**
 * Cut selected streets where the eraser brush crossed them. Returns the new
 * edits; the caller deselects pieces under the brush after rebuilding.
 */
export function cutUnderBrush(
  edits: EditorEdits,
  graph: RoadGraph,
  selected: ReadonlySet<string>,
  brush: LatLon[],
  radiusM: number,
): EditorEdits {
  let next = edits;
  for (const id of selected) {
    const piece = graph.getPiece(id);
    if (!piece) continue;
    const steps = Math.max(1, Math.ceil(piece.lengthM / ERASE_STEP_M));
    let inside = false;
    const boundaries: LatLon[] = [];
    for (let s = 0; s <= steps; s++) {
      const p = pointAtDistance(piece.points, (piece.lengthM * s) / steps);
      const hit = distanceToPolyline(p.lat, p.lon, brush) <= radiusM;
      if (s > 0 && hit !== inside) boundaries.push(p);
      inside = hit;
    }
    for (const p of boundaries) {
      next = cutPieceAt(next, graph.getPiece(id) ?? piece, p.lat, p.lon).edits;
    }
  }
  return next;
}

/** Pieces whose middle lies under the brush. */
export function piecesUnderBrush(
  graph: RoadGraph,
  candidates: Iterable<string>,
  brush: LatLon[],
  radiusM: number,
): string[] {
  const hits: string[] = [];
  for (const id of candidates) {
    const piece = graph.getPiece(id);
    if (!piece) continue;
    const mid = pointAtDistance(piece.points, piece.lengthM / 2);
    if (distanceToPolyline(mid.lat, mid.lon, brush) <= radiusM + 0.5) hits.push(id);
  }
  return hits;
}

/** Selections saved before ids were node-based (`way:pointIndex`). */
export function migrateLegacyIds(
  ids: string[],
  baseWays: RoadWay[],
  graph: RoadGraph,
): string[] {
  const byId = new Map(baseWays.map((w) => [w.id, w]));
  return ids.map((id) => {
    if (graph.getPiece(id)) return id;
    const match = /^(\d+):(\d+)$/.exec(id);
    const way = match ? byId.get(Number(match[1])) : undefined;
    const node = way?.nodes?.[Number(match![2])];
    return node !== undefined ? `${way!.id}:${node}` : id;
  });
}
