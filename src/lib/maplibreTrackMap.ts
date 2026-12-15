import * as maplibregl from 'maplibre-gl';
import type {
  TrackBounds,
  TrackCameraOptions,
  TrackLngLat,
  TrackMap,
  TrackMapEvent,
  TrackMapEventHandler,
  TrackPoint,
} from './trackMap';

function toLngLatLike(
  center: [number, number] | TrackLngLat,
): [number, number] {
  if (Array.isArray(center)) return center;
  return [center.lng, center.lat];
}

function boundsToLngLatBounds(bounds: TrackBounds): maplibregl.LngLatBounds {
  const sw = bounds.getSouthWest();
  const ne = bounds.getNorthEast();
  return new maplibregl.LngLatBounds(
    [sw.lng, sw.lat],
    [ne.lng, ne.lat],
  );
}

const trackMapCache = new WeakMap<maplibregl.Map, TrackMap>();

/** Adapt a MapLibre map to the shared TrackMap surface (cached per instance). */
export function wrapMapLibreMap(map: maplibregl.Map): TrackMap {
  const cached = trackMapCache.get(map);
  if (cached) return cached;
  const track = createMapLibreTrackMap(map);
  trackMapCache.set(map, track);
  return track;
}

export function getMapLibreMap(map: TrackMap): maplibregl.Map | null {
  return (map as TrackMap & { __maplibre?: maplibregl.Map }).__maplibre ?? null;
}

function createMapLibreTrackMap(map: maplibregl.Map): TrackMap {
  const track = {
    __maplibre: map,
    project(lngLat: [number, number]): TrackPoint {
      const p = map.project(lngLat);
      return { x: p.x, y: p.y };
    },
    unproject(point: [number, number]): TrackLngLat {
      const ll = map.unproject(point);
      return { lng: ll.lng, lat: ll.lat };
    },
    getCenter(): TrackLngLat {
      const c = map.getCenter();
      return { lng: c.lng, lat: c.lat };
    },
    getZoom(): number {
      return map.getZoom();
    },
    setZoom(zoom: number): void {
      map.setZoom(zoom);
    },
    getBearing(): number {
      return map.getBearing();
    },
    getPitch(): number {
      return map.getPitch();
    },
    isRotating(): boolean {
      return map.isRotating();
    },
    dragPan: {
      isActive() {
        return map.dragPan.isActive();
      },
    },
    getContainer(): HTMLElement {
      return map.getContainer();
    },
    getCanvas(): HTMLCanvasElement {
      return map.getCanvas();
    },
    getCanvasContainer(): HTMLElement {
      return map.getCanvasContainer();
    },
    jumpTo(options: TrackCameraOptions): void {
      const next: maplibregl.JumpToOptions = {};
      if (options.center) {
        const center = toLngLatLike(options.center);
        if (!Number.isFinite(center[0]) || !Number.isFinite(center[1])) return;
        next.center = center;
      }
      if (options.zoom != null && Number.isFinite(options.zoom)) next.zoom = options.zoom;
      if (options.bearing != null && Number.isFinite(options.bearing)) {
        next.bearing = options.bearing;
      }
      // Never pass pitch — MapLibre setPitch can throw on Android WebView and blank the app.
      if (!next.center && next.zoom == null && next.bearing == null) return;
      try {
        map.jumpTo(next);
      } catch (err) {
        console.error('jumpTo failed', err);
      }
    },
    easeTo(options: TrackCameraOptions): void {
      const next: maplibregl.EaseToOptions = {
        duration: options.duration,
        essential: options.essential,
      };
      if (options.center) {
        const center = toLngLatLike(options.center);
        if (!Number.isFinite(center[0]) || !Number.isFinite(center[1])) return;
        next.center = center;
      }
      if (options.zoom != null && Number.isFinite(options.zoom)) next.zoom = options.zoom;
      if (options.bearing != null && Number.isFinite(options.bearing)) {
        next.bearing = options.bearing;
      }
      try {
        map.easeTo(next);
      } catch (err) {
        console.error('easeTo failed', err);
      }
    },
    setCenter(lngLat: [number, number]): void {
      if (!Number.isFinite(lngLat[0]) || !Number.isFinite(lngLat[1])) return;
      try {
        map.setCenter(lngLat);
      } catch (err) {
        console.error('setCenter failed', err);
      }
    },
    setBearing(bearing: number): void {
      if (!Number.isFinite(bearing)) return;
      try {
        map.setBearing(bearing);
      } catch (err) {
        console.error('setBearing failed', err);
      }
    },
    fitBounds(bounds: TrackBounds, options?: TrackCameraOptions): void {
      map.fitBounds(boundsToLngLatBounds(bounds), {
        padding: options?.padding,
        maxZoom: options?.maxZoom,
        duration: options?.duration,
      });
    },
    cameraForBounds(bounds: TrackBounds, options?: TrackCameraOptions) {
      const camera = map.cameraForBounds(boundsToLngLatBounds(bounds), {
        padding: options?.padding,
        maxZoom: options?.maxZoom,
      });
      if (!camera?.center || camera.zoom === undefined) return null;
      const center = maplibregl.LngLat.convert(camera.center);
      return { center: { lng: center.lng, lat: center.lat }, zoom: camera.zoom };
    },
    stop(): void {
      map.stop();
    },
    resize(): void {
      map.resize();
    },
    remove(): void {
      map.remove();
    },
    isStyleLoaded(): boolean {
      return Boolean(map.isStyleLoaded());
    },
    once(event: TrackMapEvent, handler: TrackMapEventHandler): void {
      map.once(event, handler as never);
    },
    on(event: TrackMapEvent, handler: TrackMapEventHandler): void {
      map.on(event, handler as never);
    },
    off(event: TrackMapEvent, handler: TrackMapEventHandler): void {
      map.off(event, handler as never);
    },
  } as TrackMap & { __maplibre: maplibregl.Map };
  return track;
}
