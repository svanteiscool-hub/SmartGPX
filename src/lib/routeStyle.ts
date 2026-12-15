/** Active route highlight stroke (screen pixels) */
export const ROUTE_ACTIVE_STROKE_PX = 9;

/** Dim full-route background stroke (screen pixels) */
export const ROUTE_FULL_STROKE_PX = 6;

/** GPS marker — slightly wider than the active route line */
export const LOCATION_MARKER_PX = Math.ceil(ROUTE_ACTIVE_STROKE_PX * 2.25);

export const LOCATION_MARKER_BORDER_PX = 2;

/** Total marker footprint including border */
export const LOCATION_MARKER_TOTAL_PX =
  LOCATION_MARKER_PX + LOCATION_MARKER_BORDER_PX * 2;

export const STOP_MARKER_BASE_SIZE_REM = 2;

/** Zoom at and above which stop stars use their maximum size */
export const STOP_MARKER_REF_ZOOM = 17;

/** Furthest zoom-out level we design for — stars stay at {@link STOP_MARKER_MIN_SCALE} below this */
export const STOP_MARKER_MIN_ZOOM = 10;

/** Minimum scale when zoomed out (keeps stars easy to spot on overview maps) */
export const STOP_MARKER_MIN_SCALE = 0.75;

/** Scale stop markers with zoom — full size at driving zoom, never smaller than min scale */
export function getStopMarkerScale(zoom: number): number {
  if (zoom >= STOP_MARKER_REF_ZOOM) return 1;
  if (zoom <= STOP_MARKER_MIN_ZOOM) return STOP_MARKER_MIN_SCALE;

  const t =
    (zoom - STOP_MARKER_MIN_ZOOM) /
    (STOP_MARKER_REF_ZOOM - STOP_MARKER_MIN_ZOOM);
  return STOP_MARKER_MIN_SCALE + t * (1 - STOP_MARKER_MIN_SCALE);
}
