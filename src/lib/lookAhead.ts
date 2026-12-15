import type { LookAheadMeters } from '../types';
import { LOOK_AHEAD_OPTIONS } from '../types';

/** Advance to the next look-ahead distance, wrapping at max */
export function nextLookAheadMeters(current: LookAheadMeters): LookAheadMeters {
  const idx = LOOK_AHEAD_OPTIONS.indexOf(current);
  const next = idx < 0 ? 0 : (idx + 1) % LOOK_AHEAD_OPTIONS.length;
  return LOOK_AHEAD_OPTIONS[next];
}
