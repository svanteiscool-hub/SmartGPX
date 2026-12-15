import type { RoutePoint } from '../types';
import {
  ROAD_SNAP_MAX_M,
  type RoadSnapIndex,
  type RoadWay,
} from './editorRoadSnap';
import { haversineDistance } from './geoUtils';
import { sampleTrackForMatching } from './mapMatch';

const SNAP_MAX_M = Math.max(ROAD_SNAP_MAX_M, 45);
const SAMPLE_M = 8;
const EDGE_HYSTERESIS_M = 5;
const NODE_MERGE_M = 2.5;

type NodeKey = string;

interface SnapHit {
  wayId: number;
  segIndex: number;
  t: number;
  alongWayM: number;
  distanceM: number;
  lat: number;
  lon: number;
}

interface GraphNode {
  lat: number;
  lon: number;
}

interface GraphLink {
  to: NodeKey;
  lengthM: number;
}

interface RoadGraph {
  nodes: Map<NodeKey, GraphNode>;
  links: Map<NodeKey, GraphLink[]>;
  canonical: Map<NodeKey, NodeKey>;
}

function q(n: number): number {
  return Math.round(n * 1e7) / 1e7;
}

function nodeKey(lat: number, lon: number): NodeKey {
  return `${q(lat)},${q(lon)}`;
}

function alongDistances(way: RoadWay): number[] {
  const d = [0];
  for (let i = 1; i < way.points.length; i++) {
    const a = way.points[i - 1];
    const b = way.points[i];
    d.push(d[i - 1] + haversineDistance(a.lat, a.lon, b.lat, b.lon));
  }
  return d;
}

function pointAtAlong(way: RoadWay, alongM: number): RoutePoint {
  const dists = alongDistances(way);
  const total = dists[dists.length - 1] ?? 0;
  const target = Math.max(0, Math.min(alongM, total));
  for (let i = 0; i < way.points.length - 1; i++) {
    if (target <= dists[i + 1] || i === way.points.length - 2) {
      const span = dists[i + 1] - dists[i];
      const t = span > 1e-9 ? (target - dists[i]) / span : 0;
      const a = way.points[i];
      const b = way.points[i + 1];
      // Prefer exact OSM nodes when very close — keeps both directions identical
      if (t <= 0.02) {
        return { lat: q(a.lat), lon: q(a.lon), osmWayId: way.id };
      }
      if (t >= 0.98) {
        return { lat: q(b.lat), lon: q(b.lon), osmWayId: way.id };
      }
      return {
        lat: q(a.lat + (b.lat - a.lat) * t),
        lon: q(a.lon + (b.lon - a.lon) * t),
        osmWayId: way.id,
      };
    }
  }
  const last = way.points[way.points.length - 1];
  return { lat: q(last.lat), lon: q(last.lon), osmWayId: way.id };
}

/**
 * Follow the OSM way centerline between two along-way distances,
 * including every intermediate road node (curves, not chords).
 */
function pathAlongWay(
  way: RoadWay,
  fromAlongM: number,
  toAlongM: number,
): RoutePoint[] {
  if (Math.abs(toAlongM - fromAlongM) < 0.25) {
    return [pointAtAlong(way, toAlongM)];
  }

  const dists = alongDistances(way);
  const forward = toAlongM >= fromAlongM;
  const lo = Math.min(fromAlongM, toAlongM);
  const hi = Math.max(fromAlongM, toAlongM);
  const out: RoutePoint[] = [pointAtAlong(way, fromAlongM)];

  const pushNode = (i: number) => {
    const d = dists[i];
    if (d <= lo + 0.15 || d >= hi - 0.15) return;
    const n = way.points[i];
    out.push({ lat: q(n.lat), lon: q(n.lon), osmWayId: way.id });
  };

  if (forward) {
    for (let i = 0; i < way.points.length; i++) pushNode(i);
  } else {
    for (let i = way.points.length - 1; i >= 0; i--) pushNode(i);
  }

  out.push(pointAtAlong(way, toAlongM));
  return out;
}

function projectOnWay(
  way: RoadWay,
  lat: number,
  lon: number,
  maxM: number,
): SnapHit | null {
  const dists = alongDistances(way);
  let best: SnapHit | null = null;
  for (let i = 0; i < way.points.length - 1; i++) {
    const a = way.points[i];
    const b = way.points[i + 1];
    const dx = b.lon - a.lon;
    const dy = b.lat - a.lat;
    const lenSq = dx * dx + dy * dy;
    const t =
      lenSq === 0
        ? 0
        : Math.max(
            0,
            Math.min(1, ((lon - a.lon) * dx + (lat - a.lat) * dy) / lenSq),
          );
    const plat = a.lat + t * dy;
    const plon = a.lon + t * dx;
    const distanceM = haversineDistance(lat, lon, plat, plon);
    if (distanceM > maxM) continue;
    if (!best || distanceM < best.distanceM) {
      best = {
        wayId: way.id,
        segIndex: i,
        t,
        alongWayM: dists[i] + t * (dists[i + 1] - dists[i]),
        distanceM,
        lat: plat,
        lon: plon,
      };
    }
  }
  return best;
}

function nearestSnap(
  snapIndex: RoadSnapIndex,
  lat: number,
  lon: number,
  preferWayId: number | null,
): SnapHit | null {
  let best: SnapHit | null = null;

  for (const way of snapIndex.getWays()) {
    let near = false;
    for (const p of way.points) {
      if (Math.abs(p.lat - lat) < 0.004 && Math.abs(p.lon - lon) < 0.004) {
        near = true;
        break;
      }
    }
    if (!near) continue;
    const hit = projectOnWay(way, lat, lon, SNAP_MAX_M);
    if (!hit) continue;
    if (!best || hit.distanceM < best.distanceM) best = hit;
  }

  if (!best) return null;

  if (preferWayId !== null && preferWayId !== best.wayId) {
    const preferWay = snapIndex.getWay(preferWayId);
    if (preferWay) {
      const kept = projectOnWay(preferWay, lat, lon, SNAP_MAX_M + 6);
      if (kept && kept.distanceM <= best.distanceM + EDGE_HYSTERESIS_M) {
        return kept;
      }
    }
  }

  return best;
}

function buildGraph(ways: RoadWay[]): RoadGraph {
  const nodes = new Map<NodeKey, GraphNode>();
  const raw = new Map<NodeKey, GraphLink[]>();

  const link = (a: NodeKey, b: NodeKey, lengthM: number) => {
    if (a === b) return;
    const list = raw.get(a) ?? [];
    if (!list.some((e) => e.to === b)) {
      list.push({ to: b, lengthM });
      raw.set(a, list);
    }
  };

  for (const way of ways) {
    for (const p of way.points) {
      const k = nodeKey(p.lat, p.lon);
      if (!nodes.has(k)) nodes.set(k, { lat: q(p.lat), lon: q(p.lon) });
    }
    for (let i = 0; i < way.points.length - 1; i++) {
      const a = way.points[i];
      const b = way.points[i + 1];
      const ka = nodeKey(a.lat, a.lon);
      const kb = nodeKey(b.lat, b.lon);
      const len = haversineDistance(a.lat, a.lon, b.lat, b.lon);
      link(ka, kb, len);
      link(kb, ka, len);
    }
  }

  const keys = [...nodes.keys()];
  const parent = new Map<NodeKey, NodeKey>();
  const find = (k: NodeKey): NodeKey => {
    let p = parent.get(k) ?? k;
    while ((parent.get(p) ?? p) !== p) p = parent.get(p)!;
    parent.set(k, p);
    return p;
  };
  for (const k of keys) parent.set(k, k);

  const buckets = new Map<string, NodeKey[]>();
  for (const k of keys) {
    const n = nodes.get(k)!;
    const bk = `${Math.round(n.lat * 5000)},${Math.round(n.lon * 5000)}`;
    const list = buckets.get(bk) ?? [];
    list.push(k);
    buckets.set(bk, list);
  }
  for (const group of buckets.values()) {
    for (let i = 0; i < group.length; i++) {
      const a = nodes.get(group[i])!;
      for (let j = i + 1; j < group.length; j++) {
        const b = nodes.get(group[j])!;
        if (haversineDistance(a.lat, a.lon, b.lat, b.lon) <= NODE_MERGE_M) {
          const ra = find(group[i]);
          const rb = find(group[j]);
          if (ra !== rb) parent.set(ra, rb);
        }
      }
    }
  }

  const canonical = new Map<NodeKey, NodeKey>();
  const mergedNodes = new Map<NodeKey, GraphNode>();
  for (const k of keys) {
    const root = find(k);
    canonical.set(k, root);
    if (!mergedNodes.has(root)) mergedNodes.set(root, nodes.get(root)!);
  }

  const links = new Map<NodeKey, GraphLink[]>();
  for (const [from, list] of raw) {
    const rf = find(from);
    for (const e of list) {
      const rt = find(e.to);
      if (rf === rt) continue;
      const a = mergedNodes.get(rf)!;
      const b = mergedNodes.get(rt)!;
      const len = haversineDistance(a.lat, a.lon, b.lat, b.lon) || e.lengthM;
      const out = links.get(rf) ?? [];
      if (!out.some((x) => x.to === rt)) {
        out.push({ to: rt, lengthM: len });
        links.set(rf, out);
      }
    }
  }

  return { nodes: mergedNodes, links, canonical };
}

function canon(graph: RoadGraph, lat: number, lon: number): NodeKey {
  const k = nodeKey(lat, lon);
  return graph.canonical.get(k) ?? k;
}

function nearestNode(
  graph: RoadGraph,
  lat: number,
  lon: number,
  maxM: number,
): NodeKey | null {
  let best: NodeKey | null = null;
  let bestD = Infinity;
  for (const [k, n] of graph.nodes) {
    const d = haversineDistance(lat, lon, n.lat, n.lon);
    if (d < bestD) {
      bestD = d;
      best = k;
    }
  }
  return best && bestD <= maxM ? best : null;
}

function shortestPath(
  graph: RoadGraph,
  start: NodeKey,
  goal: NodeKey,
  maxM = 140,
): NodeKey[] | null {
  if (start === goal) return [start];
  const dist = new Map<NodeKey, number>([[start, 0]]);
  const prev = new Map<NodeKey, NodeKey>();
  const seen = new Set<NodeKey>();

  while (true) {
    let u: NodeKey | null = null;
    let best = Infinity;
    for (const [k, d] of dist) {
      if (seen.has(k)) continue;
      if (d < best) {
        best = d;
        u = k;
      }
    }
    if (u === null || best > maxM) return null;
    if (u === goal) break;
    seen.add(u);
    for (const e of graph.links.get(u) ?? []) {
      if (seen.has(e.to)) continue;
      const next = best + e.lengthM;
      if (next > maxM) continue;
      if (next < (dist.get(e.to) ?? Infinity)) {
        dist.set(e.to, next);
        prev.set(e.to, u);
      }
    }
  }

  const path = [goal];
  let cur = goal;
  while (cur !== start) {
    const p = prev.get(cur);
    if (!p) return null;
    path.push(p);
    cur = p;
  }
  path.reverse();
  return path;
}

function appendUnique(out: RoutePoint[], pts: RoutePoint[]): void {
  for (const p of pts) {
    const last = out[out.length - 1];
    if (last && last.lat === p.lat && last.lon === p.lon) continue;
    if (last && haversineDistance(last.lat, last.lon, p.lat, p.lon) < 0.35) {
      out[out.length - 1] = p;
      continue;
    }
    out.push(p);
  }
}

function polylineLengthM(pts: RoutePoint[]): number {
  let len = 0;
  for (let i = 1; i < pts.length; i++) {
    len += haversineDistance(
      pts[i - 1].lat,
      pts[i - 1].lon,
      pts[i].lat,
      pts[i].lon,
    );
  }
  return len;
}

/** Accept road-fill only when it is a modest curve, not a block-long detour. */
function isPlausibleRoadFill(pathLenM: number, directM: number): boolean {
  return pathLenM <= directM * 2.4 + 28;
}

function pathFromGraph(
  graph: RoadGraph,
  fromLat: number,
  fromLon: number,
  toLat: number,
  toLon: number,
  wayId?: number,
): RoutePoint[] | null {
  const start =
    nearestNode(graph, fromLat, fromLon, 45) ??
    canon(graph, fromLat, fromLon);
  const goal =
    nearestNode(graph, toLat, toLon, 45) ?? canon(graph, toLat, toLon);
  if (!graph.nodes.has(start) || !graph.nodes.has(goal)) return null;

  const keys = shortestPath(graph, start, goal, 500);
  if (!keys || keys.length === 0) return null;

  let pathLen = 0;
  for (let i = 1; i < keys.length; i++) {
    const a = graph.nodes.get(keys[i - 1])!;
    const b = graph.nodes.get(keys[i])!;
    pathLen += haversineDistance(a.lat, a.lon, b.lat, b.lon);
  }
  const chord = haversineDistance(fromLat, fromLon, toLat, toLon);
  // Reject absurd detours, but allow normal curves
  if (pathLen > Math.max(300, chord * 8 + 50)) return null;

  return keys.map((k) => {
    const n = graph.nodes.get(k)!;
    return { lat: n.lat, lon: n.lon, osmWayId: wayId };
  });
}

/**
 * Build a road-following centerline from GPS/OSRM points.
 * Same-way stretches include every OSM curve node (no chords).
 * Way changes bridge through intersection nodes on the road graph.
 */
export function collapseTrackToRoadCenterline(
  points: RoutePoint[],
  snapIndex: RoadSnapIndex,
):
  | { ok: true; points: RoutePoint[] }
  | { ok: false; points: RoutePoint[]; error: string } {
  if (points.length < 2) {
    return { ok: false, points: [...points], error: 'Need at least 2 points' };
  }
  if (!snapIndex.hasRoads) {
    return {
      ok: false,
      points: [...points],
      error: 'Road data not loaded yet',
    };
  }

  const sampled = sampleTrackForMatching(points, SAMPLE_M);
  const hits: SnapHit[] = [];
  let preferWay: number | null = null;

  for (const p of sampled) {
    const hit = nearestSnap(snapIndex, p.lat, p.lon, preferWay);
    if (!hit) continue;
    const last = hits[hits.length - 1];
    if (
      last &&
      last.wayId === hit.wayId &&
      Math.abs(last.alongWayM - hit.alongWayM) < 1.5
    ) {
      continue;
    }
    hits.push(hit);
    preferWay = hit.wayId;
  }

  if (hits.length < 2) {
    return {
      ok: false,
      points: [...points],
      error: 'Could not snap enough points to roads',
    };
  }

  const graph = buildGraph(snapIndex.getWays());
  const out: RoutePoint[] = [];

  for (let i = 0; i < hits.length; i++) {
    const cur = hits[i];
    const way = snapIndex.getWay(cur.wayId);
    if (!way) continue;

    if (out.length === 0) {
      appendUnique(out, [pointAtAlong(way, cur.alongWayM)]);
      continue;
    }

    const prev = hits[i - 1];
    const directM = haversineDistance(prev.lat, prev.lon, cur.lat, cur.lon);

    if (prev.wayId === cur.wayId) {
      const along = pathAlongWay(way, prev.alongWayM, cur.alongWayM);
      const alongLen = polylineLengthM(along);
      // Reject wrong-end jumps on long ways (dual carriage / noisy GPS)
      if (isPlausibleRoadFill(alongLen, Math.max(directM, 1))) {
        appendUnique(out, along);
      } else {
        appendUnique(out, [pointAtAlong(way, cur.alongWayM)]);
      }
      continue;
    }

    // Different streets: follow the road graph through the intersection
    const via = pathFromGraph(
      graph,
      prev.lat,
      prev.lon,
      cur.lat,
      cur.lon,
      cur.wayId,
    );
    if (via && via.length >= 2) {
      const viaLen = polylineLengthM(via);
      if (isPlausibleRoadFill(viaLen, Math.max(directM, 1))) {
        appendUnique(out, via);
        continue;
      }
    }

    // Fallback: place on the new way — do not invent long end-of-way runs
    appendUnique(out, [pointAtAlong(way, cur.alongWayM)]);
  }

  if (out.length < 2) {
    return {
      ok: false,
      points: [...points],
      error: 'Centerline path too short',
    };
  }

  return { ok: true, points: out };
}

/**
 * If two consecutive points skip a curve, replace the chord with the
 * street-graph path (all OSM nodes along the roads).
 */
export function repairPolylineChords(
  points: RoutePoint[],
  snapIndex: RoadSnapIndex,
  minChordM = 8,
): RoutePoint[] {
  if (points.length < 2 || !snapIndex.hasRoads) return points;

  const graph = buildGraph(snapIndex.getWays());
  const out: RoutePoint[] = [{ ...points[0] }];

  for (let i = 1; i < points.length; i++) {
    const from = out[out.length - 1];
    const to = points[i];
    const chord = haversineDistance(from.lat, from.lon, to.lat, to.lon);
    if (chord < 0.4) continue;

    if (chord >= minChordM) {
      // Prefer same-way centerline if both snaps land on one street
      const a = nearestSnap(snapIndex, from.lat, from.lon, null);
      const b = nearestSnap(snapIndex, to.lat, to.lon, a?.wayId ?? null);
      if (a && b && a.wayId === b.wayId) {
        const way = snapIndex.getWay(a.wayId);
        if (way) {
          const along = pathAlongWay(way, a.alongWayM, b.alongWayM);
          const alongLen = polylineLengthM(along);
          if (
            alongLen > chord * 1.05 &&
            isPlausibleRoadFill(alongLen, chord)
          ) {
            appendUnique(out, along.slice(1));
            continue;
          }
        }
      }

      const via = pathFromGraph(graph, from.lat, from.lon, to.lat, to.lon);
      if (via && via.length >= 3) {
        const pathLen = polylineLengthM(via);
        if (pathLen > chord * 1.05 + 1 && isPlausibleRoadFill(pathLen, chord)) {
          appendUnique(out, via.slice(1));
          continue;
        }
      }
    }

    appendUnique(out, [{ lat: q(to.lat), lon: q(to.lon), osmWayId: to.osmWayId }]);
  }

  return out;
}
