import { arcPiece, pointAtDistance, type LatLon, type RoadGraph, type StreetPiece } from './roadGraph';

export const SHORT_ROAD_GAP_M = 35;

interface RoadSpan {
  pieceId: string;
  from: number;
  to: number;
}

interface Part {
  piece: StreetPiece;
  from: number;
  to: number;
}

const EPSILON_M = 0.001;

function partPoints(part: Part): LatLon[] {
  const start = pointAtDistance(part.piece.points, part.from);
  const end = pointAtDistance(part.piece.points, part.to);
  if (Math.abs(part.to - part.from) < 0.5) return [start, end];
  const mid = pointAtDistance(part.piece.points, (part.from + part.to) / 2);
  return [start, mid, end];
}

/**
 * Find short, truly unselected intervals bracketed by selections on the same road.
 * Fractions support both whole Auto pieces and Manual partial visits. This is
 * display-only: the selected intervals and the routable graph are not edited.
 */
export function shortRoadSelectionGaps(graph: RoadGraph, spans: Iterable<RoadSpan>) {
  const intervals = new Map<number, [number, number][]>();
  for (const { pieceId, from, to } of spans) {
    const piece = graph.getPiece(pieceId);
    if (!piece?.lengthM || from === to) continue;
    const range: [number, number] = [Math.min(from, to) * piece.lengthM, Math.max(from, to) * piece.lengthM];
    const existing = intervals.get(piece.index);
    if (existing) existing.push(range);
    else intervals.set(piece.index, [range]);
  }

  const gaps: { center: LatLon; lengthM: number; points: LatLon[] }[] = [];
  const found = new Set<string>();
  function add(parts: Part[], first: string, last: string) {
    const lengthM = parts.reduce((sum, p) => sum + Math.abs(p.to - p.from), 0);
    if (lengthM <= EPSILON_M || lengthM > SHORT_ROAD_GAP_M) return;
    const key = first < last ? `${first}/${last}` : `${last}/${first}`;
    if (found.has(key)) return;
    found.add(key);
    const points = parts.flatMap(partPoints);
    let remaining = lengthM / 2;
    for (const part of parts) {
      const length = Math.abs(part.to - part.from);
      if (remaining <= length) {
        const meters = part.from + Math.sign(part.to - part.from) * remaining;
        gaps.push({ center: pointAtDistance(part.piece.points, meters), lengthM, points });
        return;
      }
      remaining -= length;
    }
  }

  for (const [index, ranges] of intervals) {
    ranges.sort((a, b) => a[0] - b[0]);
    const piece = graph.pieces[index];
    const merged: [number, number][] = [];
    for (const range of ranges) {
      const previous = merged.at(-1);
      if (previous && range[0] - previous[1] <= EPSILON_M) previous[1] = Math.max(previous[1], range[1]);
      else merged.push(range);
    }
    intervals.set(index, merged);
    for (let i = 1; i < merged.length; i++) {
      const from = merged[i - 1][1];
      const to = merged[i][0];
      add([{ piece, from, to }], `${index}:${from}`, `${index}:${to}`);
    }
  }

  const streetName = (piece: StreetPiece) => !piece.custom && piece.name?.trim().toLowerCase();
  for (const [index, covered] of intervals) {
    const seed = graph.pieces[index];
    for (const forward of [false, true]) {
      const start = forward ? covered.at(-1)![1] : covered[0][0];
      const exit = forward ? seed.lengthM : 0;
      const parts: Part[] = [{ piece: seed, from: start, to: exit }];
      let length = Math.abs(exit - start);
      let current = seed;
      let node = forward ? seed.toNode : seed.fromNode;
      const seen = new Set([index]);
      while (length <= SHORT_ROAD_GAP_M) {
        const candidates = graph.outgoingArcs(node).filter((arc) => arcPiece(arc) !== current.index);
        const sameWay = candidates.filter((arc) => graph.pieces[arcPiece(arc)].wayId === current.wayId);
        const name = streetName(current);
        const next = candidates.length === 1 ? candidates : sameWay.length || !name
          ? sameWay : candidates.filter((arc) => streetName(graph.pieces[arcPiece(arc)]) === name);
        // Never guess a continuation at a branch, or join nearby but disconnected roads.
        if (next.length !== 1) break;
        const arc = next[0];
        const piece = graph.pieces[arcPiece(arc)];
        if (seen.has(piece.index)) break;
        seen.add(piece.index);
        const reverse = !!(arc & 1);
        const entry = reverse ? piece.lengthM : 0;
        const ranges = intervals.get(piece.index);
        const end = ranges
          ? reverse ? ranges.at(-1)![1] : ranges[0][0]
          : reverse ? 0 : piece.lengthM;
        parts.push({ piece, from: entry, to: end });
        if (ranges) {
          add(parts, `${index}:${start}`, `${piece.index}:${end}`);
          break;
        }
        length += Math.abs(end - entry);
        current = piece;
        node = graph.arcEnd(arc);
      }
    }
  }
  return gaps;
}
