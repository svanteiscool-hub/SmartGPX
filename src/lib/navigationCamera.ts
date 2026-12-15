import type { TrackCameraOptions, TrackMap } from './trackMap';

export interface FollowCenter {
  lat: number;
  lon: number;
}

export function shortestHeadingDelta(from: number, to: number): number {
  return ((to - from + 540) % 360) - 180;
}

export function normalizeHeading(degrees: number): number {
  return ((degrees % 360) + 360) % 360;
}

export function followCameraBearing(
  mode: 'north' | 'heading',
  heading: number | null,
): number | undefined {
  return mode === 'north' ? 0 : (heading ?? undefined);
}

export function isUserCameraGesture(event: unknown): boolean {
  return Boolean((event as { originalEvent?: unknown } | null)?.originalEvent);
}

type CameraReader = Pick<TrackMap, 'getBearing' | 'getCenter' | 'project'>;

/** Skip imperceptible changes and put a separate budget on native bearing writes.
 * Center and bearing changes that are due together go in a single jumpTo. */
export function createFollowCameraPlanner(native: boolean) {
  let lastWrite = -Infinity;
  let lastBearingWrite = -Infinity;
  // 32ms aligns with every other frame on a 60Hz WebView; bearing stays near 20Hz or less.
  const cameraInterval = native ? 32 : 0;
  const bearingInterval = native ? 48 : 0;
  const minCenterPx = native ? 0.75 : 0.25;
  const minBearingDeg = native ? 0.6 : 0.15;

  return (
    map: CameraReader,
    now: number,
    center: FollowCenter,
    bearing: number | undefined,
  ): TrackCameraOptions | null => {
    if (now - lastWrite < cameraInterval) return null;

    const currentCenter = map.getCenter();
    const options: TrackCameraOptions = {};
    if (center.lat !== currentCenter.lat || center.lon !== currentCenter.lng) {
      const current = map.project([currentCenter.lng, currentCenter.lat]);
      const target = map.project([center.lon, center.lat]);
      if (Math.hypot(target.x - current.x, target.y - current.y) >= minCenterPx) {
        options.center = [center.lon, center.lat];
      }
    }

    if (bearing !== undefined && now - lastBearingWrite >= bearingInterval) {
      const delta = Math.abs(shortestHeadingDelta(map.getBearing(), bearing));
      // North-up should land exactly on north, including a sub-threshold last step.
      if (delta >= minBearingDeg || (bearing === 0 && delta > 0.01)) {
        options.bearing = bearing;
        lastBearingWrite = now;
      }
    }

    if (!options.center && options.bearing === undefined) return null;
    lastWrite = now;
    return options;
  };
}
