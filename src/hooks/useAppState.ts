import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  buildEditedRouteVersion,
  type EditorSavePayload,
} from '../lib/editorRoute';
import { loadGpxFile } from '../lib/gpxParser';
import { getProgressRouteContext, getMatchingGeometry } from '../lib/routeGeometry';
import { createRouteStop } from '../lib/stopUtils';
import {
  continueFromHere,
  type ContinueFromHereResult,
  type LastContinueContext,
  isRouteComplete,
  progressFromSimulation,
} from '../lib/progressEngine';
import { GPS_STALE_AFTER_MS } from '../lib/liveGps';
import { matchLiveRoute, type LiveRouteMatch } from '../lib/liveRouteMatch';
import { loadState, saveState } from '../lib/storage';
import {
  deleteStopPackage,
  purgeEmptyStopPackages,
  saveStopPackageFromRoute,
  syncAllStopPackages,
} from '../lib/stopPackageStorage';
import type {
  AppSettings,
  GpsPosition,
  LookAheadMeters,
  PersistedState,
  RotationMode,
  SavedRoute,
  Screen,
} from '../types';
import { DEFAULT_SETTINGS } from '../types';

export interface AppActions {
  loadRoute: (file: File) => Promise<void>;
  importRoute: (route: SavedRoute) => void;
  selectRoute: (routeId: string) => void;
  deleteRoute: (routeId: string) => void;
  deleteStarPackage: (packageId: string) => void;
  setScreen: (screen: Screen) => void;
  setLookAhead: (meters: LookAheadMeters) => void;
  setLookAheadEnabled: (enabled: boolean) => void;
  setRotationMode: (mode: RotationMode) => void;
  setSoundsEnabled: (enabled: boolean) => void;
  setStopArrivalSoundEnabled: (enabled: boolean) => void;
  resetProgress: () => void;
  restartRoute: () => void;
  clearAllRoutes: () => void;
  handleContinueFromHere: (lat: number, lon: number) => ContinueFromHereResult;
  updateGpsProgress: (fix: GpsPosition) => void;
  setProgressIndex: (index: number) => void;
  resumeRoute: () => void;
  addStop: (lat: number, lon: number, name: string) => void;
  updateStop: (stopId: string, name: string) => void;
  removeStop: (stopId: string) => void;
  markStopVisited: (stopId: string) => void;
  unmarkStopVisited: (stopId: string) => void;
  saveEditedRouteVersion: (payload: EditorSavePayload) => string;
}

interface LiveRouteFrame {
  routeId: string;
  points: SavedRoute['points'];
  index: number;
  alongRouteM: number;
  position: GpsPosition;
}

export interface AppContextValue {
  routes: SavedRoute[];
  activeRoute: SavedRoute | null;
  progressIndex: number;
  liveRouteFrame: LiveRouteFrame | null;
  settings: AppSettings;
  screen: Screen;
  canResume: boolean;
  actions: AppActions;
}

export function useAppState(): AppContextValue {
  const [state, setState] = useState<PersistedState>(() => {
    const loaded = loadState();
    const normalized = normalizeProgressForCompletedRoute(loaded);
    syncAllStopPackages(normalized.routes);
    if (normalized.progressIndex !== loaded.progressIndex) {
      saveState(normalized);
    }
    return normalized;
  });
  const stateRef = useRef(state);
  stateRef.current = state;
  const lastContinueRef = useRef<LastContinueContext | null>(null);
  const [liveFrame, setLiveFrame] = useState<LiveRouteFrame | null>(null);
  const liveMatchRef = useRef<{
    routeId: string;
    points: SavedRoute['points'];
    index: number;
    timestamp: number;
    anchor: LiveRouteMatch | null;
  } | null>(null);
  const resetLiveMatch = useCallback(() => {
    liveMatchRef.current = null;
    setLiveFrame(null);
  }, []);

  const persist = useCallback((next: PersistedState) => {
    const routesChanged = next.routes !== stateRef.current.routes;
    stateRef.current = next;
    setState(next);
    saveState(next);
    if (routesChanged) {
      syncAllStopPackages(next.routes);
    }
  }, []);

  // Android / home: no bundled presets — drop leftover preset-* routes and empty star packs.
  useEffect(() => {
    purgeEmptyStopPackages();
    const current = stateRef.current;
    const withoutPresets = current.routes.filter(
      (r) => !r.id.startsWith('preset-'),
    );
    if (withoutPresets.length === current.routes.length) return;
    const activeStillThere =
      current.activeRouteId !== null &&
      withoutPresets.some((r) => r.id === current.activeRouteId);
    persist({
      ...current,
      routes: withoutPresets,
      activeRouteId: activeStillThere ? current.activeRouteId : null,
      progressIndex: activeStillThere ? current.progressIndex : 0,
      lastScreen:
        current.lastScreen === 'map' && !activeStillThere
          ? 'home'
          : current.lastScreen,
    });
  }, [persist]);

  const update = useCallback(
    (fn: (prev: PersistedState) => PersistedState) => {
      const next = fn(stateRef.current);
      persist(next);
    },
    [persist],
  );

  const activeRoute = useMemo(
    () => state.routes.find((r) => r.id === state.activeRouteId) ?? null,
    [state.routes, state.activeRouteId],
  );

  const canResume = state.activeRouteId !== null;

  const actions: AppActions = useMemo(
    () => ({
      loadRoute: async (file: File) => {
        const route = await loadGpxFile(file);
        saveStopPackageFromRoute(
          route.name,
          route.stops ?? [],
          route.visitedStopIds ?? [],
        );
        update((prev) => ({
          ...prev,
          routes: [...prev.routes, route],
          activeRouteId: route.id,
          progressIndex: 0,
          lastScreen: 'map',
        }));
      },

      importRoute: (route: SavedRoute) => {
        saveStopPackageFromRoute(
          route.name,
          route.stops ?? [],
          route.visitedStopIds ?? [],
        );
        update((prev) => ({
          ...prev,
          routes: [...prev.routes, route],
          activeRouteId: route.id,
          progressIndex: 0,
          lastScreen: 'map',
        }));
      },

      selectRoute: (routeId: string) => {
        resetLiveMatch();
        update((prev) => ({
          ...prev,
          activeRouteId: routeId,
          progressIndex: 0,
          lastScreen: 'map',
        }));
      },

      deleteRoute: (routeId: string) => {
        update((prev) => {
          const routes = prev.routes.filter((r) => r.id !== routeId);
          const activeRouteId =
            prev.activeRouteId === routeId
              ? routes[0]?.id ?? null
              : prev.activeRouteId;
          return {
            ...prev,
            routes,
            activeRouteId,
            progressIndex: activeRouteId ? prev.progressIndex : 0,
          };
        });
      },

      deleteStarPackage: (packageId: string) => {
        deleteStopPackage(packageId);
      },

      setScreen: (screen: Screen) => {
        update((prev) => ({ ...prev, lastScreen: screen }));
      },

      setLookAhead: (meters: LookAheadMeters) => {
        update((prev) => ({
          ...prev,
          settings: { ...prev.settings, lookAheadMeters: meters },
        }));
      },

      setLookAheadEnabled: (enabled: boolean) => {
        update((prev) => ({
          ...prev,
          settings: { ...prev.settings, lookAheadEnabled: enabled },
        }));
      },

      setRotationMode: (mode: RotationMode) => {
        update((prev) => ({
          ...prev,
          settings: { ...prev.settings, rotationMode: mode },
        }));
      },

      setSoundsEnabled: (enabled: boolean) => {
        update((prev) => ({
          ...prev,
          settings: { ...prev.settings, soundsEnabled: enabled },
        }));
      },

      setStopArrivalSoundEnabled: (enabled: boolean) => {
        update((prev) => ({
          ...prev,
          settings: { ...prev.settings, stopArrivalSoundEnabled: enabled },
        }));
      },

      resetProgress: () => {
        lastContinueRef.current = null;
        resetLiveMatch();
        update((prev) => ({ ...prev, progressIndex: 0 }));
      },

      restartRoute: () => {
        lastContinueRef.current = null;
        resetLiveMatch();
        update((prev) => ({
          ...prev,
          progressIndex: 0,
          settings: { ...prev.settings, lookAheadEnabled: true },
          routes: prev.routes.map((route) =>
            route.id === prev.activeRouteId
              ? { ...route, visitedStopIds: [] }
              : route,
          ),
        }));
      },

      clearAllRoutes: () => {
        persist({
          routes: [],
          activeRouteId: null,
          progressIndex: 0,
          settings: stateRef.current.settings,
          lastScreen: 'home',
        });
      },

      handleContinueFromHere: (lat: number, lon: number) => {
        const current = stateRef.current;
        const route = current.routes.find((r) => r.id === current.activeRouteId);
        if (!route) {
          return {
            index: current.progressIndex,
            candidates: [],
            usedAlternate: false,
            alternateAvailable: false,
          };
        }

        const result = continueFromHere(
          lat,
          lon,
          getProgressRouteContext(route),
          current.progressIndex,
          lastContinueRef.current,
        );

        const routeComplete = isRouteComplete(route, current.progressIndex);
        const shouldApply =
          result.candidates.length > 0 &&
          (result.index !== current.progressIndex ||
            (routeComplete && result.index < current.progressIndex));

        lastContinueRef.current = {
          timestamp: Date.now(),
          selectedIndex: result.index,
          candidates: result.candidates,
        };

        if (shouldApply) {
          resetLiveMatch();
          update((prev) => ({
            ...prev,
            progressIndex: result.index,
            settings: { ...prev.settings, lookAheadEnabled: true },
          }));
        } else if (result.candidates.length > 0) {
          update((prev) => ({
            ...prev,
            settings: { ...prev.settings, lookAheadEnabled: true },
          }));
        }

        return result;
      },

      setProgressIndex: (index: number) => {
        const current = stateRef.current;
        const route = current.routes.find((r) => r.id === current.activeRouteId);
        if (!route) return;
        const matching = getMatchingGeometry(route);
        const clamped = progressFromSimulation(index, matching.points.length);
        if (clamped !== current.progressIndex) {
          resetLiveMatch();
          update((prev) => ({ ...prev, progressIndex: clamped }));
        }
      },

      updateGpsProgress: (fix: GpsPosition) => {
        const current = stateRef.current;
        const route = current.routes.find((r) => r.id === current.activeRouteId);
        if (!route || Date.now() - fix.timestamp >= GPS_STALE_AFTER_MS) return;
        const geometry = getMatchingGeometry(route);
        const index = current.progressIndex;
        const last = liveMatchRef.current;
        const tracked = last?.routeId === route.id && last.points === geometry.points && last.index === index
          ? last
          : null;
        if (tracked && fix.timestamp <= tracked.timestamp) return;
        const match = matchLiveRoute(geometry, fix, index, tracked?.anchor ?? null);
        const anchor = match ?? tracked?.anchor ?? null;
        const nextIndex = match?.index ?? index;
        liveMatchRef.current = {
          routeId: route.id, points: geometry.points, index: nextIndex, timestamp: fix.timestamp, anchor,
        };
        setLiveFrame({
          routeId: route.id,
          points: geometry.points,
          index: nextIndex,
          alongRouteM: anchor?.alongRouteM ?? geometry.cumulativeDistances[index] ?? 0,
          position: match ? { ...fix, lat: match.point.lat, lon: match.point.lon } : fix,
        });
        if (nextIndex !== index) {
          update((prev) => ({ ...prev, progressIndex: nextIndex }));
        }
      },

      resumeRoute: () => {
        update((prev) => {
          const route = prev.routes.find((r) => r.id === prev.activeRouteId);
          const progressIndex =
            route && isRouteComplete(route, prev.progressIndex)
              ? 0
              : prev.progressIndex;
          if (progressIndex === 0) {
            lastContinueRef.current = null;
          }
          return { ...prev, progressIndex, lastScreen: 'map' };
        });
      },

      addStop: (lat: number, lon: number, name: string) => {
        const trimmed = name.trim();
        if (!trimmed) return;

        update((prev) => {
          const routeIndex = prev.routes.findIndex((r) => r.id === prev.activeRouteId);
          if (routeIndex < 0) return prev;

          const route = prev.routes[routeIndex];
          const stop = createRouteStop(lat, lon, trimmed, route);
          const routes = [...prev.routes];
          routes[routeIndex] = {
            ...route,
            stops: [...(route.stops ?? []), stop],
          };

          return { ...prev, routes };
        });
      },

      updateStop: (stopId: string, name: string) => {
        const trimmed = name.trim();
        if (!trimmed) return;

        update((prev) => {
          const routeIndex = prev.routes.findIndex((r) => r.id === prev.activeRouteId);
          if (routeIndex < 0) return prev;

          const route = prev.routes[routeIndex];
          const stops = route.stops ?? [];
          const stopIndex = stops.findIndex((s) => s.id === stopId);
          if (stopIndex < 0) return prev;

          const updatedStops = [...stops];
          updatedStops[stopIndex] = { ...updatedStops[stopIndex], name: trimmed };

          const routes = [...prev.routes];
          routes[routeIndex] = { ...route, stops: updatedStops };

          return { ...prev, routes };
        });
      },

      removeStop: (stopId: string) => {
        update((prev) => {
          const routeIndex = prev.routes.findIndex((r) => r.id === prev.activeRouteId);
          if (routeIndex < 0) return prev;

          const route = prev.routes[routeIndex];
          const routes = [...prev.routes];
          routes[routeIndex] = {
            ...route,
            stops: (route.stops ?? []).filter((s) => s.id !== stopId),
            visitedStopIds: (route.visitedStopIds ?? []).filter((id) => id !== stopId),
          };

          return { ...prev, routes };
        });
      },

      markStopVisited: (stopId: string) => {
        update((prev) => {
          const routeIndex = prev.routes.findIndex((r) => r.id === prev.activeRouteId);
          if (routeIndex < 0) return prev;

          const route = prev.routes[routeIndex];
          const visited = new Set(route.visitedStopIds ?? []);
          if (visited.has(stopId)) return prev;

          visited.add(stopId);
          const routes = [...prev.routes];
          routes[routeIndex] = {
            ...route,
            visitedStopIds: [...visited],
          };

          return { ...prev, routes };
        });
      },

      unmarkStopVisited: (stopId: string) => {
        update((prev) => {
          const routeIndex = prev.routes.findIndex((r) => r.id === prev.activeRouteId);
          if (routeIndex < 0) return prev;

          const route = prev.routes[routeIndex];
          const visited = (route.visitedStopIds ?? []).filter((id) => id !== stopId);
          if (visited.length === (route.visitedStopIds ?? []).length) return prev;

          const routes = [...prev.routes];
          routes[routeIndex] = {
            ...route,
            visitedStopIds: visited,
          };

          return { ...prev, routes };
        });
      },

      saveEditedRouteVersion: (payload: EditorSavePayload) => {
        const newRoute = buildEditedRouteVersion(payload);
        update((prev) => ({
          ...prev,
          routes: [...prev.routes, newRoute],
          activeRouteId: newRoute.id,
          progressIndex: 0,
          lastScreen: 'home',
        }));
        return newRoute.id;
      },
    }),
    [update, persist, resetLiveMatch],
  );

  return {
    routes: state.routes,
    activeRoute,
    progressIndex: state.progressIndex,
    liveRouteFrame: liveFrame?.routeId === activeRoute?.id &&
      liveFrame?.points === activeRoute?.points && liveFrame?.index === state.progressIndex ? liveFrame : null,
    settings: state.settings,
    screen: state.lastScreen,
    canResume,
    actions,
  };
}

/** Match before the map paints so the marker and route progress use one fix. */
export function useProgressSync(
  updateGpsProgress: (fix: GpsPosition) => void,
  enabled: boolean,
  routeId: string | undefined,
  fix: GpsPosition | null,
) {
  useLayoutEffect(() => {
    if (enabled && routeId && fix) updateGpsProgress(fix);
  }, [enabled, routeId, fix, updateGpsProgress]);
}

export { DEFAULT_SETTINGS };

function normalizeProgressForCompletedRoute(state: PersistedState): PersistedState {
  const route = state.routes.find((r) => r.id === state.activeRouteId);
  if (!route || !isRouteComplete(route, state.progressIndex)) {
    return state;
  }
  return { ...state, progressIndex: 0 };
}
