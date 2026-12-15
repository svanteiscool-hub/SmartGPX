import { bearing, haversineDistance } from './geoUtils';
import type { RoadWay } from './osmRoadWays';

export interface LatLon {
  lat: number;
  lon: number;
}

/** A stretch of street between two intersections (or dead ends). */
export interface StreetPiece {
  /** Stable across reloads and edits: `${wayId}:${fromNode}` */
  id: string;
  index: number;
  wayId: number;
  fromNode: number;
  toNode: number;
  /** Geometry from `fromNode` to `toNode`. */
  points: LatLon[];
  /** Node id per point (parallel to `points`). */
  nodes: number[];
  /** Drawn in the editor (negative way id), not from the map. */
  custom: boolean;
  lengthM: number;
  travelSeconds: number;
  name?: string;
  /** 1 = only fromNode→toNode, -1 = only toNode→fromNode, 0 = both. */
  oneway: -1 | 0 | 1;
}

/**
 * Directed travel along a piece. Arc `2*i` goes fromNode→toNode,
 * arc `2*i+1` goes toNode→fromNode.
 */
export function arcPiece(arc: number): number {
  return arc >> 1;
}

export function arcReverse(arc: number): number {
  return arc ^ 1;
}

export function forwardArc(pieceIndex: number): number {
  return pieceIndex * 2;
}

const GRID_DEG = 0.002;
const DEFAULT_ROAD_SPEED_KPH: Record<string, number> = {
  motorway: 80, trunk: 70, primary: 55, secondary: 45, tertiary: 40,
  motorway_link: 45, trunk_link: 40, primary_link: 35, secondary_link: 30, tertiary_link: 25,
  residential: 30, living_street: 10, service: 15, unclassified: 30,
};

function travelSeconds(way: RoadWay, lengthM: number): number {
  const speed = way.maxspeedKph && way.maxspeedKph > 0
    ? way.maxspeedKph
    : DEFAULT_ROAD_SPEED_KPH[way.highway ?? ''] ?? (way.id < 0 ? 20 : 30);
  return lengthM * 3.6 / Math.min(speed, 80);
}

export class RoadGraph {
  readonly pieces: StreetPiece[] = [];
  readonly nodeCoords = new Map<number, LatLon>();
  /** Outgoing arcs per node, ignoring one-way rules. */
  private readonly incident = new Map<number, number[]>();
  private readonly grid = new Map<string, number[]>();
  private readonly pieceById = new Map<string, number>();
  readonly piecesByWay = new Map<number, number[]>();

  /** `forcedVertices`: extra nodes where a street is split (editor cuts). */
  constructor(ways: RoadWay[], forcedVertices: ReadonlySet<number> = new Set()) {
    const useCount = new Map<number, number>();
    for (const way of ways) {
      if (!way.nodes) continue;
      way.nodes.forEach((node, i) => {
        const isEnd = i === 0 || i === way.nodes!.length - 1;
        useCount.set(node, (useCount.get(node) ?? 0) + (isEnd ? 2 : 1));
      });
    }

    for (const way of ways) {
      const nodes = way.nodes;
      if (!nodes) continue;
      let start = 0;
      for (let i = 1; i < nodes.length; i++) {
        const isVertex =
          i === nodes.length - 1 ||
          (useCount.get(nodes[i]) ?? 0) >= 2 ||
          forcedVertices.has(nodes[i]);
        if (!isVertex) continue;
        this.addPiece(way, start, i);
        start = i;
      }
    }
  }

  private addPiece(way: RoadWay, from: number, to: number): void {
    const nodes = way.nodes!;
    const points = way.points.slice(from, to + 1).map((p) => ({ lat: p.lat, lon: p.lon }));
    let lengthM = 0;
    for (let i = 1; i < points.length; i++) {
      lengthM += haversineDistance(points[i - 1].lat, points[i - 1].lon, points[i].lat, points[i].lon);
    }
    if (lengthM < 0.5 && nodes[from] === nodes[to]) return;

    const index = this.pieces.length;
    let id = `${way.id}:${nodes[from]}`;
    // A way that passes the same node twice (loop) needs a unique id.
    if (this.pieceById.has(id)) id = `${id}:${from}`;
    const piece: StreetPiece = {
      id,
      index,
      wayId: way.id,
      fromNode: nodes[from],
      toNode: nodes[to],
      points,
      nodes: nodes.slice(from, to + 1),
      custom: way.id < 0,
      lengthM,
      travelSeconds: travelSeconds(way, lengthM),
      name: way.name,
      oneway: way.oneway ?? 0,
    };
    this.pieces.push(piece);
    this.pieceById.set(piece.id, index);
    const onWay = this.piecesByWay.get(way.id);
    if (onWay) onWay.push(index);
    else this.piecesByWay.set(way.id, [index]);
    this.nodeCoords.set(piece.fromNode, points[0]);
    this.nodeCoords.set(piece.toNode, points[points.length - 1]);

    this.pushIncident(piece.fromNode, forwardArc(index));
    this.pushIncident(piece.toNode, forwardArc(index) + 1);

    const cells = new Set<string>();
    for (const p of points) cells.add(cellKey(p.lat, p.lon));
    for (let i = 1; i < points.length; i++) {
      const mid = {
        lat: (points[i - 1].lat + points[i].lat) / 2,
        lon: (points[i - 1].lon + points[i].lon) / 2,
      };
      cells.add(cellKey(mid.lat, mid.lon));
    }
    for (const key of cells) {
      const list = this.grid.get(key);
      if (list) list.push(index);
      else this.grid.set(key, [index]);
    }
  }

  private pushIncident(node: number, arc: number): void {
    const list = this.incident.get(node);
    if (list) list.push(arc);
    else this.incident.set(node, [arc]);
  }

  getPiece(id: string): StreetPiece | undefined {
    const index = this.pieceById.get(id);
    return index === undefined ? undefined : this.pieces[index];
  }

  /** Is driving this arc allowed by one-way rules? */
  arcAllowed(arc: number): boolean {
    const piece = this.pieces[arcPiece(arc)];
    if (piece.oneway === 0) return true;
    const forward = (arc & 1) === 0;
    return piece.oneway === 1 ? forward : !forward;
  }

  arcStart(arc: number): number {
    const piece = this.pieces[arcPiece(arc)];
    return arc & 1 ? piece.toNode : piece.fromNode;
  }

  arcEnd(arc: number): number {
    const piece = this.pieces[arcPiece(arc)];
    return arc & 1 ? piece.fromNode : piece.toNode;
  }

  /** Points along the arc in driving order. */
  arcPoints(arc: number): LatLon[] {
    const points = this.pieces[arcPiece(arc)].points;
    return arc & 1 ? [...points].reverse() : points;
  }

  /** Heading when leaving the arc's start node. */
  arcStartBearing(arc: number): number {
    const pts = this.arcPoints(arc);
    const b = pointAtDistance(pts, 12);
    return bearing(pts[0].lat, pts[0].lon, b.lat, b.lon);
  }

  /** Heading when arriving at the arc's end node. */
  arcEndBearing(arc: number): number {
    const pts = this.arcPoints(arc);
    const reversed = [...pts].reverse();
    const a = pointAtDistance(reversed, 12);
    const end = pts[pts.length - 1];
    return bearing(a.lat, a.lon, end.lat, end.lon);
  }

  /** All arcs leaving a node (one-way rules not applied). */
  outgoingArcs(node: number): number[] {
    return this.incident.get(node) ?? [];
  }

  /** Nearest piece to a point, within maxM meters. */
  nearestPiece(lat: number, lon: number, maxM: number): StreetPiece | null {
    let best: StreetPiece | null = null;
    let bestDist = maxM;
    const span = Math.max(1, Math.ceil(maxM / 111_000 / GRID_DEG));
    const cx = Math.floor(lat / GRID_DEG);
    const cy = Math.floor(lon / GRID_DEG);
    const seen = new Set<number>();
    for (let dx = -span; dx <= span; dx++) {
      for (let dy = -span; dy <= span; dy++) {
        for (const index of this.grid.get(`${cx + dx}:${cy + dy}`) ?? []) {
          if (seen.has(index)) continue;
          seen.add(index);
          const d = distanceToPolyline(lat, lon, this.pieces[index].points);
          if (d < bestDist) {
            bestDist = d;
            best = this.pieces[index];
          }
        }
      }
    }
    return best;
  }

  /**
   * Shortest legal drive (respecting one-way) from any of `sources` to the
   * first node accepted by `isTarget`. Returns the arcs, or null.
   */
  shortestPath(
    sources: Iterable<number>,
    isTarget: (node: number) => boolean,
    allowArc: (arc: number) => boolean = () => true,
    arcCost: (arc: number) => number = (arc) => this.pieces[arcPiece(arc)].lengthM,
  ): { arcs: number[]; endNode: number; startNode: number } | null {
    const dist = new Map<number, number>();
    const via = new Map<number, number>();
    const heap = new MinHeap();
    for (const s of sources) {
      dist.set(s, 0);
      heap.push(0, s);
    }

    while (heap.size > 0) {
      const [d, node] = heap.pop()!;
      if (d > (dist.get(node) ?? Infinity)) continue;
      if (isTarget(node)) {
        const arcs: number[] = [];
        let cur = node;
        while (via.has(cur)) {
          const arc = via.get(cur)!;
          arcs.push(arc);
          cur = this.arcStart(arc);
        }
        arcs.reverse();
        return { arcs, endNode: node, startNode: cur };
      }
      for (const arc of this.outgoingArcs(node)) {
        if (!this.arcAllowed(arc) || !allowArc(arc)) continue;
        const next = this.arcEnd(arc);
        const nd = d + arcCost(arc);
        if (nd < (dist.get(next) ?? Infinity)) {
          dist.set(next, nd);
          via.set(next, arc);
          heap.push(nd, next);
        }
      }
    }
    return null;
  }

  /** Estimated quickest one-way-aware transfer. Does not change pickup routing. */
  fastestPath(start: number, isTarget: (node: number) => boolean) {
    return this.shortestPath([start], isTarget, undefined, (arc) => this.pieces[arcPiece(arc)].travelSeconds);
  }
}

function cellKey(lat: number, lon: number): string {
  return `${Math.floor(lat / GRID_DEG)}:${Math.floor(lon / GRID_DEG)}`;
}

/** Closest point on a polyline and how far along it lies (meters). */
export function projectOntoPolyline(
  lat: number,
  lon: number,
  points: LatLon[],
): { lat: number; lon: number; alongM: number; distanceM: number } {
  const cosLat = Math.cos((lat * Math.PI) / 180);
  let best = { lat: points[0].lat, lon: points[0].lon, alongM: 0, distanceM: Infinity };
  let travelled = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const segM = haversineDistance(a.lat, a.lon, b.lat, b.lon);
    const dx = (b.lon - a.lon) * cosLat;
    const dy = b.lat - a.lat;
    const lenSq = dx * dx + dy * dy;
    const t =
      lenSq === 0
        ? 0
        : Math.max(0, Math.min(1, (((lon - a.lon) * cosLat) * dx + (lat - a.lat) * dy) / lenSq));
    const p = { lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t };
    const d = haversineDistance(lat, lon, p.lat, p.lon);
    if (d < best.distanceM) best = { ...p, alongM: travelled + segM * t, distanceM: d };
    travelled += segM;
  }
  return best;
}

export function pointAtDistance(points: LatLon[], meters: number): LatLon {
  let travelled = 0;
  for (let i = 1; i < points.length; i++) {
    const seg = haversineDistance(points[i - 1].lat, points[i - 1].lon, points[i].lat, points[i].lon);
    if (travelled + seg >= meters && seg > 0) {
      const t = (meters - travelled) / seg;
      return {
        lat: points[i - 1].lat + (points[i].lat - points[i - 1].lat) * t,
        lon: points[i - 1].lon + (points[i].lon - points[i - 1].lon) * t,
      };
    }
    travelled += seg;
  }
  return points[points.length - 1];
}

export function distanceToPolyline(lat: number, lon: number, points: LatLon[]): number {
  const cosLat = Math.cos((lat * Math.PI) / 180);
  let best = Infinity;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const ax = (a.lon - lon) * cosLat;
    const ay = a.lat - lat;
    const bx = (b.lon - lon) * cosLat;
    const by = b.lat - lat;
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    const t = lenSq === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / lenSq));
    const px = ax + t * dx;
    const py = ay + t * dy;
    const d = Math.sqrt(px * px + py * py) * 111_320;
    if (d < best) best = d;
  }
  return best;
}

class MinHeap {
  private items: Array<[number, number]> = [];

  get size(): number {
    return this.items.length;
  }

  push(priority: number, value: number): void {
    const items = this.items;
    items.push([priority, value]);
    let i = items.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (items[parent][0] <= items[i][0]) break;
      [items[parent], items[i]] = [items[i], items[parent]];
      i = parent;
    }
  }

  pop(): [number, number] | undefined {
    const items = this.items;
    if (items.length === 0) return undefined;
    const top = items[0];
    const last = items.pop()!;
    if (items.length > 0) {
      items[0] = last;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let smallest = i;
        if (l < items.length && items[l][0] < items[smallest][0]) smallest = l;
        if (r < items.length && items[r][0] < items[smallest][0]) smallest = r;
        if (smallest === i) break;
        [items[smallest], items[i]] = [items[i], items[smallest]];
        i = smallest;
      }
    }
    return top;
  }
}
