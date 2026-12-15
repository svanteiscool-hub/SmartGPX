import type { ManualDriveStep, ManualRoadPoint } from '../types';
import { haversineDistance } from './geoUtils';
import { arcPiece, forwardArc, pointAtDistance, projectOntoPolyline, type RoadGraph, type StreetPiece } from './roadGraph';

export function stepBounds(step: ManualDriveStep): [number, number] {
  return [step.from ?? Number(step.reverse), step.to ?? Number(!step.reverse)];
}

export function stepPoint(step: ManualDriveStep, at: 'start' | 'end'): ManualRoadPoint {
  return { pieceId: step.pieceId, fraction: stepBounds(step)[at === 'start' ? 0 : 1] };
}

function nodeAt(piece: StreetPiece, fraction: number): number | undefined {
  return fraction === 0 ? piece.fromNode : fraction === 1 ? piece.toNode : undefined;
}

export function sameRoadPoint(graph: RoadGraph, a: ManualRoadPoint, b: ManualRoadPoint): boolean {
  if (a.pieceId === b.pieceId && a.fraction === b.fraction) return true;
  const first = graph.getPiece(a.pieceId);
  const last = graph.getPiece(b.pieceId);
  const node = first && nodeAt(first, a.fraction);
  return node !== undefined && !!last && node === nodeAt(last, b.fraction);
}

export function snapRoadPoint(graph: RoadGraph, lat: number, lon: number, toleranceM: number): ManualRoadPoint | null {
  const piece = graph.nearestPiece(lat, lon, toleranceM);
  if (!piece || !piece.lengthM) return null;
  const { alongM } = projectOntoPolyline(lat, lon, piece.points);
  const junctionM = Math.min(4, piece.lengthM / 4, toleranceM / 3);
  const fraction = alongM <= junctionM ? 0 : piece.lengthM - alongM <= junctionM ? 1 :
    Math.round(alongM / piece.lengthM * 1e8) / 1e8;
  return { pieceId: piece.id, fraction };
}

export function roadPointLocation(graph: RoadGraph, point: ManualRoadPoint) {
  const piece = graph.getPiece(point.pieceId);
  return piece && pointAtDistance(piece.points, piece.lengthM * point.fraction);
}

function makeStep(piece: StreetPiece, from: number, to: number): ManualDriveStep {
  return { pieceId: piece.id, reverse: from > to, from, to };
}

const streetName = (piece: StreetPiece) => piece.name?.trim().toLowerCase();
function sameStreet(a: StreetPiece, b: StreetPiece): boolean {
  return a.wayId === b.wayId || (!a.custom && !b.custom && !!streetName(a) && streetName(a) === streetName(b));
}

/** Connect exact snapped positions. Prefer continuous travel on their shared street. */
export function connectRoadPoints(graph: RoadGraph, start: ManualRoadPoint, end: ManualRoadPoint): ManualDriveStep[] | null {
  if (sameRoadPoint(graph, start, end)) return [];
  const first = graph.getPiece(start.pieceId);
  const last = graph.getPiece(end.pieceId);
  if (!first || !last) return null;
  const allowed = (piece: StreetPiece, from: number, to: number) =>
    from === to || graph.arcAllowed(forwardArc(piece.index) + Number(from > to));
  const atJunction = (point: ManualRoadPoint, piece: StreetPiece) => {
    const node = nodeAt(piece, point.fraction);
    return node === undefined ? [piece] : [piece, ...graph.outgoingArcs(node).map((a) => graph.pieces[arcPiece(a)])];
  };
  const endStreets = atJunction(end, last);
  const shared = atJunction(start, first).filter((piece) => endStreets.some((other) => sameStreet(piece, other)));
  const build = (onStreet: (piece: StreetPiece) => boolean) => {
    let best: { steps: ManualDriveStep[]; meters: number } | null = null;
    if (first === last && onStreet(first) && allowed(first, start.fraction, end.fraction))
      best = { steps: [makeStep(first, start.fraction, end.fraction)], meters: Math.abs(start.fraction - end.fraction) * first.lengthM };
    for (const exit of [0, 1]) {
      if ((!onStreet(first) && start.fraction !== exit) || !allowed(first, start.fraction, exit)) continue;
      for (const entry of [0, 1]) {
        if ((!onStreet(last) && end.fraction !== entry) || !allowed(last, entry, end.fraction)) continue;
        const partial = Math.abs(start.fraction - exit) * first.lengthM + Math.abs(end.fraction - entry) * last.lengthM;
        if (best && partial >= best.meters) continue;
        const path = graph.shortestPath([nodeAt(first, exit)!], (node) => node === nodeAt(last, entry),
          (arc) => onStreet(graph.pieces[arcPiece(arc)]));
        if (!path) continue;
        const meters = path.arcs.reduce((sum, arc) => sum + graph.pieces[arcPiece(arc)].lengthM, partial);
        if (best && meters >= best.meters) continue;
        const steps = path.arcs.map((arc) => {
          const reverse = arc & 1;
          return makeStep(graph.pieces[arcPiece(arc)], reverse, 1 - reverse);
        });
        if (start.fraction !== exit) steps.unshift(makeStep(first, start.fraction, exit));
        if (entry !== end.fraction) steps.push(makeStep(last, entry, end.fraction));
        if (steps.length) best = { steps, meters };
      }
    }
    return best;
  };
  const primary = sameStreet(first, last) ? build((piece) => sameStreet(first, piece)) : null;
  let chosen: ReturnType<typeof build> = null;
  // Try each shared street independently so paths can't take a shortcut on another shared road.
  for (const street of (primary ? [] : new Map(shared.map((p) => [(!p.custom && streetName(p)) || p.wayId, p])).values())) {
    const candidate = build((piece) => sameStreet(street, piece));
    if (candidate && (!chosen || candidate.meters < chosen.meters)) chosen = candidate;
  }
  chosen = primary ?? chosen ?? build(() => true);
  return chosen?.steps.map((step, i, steps) => ({ ...step, endOfLeg: i === steps.length - 1 })) ?? null;
}

export function lastLegStart(steps: readonly ManualDriveStep[]): number {
  let start = steps.length - 1;
  while (start > 0 && steps[start - 1].endOfLeg === false) start--;
  return Math.max(start, 0);
}

export function reverseLastLeg(graph: RoadGraph, steps: readonly ManualDriveStep[]): ManualDriveStep[] {
  const reverse = steps.slice(lastLegStart(steps)).reverse().map((step, i, leg) => {
    const [from, to] = stepBounds(step);
    return { ...step, reverse: !step.reverse, from: to, to: from, endOfLeg: i === leg.length - 1 };
  });
  return reverse.every((step) => {
    const piece = graph.getPiece(step.pieceId);
    return piece && graph.arcAllowed(forwardArc(piece.index) + Number(step.reverse));
  }) ? reverse : [];
}

export function stepGeometry(piece: StreetPiece, from: number, to: number) {
  const min = Math.min(from, to) * piece.lengthM;
  const max = Math.max(from, to) * piece.lengthM;
  const points = [pointAtDistance(piece.points, min)];
  let meters = 0;
  for (let i = 1; i < piece.points.length - 1; i++) {
    const a = piece.points[i - 1];
    const b = piece.points[i];
    meters += haversineDistance(a.lat, a.lon, b.lat, b.lon);
    if (meters > min && meters < max) points.push(b);
  }
  points.push(pointAtDistance(piece.points, max));
  return from > to ? points.reverse() : points;
}

/** Divide each street at every visit boundary so only actual overlap is marked as a repeat. */
export function manualVisitSlices(steps: readonly ManualDriveStep[]) {
  const cutsByPiece = new Map<string, Set<number>>();
  steps.forEach((step) => {
    const cuts = cutsByPiece.get(step.pieceId) ?? new Set<number>();
    stepBounds(step).forEach((value) => cuts.add(value));
    cutsByPiece.set(step.pieceId, cuts);
  });
  const sorted = new Map([...cutsByPiece].map(([key, cuts]) => [key, [...cuts].sort((a, b) => a - b)]));
  const counts = new Map<string, number>();
  return steps.flatMap((step, stepIndex) => {
    const [start, end] = stepBounds(step);
    const cuts = sorted.get(step.pieceId)!.filter((cut) => cut >= Math.min(start, end) && cut <= Math.max(start, end));
    if (step.reverse) cuts.reverse();
    return cuts.slice(1).map((to, i) => {
      const from = cuts[i];
      const key = `${step.pieceId}/${Math.min(from, to)}/${Math.max(from, to)}`;
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      return { pieceId: step.pieceId, from, to, count, key, stepIndex };
    });
  });
}

const REMAP_TOLERANCE_M = 0.05;

/** Re-express a route after cuts are inserted/removed, without finding a different path. */
export function remapManualRoute(
  before: RoadGraph,
  after: RoadGraph,
  steps: readonly ManualDriveStep[],
  start: ManualRoadPoint | null,
): { steps: ManualDriveStep[]; start: ManualRoadPoint | null } | null {
  const project = (point: { lat: number; lon: number }, piece: StreetPiece) =>
    projectOntoPolyline(point.lat, point.lon, piece.points);
  const almostEqual = (a: number, b: number) => Math.abs(a - b) <= REMAP_TOLERANCE_M;
  const ranges = new Map<string, { piece: StreetPiece; low: number; high: number }[]>();
  const piecesAlong = (old: StreetPiece) => {
    let result = ranges.get(old.id);
    if (result) return result;
    result = [];
    for (const index of after.piecesByWay.get(old.wayId) ?? []) {
      const piece = after.pieces[index];
      if (piece.fromNode === old.fromNode && piece.toNode === old.toNode && almostEqual(piece.lengthM, old.lengthM)) {
        result = [{ piece, low: 0, high: old.lengthM }];
        break;
      }
      if (!piece.lengthM) continue;
      const a = project(piece.points[0], old);
      const b = project(piece.points.at(-1)!, old);
      if (a.distanceM <= REMAP_TOLERANCE_M && b.distanceM <= REMAP_TOLERANCE_M &&
        b.alongM > a.alongM && almostEqual(b.alongM - a.alongM, piece.lengthM)) {
        result.push({ piece, low: a.alongM, high: b.alongM });
      } else {
        // When undo removes a cut, the old piece can be inside the new piece.
        const x = project(old.points[0], piece);
        const y = project(old.points.at(-1)!, piece);
        if (x.distanceM <= REMAP_TOLERANCE_M && y.distanceM <= REMAP_TOLERANCE_M &&
          y.alongM > x.alongM && almostEqual(y.alongM - x.alongM, old.lengthM)) {
          result.push({ piece, low: -x.alongM, high: piece.lengthM - x.alongM });
        }
      }
    }
    result.sort((a, b) => a.low - b.low);
    ranges.set(old.id, result);
    return result;
  };
  const fraction = (meters: number, low: number, high: number) => {
    if (meters <= low + 0.00001) return 0;
    if (meters >= high - 0.00001) return 1;
    return Math.round((meters - low) / (high - low) * 1e8) / 1e8;
  };
  const remapped: ManualDriveStep[] = [];
  for (const step of steps) {
    const old = before.getPiece(step.pieceId);
    if (!old) return null;
    const [from, to] = stepBounds(step).map((value) => value * old.lengthM);
    const min = Math.min(from, to);
    const max = Math.max(from, to);
    const next: ManualDriveStep[] = [];
    let cursor = min;
    for (const { piece, low, high } of piecesAlong(old)) {
      if (high <= cursor || low >= max) continue;
      if (low > cursor && !almostEqual(low, cursor)) return null;
      const a = fraction(cursor, low, high);
      const b = fraction(Math.min(high, max), low, high);
      if (a !== b) {
        if (!after.arcAllowed(forwardArc(piece.index) + Number(step.reverse))) return null;
        const unchanged = (high - low) === old.lengthM && low === 0;
        next.push(unchanged && piece.id === step.pieceId
          ? { ...step } : { pieceId: piece.id, reverse: step.reverse, from: step.reverse ? b : a, to: step.reverse ? a : b });
      }
      cursor = Math.min(high, max);
    }
    if (!next.length || !almostEqual(cursor, max)) return null;
    if (step.reverse) next.reverse();
    next.forEach((part, index) => {
      const endOfLeg = index === next.length - 1 ? step.endOfLeg : false;
      remapped.push(endOfLeg === undefined ? part : { ...part, endOfLeg });
    });
  }
  if (remapped.length) return { steps: remapped, start: stepPoint(remapped[0], 'start') };
  if (!start) return { steps: [], start: null };
  const old = before.getPiece(start.pieceId);
  if (!old) return null;
  const meters = start.fraction * old.lengthM;
  const match = piecesAlong(old).find(({ low, high }) => low <= meters + 0.00001 && high >= meters - 0.00001);
  return match ? { steps: [], start: { pieceId: match.piece.id, fraction: fraction(meters, match.low, match.high) } } : null;
}
