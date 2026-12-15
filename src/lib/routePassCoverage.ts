import type { RoutePoint } from '../types';
import { bearing, haversineDistance } from './geoUtils';
import { ROUTE_COLORS } from './palette';

/** Undriven / still ahead on the shared centerline */
export const PASS_COLOR_UNDRIVEN = ROUTE_COLORS.fullDim;
/** Driven once (one side / one pass) */
export const PASS_COLOR_ONCE = ROUTE_COLORS.tip;
/** Driven twice (both passes done) */
export const PASS_COLOR_TWICE = ROUTE_COLORS.traveled;

/** Match scraps within this distance as the same road centerline */
const MATCH_RADIUS_M = 28;
/** Undirected bearing tolerance when matching scraps (degrees) */
const MATCH_BEARING_DEG = 40;
/** Join display polylines when endpoints are this close */
const COALESCE_JOIN_M = 32;

type EdgeKey = string;

interface EdgeScrap {
  key: EdgeKey;
  fromIndex: number;
  endDistM: number;
  a: RoutePoint;
  b: RoutePoint;
  midLat: number;
  midLon: number;
  /** Undirected bearing 0–180 */
  roadBearing: number;
}

function undirectedBearing(a: RoutePoint, b: RoutePoint): number {
  const brg = bearing(a.lat, a.lon, b.lat, b.lon) % 180;
  return brg < 0 ? brg + 180 : brg;
}

function bearingDelta(a: number, b: number): number {
  let d = Math.abs(a - b) % 180;
  if (d > 90) d = 180 - d;
  return d;
}

/**
 * Assign stable keys so out-and-back on the same street share identity
 * even when snap coordinates drift a few meters.
 */
function buildScraps(
  points: RoutePoint[],
  cumulativeDistances: number[],
): EdgeScrap[] {
  const scraps: EdgeScrap[] = [];
  const prototypes: Array<{
    key: EdgeKey;
    midLat: number;
    midLon: number;
    roadBearing: number;
    wayId?: number;
  }> = [];
  let nextKey = 0;

  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    if (haversineDistance(a.lat, a.lon, b.lat, b.lon) < 0.8) continue;

    const midLat = (a.lat + b.lat) / 2;
    const midLon = (a.lon + b.lon) / 2;
    const roadBearing = undirectedBearing(a, b);
    const wayId =
      a.osmWayId !== undefined && a.osmWayId === b.osmWayId
        ? a.osmWayId
        : undefined;

    let key: EdgeKey | null = null;
    let bestDist = MATCH_RADIUS_M;

    for (const proto of prototypes) {
      if (wayId !== undefined && proto.wayId !== undefined && wayId !== proto.wayId) {
        continue;
      }
      if (bearingDelta(proto.roadBearing, roadBearing) > MATCH_BEARING_DEG) {
        continue;
      }
      const d = haversineDistance(midLat, midLon, proto.midLat, proto.midLon);
      if (d <= bestDist) {
        bestDist = d;
        key = proto.key;
      }
    }

    if (key === null) {
      key = `e${nextKey++}`;
      prototypes.push({ key, midLat, midLon, roadBearing, wayId });
    }

    scraps.push({
      key,
      fromIndex: i,
      endDistM: cumulativeDistances[i + 1] ?? cumulativeDistances[i] ?? 0,
      a: { lat: a.lat, lon: a.lon, osmWayId: a.osmWayId },
      b: { lat: b.lat, lon: b.lon, osmWayId: b.osmWayId },
      midLat,
      midLon,
      roadBearing,
    });
  }

  return scraps;
}

export interface PassCoverageLayers {
  undriven: RoutePoint[][];
  once: RoutePoint[][];
  twice: RoutePoint[][];
}

function endpointDist(p: RoutePoint, q: RoutePoint): number {
  return haversineDistance(p.lat, p.lon, q.lat, q.lon);
}

/**
 * Greedy chain of edges into solid polylines (connects nearby endpoints,
 * not only exact coordinate matches).
 */
function coalesceSolid(
  edges: Array<{ a: RoutePoint; b: RoutePoint; fromIndex: number }>,
): RoutePoint[][] {
  if (edges.length === 0) return [];

  const remaining = [...edges].sort((x, y) => x.fromIndex - y.fromIndex);
  const runs: RoutePoint[][] = [];

  while (remaining.length > 0) {
    const first = remaining.shift()!;
    const run: RoutePoint[] = [first.a, first.b];

    let grew = true;
    while (grew) {
      grew = false;
      const head = run[0];
      const tail = run[run.length - 1];

      for (let i = 0; i < remaining.length; i++) {
        const e = remaining[i];
        if (endpointDist(tail, e.a) <= COALESCE_JOIN_M) {
          run.push(e.b);
          remaining.splice(i, 1);
          grew = true;
          break;
        }
        if (endpointDist(tail, e.b) <= COALESCE_JOIN_M) {
          run.push(e.a);
          remaining.splice(i, 1);
          grew = true;
          break;
        }
        if (endpointDist(head, e.b) <= COALESCE_JOIN_M) {
          run.unshift(e.a);
          remaining.splice(i, 1);
          grew = true;
          break;
        }
        if (endpointDist(head, e.a) <= COALESCE_JOIN_M) {
          run.unshift(e.b);
          remaining.splice(i, 1);
          grew = true;
          break;
        }
      }
    }

    if (run.length >= 2) runs.push(run);
  }

  return runs;
}

/**
 * One shared centerline per street scrap, colored by pass count up to progress:
 * dull green = undriven, blue = once, yellow = twice (solid polylines).
 */
export function getPassCoverageLayers(
  points: RoutePoint[],
  cumulativeDistances: number[],
  progressDistM: number,
): PassCoverageLayers {
  if (points.length < 2) {
    return { undriven: [], once: [], twice: [] };
  }

  if (progressDistM <= 0.5) {
    return { undriven: [points], once: [], twice: [] };
  }

  const scraps = buildScraps(points, cumulativeDistances);
  const byKey = new Map<
    EdgeKey,
    { scraps: EdgeScrap[]; first: EdgeScrap }
  >();

  for (const scrap of scraps) {
    const entry = byKey.get(scrap.key);
    if (!entry) {
      byKey.set(scrap.key, { scraps: [scrap], first: scrap });
    } else {
      entry.scraps.push(scrap);
      if (scrap.fromIndex < entry.first.fromIndex) entry.first = scrap;
    }
  }

  const undrivenEdges: Array<{ a: RoutePoint; b: RoutePoint; fromIndex: number }> =
    [];
  const onceEdges: Array<{ a: RoutePoint; b: RoutePoint; fromIndex: number }> =
    [];
  const twiceEdges: Array<{ a: RoutePoint; b: RoutePoint; fromIndex: number }> =
    [];

  for (const { scraps: list, first } of byKey.values()) {
    const completed = list.filter(
      (t) => t.endDistM <= progressDistM + 1,
    ).length;
    const item = {
      a: first.a,
      b: first.b,
      fromIndex: first.fromIndex,
    };
    if (completed >= 2) twiceEdges.push(item);
    else if (completed === 1) onceEdges.push(item);
    else undrivenEdges.push(item);
  }

  return {
    undriven: coalesceSolid(undrivenEdges),
    once: coalesceSolid(onceEdges),
    twice: coalesceSolid(twiceEdges),
  };
}

/** Flatten coverage into SVG groups — yellow last so it sits on top. */
export function coverageToSvgGroups(layers: PassCoverageLayers): {
  fullPointGroups: RoutePoint[][];
  fullPointGroupColors: string[];
} {
  const fullPointGroups: RoutePoint[][] = [];
  const fullPointGroupColors: string[] = [];

  for (const g of layers.undriven) {
    if (g.length >= 2) {
      fullPointGroups.push(g);
      fullPointGroupColors.push(PASS_COLOR_UNDRIVEN);
    }
  }
  for (const g of layers.once) {
    if (g.length >= 2) {
      fullPointGroups.push(g);
      fullPointGroupColors.push(PASS_COLOR_ONCE);
    }
  }
  for (const g of layers.twice) {
    if (g.length >= 2) {
      fullPointGroups.push(g);
      fullPointGroupColors.push(PASS_COLOR_TWICE);
    }
  }

  return { fullPointGroups, fullPointGroupColors };
}
