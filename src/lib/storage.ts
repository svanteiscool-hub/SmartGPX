import type { PersistedState, SavedRoute } from '../types';
import { DEFAULT_SETTINGS } from '../types';
import { normalizeRoute } from './routeUtils';

/** Small, frequently written: progress, active route, settings, screen. */
const META_KEY = 'gpx-route-player-state';
/** Large (~1 MB per route), written only when the route list itself changes. */
const ROUTES_KEY = 'gpx-route-player-routes';

type PersistedMeta = Omit<PersistedState, 'routes'>;

function normalizeState(state: PersistedState): PersistedState {
  return {
    ...state,
    routes: state.routes.map(normalizeRoute),
  };
}

const DEFAULT_STATE: PersistedState = {
  routes: [],
  activeRouteId: null,
  progressIndex: 0,
  settings: DEFAULT_SETTINGS,
  lastScreen: 'home',
};

/** Route list identity from the last successful routes write. */
let lastSavedRoutes: SavedRoute[] | null = null;

/**
 * Bundled presets are no longer shipped; strip any leftover preset geometry
 * so old installs don't keep megabytes in WebView storage.
 */
function compactRouteForStorage(route: SavedRoute): SavedRoute {
  if (!route.id.startsWith('preset-')) {
    return route;
  }
  return {
    ...route,
    points: [],
    cumulativeDistances: [],
    rawPoints: [],
    rawCumulativeDistances: [],
    drawSegmentStarts: undefined,
    drawSegmentTimes: undefined,
    drawSegmentLanes: undefined,
  };
}

function safeSetItem(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch (err) {
    console.warn(`localStorage write failed for ${key}`, err);
  }
}

export function loadState(): PersistedState {
  try {
    const rawMeta = localStorage.getItem(META_KEY);
    const rawRoutes = localStorage.getItem(ROUTES_KEY);
    if (!rawMeta && !rawRoutes) return { ...DEFAULT_STATE };

    const parsed = (rawMeta ? JSON.parse(rawMeta) : {}) as Partial<PersistedState>;
    // Older builds stored routes inside the meta blob.
    const routes = rawRoutes
      ? (JSON.parse(rawRoutes) as SavedRoute[])
      : (parsed.routes ?? []);

    const state = normalizeState({
      routes,
      activeRouteId: parsed.activeRouteId ?? null,
      progressIndex: parsed.progressIndex ?? 0,
      settings: { ...DEFAULT_SETTINGS, ...parsed.settings },
      lastScreen: parsed.lastScreen ?? 'home',
    });

    if (!rawRoutes && parsed.routes) {
      saveState(state);
    }
    return state;
  } catch {
    try {
      localStorage.removeItem(META_KEY);
      localStorage.removeItem(ROUTES_KEY);
    } catch {
      /* ignore */
    }
    return { ...DEFAULT_STATE };
  }
}

/**
 * Persist app state. Progress updates arrive several times per second while
 * driving or simulating — only the small meta record is rewritten for those.
 */
export function saveState(state: PersistedState): void {
  if (state.routes !== lastSavedRoutes) {
    safeSetItem(
      ROUTES_KEY,
      JSON.stringify(state.routes.map(compactRouteForStorage)),
    );
    lastSavedRoutes = state.routes;
  }

  const meta: PersistedMeta = {
    activeRouteId: state.activeRouteId,
    progressIndex: state.progressIndex,
    settings: state.settings,
    lastScreen: state.lastScreen,
  };
  safeSetItem(META_KEY, JSON.stringify(meta));
}

export function clearAllData(): void {
  localStorage.removeItem(META_KEY);
  localStorage.removeItem(ROUTES_KEY);
  lastSavedRoutes = null;
}
