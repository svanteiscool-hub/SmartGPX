import type { RoutePoint } from '../types';
import type { TrackMap, TrackPoint } from './trackMap';
import { ROUTE_MARK_COLORS } from './routeCoverage';
import { indexAtDistance } from './timeTravel';

export const SIMULATION_PASS_COLORS = [
  ROUTE_MARK_COLORS.notDriven,
  ROUTE_MARK_COLORS.cover,
  ROUTE_MARK_COLORS.repeat,
] as const;

interface Visit {
  index: number;
  pass: 1 | 2;
  start: number;
  end: number;
}

interface Batch {
  visits: Visit[];
  west: number;
  east: number;
  south: number;
  north: number;
}

/** Match either direction of an exported road edge, without conflating nearby roads
 * or successive short edges on the same road. Manual tours already split their
 * geometry at partial visit boundaries. Use GPX's coordinate precision. */
export function buildSimulationOutline(points: RoutePoint[], distances: number[]) {
  const key = ({ lat, lon }: RoutePoint) => `${lat.toFixed(7)},${lon.toFixed(7)}`;
  const passes = new Map<string, 1 | 2>();
  const batches: Batch[] = [];
  let batch: Batch | undefined;
  let from = points.length > 0 ? key(points[0]) : '';
  for (let i = 0; i + 1 < points.length; i++) {
    const to = key(points[i + 1]);
    const edge = from < to ? `${from}/${to}` : `${to}/${from}`;
    const start = distances[i];
    const end = distances[i + 1];
    const distinct = from !== to;
    from = to;
    if (!distinct || !(end > start) || passes.get(edge) === 2) continue;

    const pass = passes.has(edge) ? 2 : 1;
    passes.set(edge, pass);
    if (!batch || batch.visits.length === 64) {
      batch = { visits: [], west: Infinity, east: -Infinity, south: Infinity, north: -Infinity };
      batches.push(batch);
    }
    batch.visits.push({ index: i, pass, start, end });
    const a = points[i];
    const b = points[i + 1];
    batch.west = Math.min(batch.west, a.lon, b.lon);
    batch.east = Math.max(batch.east, a.lon, b.lon);
    batch.south = Math.min(batch.south, a.lat, b.lat);
    batch.north = Math.max(batch.north, a.lat, b.lat);
  }
  return { points, distances, batches };
}

export type SimulationOutline = ReturnType<typeof buildSimulationOutline>;

const xy = (pt: TrackPoint) => `${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`;

/** Project only nearby batches; cache this result until the projection changes. */
export function projectSimulationOutline(
  outline: SimulationOutline,
  map: Pick<TrackMap, 'project' | 'unproject'>,
  width: number,
  height: number,
) {
  const corners = [
    map.unproject([-16, -16]), map.unproject([width + 16, -16]),
    map.unproject([-16, height + 16]), map.unproject([width + 16, height + 16]),
  ];
  const west = Math.min(...corners.map((p) => p.lng));
  const east = Math.max(...corners.map((p) => p.lng));
  const south = Math.min(...corners.map((p) => p.lat));
  const north = Math.max(...corners.map((p) => p.lat));
  const projected = new Map<number, TrackPoint>();
  function project(index: number) {
    let result = projected.get(index);
    if (!result) {
      const { lat, lon } = outline.points[index];
      result = map.project([lon, lat]);
      projected.set(index, result);
    }
    return result;
  }

  const visits: (Visit & { move: string; greenEnd: number; yellowEnd: number })[] = [];
  const blue: string[] = [];
  const driven: [string, string] = ['', ''];
  const prior = [-2, -2];
  let priorBlue = -2;
  for (const batch of outline.batches) {
    if (batch.north < south || batch.south > north) continue;
    if (west >= -180 && east <= 180 && (batch.east < west || batch.west > east)) continue;
    for (const visit of batch.visits) {
      const a = project(visit.index);
      const b = project(visit.index + 1);
      if (Math.max(a.x, b.x) < -16 || Math.min(a.x, b.x) > width + 16 ||
          Math.max(a.y, b.y) < -16 || Math.min(a.y, b.y) > height + 16) continue;
      const color = visit.pass - 1;
      const move = visit.index === prior[color] + 1 ? '' : `M${xy(a)}`;
      const line = `L${xy(b)}`;
      driven[color] += move + line;
      prior[color] = visit.index;
      visits.push({ ...visit, move, greenEnd: driven[0].length, yellowEnd: driven[1].length });
      if (visit.pass === 1) {
        if (visit.index !== priorBlue + 1) blue.push(`M${xy(a)}`);
        blue.push(line);
        priorBlue = visit.index;
      }
    }
  }
  return {
    visits, blue: blue.join(''), driven,
    distances: outline.distances,
    projectVertex: project,
    projectAlongEdge(index: number, t: number) {
      const a = outline.points[index];
      const b = outline.points[index + 1];
      return map.project([a.lon + (b.lon - a.lon) * t, a.lat + (b.lat - a.lat) * t]);
    },
  };
}

/** Playback and scrubbing both show the route prefix at the current playhead.
 * Clip the active edge at the playhead rather than waiting for its far vertex. */
export function simulationPassPaths(
  projection: ReturnType<typeof projectSimulationOutline>,
  distance: number,
): [green: string, yellow: string] {
  const { visits, driven } = projection;
  let low = 0;
  let high = visits.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (visits[mid].end <= distance) low = mid + 1;
    else high = mid;
  }
  const complete = visits[low - 1];
  const paths: [string, string] = [
    driven[0].slice(0, complete?.greenEnd ?? 0),
    driven[1].slice(0, complete?.yellowEnd ?? 0),
  ];
  const active = visits[low];
  if (active && distance > active.start) {
    const { index, start, end, move, pass } = active;
    const t = (distance - start) / (end - start);
    paths[pass - 1] += move + `L${xy(projection.projectAlongEdge(index, t))}`;
  }
  return paths;
}

const MAX_LOOK_AHEAD_VERTICES = 48;

/** Project a short, ordered slice from the exact playhead. Unlike pass colors,
 * the guide still needs segments that have already been driven twice. */
export function simulationLookAheadPaths(
  projection: ReturnType<typeof projectSimulationOutline>,
  distance: number,
  meters: number,
) {
  const { distances, projectVertex, projectAlongEdge } = projection;
  const total = distances.at(-1) ?? 0;
  if (!Number.isFinite(distance) || !(meters > 0) || distances.length < 2) return null;
  const start = Math.max(0, distance);
  const end = Math.min(total, start + meters);
  if (end <= start) return null;
  const split = start + (end - start) * 0.7;
  const index = (distanceM: number) => indexAtDistance(distances, distances.length, distanceM);
  const at = (distanceM: number, i: number) => distanceM === distances[i] || i === distances.length - 1
    ? projectVertex(i)
    : projectAlongEdge(i, (distanceM - distances[i]) / (distances[i + 1] - distances[i]));

  const i = index(start);
  const j = index(split);
  const k = index(end);
  const middle = at(split, j);
  const last = at(end, k);
  const step = Math.max(1, Math.ceil((k - i) / MAX_LOOK_AHEAD_VERTICES));
  const slice = (a: TrackPoint, b: TrackPoint, from: number, to: number, boundary: number) => {
    let path = `M${xy(a)}`;
    for (let vertex = from + 1; vertex <= to && distances[vertex] < boundary; vertex += step) {
      path += `L${xy(projectVertex(vertex))}`;
    }
    return path + `L${xy(b)}`;
  };
  return {
    body: slice(at(start, i), middle, i, j, split),
    tip: slice(middle, last, j, k, end),
    tipStart: middle,
    tipEnd: last,
  };
}
