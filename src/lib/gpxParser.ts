import type {
  EditorPlanArea,
  ManualDriveStep,
  PlanStyle,
  PlowMode,
  RouteCoverageRole,
  RouteCoverageSegment,
  RoutePoint,
  SavedRoute,
  VeinMode,
} from '../types';
import { buildCumulativeDistances } from './geoUtils';
import { normalizeRoute } from './routeUtils';
import { parseManualSteps, parsePlanAreas } from './editorPlanAreas';
import { parseEditorEdits, type EditorEdits } from './editorEdits';
import { parseOneDirectionMarks, type OneDirectionMarks } from './oneDirectionRoads';

function parseStringIdList(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out = raw.filter((id): id is string => typeof id === 'string' && id.length > 0);
  return out.length > 0 ? out : undefined;
}

const COVERAGE_ROLES = new Set<RouteCoverageRole>([
  'cover',
  'repeat',
  'connector',
  'drawn',
  'oneway',
]);

/**
 * Parse a GPX file string into route points.
 * Supports trkpt (track points) and rtept (route points).
 */
export function parseGpx(gpxText: string): RoutePoint[] {
  const parser = new DOMParser();
  const doc = parser.parseFromString(gpxText, 'application/xml');

  const parseError = doc.querySelector('parsererror');
  if (parseError) {
    throw new Error('Invalid GPX file');
  }

  // Prefer track points, fall back to route points
  let elements = doc.querySelectorAll('trkpt');
  if (elements.length === 0) {
    elements = doc.querySelectorAll('rtept');
  }

  if (elements.length === 0) {
    throw new Error('No track or route points found in GPX file');
  }

  const points: RoutePoint[] = [];

  elements.forEach((el) => {
    const lat = parseFloat(el.getAttribute('lat') ?? '');
    const lon = parseFloat(el.getAttribute('lon') ?? '');
    if (isNaN(lat) || isNaN(lon)) return;

    const eleEl = el.querySelector('ele');
    const ele = eleEl ? parseFloat(eleEl.textContent ?? '') : undefined;

    const timeEl = el.querySelector('time');
    let time: number | undefined;
    if (timeEl?.textContent) {
      const parsed = Date.parse(timeEl.textContent.trim());
      if (!isNaN(parsed)) time = parsed;
    }

    points.push({
      lat,
      lon,
      ele: isNaN(ele!) ? undefined : ele,
      time,
    });
  });

  if (points.length < 2) {
    throw new Error('Route must contain at least 2 points');
  }

  return points;
}

/** Extract route name from GPX metadata */
export function extractGpxName(gpxText: string, fallback: string): string {
  const parser = new DOMParser();
  const doc = parser.parseFromString(gpxText, 'application/xml');

  const nameEl =
    doc.querySelector('metadata > name') ??
    doc.querySelector('trk > name') ??
    doc.querySelector('rte > name');

  return nameEl?.textContent?.trim() || fallback;
}

function parseCoverageSegments(raw: unknown): RouteCoverageSegment[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: RouteCoverageSegment[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const startIndex = Number((item as { startIndex?: unknown }).startIndex);
    const endIndex = Number((item as { endIndex?: unknown }).endIndex);
    const role = (item as { role?: unknown }).role;
    if (
      !Number.isFinite(startIndex) ||
      !Number.isFinite(endIndex) ||
      typeof role !== 'string' ||
      !COVERAGE_ROLES.has(role as RouteCoverageRole)
    ) {
      continue;
    }
    out.push({
      startIndex: Math.max(0, Math.floor(startIndex)),
      endIndex: Math.max(0, Math.floor(endIndex)),
      role: role as RouteCoverageRole,
    });
  }
  return out.length > 0 ? out : undefined;
}

/** SmartGPX editor extensions embedded in exported GPX. */
export function extractSmartGpxMeta(gpxText: string): {
  plowMode?: PlowMode;
  planStyle?: PlanStyle;
  veinMode?: VeinMode;
  coverageSegments?: RouteCoverageSegment[];
  selectedIds?: string[];
  connectorIds?: string[];
  mainRoadIds?: string[];
  oneDirection?: OneDirectionMarks;
  planAreas?: EditorPlanArea[];
  manualSteps?: ManualDriveStep[];
  editorEdits?: EditorEdits;
  serviceArea?: 'nacka' | 'tyreso';
  streetGraphVersion?: number;
} {
  const parser = new DOMParser();
  const doc = parser.parseFromString(gpxText, 'application/xml');
  const nodes = [
    ...doc.getElementsByTagNameNS('https://smartgpx.app/ns', 'meta'),
    ...doc.getElementsByTagName('smartgpx:meta'),
    ...doc.querySelectorAll('meta'),
  ];
  for (const el of nodes) {
    const text = el.textContent?.trim();
    if (!text || !text.startsWith('{')) continue;
    try {
      const parsed = JSON.parse(text) as {
        plowMode?: unknown;
        planStyle?: unknown;
        veinMode?: unknown;
        coverage?: unknown;
        selectedIds?: unknown;
        connectorIds?: unknown;
        mainRoadIds?: unknown;
        oneDirection?: unknown;
        planAreas?: unknown;
        manualSteps?: unknown;
        editorEdits?: unknown;
        serviceArea?: unknown;
        streetGraphVersion?: unknown;
      };
      const plowMode =
        parsed.plowMode === 'side' || parsed.plowMode === 'back'
          ? parsed.plowMode
          : undefined;
      const rawStyle = String(parsed.planStyle ?? '');
      const planStyle: PlanStyle | undefined =
        rawStyle === 'area' || rawStyle === 'speed'
          ? rawStyle
          : rawStyle === 'fast'
            ? 'speed'
            : rawStyle === 'simple' || rawStyle === 'auto'
              ? 'area'
              : undefined;
      const veinMode: VeinMode | undefined =
        parsed.veinMode === 'auto' || parsed.veinMode === 'manual'
          ? parsed.veinMode
          : undefined;
      const serviceArea =
        parsed.serviceArea === 'nacka' || parsed.serviceArea === 'tyreso'
          ? parsed.serviceArea
          : undefined;
      return {
        plowMode,
        planStyle,
        veinMode,
        coverageSegments: parseCoverageSegments(parsed.coverage),
        selectedIds: parseStringIdList(parsed.selectedIds),
        connectorIds: parseStringIdList(parsed.connectorIds),
        mainRoadIds: parseStringIdList(parsed.mainRoadIds),
        oneDirection: parseOneDirectionMarks(parsed.oneDirection),
        planAreas: parsePlanAreas(parsed.planAreas),
        manualSteps: parseManualSteps(parsed.manualSteps),
        editorEdits: parseEditorEdits(parsed.editorEdits),
        serviceArea,
        streetGraphVersion: typeof parsed.streetGraphVersion === 'number' ? parsed.streetGraphVersion : undefined,
      };
    } catch {
      /* ignore bad extension */
    }
  }
  return {};
}

/** Create a SavedRoute from parsed GPX data */
export function createSavedRoute(
  name: string,
  points: RoutePoint[],
  options?: {
    plowMode?: PlowMode;
    coverageSegments?: RouteCoverageSegment[];
  },
): SavedRoute {
  const cumulativeDistances = buildCumulativeDistances(points);
  return {
    id: crypto.randomUUID(),
    name,
    points,
    cumulativeDistances,
    rawPoints: points.map((p) => ({ ...p })),
    rawCumulativeDistances: [...cumulativeDistances],
    hasTimestamps: points.some((p) => p.time !== undefined),
    createdAt: Date.now(),
    plowMode: options?.plowMode,
    coverageSegments: options?.coverageSegments,
  };
}

/** Read a File object as GPX text and parse it */
export async function loadGpxFile(file: File): Promise<SavedRoute> {
  const text = await file.text();
  const points = parseGpx(text);
  const name = extractGpxName(text, file.name.replace(/\.gpx$/i, ''));
  const meta = extractSmartGpxMeta(text);
  return normalizeRoute(
    createSavedRoute(name, points, {
      plowMode: meta.plowMode,
      coverageSegments: meta.coverageSegments,
    }),
  );
}
