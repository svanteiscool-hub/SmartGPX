import type { RouteCoverageSegment } from '../types';
import { haversineDistance } from './geoUtils';
import {
  NACKA_TILE,
  TYRESO_TILE,
  type AreaBounds,
  type ServiceAreaId,
} from './nackaBounds';
import type { LatLon, RoadGraph } from './roadGraph';

function pointInBounds(lat: number, lon: number, b: AreaBounds): boolean {
  return lat >= b.minLat && lat <= b.maxLat && lon >= b.minLon && lon <= b.maxLon;
}

/** Guess which municipality a track mostly lies in. */
export function guessServiceArea(points: LatLon[]): ServiceAreaId | null {
  let nacka = 0;
  let tyreso = 0;
  for (const p of points) {
    if (pointInBounds(p.lat, p.lon, NACKA_TILE)) nacka++;
    if (pointInBounds(p.lat, p.lon, TYRESO_TILE)) tyreso++;
  }
  if (nacka === 0 && tyreso === 0) return null;
  return nacka >= tyreso ? 'nacka' : 'tyreso';
}

/** Sample roughly every `stepM` meters along the track (keeps endpoints). */
function sampleTrack(points: LatLon[], stepM: number): LatLon[] {
  if (points.length === 0) return [];
  const out: LatLon[] = [points[0]];
  let since = 0;
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1];
    const cur = points[i];
    since += haversineDistance(prev.lat, prev.lon, cur.lat, cur.lon);
    if (since >= stepM) {
      out.push(cur);
      since = 0;
    }
  }
  const last = points[points.length - 1];
  const tip = out[out.length - 1];
  if (tip.lat !== last.lat || tip.lon !== last.lon) out.push(last);
  return out;
}

function pointAlong(points: LatLon[], index: number): LatLon | null {
  if (points.length === 0) return null;
  const i = Math.max(0, Math.min(points.length - 1, Math.round(index)));
  return points[i] ?? null;
}

export interface GpxStreetMatch {
  ids: string[];
  connectorIds: string[];
  startNode: number | null;
  matchedSamples: number;
  totalSamples: number;
}

/**
 * Map a GPX track onto editor street pieces so an existing route can be edited.
 * Uses denser sampling than before so short segments are less often missed.
 * Coverage roles (when present) split connectors from bin-collection streets.
 */
export function matchGpxToStreetSelection(
  graph: RoadGraph,
  points: LatLon[],
  maxDistM = 28,
  sampleStepM = 8,
  coverageSegments?: RouteCoverageSegment[],
): GpxStreetMatch {
  const samples = sampleTrack(points, sampleStepM);
  const ids = new Set<string>();
  const connectorIds = new Set<string>();
  let startNode: number | null = null;
  let matchedSamples = 0;

  const hitPiece = (p: LatLon, into: Set<string>) => {
    const piece = graph.nearestPiece(p.lat, p.lon, maxDistM);
    if (!piece) return false;
    into.add(piece.id);
    if (startNode === null) {
      const from = graph.nodeCoords.get(piece.fromNode)!;
      const to = graph.nodeCoords.get(piece.toNode)!;
      const dFrom = haversineDistance(p.lat, p.lon, from.lat, from.lon);
      const dTo = haversineDistance(p.lat, p.lon, to.lat, to.lon);
      startNode = dFrom <= dTo ? piece.fromNode : piece.toNode;
    }
    return true;
  };

  if (coverageSegments && coverageSegments.length > 0) {
    for (const seg of coverageSegments) {
      const start = Math.max(0, Math.min(points.length - 1, seg.startIndex));
      const end = Math.max(start, Math.min(points.length - 1, seg.endIndex));
      const slice = points.slice(start, end + 1);
      const segSamples = sampleTrack(slice, Math.min(sampleStepM, 6));
      const bucket = seg.role === 'connector' ? connectorIds : ids;
      for (const p of segSamples) {
        if (hitPiece(p, bucket)) matchedSamples++;
      }
    }
    // Dense pass on full track to catch gaps between segments.
    for (const p of samples) {
      if (hitPiece(p, ids)) matchedSamples++;
    }
    // Connectors must not also count as selected bin streets.
    for (const id of connectorIds) ids.delete(id);
  } else {
    for (const p of samples) {
      if (hitPiece(p, ids)) matchedSamples++;
    }
    // Also try every raw track point (short stubs / sharp corners).
    for (let i = 0; i < points.length; i += Math.max(1, Math.floor(points.length / 400))) {
      const p = pointAlong(points, i);
      if (p && hitPiece(p, ids)) matchedSamples++;
    }
  }

  return {
    ids: [...ids],
    connectorIds: [...connectorIds],
    startNode,
    matchedSamples,
    totalSamples: samples.length,
  };
}
