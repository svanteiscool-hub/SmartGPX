import type { GpsPosition, RoutePoint, SavedRoute } from '../types';
import { bearing, haversineDistance } from './geoUtils';
import { indexAtDistance } from './timeTravel';

/** Base simulation speed in meters per second (~54 km/h) */
export const SIM_SPEED_MPS = 15;

/** Simulation runs at this multiple of base speed (was 5 — too jumpy on Android WebView). */
export const SIM_SPEED_MULTIPLIER = 3;

export const SIM_EFFECTIVE_SPEED_MPS = SIM_SPEED_MPS * SIM_SPEED_MULTIPLIER;

/** Forward distance between demo backup maneuvers (meters) */
export const SIM_BACKUP_INTERVAL_M = 500;

/** How far the sim truck reverses to test forward-only progress (meters) */
export const SIM_BACKUP_REVERSE_M = 5;

/** Pause before reversing (milliseconds) */
export const SIM_BACKUP_STOP_MS = 1000;

/** Reverse speed during backup demo (meters per second) */
export const SIM_REVERSE_SPEED_MPS = 6;

export type SimulationPhase = 'forward' | 'stop' | 'reverse';

export interface SimulationState {
  pointIndex: number;
  /** Meters traveled into the segment after pointIndex */
  offsetMeters: number;
  finished: boolean;
  phase: SimulationPhase;
  /** Countdown while stopped before reversing */
  phaseRemainingMs: number;
  /** Meters left to reverse in current backup */
  reverseRemainingM: number;
  /** Next along-route distance that triggers a backup demo */
  nextBackupAtM: number;
}

export interface SimulationFrame {
  position: GpsPosition;
  alongRouteM: number;
}

/** The map can read the latest pair even when React publication is rate-limited. */
export function createSimulationFrameBuffer(uiIntervalMs: number) {
  let latest: SimulationFrame | null = null;
  let published: SimulationFrame | null = null;
  let publishedAt = -Infinity;

  return {
    getFrame: () => latest,
    setFrame: (frame: SimulationFrame) => { latest = frame; },
    takeForUi(now: number, force = false): SimulationFrame | null {
      if (!latest || latest === published || (!force && now - publishedAt < uiIntervalMs)) {
        return null;
      }
      published = latest;
      publishedAt = now;
      return latest;
    },
    clear() {
      latest = null;
      published = null;
      publishedAt = -Infinity;
    },
  };
}

export function createSimulationState(startIndex: number, route?: SavedRoute): SimulationState {
  const along =
    route && route.points.length > 0
      ? (route.cumulativeDistances[startIndex] ?? 0)
      : 0;
  const nextBackup =
    Math.floor(along / SIM_BACKUP_INTERVAL_M + 1) * SIM_BACKUP_INTERVAL_M;

  return {
    pointIndex: Math.max(0, startIndex),
    offsetMeters: 0,
    finished: false,
    phase: 'forward',
    phaseRemainingMs: 0,
    reverseRemainingM: 0,
    nextBackupAtM: Math.max(SIM_BACKUP_INTERVAL_M, nextBackup),
  };
}

export function createSimulationStateFromDistance(
  route: SavedRoute,
  distanceM: number,
): SimulationState {
  if (route.points.length === 0) {
    return createSimulationState(0, route);
  }

  const index = indexAtDistance(
    route.cumulativeDistances,
    route.points.length,
    distanceM,
  );
  const segStart = route.cumulativeDistances[index] ?? 0;
  return {
    ...createSimulationState(index, route),
    offsetMeters: Math.max(0, distanceM - segStart),
    finished: index >= route.points.length - 1,
  };
}

function interpolatePoint(
  a: RoutePoint,
  b: RoutePoint,
  t: number,
): { lat: number; lon: number } {
  return {
    lat: a.lat + t * (b.lat - a.lat),
    lon: a.lon + t * (b.lon - a.lon),
  };
}

function alongRouteMeters(state: SimulationState, route: SavedRoute): number {
  return (route.cumulativeDistances[state.pointIndex] ?? 0) + state.offsetMeters;
}

export function getSimulationAlongRouteM(
  state: SimulationState,
  route: SavedRoute,
): number {
  return alongRouteMeters(state, route);
}

export function getSimulationPosition(
  state: SimulationState,
  route: SavedRoute,
): GpsPosition {
  return positionFromState(state, route);
}

function positionFromState(
  state: SimulationState,
  route: SavedRoute,
  headingOverride?: number | null,
): GpsPosition {
  if (route.points.length === 0) {
    return {
      lat: 0,
      lon: 0,
      accuracy: 5,
      heading: headingOverride ?? null,
      timestamp: Date.now(),
      speedMps: 0,
    };
  }

  const finished = state.finished || state.pointIndex >= route.points.length - 1;
  const a = route.points[state.pointIndex] ?? route.points[0];
  const b =
    route.points[Math.min(state.pointIndex + 1, route.points.length - 1)] ??
    a;

  let lat = a.lat;
  let lon = a.lon;
  let heading: number | null = headingOverride ?? null;

  if (!finished && state.pointIndex < route.points.length - 1) {
    const segLen = haversineDistance(a.lat, a.lon, b.lat, b.lon);
    if (segLen === 0) {
      lat = b.lat;
      lon = b.lon;
      if (heading === null && state.pointIndex > 0) {
        const prev = route.points[state.pointIndex - 1];
        heading = bearing(prev.lat, prev.lon, b.lat, b.lon);
      }
    } else {
      const t = state.offsetMeters / segLen;
      const pos = interpolatePoint(a, b, t);
      lat = pos.lat;
      lon = pos.lon;
      if (heading === null) {
        heading =
          state.phase === 'reverse'
            ? (bearing(a.lat, a.lon, b.lat, b.lon) + 180) % 360
            : bearing(a.lat, a.lon, b.lat, b.lon);
      }
    }
  } else if (state.pointIndex > 0) {
    const prev = route.points[state.pointIndex - 1];
    if (heading === null) {
      heading = bearing(prev.lat, prev.lon, a.lat, a.lon);
    }
  }

  const speed =
    state.phase === 'reverse'
      ? SIM_REVERSE_SPEED_MPS
      : state.phase === 'forward'
        ? SIM_EFFECTIVE_SPEED_MPS
        : 0;

  return {
    lat,
    lon,
    accuracy: 5,
    heading,
    timestamp: Date.now(),
    speedMps: speed,
  };
}

/** Move forward along the GPX by distanceM (meters) */
function moveForward(
  state: SimulationState,
  route: SavedRoute,
  distanceM: number,
): SimulationState {
  if (state.finished || route.points.length < 2 || distanceM <= 0) {
    return state;
  }

  let { pointIndex, offsetMeters } = state;
  let remaining = distanceM;

  while (remaining > 0 && pointIndex < route.points.length - 1) {
    const a = route.points[pointIndex];
    const b = route.points[pointIndex + 1];
    const segLen = haversineDistance(a.lat, a.lon, b.lat, b.lon);

    if (segLen === 0) {
      pointIndex++;
      offsetMeters = 0;
      continue;
    }

    const distLeft = segLen - offsetMeters;

    if (remaining >= distLeft) {
      remaining -= distLeft;
      pointIndex++;
      offsetMeters = 0;
    } else {
      offsetMeters += remaining;
      remaining = 0;
    }
  }

  const finished = pointIndex >= route.points.length - 1;

  return {
    ...state,
    pointIndex,
    offsetMeters,
    finished,
  };
}

/** Move backward along the GPX by distanceM (meters) — visual only, progress must not follow */
function moveBackward(
  state: SimulationState,
  route: SavedRoute,
  distanceM: number,
): SimulationState {
  if (route.points.length < 2 || distanceM <= 0) {
    return state;
  }

  let { pointIndex, offsetMeters } = state;
  let remaining = distanceM;

  while (remaining > 0 && (pointIndex > 0 || offsetMeters > 0)) {
    if (offsetMeters > 0) {
      const step = Math.min(offsetMeters, remaining);
      offsetMeters -= step;
      remaining -= step;
      continue;
    }

    if (pointIndex > 0) {
      pointIndex--;
      const a = route.points[pointIndex];
      const b = route.points[pointIndex + 1];
      offsetMeters = haversineDistance(a.lat, a.lon, b.lat, b.lon);
    } else {
      break;
    }
  }

  return { ...state, pointIndex, offsetMeters, finished: false };
}

/**
 * Advance simulation along the route by elapsed time.
 * Every {@link SIM_BACKUP_INTERVAL_M} meters the truck stops and reverses
 * {@link SIM_BACKUP_REVERSE_M} meters to demonstrate forward-only progress.
 */
export function stepSimulation(
  state: SimulationState,
  route: SavedRoute,
  deltaMs: number,
  options?: {
    skipBackupDemo?: boolean;
    speedMps?: number;
    /** Editor reverse playback — move backward at speedMps until route start */
    editorReverse?: boolean;
  },
): { state: SimulationState; position: GpsPosition | null; isBackingUp: boolean } {
  if ((state.finished && !options?.editorReverse) || route.points.length < 2) {
    return {
      state: { ...state, finished: true },
      position: null,
      isBackingUp: false,
    };
  }

  let next = { ...state };
  const dt = Math.min(deltaMs, 100);

  if (options?.editorReverse) {
    const speedMps = options.speedMps ?? SIM_EFFECTIVE_SPEED_MPS;
    const reverseStep = speedMps * (dt / 1000);
    next = moveBackward(next, route, reverseStep);

    if (next.pointIndex === 0 && next.offsetMeters <= 0) {
      next = { ...next, pointIndex: 0, offsetMeters: 0, finished: false };
    }

    next.phase = 'reverse';

    return {
      state: next,
      position: positionFromState(next, route),
      isBackingUp: true,
    };
  }

  if (
    options?.skipBackupDemo &&
    next.phase === 'reverse' &&
    !options?.editorReverse
  ) {
    next.phase = 'forward';
    next.reverseRemainingM = 0;
    next.phaseRemainingMs = 0;
  }

  if (next.phase === 'stop') {
    next.phaseRemainingMs -= dt;
    if (next.phaseRemainingMs <= 0) {
      next.phase = 'reverse';
      next.reverseRemainingM = SIM_BACKUP_REVERSE_M;
      next.phaseRemainingMs = 0;
    }
    return {
      state: next,
      position: positionFromState(next, route),
      isBackingUp: false,
    };
  }

  if (next.phase === 'reverse') {
    const reverseStep = SIM_REVERSE_SPEED_MPS * (dt / 1000);
    const actualReverse = Math.min(reverseStep, next.reverseRemainingM);
    next = moveBackward(next, route, actualReverse);
    next.reverseRemainingM = Math.max(0, next.reverseRemainingM - actualReverse);

    if (next.reverseRemainingM <= 0) {
      next.phase = 'forward';
      next.nextBackupAtM += SIM_BACKUP_INTERVAL_M;
    }

    return {
      state: next,
      position: positionFromState(next, route),
      isBackingUp: true,
    };
  }

  // Forward phase — reset from editor reverse
  next.phase = 'forward';
  const speedMps = options?.speedMps ?? SIM_EFFECTIVE_SPEED_MPS;
  const forwardStep = speedMps * (dt / 1000);
  const beforeAlong = alongRouteMeters(next, route);
  next = moveForward(next, route, forwardStep);
  const afterAlong = alongRouteMeters(next, route);

  if (
    !options?.skipBackupDemo &&
    beforeAlong < next.nextBackupAtM &&
    afterAlong >= next.nextBackupAtM &&
    !next.finished
  ) {
    next.phase = 'stop';
    next.phaseRemainingMs = SIM_BACKUP_STOP_MS;
    return {
      state: next,
      position: positionFromState(next, route),
      isBackingUp: false,
    };
  }

  return {
    state: next,
    position: positionFromState(next, route),
    isBackingUp: false,
  };
}

/** @deprecated Use stepSimulation — kept for tests */
export function advanceSimulation(
  state: SimulationState,
  route: SavedRoute,
  deltaMs: number,
  speedMps = SIM_EFFECTIVE_SPEED_MPS,
): { state: SimulationState; position: GpsPosition | null } {
  if (state.phase !== 'forward') {
    return stepSimulation(state, route, deltaMs);
  }

  if (state.finished || route.points.length < 2) {
    return { state: { ...state, finished: true }, position: null };
  }

  const distanceM = speedMps * (deltaMs / 1000);
  const next = moveForward(state, route, distanceM);
  return {
    state: next,
    position: positionFromState(next, route),
  };
}

/** Estimated duration to complete remaining route at simulation speed */
export function estimateRemainingSimSeconds(
  route: SavedRoute,
  startIndex: number,
  speedMps = SIM_EFFECTIVE_SPEED_MPS,
): number {
  if (route.points.length < 2) return 0;
  const startDist = route.cumulativeDistances[startIndex] ?? 0;
  const endDist = route.cumulativeDistances[route.points.length - 1] ?? 0;
  return Math.max(0, (endDist - startDist) / speedMps);
}
