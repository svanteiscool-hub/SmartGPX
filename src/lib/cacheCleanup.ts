const OSM_TILE_CACHE = 'osm-tiles';
const TRIM_INTERVAL_MS = 15 * 60 * 1000;

let trimTimer: number | null = null;

/** Drop every Cache Storage bucket that looks like map tiles (including old SW versions). */
async function deleteAllTileCaches(): Promise<void> {
  if (!('caches' in window)) return;

  const names = await caches.keys();
  await Promise.all(
    names
      .filter((name) => name === OSM_TILE_CACHE || name.startsWith('osm-tiles'))
      .map((name) => caches.delete(name)),
  );
}

/** Keep map tile storage bounded — prevents multi-GB growth on long driving days. */
export async function trimOsmTileCache(): Promise<void> {
  await deleteAllTileCaches();
}

export async function runStorageMaintenance(): Promise<void> {
  await trimOsmTileCache();
  // Unregister stale workers that may still be filling Cache Storage from older builds.
  if ('serviceWorker' in navigator) {
    const regs = await navigator.serviceWorker.getRegistrations();
    for (const reg of regs) {
      // Keep the current controlling worker on web; only drop ones with no active page.
      if (!reg.active && !reg.waiting && !reg.installing) {
        await reg.unregister();
      }
    }
  }
}

export async function clearMapTileCache(): Promise<void> {
  await deleteAllTileCaches();
}

export function startPeriodicCacheTrim(): () => void {
  if (trimTimer !== null) {
    window.clearInterval(trimTimer);
  }

  void runStorageMaintenance();
  trimTimer = window.setInterval(() => {
    void trimOsmTileCache();
  }, TRIM_INTERVAL_MS);

  return () => {
    if (trimTimer !== null) {
      window.clearInterval(trimTimer);
      trimTimer = null;
    }
  };
}
