import type { GpsPosition } from '../types';
import { bearing, haversineDistance } from './geoUtils';

export const GPS_STALE_AFTER_MS = 5000;
export const GPS_WATCH_OPTIONS = {
  enableHighAccuracy: true,
  maximumAge: 0,
  timeout: 20_000,
};
export const ANDROID_GPS_WATCH_OPTIONS = {
  ...GPS_WATCH_OPTIONS,
  interval: 1000,
  minimumUpdateInterval: 1000,
};

/** Use fresh fixes directly. Averaging the coordinates here lags behind the
 * truck and cuts across turns; the map camera already smooths its motion. */
export function readGpsFix(
  coords: { latitude: number; longitude: number; accuracy: number; speed: number | null },
  timestamp: number,
  previous: GpsPosition | null,
  now: number,
  course?: number | null,
): GpsPosition | null {
  if (!Number.isFinite(timestamp) || now - timestamp >= GPS_STALE_AFTER_MS ||
      (previous && timestamp <= previous.timestamp)) return null;
  const { latitude: lat, longitude: lon, accuracy } = coords;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;

  const dt = previous ? (timestamp - previous.timestamp) / 1000 : 0;
  const moved = previous && dt >= 0.2 && dt <= 5
    ? haversineDistance(previous.lat, previous.lon, lat, lon)
    : 0;
  const speedMps = coords.speed !== null && Number.isFinite(coords.speed) && coords.speed >= 0
    ? coords.speed
    : moved >= 4 ? moved / dt : undefined;
  // Use direction of travel, never the phone's compass. Fall back to the
  // direction between fixes only when the displacement exceeds likely jitter.
  const heading = (speedMps ?? 0) >= 2
    ? course != null && Number.isFinite(course) && course >= 0 && course < 360
      ? course
      : previous && moved >= Math.max(4, Math.min(12, accuracy))
        ? bearing(previous.lat, previous.lon, lat, lon)
        : null
    : null;

  return { lat, lon, accuracy, heading, timestamp, speedMps };
}
