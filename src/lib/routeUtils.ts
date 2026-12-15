import type { SavedRoute } from '../types';
import { buildCumulativeDistances } from './geoUtils';
import { buildSegmentAwareCumulativeDistances } from './editorDraw';
import { normalizeManualTurns } from './manualTurns';
import { mergeRouteStopPackage, saveStopPackageFromRoute } from './stopPackageStorage';
import { findNearestRoutePosition } from './stopUtils';

function normalizePoint(p: SavedRoute['points'][number]) {
  const raw = p as SavedRoute['points'][number] & { lng?: number };
  return {
    lat: Number(p.lat),
    lon: Number(p.lon ?? raw.lng),
    ele: p.ele !== undefined ? Number(p.ele) : undefined,
    time: p.time !== undefined ? Number(p.time) : undefined,
    osmWayId: p.osmWayId !== undefined ? Number(p.osmWayId) : undefined,
  };
}

function normalizePointList(points: SavedRoute['points']): SavedRoute['points'] {
  return points.map(normalizePoint).filter(
    (p) => Number.isFinite(p.lat) && Number.isFinite(p.lon),
  );
}

function normalizeDistances(
  points: SavedRoute['points'],
  cumulativeDistances: number[] | undefined,
): number[] {
  return cumulativeDistances?.length === points.length
    ? cumulativeDistances.map(Number)
    : buildCumulativeDistances(points);
}

export function normalizeRoute(route: SavedRoute): SavedRoute {
  const merged = mergeRouteStopPackage(route);
  const points = normalizePointList(merged.points);

  const rawPoints = normalizePointList(merged.rawPoints ?? points);
  const segmentStarts = merged.drawSegmentStarts;
  const useSegmentDistances = Boolean(segmentStarts && segmentStarts.length > 1);
  const buildDistances = (pts: SavedRoute['points'], stored?: number[]) =>
    useSegmentDistances
      ? buildSegmentAwareCumulativeDistances(pts, segmentStarts)
      : normalizeDistances(pts, stored);

  const cumulativeDistances = buildDistances(points, merged.cumulativeDistances);
  const rawCumulativeDistances = buildDistances(
    rawPoints,
    merged.rawCumulativeDistances ?? cumulativeDistances,
  );

  const hasTimestamps =
    merged.hasTimestamps ??
    (rawPoints.some((p) => p.time !== undefined) ||
      points.some((p) => p.time !== undefined));

  const manualTurns = normalizeManualTurns(merged.manualTurns, {
    ...merged,
    points,
    cumulativeDistances,
    rawPoints,
    rawCumulativeDistances,
  });

  const stops = (merged.stops ?? []).map((stop) => {
    const { routeIndex, cumulativeDistM } = findNearestRoutePosition(
      stop.lat,
      stop.lon,
      { ...merged, points, cumulativeDistances },
    );
    return {
      ...stop,
      name: String(stop.name ?? '').trim() || 'Stop',
      lat: Number(stop.lat),
      lon: Number(stop.lon),
      routeIndex,
      cumulativeDistM,
      createdAt: Number(stop.createdAt) || Date.now(),
    };
  });

  const visitedStopIds = (merged.visitedStopIds ?? []).filter((id) =>
    stops.some((stop) => stop.id === id),
  );

  const normalized = {
    ...merged,
    points,
    cumulativeDistances,
    rawPoints,
    rawCumulativeDistances,
    hasTimestamps,
    manualTurns,
    isEditedVersion: merged.isEditedVersion ?? false,
    stops,
    visitedStopIds,
    drawSegmentStarts: merged.drawSegmentStarts,
    drawSegmentTimes: merged.drawSegmentTimes,
    drawSegmentLanes: merged.drawSegmentLanes,
    routeStartPoint: merged.routeStartPoint,
  };

  saveStopPackageFromRoute(normalized.name, stops, visitedStopIds);
  return normalized;
}
