import type { RoutePoint } from '../types';
import type { RoadSnapIndex } from './editorRoadSnap';

/** Preview snap radius while dragging (visual only — commit uses stroke-end snap). */
export const DRAW_SNAP_MAX_M = 42;

/**
 * Light nearest-road preview for a pointer position.
 * Does not densify along the way — committed geometry is snapped once on stroke end.
 */
export function previewSnapToRoad(
  snapIndex: RoadSnapIndex,
  lat: number,
  lon: number,
): RoutePoint | null {
  if (!snapIndex.hasRoads) return null;
  const hit = snapIndex.snap(lat, lon, DRAW_SNAP_MAX_M);
  if (!hit) return null;
  return { lat: hit.lat, lon: hit.lon, osmWayId: hit.wayId };
}
