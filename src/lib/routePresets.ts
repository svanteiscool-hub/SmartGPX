import type { SavedRoute } from '../types';
import { normalizeRoute } from './routeUtils';

/** Bundled day routes shipped under /public/presets */
const PRESET_FILES = [
  // Relative URLs so Capacitor WebView (base: './') can load bundled presets.
  { id: 'preset-mandag', url: './presets/mandag.json', name: 'Monday' },
  { id: 'preset-tisdag', url: './presets/tisdag.json', name: 'Tuesday' },
] as const;

const RETIRED_PRESET_IDS = new Set(['preset-fredag-hel']);

let loadPromise: Promise<SavedRoute[]> | null = null;

async function fetchPreset(
  url: string,
  displayName?: string,
): Promise<SavedRoute | null> {
  try {
    const response = await fetch(url, { cache: 'no-store' });
    if (!response.ok) return null;
    const data = (await response.json()) as SavedRoute;
    if (!data?.id || !Array.isArray(data.points) || data.points.length < 2) {
      return null;
    }
    return normalizeRoute({
      ...data,
      name: displayName ?? data.name,
    });
  } catch {
    return null;
  }
}

/** Load bundled presets once (cached). */
export function loadRoutePresets(): Promise<SavedRoute[]> {
  if (!loadPromise) {
    loadPromise = Promise.all(
      PRESET_FILES.map((preset) => fetchPreset(preset.url, preset.name)),
    ).then((rows) => rows.filter((r): r is SavedRoute => r !== null));
  }
  return loadPromise;
}

/** Clear cache so a later bake/reload can pick up updated preset JSON. */
export function clearRoutePresetCache(): void {
  loadPromise = null;
}

function routesEqualForSync(a: SavedRoute[], b: SavedRoute[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].id !== b[i].id) return false;
    if (a[i].stops?.length !== b[i].stops?.length) return false;
    if (a[i].points.length !== b[i].points.length) return false;
    const aDist = a[i].cumulativeDistances.at(-1) ?? 0;
    const bDist = b[i].cumulativeDistances.at(-1) ?? 0;
    if (Math.abs(aDist - bDist) > 0.5) return false;
  }
  return true;
}

/**
 * Sync bundled presets into saved routes:
 * - Presets always listed first (Monday, Tuesday)
 * - Overwrite preset-* geometry + stops from bundled JSON
 * - Drop retired presets (e.g. old Fredag centerline)
 * Non-preset user routes are left untouched (after presets).
 */
export function mergePresetsIntoRoutes(
  routes: SavedRoute[],
  presets: SavedRoute[],
): SavedRoute[] {
  const presetIds = new Set(presets.map((p) => p.id));

  const syncedPresets = presets.map((bundled) => {
    const existing = routes.find((r) => r.id === bundled.id);
    return {
      ...bundled,
      visitedStopIds: existing?.visitedStopIds ?? [],
    };
  });

  const others = routes.filter(
    (r) => !presetIds.has(r.id) && !RETIRED_PRESET_IDS.has(r.id),
  );

  const next = [...syncedPresets, ...others];
  if (routesEqualForSync(routes, next)) return routes;
  return next;
}
