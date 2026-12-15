import { bearing, haversineDistance, offsetLateralM } from './geoUtils';
import { projectOntoSegment } from './routeMatching';
import {
  AREA_FETCH_TILES_BY_ID,
  NACKA_KOMMUN_BOUNDS,
  SERVICE_AREA_LABELS,
  SERVICE_AREA_TILES,
  type ServiceAreaId,
} from './nackaBounds';
import type { RoutePoint } from '../types';
import { mergeThroughRoads, parseOverpassWays, roadWayQuery, type RoadWay } from './osmRoadWays';
export type { RoadWay } from './osmRoadWays';

export const ROAD_SNAP_MAX_M = 27;
export const LANE_GAP_M = 12;
export const BACKSPACE_CHUNK_POINTS = 12;
export const ROAD_FETCH_TIMEOUT_MS = 45000;
const ROAD_FETCH_CONCURRENCY = 1;

export type RoadSnapLoadState = 'idle' | 'loading' | 'ready' | 'error';

function isRoadWay(value: unknown): value is RoadWay {
  if (!value || typeof value !== 'object') return false;
  const raw = value as Partial<RoadWay>;
  if (!Number.isFinite(raw.id) || !Array.isArray(raw.points) || raw.points.length < 2) {
    return false;
  }
  return raw.points.every(
    (point) =>
      point &&
      Number.isFinite(point.lat) &&
      Number.isFinite(point.lon),
  );
}

export interface RoadSnapMatch {
  lat: number;
  lon: number;
  wayId: number;
  roadBearing: number;
  distanceM: number;
  /** Edge index on the way (point[i] → point[i+1]) */
  segmentIndex: number;
  /** 0–1 position along that edge */
  t: number;
  /** Distance along the way from its first node (meters) */
  alongWayM: number;
}

interface Bounds {
  minLat: number;
  minLon: number;
  maxLat: number;
  maxLon: number;
}

const PUBLIC_OVERPASS_ENDPOINTS = [
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass-api.de/api/interpreter',
] as const;

/** Prefer Vite proxy in the browser; scripts/Node use public endpoints only. */
const OVERPASS_ENDPOINTS =
  typeof window !== 'undefined' && import.meta.env?.DEV
    ? ['/api/overpass', ...PUBLIC_OVERPASS_ENDPOINTS]
    : [...PUBLIC_OVERPASS_ENDPOINTS];

const THROUGH_ROADS_FILE = 'through-roads-v1.json';
let throughRoads: Promise<RoadWay[]> | null = null;

function fetchThroughRoads(base: string): Promise<RoadWay[]> {
  return throughRoads ??= fetch(`${base}streets/${THROUGH_ROADS_FILE}`, { cache: 'no-cache' })
    .then(async (response) => {
      if (!response.ok) throw new Error('No bundled through roads');
      const json: unknown = await response.json();
      if (!Array.isArray(json)) throw new Error('Invalid bundled through roads');
      return json.filter(isRoadWay);
    }).catch(() => {
      throughRoads = null;
      return [];
    });
}

export class RoadSnapIndex {
  private ways: RoadWay[] = [];
  private countyLoaded = false;
  private inflight: Promise<boolean> | null = null;
  private loadedScope: ServiceAreaId | 'service' | null = null;
  loadState: RoadSnapLoadState = 'idle';
  lastError: string | null = null;
  loadProgress = 0;
  loadTotal = SERVICE_AREA_TILES.length;

  get hasRoads(): boolean {
    return this.ways.length > 0;
  }

  get wayCount(): number {
    return this.ways.length;
  }

  getWay(wayId: number): RoadWay | undefined {
    return this.ways.find((way) => way.id === wayId);
  }

  /** All loaded OSM ways (centerline geometry). */
  getWays(): RoadWay[] {
    return this.ways;
  }

  /** Cumulative meters along a way to each node. */
  wayNodeDistances(wayId: number): number[] | null {
    const way = this.getWay(wayId);
    if (!way || way.points.length === 0) return null;
    const distances = [0];
    for (let i = 1; i < way.points.length; i++) {
      const a = way.points[i - 1];
      const b = way.points[i];
      distances.push(
        distances[i - 1] + haversineDistance(a.lat, a.lon, b.lat, b.lon),
      );
    }
    return distances;
  }

  clear(): void {
    this.ways = [];
    this.countyLoaded = false;
    this.inflight = null;
    this.loadedScope = null;
    this.loadState = 'idle';
    this.lastError = null;
    this.loadProgress = 0;
  }

  /** Load Nacka + Tyresö streets once — no refetch when panning. */
  async ensureNackaKommun(
    onProgress?: (loaded: number, total: number) => void,
  ): Promise<boolean> {
    return this.ensureServiceArea(onProgress);
  }

  /** Load all service-area streets (Nacka + Tyresö) once. */
  async ensureServiceArea(
    onProgress?: (loaded: number, total: number) => void,
  ): Promise<boolean> {
    if (this.countyLoaded && this.ways.length > 0 && this.loadedScope === 'service') {
      this.loadState = 'ready';
      return true;
    }

    if (this.loadedScope !== 'service') this.clear();

    if (this.inflight) {
      return this.inflight;
    }

    this.loadState = 'loading';
    this.loadProgress = 0;
    this.inflight = this.loadTiles(SERVICE_AREA_TILES, 'service', onProgress).finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  async ensureArea(
    areaId: ServiceAreaId,
    onProgress?: (loaded: number, total: number) => void,
  ): Promise<boolean> {
    if (this.countyLoaded && this.ways.length > 0 && this.loadedScope === areaId) {
      this.loadState = 'ready';
      return true;
    }

    if (this.loadedScope !== areaId) this.clear();

    if (this.inflight) {
      return this.inflight;
    }

    this.loadState = 'loading';
    this.loadProgress = 0;
    this.loadTotal = 1;
    this.inflight = this.loadAreaWithPreload(areaId, onProgress).finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  /** Prefer shipped JSON; fall back to live Overpass tiles if missing/corrupt. */
  private async loadAreaWithPreload(
    areaId: ServiceAreaId,
    onProgress?: (loaded: number, total: number) => void,
  ): Promise<boolean> {
    onProgress?.(0, 1);
    const preloaded = await this.tryLoadPreloaded(areaId);
    if (preloaded) {
      this.loadProgress = 1;
      this.loadTotal = 1;
      onProgress?.(1, 1);
      this.countyLoaded = true;
      this.loadedScope = areaId;
      this.loadState = 'ready';
      this.lastError = null;
      return true;
    }

    const tiles = AREA_FETCH_TILES_BY_ID[areaId];
    this.loadProgress = 0;
    this.loadTotal = tiles.length;
    onProgress?.(0, tiles.length);
    return this.loadTiles(tiles, areaId, onProgress);
  }

  private async tryLoadPreloaded(areaId: ServiceAreaId): Promise<boolean> {
    try {
      const base = import.meta.env?.BASE_URL ?? '/';
      const url = `${base}streets/${areaId}.json`;
      const [response, supplemental] = await Promise.all([
        fetch(url, { cache: 'force-cache' }),
        fetchThroughRoads(base),
      ]);
      if (!response.ok) return false;
      const json: unknown = await response.json();
      if (!Array.isArray(json) || json.length === 0) return false;
      const ways = json.filter(isRoadWay);
      if (ways.length === 0) return false;
      this.mergeWays(mergeThroughRoads(ways, supplemental));
      return this.ways.length > 0;
    } catch {
      return false;
    }
  }

  private async loadTiles(
    tiles: readonly Bounds[],
    scope: ServiceAreaId | 'service',
    onProgress?: (loaded: number, total: number) => void,
  ): Promise<boolean> {
    const errors: string[] = [];
    let completed = 0;
    this.loadTotal = tiles.length;

    const queue = [...tiles];
    const workerCount = Math.min(ROAD_FETCH_CONCURRENCY, queue.length);
    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (queue.length > 0) {
          const tile = queue.shift();
          if (!tile) return;
          await this.fetchTile(tile, errors);
          completed++;
          this.loadProgress = completed;
          onProgress?.(completed, tiles.length);
        }
      }),
    );

    if (this.ways.length > 0) {
      this.countyLoaded = true;
      this.loadedScope = scope;
      this.loadState = 'ready';
      this.lastError = null;
      return true;
    }

    this.loadState = 'error';
    const scopeLabel =
      scope === 'service'
        ? 'Nacka & Tyreso'
        : SERVICE_AREA_LABELS[scope];
    this.lastError = errors[errors.length - 1] ?? `Could not load ${scopeLabel} streets`;
    return false;
  }

  private mergeWays(incoming: RoadWay[]): void {
    if (incoming.length === 0) return;
    const byId = new Map(this.ways.map((way) => [way.id, way]));
    for (const way of incoming) byId.set(way.id, way);
    this.ways = [...byId.values()];
  }

  private async fetchTile(bounds: Bounds, errors: string[]): Promise<boolean> {
    const query = roadWayQuery(bounds);

    for (const endpoint of OVERPASS_ENDPOINTS) {
      const controller = new AbortController();
      const timeout = setTimeout(
        () => controller.abort(),
        ROAD_FETCH_TIMEOUT_MS,
      );

      try {
        const headers: Record<string, string> = {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': 'SmartGPX/1.0 (Nacka+Tyreso route snap)',
        };

        let response = await fetch(endpoint, {
          method: 'POST',
          headers,
          body: `data=${encodeURIComponent(query)}`,
          signal: controller.signal,
        });

        if (!response.ok && endpoint.startsWith('http')) {
          const getUrl = `${endpoint}?data=${encodeURIComponent(query)}`;
          response = await fetch(getUrl, {
            headers: { 'User-Agent': headers['User-Agent'] },
            signal: controller.signal,
          });
        }

        if (!response.ok) {
          errors.push(`${endpoint}: HTTP ${response.status}`);
          continue;
        }

        const json = await response.json();
        const ways = parseOverpassWays(json);
        if (ways.length === 0) {
          errors.push(`${endpoint}: empty tile`);
          continue;
        }

        this.mergeWays(ways);
        return true;
      } catch (error) {
        const message =
          error instanceof DOMException && error.name === 'AbortError'
            ? 'request timed out'
            : error instanceof Error
              ? error.message
              : 'network error';
        errors.push(`${endpoint}: ${message}`);
      } finally {
        clearTimeout(timeout);
      }
    }

    return false;
  }

  private waysNear(lat: number, lon: number): RoadWay[] {
    const margin = 0.004;
    return this.ways.filter((way) =>
      way.points.some(
        (p) =>
          Math.abs(p.lat - lat) <= margin && Math.abs(p.lon - lon) <= margin,
      ),
    );
  }

  snap(lat: number, lon: number, maxDistanceM = ROAD_SNAP_MAX_M): RoadSnapMatch | null {
    if (this.ways.length === 0) return null;

    const candidates = this.waysNear(lat, lon);
    const search = candidates.length > 0 ? candidates : this.ways;

    let best: RoadSnapMatch | null = null;

    for (const way of search) {
      const nodeDist = [0];
      for (let i = 1; i < way.points.length; i++) {
        const a = way.points[i - 1];
        const b = way.points[i];
        nodeDist.push(
          nodeDist[i - 1] + haversineDistance(a.lat, a.lon, b.lat, b.lon),
        );
      }

      for (let i = 0; i < way.points.length - 1; i++) {
        const a = way.points[i];
        const b = way.points[i + 1];
        const proj = projectOntoSegment(lat, lon, a, b, i);
        if (proj.distanceM > maxDistanceM) continue;
        if (!best || proj.distanceM < best.distanceM) {
          const edgeLen = nodeDist[i + 1] - nodeDist[i];
          best = {
            lat: proj.lat,
            lon: proj.lon,
            wayId: way.id,
            roadBearing: bearing(a.lat, a.lon, b.lat, b.lon),
            distanceM: proj.distanceM,
            segmentIndex: i,
            t: proj.t,
            alongWayM: nodeDist[i] + proj.t * edgeLen,
          };
        }
      }
    }

    return best;
  }
}

/** Symmetric lane offsets: 0 → left, 1 → right, then wider pairs */
export function laneOffsetMForSlot(slot: number): number {
  const half = LANE_GAP_M / 2;
  const pair = Math.floor(slot / 2);
  const side = slot % 2 === 0 ? -1 : 1;
  return side * (half + pair * LANE_GAP_M);
}

export function recomputeSegmentLanes(
  points: RoutePoint[],
  segmentStarts: number[],
): number[] {
  if (segmentStarts.length === 0) return [];

  const segments: RoutePoint[][] = [];
  for (let i = 0; i < segmentStarts.length; i++) {
    const start = segmentStarts[i];
    const end = segmentStarts[i + 1] ?? points.length;
    segments.push(points.slice(start, end));
  }

  return segments.map((segment, index) => {
    const anchor =
      segment.find((p) => p.osmWayId !== undefined) ?? segment[0];
    if (!anchor) return index % 2;

    if (anchor.osmWayId !== undefined) {
      return countParallelLanesOnWay(
        segments.slice(0, index),
        anchor.osmWayId,
        anchor.lat,
        anchor.lon,
        false,
      );
    }

    return index % 2;
  });
}

/** Re-apply lateral lane offsets after lane slots change. */
export function applySegmentLaneOffsets(
  points: RoutePoint[],
  segmentStarts: number[],
  segmentLanes: number[],
  snapIndex: RoadSnapIndex,
): RoutePoint[] {
  if (points.length === 0 || !snapIndex.hasRoads) return points;

  const starts = segmentStarts.length > 0 ? segmentStarts : [0];
  const lanes = normalizeSegmentLanes(starts, segmentLanes);

  return points.map((point, index) => {
    const snap = snapIndex.snap(point.lat, point.lon);
    if (!snap) return point;

    const laneSlot = lanes[segmentIndexForPoint(index, starts)] ?? 0;
    const offsetM = laneOffsetMForSlot(laneSlot);
    const placed = offsetLateralM(
      snap.lat,
      snap.lon,
      snap.roadBearing,
      offsetM,
    );

    return {
      ...point,
      lat: placed.lat,
      lon: placed.lon,
      osmWayId: snap.wayId,
    };
  });
}

export function countParallelLanesOnWay(
  segments: RoutePoint[][],
  wayId: number,
  lat: number,
  lon: number,
  excludeLastSegment = true,
): number {
  const slice = excludeLastSegment ? segments.slice(0, -1) : segments;
  let count = 0;

  for (const segment of slice) {
    const onWay = segment.some(
      (p) =>
        p.osmWayId === wayId &&
        haversineDistance(p.lat, p.lon, lat, lon) <= 120,
    );
    if (onWay) count++;
  }

  return count;
}

export function normalizeSegmentLanes(
  segmentStarts: number[] | undefined,
  segmentLanes: number[] | undefined,
): number[] {
  const starts = segmentStarts ?? [];
  if (starts.length === 0) return [];
  const lanes = segmentLanes ?? [];
  return starts.map((_, i) => {
    const lane = lanes[i];
    return Number.isFinite(lane) ? Number(lane) : 0;
  });
}

export function resolveDrawPoint(
  lat: number,
  lon: number,
  snapIndex: RoadSnapIndex,
  laneSlot: number,
): RoutePoint {
  const snap = snapIndex.snap(lat, lon);
  if (!snap) return { lat, lon };

  const offsetM = laneOffsetMForSlot(laneSlot);
  const placed = offsetLateralM(snap.lat, snap.lon, snap.roadBearing, offsetM);
  return {
    lat: placed.lat,
    lon: placed.lon,
    osmWayId: snap.wayId,
  };
}

function segmentIndexForPoint(
  pointIndex: number,
  segmentStarts: number[],
): number {
  let segmentIndex = 0;
  for (let i = 0; i < segmentStarts.length; i++) {
    if (pointIndex >= segmentStarts[i]) segmentIndex = i;
  }
  return segmentIndex;
}

/** Re-snap points drawn before street data finished loading. */
export function resnapUnsnappedPoints(
  points: RoutePoint[],
  segmentStarts: number[] | undefined,
  segmentLanes: number[] | undefined,
  snapIndex: RoadSnapIndex,
): RoutePoint[] {
  if (points.length === 0 || !snapIndex.hasRoads) return points;

  const starts = segmentStarts ?? [0];
  const lanes = normalizeSegmentLanes(starts, segmentLanes);

  return points.map((point, index) => {
    if (point.osmWayId !== undefined) return point;
    const laneSlot = lanes[segmentIndexForPoint(index, starts)] ?? 0;
    const placed = resolveDrawPoint(point.lat, point.lon, snapIndex, laneSlot);
    if (placed.osmWayId === undefined) return point;
    return {
      ...point,
      lat: placed.lat,
      lon: placed.lon,
      osmWayId: placed.osmWayId,
    };
  });
}

export { NACKA_KOMMUN_BOUNDS };
