import { useCallback, useEffect, useRef, useState } from 'react';
import {
  indexAtDistance,
  positionAtDistance,
  positionAtRouteIndex,
  TIME_TRAVEL_PLAY_SPEED_MPS,
} from '../lib/timeTravel';
import type { GpsPosition, SavedRoute } from '../types';

const MAX_PLAY_SPEED_MULTIPLIER = 3;

interface UseTimeTravelOptions {
  route: SavedRoute | null;
  progressIndex: number;
  onSetProgressIndex: (index: number) => void;
}

interface UseTimeTravelResult {
  isTimeTraveling: boolean;
  timeTravelPosition: GpsPosition | null;
  isTimeTravelPlaying: boolean;
  lastPlaybackDirection: 'forward' | 'backward' | null;
  enterTimeTravel: () => void;
  exitTimeTravel: () => void;
  playTimeTravel: (direction: 'forward' | 'backward') => void;
  stopTimeTravelPlayback: () => void;
  scrubTimeTravelToIndex: (index: number) => void;
}

export function useTimeTravel({
  route,
  progressIndex,
  onSetProgressIndex,
}: UseTimeTravelOptions): UseTimeTravelResult {
  const [isTimeTraveling, setIsTimeTraveling] = useState(false);
  const [timeTravelPosition, setTimeTravelPosition] = useState<GpsPosition | null>(
    null,
  );
  const [isTimeTravelPlaying, setIsTimeTravelPlaying] = useState(false);
  const [lastPlaybackDirection, setLastPlaybackDirection] = useState<
    'forward' | 'backward' | null
  >(null);

  const routeRef = useRef(route);
  const progressRef = useRef(progressIndex);
  const playDistRef = useRef(0);
  const rafRef = useRef<number | null>(null);
  const lastTickRef = useRef<number | null>(null);
  const playingDirectionRef = useRef<'forward' | 'backward' | null>(null);
  const playSpeedMultiplierRef = useRef(1);
  const onSetProgressIndexRef = useRef(onSetProgressIndex);

  routeRef.current = route;
  progressRef.current = progressIndex;
  onSetProgressIndexRef.current = onSetProgressIndex;

  const applyDistance = useCallback((distance: number) => {
    const currentRoute = routeRef.current;
    if (!currentRoute || currentRoute.points.length === 0) return;

    const nextIndex = indexAtDistance(
      currentRoute.cumulativeDistances,
      currentRoute.points.length,
      distance,
    );
    onSetProgressIndexRef.current(nextIndex);
    setTimeTravelPosition(positionAtDistance(currentRoute, distance));
  }, []);

  const applyIndex = useCallback((index: number) => {
    const currentRoute = routeRef.current;
    if (!currentRoute || currentRoute.points.length === 0) return;

    onSetProgressIndexRef.current(index);
    setTimeTravelPosition(positionAtRouteIndex(currentRoute, index));
  }, []);

  const syncPlayDistanceFromIndex = useCallback((index: number) => {
    const currentRoute = routeRef.current;
    if (!currentRoute || currentRoute.points.length === 0) return;

    playDistRef.current =
      currentRoute.cumulativeDistances[
        Math.max(0, Math.min(index, currentRoute.points.length - 1))
      ] ?? 0;
  }, []);

  const stopTimeTravelPlayback = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    lastTickRef.current = null;
    playingDirectionRef.current = null;
    playSpeedMultiplierRef.current = 1;
    setIsTimeTravelPlaying(false);
  }, []);

  const runPlaybackTick = useCallback(
    (now: number) => {
      const activeRoute = routeRef.current;
      const activeDirection = playingDirectionRef.current;
      if (!activeRoute || !activeDirection) return;

      const dt = Math.min((now - (lastTickRef.current ?? now)) / 1000, 0.1);
      lastTickRef.current = now;
      const sign = activeDirection === 'forward' ? 1 : -1;
      const totalDist =
        activeRoute.cumulativeDistances[activeRoute.points.length - 1] ?? 0;
      const speed =
        TIME_TRAVEL_PLAY_SPEED_MPS * playSpeedMultiplierRef.current;

      playDistRef.current = Math.max(
        0,
        Math.min(totalDist, playDistRef.current + sign * speed * dt),
      );

      applyDistance(playDistRef.current);

      const atEnd =
        activeDirection === 'forward' && playDistRef.current >= totalDist;
      const atStart = activeDirection === 'backward' && playDistRef.current <= 0;
      if (atEnd || atStart) {
        stopTimeTravelPlayback();
        return;
      }

      rafRef.current = requestAnimationFrame(runPlaybackTick);
    },
    [applyDistance, stopTimeTravelPlayback],
  );

  const startTimeTravelPlayback = useCallback(
    (direction: 'forward' | 'backward') => {
      const currentRoute = routeRef.current;
      if (!currentRoute || currentRoute.points.length === 0) return;

      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }

      playingDirectionRef.current = direction;
      setLastPlaybackDirection(direction);
      setIsTimeTravelPlaying(true);
      lastTickRef.current = performance.now();
      syncPlayDistanceFromIndex(progressRef.current);
      rafRef.current = requestAnimationFrame(runPlaybackTick);
    },
    [runPlaybackTick, syncPlayDistanceFromIndex],
  );

  const cyclePlaySpeedMultiplier = useCallback(() => {
    playSpeedMultiplierRef.current =
      playSpeedMultiplierRef.current >= MAX_PLAY_SPEED_MULTIPLIER
        ? 1
        : playSpeedMultiplierRef.current + 1;
  }, []);

  const enterTimeTravel = useCallback(() => {
    const currentRoute = routeRef.current;
    if (!currentRoute || currentRoute.points.length === 0) return;
    setIsTimeTraveling(true);
    setLastPlaybackDirection(null);
    playSpeedMultiplierRef.current = 1;
    applyIndex(progressRef.current);
    syncPlayDistanceFromIndex(progressRef.current);
  }, [applyIndex, syncPlayDistanceFromIndex]);

  const exitTimeTravel = useCallback(() => {
    stopTimeTravelPlayback();
    setIsTimeTraveling(false);
    setTimeTravelPosition(null);
    setLastPlaybackDirection(null);
  }, [stopTimeTravelPlayback]);

  const playTimeTravel = useCallback(
    (direction: 'forward' | 'backward') => {
      const currentRoute = routeRef.current;
      if (!currentRoute || currentRoute.points.length === 0) return;

      if (
        playingDirectionRef.current === direction &&
        rafRef.current !== null
      ) {
        cyclePlaySpeedMultiplier();
        return;
      }

      playSpeedMultiplierRef.current = 1;
      startTimeTravelPlayback(direction);
    },
    [cyclePlaySpeedMultiplier, startTimeTravelPlayback],
  );

  const scrubTimeTravelToIndex = useCallback(
    (index: number) => {
      stopTimeTravelPlayback();
      applyIndex(index);
      syncPlayDistanceFromIndex(index);
    },
    [applyIndex, stopTimeTravelPlayback, syncPlayDistanceFromIndex],
  );

  useEffect(() => {
    if (!isTimeTraveling || !route || playingDirectionRef.current) return;
    setTimeTravelPosition(positionAtRouteIndex(route, progressIndex));
    syncPlayDistanceFromIndex(progressIndex);
  }, [isTimeTraveling, route, progressIndex, syncPlayDistanceFromIndex]);

  useEffect(() => () => stopTimeTravelPlayback(), [stopTimeTravelPlayback]);

  return {
    isTimeTraveling,
    timeTravelPosition,
    isTimeTravelPlaying,
    lastPlaybackDirection,
    enterTimeTravel,
    exitTimeTravel,
    playTimeTravel,
    stopTimeTravelPlayback,
    scrubTimeTravelToIndex,
  };
}
