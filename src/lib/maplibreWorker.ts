import { Capacitor } from '@capacitor/core';
import * as maplibregl from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';

// MapLibre looks for its worker next to its own module file, which does not
// exist once Vite bundles it. GeoJSON layers silently never render without it.
maplibregl.setWorkerUrl(workerUrl);

// BlueStacks' WebView renderer dies when too many map tiles decode at once.
if (Capacitor.isNativePlatform()) {
  maplibregl.setMaxParallelImageRequests(8);
}
