import type { GpsPosition } from '../types';

/** When re-enabled: accuracy jitter only — never moves lat/lon off the route. */
export function applySimGpsEffects(
  truePos: GpsPosition,
): GpsPosition {
  return {
    ...truePos,
    accuracy: 5 + Math.random() * 4,
    timestamp: Date.now(),
  };
}
