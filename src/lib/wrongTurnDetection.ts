/** Alert when this far from the expected route position (meters) */
export const WRONG_TURN_DISTANCE_M = 20;

/** Alert when off track continuously for this long (milliseconds) */
export const WRONG_TURN_DURATION_MS = 5000;

/** Start counting off-track time beyond this distance (meters) */
export const WRONG_TURN_OFF_TRACK_M = 10;

/** Clear wrong-turn state when back within this distance (meters) */
export const WRONG_TURN_RESET_M = 12;

/** Must be this close to count as having joined the route */
export const ON_ROUTE_M = WRONG_TURN_RESET_M;

export interface WrongTurnTracker {
  offTrackSince: number | null;
  hasBeenOnRoute: boolean;
}

export function createWrongTurnTracker(): WrongTurnTracker {
  return { offTrackSince: null, hasBeenOnRoute: false };
}

export function updateWrongTurnTracker(
  tracker: WrongTurnTracker,
  distFromRoute: number,
  now: number,
): { tracker: WrongTurnTracker; isWrongTurn: boolean } {
  const hasBeenOnRoute =
    tracker.hasBeenOnRoute || distFromRoute <= ON_ROUTE_M;

  if (!hasBeenOnRoute) {
    return {
      tracker: { offTrackSince: null, hasBeenOnRoute: false },
      isWrongTurn: false,
    };
  }

  if (distFromRoute <= WRONG_TURN_RESET_M) {
    return {
      tracker: { offTrackSince: null, hasBeenOnRoute: true },
      isWrongTurn: false,
    };
  }

  let offTrackSince = tracker.offTrackSince;
  if (distFromRoute > WRONG_TURN_OFF_TRACK_M) {
    if (offTrackSince === null) {
      offTrackSince = now;
    }
  } else {
    offTrackSince = null;
  }

  const offTrackDurationMs =
    offTrackSince !== null ? now - offTrackSince : 0;
  const isWrongTurn =
    distFromRoute >= WRONG_TURN_DISTANCE_M ||
    offTrackDurationMs >= WRONG_TURN_DURATION_MS;

  return {
    tracker: { offTrackSince, hasBeenOnRoute: true },
    isWrongTurn,
  };
}
