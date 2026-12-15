/** Shared map surface used by MapView helpers (MapLibre on web, Leaflet on Android). */

export interface TrackPoint {
  x: number;
  y: number;
}

export interface TrackLngLat {
  lng: number;
  lat: number;
}

export interface TrackCameraOptions {
  center?: [number, number] | TrackLngLat;
  zoom?: number;
  bearing?: number;
  pitch?: number;
  duration?: number;
  essential?: boolean;
  padding?: number | { top: number; bottom: number; left: number; right: number };
  maxZoom?: number;
}

export interface TrackBounds {
  extend(lngLat: [number, number] | TrackLngLat): this;
  getSouthWest(): TrackLngLat;
  getNorthEast(): TrackLngLat;
  isEmpty(): boolean;
}

export interface TrackMarker {
  setLngLat(lngLat: [number, number]): this;
  addTo(map: TrackMap): this;
  remove(): void;
  getElement(): HTMLElement;
}

export type TrackMapEvent =
  | 'load'
  | 'idle'
  | 'move'
  | 'moveend'
  | 'zoom'
  | 'rotate'
  | 'pitch'
  | 'resize'
  | 'click'
  | 'dragstart'
  | 'rotatestart'
  | 'webglcontextlost'
  | 'webglcontextrestored';

export type TrackMapEventHandler = (event?: unknown) => void;

export interface TrackMap {
  project(lngLat: [number, number]): TrackPoint;
  unproject(point: [number, number]): TrackLngLat;
  getCenter(): TrackLngLat;
  getZoom(): number;
  setZoom(zoom: number): void;
  getBearing(): number;
  getPitch(): number;
  getContainer(): HTMLElement;
  getCanvas(): HTMLCanvasElement | HTMLElement;
  getCanvasContainer(): HTMLElement;
  jumpTo(options: TrackCameraOptions): void;
  easeTo(options: TrackCameraOptions): void;
  setCenter(lngLat: [number, number]): void;
  setBearing(bearing: number): void;
  fitBounds(bounds: TrackBounds, options?: TrackCameraOptions): void;
  cameraForBounds(
    bounds: TrackBounds,
    options?: TrackCameraOptions,
  ): { center: TrackLngLat; zoom: number } | null;
  stop(): void;
  resize(): void;
  remove(): void;
  isStyleLoaded(): boolean;
  isRotating(): boolean;
  dragPan: { isActive(): boolean };
  once(event: TrackMapEvent, handler: TrackMapEventHandler): void;
  on(event: TrackMapEvent, handler: TrackMapEventHandler): void;
  off(event: TrackMapEvent, handler: TrackMapEventHandler): void;
}

export function createTrackBounds(
  sw: [number, number],
  ne: [number, number] = sw,
): TrackBounds {
  let minLon = Math.min(sw[0], ne[0]);
  let minLat = Math.min(sw[1], ne[1]);
  let maxLon = Math.max(sw[0], ne[0]);
  let maxLat = Math.max(sw[1], ne[1]);
  let empty = false;

  return {
    extend(lngLat) {
      const lon = Array.isArray(lngLat) ? lngLat[0] : lngLat.lng;
      const lat = Array.isArray(lngLat) ? lngLat[1] : lngLat.lat;
      if (!Number.isFinite(lon) || !Number.isFinite(lat)) return this;
      minLon = Math.min(minLon, lon);
      minLat = Math.min(minLat, lat);
      maxLon = Math.max(maxLon, lon);
      maxLat = Math.max(maxLat, lat);
      empty = false;
      return this;
    },
    getSouthWest() {
      return { lng: minLon, lat: minLat };
    },
    getNorthEast() {
      return { lng: maxLon, lat: maxLat };
    },
    isEmpty() {
      return empty;
    },
  };
}
