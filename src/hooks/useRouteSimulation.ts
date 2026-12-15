import { Capacitor } from '@capacitor/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { bearing } from '../lib/geoUtils';
import { applySimGpsEffects } from '../lib/simGpsEffects';
import {
  createSimulationFrameBuffer,
  createSimulationState,
  createSimulationStateFromDistance,
  getSimulationAlongRouteM,
  getSimulationPosition,
  SIM_EFFECTIVE_SPEED_MPS,
  stepSimulation,
  type SimulationFrame,
  type SimulationState,
} from '../lib/routeSimulation';
import { indexAtDistance } from '../lib/timeTravel';
import type { GpsPosition, SavedRoute } from '../types';

const MAX_PLAY_SPEED_MULTIPLIER = 3;
/** Cap React GPS updates during sim so the phone UI is not re-rendered every frame. */
const SIM_UI_PUBLISH_MS = Capacitor.isNativePlatform() ? 40 : 0;

interface UseRouteSimulationOptions {
  route: SavedRoute | null;
  startIndex: number;
  enabled: boolean;
  paused: boolean;
  onProgressUpdate: (pointIndex: number) => void;
  onLookAheadEnabledChange?: (enabled: boolean) => void;
  skipBackupDemo?: boolean;
  playbackSpeedMps?: number;
  reversePlayback?: boolean;
  bidirectionalProgress?: boolean;
  manualPlayback?: boolean;
  /** Accuracy jitter only — never moves lat/lon off route */
  simGpsEffects?: boolean;
}

interface UseRouteSimulationResult {
  isSimulating: boolean;
  simPosition: GpsPosition | null;
  simAlongRouteM: number;
  getSimulationFrame: () => SimulationFrame | null;
  isSimBackingUp: boolean;
  isSimPlaying: boolean;
  lastSimPlaybackDirection: 'forward' | 'backward' | null;
  startSimulation: () => void;
  stopSimulation: () => void;
  toggleSimulation: () => void;
  syncSimToIndex: (index: number) => void;
  syncSimToDistance: (distanceM: number) => void;
  playSimulation: (direction: 'forward' | 'backward') => void;
  stopSimulationPlayback: () => void;
  scrubSimulationToIndex: (index: number) => void;
}

export function useRouteSimulation({
  route,
  startIndex,
  enabled,
  paused,
  onProgressUpdate,
  onLookAheadEnabledChange,
  skipBackupDemo = false,
  playbackSpeedMps,
  reversePlayback = false,
  bidirectionalProgress = false,
  manualPlayback = false,
  simGpsEffects = false,
}: UseRouteSimulationOptions): UseRouteSimulationResult {
  const [isSimulating, setIsSimulating] = useState(false);
  const [simPosition, setSimPosition] = useState<GpsPosition | null>(null);
  const [simAlongRouteM, setSimAlongRouteM] = useState(0);
  const [isSimBackingUp, setIsSimBackingUp] = useState(false);
  const [isSimPlaying, setIsSimPlaying] = useState(false);
  const [lastSimPlaybackDirection, setLastSimPlaybackDirection] = useState<
    'forward' | 'backward' | null
  >(null);

  const simStateRef = useRef<SimulationState>(createSimulationState(0));
  const [frameBuffer] = useState(() => createSimulationFrameBuffer(SIM_UI_PUBLISH_MS));
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const rafRef = useRef<number | null>(null);
  const lastTickRef = useRef<number | null>(null);
  const maxProgressIndexRef = useRef(-1);
  const playbackDirectionRef = useRef<'forward' | 'backward' | null>(null);
  const playSpeedMultiplierRef = useRef(1);
  const onProgressUpdateRef = useRef(onProgressUpdate);
  onProgressUpdateRef.current = onProgressUpdate;
  const simOptionsRef = useRef({
    skipBackupDemo,
    playbackSpeedMps,
    reversePlayback,
    bidirectionalProgress,
    manualPlayback,
    simGpsEffects,
  });
  simOptionsRef.current = {
    skipBackupDemo,
    playbackSpeedMps,
    reversePlayback,
    bidirectionalProgress,
    manualPlayback,
    simGpsEffects,
  };

  const publishFrameToUi = useCallback(
    (force = false) => {
      const frame = frameBuffer.takeForUi(performance.now(), force);
      if (!frame) return;
      setSimPosition(
        simOptionsRef.current.simGpsEffects
          ? applySimGpsEffects(frame.position)
          : frame.position,
      );
      setSimAlongRouteM(frame.alongRouteM);
    },
    [frameBuffer],
  );

  const stopSimulation = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    lastTickRef.current = null;
    frameBuffer.clear();
    playbackDirectionRef.current = null;
    playSpeedMultiplierRef.current = 1;
    maxProgressIndexRef.current = -1;
    setIsSimulating(false);
    setIsSimBackingUp(false);
    setIsSimPlaying(false);
    setLastSimPlaybackDirection(null);
    setSimPosition(null);
    setSimAlongRouteM(0);
  }, [frameBuffer]);

  const reportProgress = useCallback((pointIndex: number) => {
    if (pointIndex > maxProgressIndexRef.current) {
      maxProgressIndexRef.current = pointIndex;
      onProgressUpdateRef.current(pointIndex);
    }
  }, []);

  const reportProgressFromState = useCallback(
    (state: SimulationState, currentRoute: SavedRoute) => {
      const alongM = getSimulationAlongRouteM(state, currentRoute);
      const pointIndex = indexAtDistance(
        currentRoute.cumulativeDistances,
        currentRoute.points.length,
        alongM,
      );
      onProgressUpdateRef.current(pointIndex);
    },
    [],
  );

  const applyStateToUi = useCallback(
    (state: SimulationState, currentRoute: SavedRoute) => {
      simStateRef.current = state;
      frameBuffer.setFrame({
        position: getSimulationPosition(state, currentRoute),
        alongRouteM: getSimulationAlongRouteM(state, currentRoute),
      });
      publishFrameToUi(true);
      setIsSimBackingUp(state.phase === 'reverse');
      if (
        simOptionsRef.current.manualPlayback ||
        simOptionsRef.current.bidirectionalProgress
      ) {
        reportProgressFromState(state, currentRoute);
      }
    },
    [frameBuffer, publishFrameToUi, reportProgressFromState],
  );

  const syncSimToDistance = useCallback(
    (distanceM: number) => {
      if (!route) return;
      applyStateToUi(createSimulationStateFromDistance(route, distanceM), route);
    },
    [route, applyStateToUi],
  );

  const syncSimToIndex = useCallback(
    (index: number) => {
      if (!route || route.points.length === 0) return;
      syncSimToDistance(route.cumulativeDistances[index] ?? 0);
    },
    [route, syncSimToDistance],
  );

  const stopSimulationPlayback = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    lastTickRef.current = null;
    playbackDirectionRef.current = null;
    playSpeedMultiplierRef.current = 1;
    publishFrameToUi(true);
    setIsSimPlaying(false);
  }, [publishFrameToUi]);

  const tick = useCallback((now: number) => {
    rafRef.current = null;
    if (pausedRef.current) return;

    const currentRoute = route;
    if (!currentRoute) {
      stopSimulation();
      return;
    }

    const direction = playbackDirectionRef.current;
    const {
      skipBackupDemo: skipBackup,
      playbackSpeedMps: speedOverride,
      reversePlayback: editorReverse,
      bidirectionalProgress: bidirectional,
      manualPlayback: manual,
    } = simOptionsRef.current;

    if (manual && !direction) {
      return;
    }

    const last = lastTickRef.current ?? now;
    lastTickRef.current = now;
    const deltaMs = Math.min(now - last, 100);

    const playReverse = manual ? direction === 'backward' : editorReverse;
    const playForward = manual ? direction === 'forward' : !editorReverse;
    const speedMultiplier = manual ? playSpeedMultiplierRef.current : 1;
    const speedMps =
      (speedOverride ?? SIM_EFFECTIVE_SPEED_MPS) * speedMultiplier;

    const { state, position, isBackingUp } = stepSimulation(
      simStateRef.current,
      currentRoute,
      deltaMs,
      {
        skipBackupDemo: skipBackup || manual,
        speedMps,
        editorReverse: playReverse,
      },
    );
    simStateRef.current = state;
    setIsSimBackingUp(isBackingUp);

    if (position) {
      frameBuffer.setFrame({
        position: { ...position, speedMps: position.speedMps ?? speedMps },
        alongRouteM: getSimulationAlongRouteM(state, currentRoute),
      });
      publishFrameToUi();
      if (manual || bidirectional) {
        reportProgressFromState(state, currentRoute);
      } else if (state.phase === 'forward' && playForward) {
        reportProgress(state.pointIndex);
      }
    }

    if (state.finished && playForward && !playReverse) {
      reportProgress(currentRoute.points.length - 1);
      stopSimulationPlayback();
      return;
    }

    if (
      manual &&
      playReverse &&
      state.pointIndex === 0 &&
      state.offsetMeters <= 0
    ) {
      stopSimulationPlayback();
      return;
    }

    rafRef.current = requestAnimationFrame(tick);
  }, [
    route,
    frameBuffer,
    stopSimulation,
    reportProgress,
    reportProgressFromState,
    publishFrameToUi,
    stopSimulationPlayback,
  ]);

  const startSimulationPlayback = useCallback(
    (direction: 'forward' | 'backward') => {
      if (!route || pausedRef.current) return;
      playbackDirectionRef.current = direction;
      setLastSimPlaybackDirection(direction);
      setIsSimPlaying(true);
      lastTickRef.current = null;
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
      }
      rafRef.current = requestAnimationFrame(tick);
    },
    [route, tick],
  );

  const playSimulation = useCallback(
    (direction: 'forward' | 'backward') => {
      if (!route || pausedRef.current) return;

      if (
        playbackDirectionRef.current === direction &&
        rafRef.current !== null
      ) {
        playSpeedMultiplierRef.current =
          playSpeedMultiplierRef.current >= MAX_PLAY_SPEED_MULTIPLIER
            ? 1
            : playSpeedMultiplierRef.current + 1;
        return;
      }

      playSpeedMultiplierRef.current = 1;
      startSimulationPlayback(direction);
    },
    [route, startSimulationPlayback],
  );

  const scrubSimulationToIndex = useCallback(
    (index: number) => {
      stopSimulationPlayback();
      syncSimToIndex(index);
    },
    [stopSimulationPlayback, syncSimToIndex],
  );

  const startSimulation = useCallback(() => {
    if (!route?.points.length || !enabled) return;

    stopSimulation();
    simStateRef.current = createSimulationState(startIndex, route);
    lastTickRef.current = null;
    maxProgressIndexRef.current = startIndex;
    onLookAheadEnabledChange?.(true);

    const initial = route.points[startIndex] ?? route.points[0];
    const nextPt = route.points[Math.min(startIndex + 1, route.points.length - 1)];
    frameBuffer.setFrame({
      position: {
        lat: initial.lat,
        lon: initial.lon,
        accuracy: 5,
        heading:
          startIndex < route.points.length - 1
            ? bearing(initial.lat, initial.lon, nextPt.lat, nextPt.lon)
            : null,
        speedMps: SIM_EFFECTIVE_SPEED_MPS,
        timestamp: Date.now(),
      },
      alongRouteM: getSimulationAlongRouteM(simStateRef.current, route),
    });
    publishFrameToUi(true);

    if (simOptionsRef.current.manualPlayback || simOptionsRef.current.bidirectionalProgress) {
      reportProgressFromState(simStateRef.current, route);
    } else {
      reportProgress(startIndex);
    }

    setIsSimulating(true);

    if (!simOptionsRef.current.manualPlayback && !pausedRef.current) {
      playbackDirectionRef.current = 'forward';
      setIsSimPlaying(true);
      rafRef.current = requestAnimationFrame(tick);
    }
  }, [
    route,
    frameBuffer,
    enabled,
    startIndex,
    stopSimulation,
    tick,
    onLookAheadEnabledChange,
    reportProgress,
    reportProgressFromState,
    publishFrameToUi,
  ]);

  const toggleSimulation = useCallback(() => {
    if (isSimulating) {
      stopSimulation();
    } else {
      startSimulation();
    }
  }, [isSimulating, startSimulation, stopSimulation]);

  useEffect(() => {
    if (!enabled) stopSimulation();
  }, [enabled, stopSimulation]);

  useEffect(() => {
    if (!isSimulating) return;

    if (paused) {
      // Keep playback direction so resume can restart the RAF loop.
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      lastTickRef.current = null;
      publishFrameToUi(true);
      setIsSimPlaying(false);
      return;
    }

    if (rafRef.current === null) {
      if (simOptionsRef.current.manualPlayback && !playbackDirectionRef.current) return;
      if (!playbackDirectionRef.current) {
        playbackDirectionRef.current = 'forward';
      }
      lastTickRef.current = null;
      setIsSimPlaying(true);
      rafRef.current = requestAnimationFrame(tick);
    }
  }, [paused, isSimulating, tick, publishFrameToUi]);

  useEffect(() => () => stopSimulation(), [stopSimulation]);

  return {
    isSimulating,
    simPosition,
    simAlongRouteM,
    getSimulationFrame: frameBuffer.getFrame,
    isSimBackingUp,
    isSimPlaying,
    lastSimPlaybackDirection,
    startSimulation,
    stopSimulation,
    toggleSimulation,
    syncSimToIndex,
    syncSimToDistance,
    playSimulation,
    stopSimulationPlayback,
    scrubSimulationToIndex,
  };
}
