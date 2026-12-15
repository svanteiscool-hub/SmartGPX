import type { ManualTurn, RoutePoint, SavedRoute } from '../types';
import { buildCumulativeDistances } from './geoUtils';
import { cloneManualTurns } from './manualTurns';
import { normalizeRoute } from './routeUtils';
import { simplifyRoutePoints } from './routeSimplify';

export interface EditorSavePayload {
  name: string;
  parentRouteId: string | null;
  rawPoints: RoutePoint[];
  rawCumulativeDistances: number[];
  points: RoutePoint[];
  cumulativeDistances: number[];
  manualTurns: ManualTurn[];
  hasTimestamps: boolean;
  stops?: SavedRoute['stops'];
  drawSegmentStarts?: number[];
  drawSegmentTimes?: number[];
  drawSegmentLanes?: number[];
  routeStartPoint?: SavedRoute['routeStartPoint'];
}

function buildSimplifiedGeometry(rawPoints: RoutePoint[]) {
  const simplified = simplifyRoutePoints(rawPoints);
  return {
    points: simplified,
    cumulativeDistances: buildCumulativeDistances(simplified),
  };
}

export function createEditorDraftBlank(name = 'Drawn route'): SavedRoute {
  return normalizeRoute({
    id: `draft-${crypto.randomUUID()}`,
    name,
    points: [],
    cumulativeDistances: [0],
    rawPoints: [],
    rawCumulativeDistances: [0],
    manualTurns: [],
    isEditedVersion: true,
    hasTimestamps: false,
    parentRouteId: undefined,
    drawSegmentStarts: [],
    drawSegmentTimes: [],
    drawSegmentLanes: [],
    routeStartPoint: undefined,
    createdAt: Date.now(),
  });
}

export function createEditorDraftFromUpload(route: SavedRoute): SavedRoute {
  const rawPoints = (route.rawPoints ?? route.points).map((p) => ({ ...p }));
  const rawCumulativeDistances =
    route.rawCumulativeDistances ?? buildCumulativeDistances(rawPoints);
  const { points, cumulativeDistances } = buildSimplifiedGeometry(rawPoints);

  return normalizeRoute({
    ...route,
    id: `draft-${crypto.randomUUID()}`,
    rawPoints,
    rawCumulativeDistances,
    points,
    cumulativeDistances,
    manualTurns: [],
    isEditedVersion: true,
    parentRouteId: undefined,
  });
}

export function createEditorDraftFromRoute(route: SavedRoute): SavedRoute {
  const rawPoints = (route.rawPoints ?? route.points).map((p) => ({ ...p }));
  const rawCumulativeDistances =
    route.rawCumulativeDistances ?? buildCumulativeDistances(rawPoints);

  return normalizeRoute({
    ...route,
    id: `draft-${crypto.randomUUID()}`,
    rawPoints,
    rawCumulativeDistances,
    points: route.points.map((p) => ({ ...p })),
    cumulativeDistances: [...route.cumulativeDistances],
    manualTurns: cloneManualTurns(route.manualTurns),
    isEditedVersion: true,
    parentRouteId: route.parentRouteId ?? route.id,
    visitedStopIds: [],
  });
}

export function buildEditedRouteVersion(payload: EditorSavePayload): SavedRoute {
  const versionNumber = Date.now();
  const baseName = payload.name.trim() || 'Edited route';

  return normalizeRoute({
    id: crypto.randomUUID(),
    name: `${baseName} (v${new Date(versionNumber).toLocaleDateString()})`,
    points: payload.points.map((p) => ({ ...p })),
    cumulativeDistances: [...payload.cumulativeDistances],
    rawPoints: payload.rawPoints.map((p) => ({ ...p })),
    rawCumulativeDistances: [...payload.rawCumulativeDistances],
    hasTimestamps: payload.hasTimestamps,
    manualTurns: payload.manualTurns.map((turn) => ({ ...turn })),
    isEditedVersion: true,
    parentRouteId: payload.parentRouteId ?? undefined,
    stops: payload.stops?.map((stop) => ({ ...stop })),
    drawSegmentStarts: payload.drawSegmentStarts,
    drawSegmentTimes: payload.drawSegmentTimes,
    drawSegmentLanes: payload.drawSegmentLanes,
    routeStartPoint: payload.routeStartPoint,
    createdAt: versionNumber,
    visitedStopIds: [],
  });
}
