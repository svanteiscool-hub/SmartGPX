import * as maplibregl from 'maplibre-gl';
import { getMapLibreMap } from './maplibreTrackMap';
import type { TrackMap, TrackMarker } from './trackMap';

export interface CreateMapMarkerOptions {
  element: HTMLElement;
  anchor?: 'center' | 'bottom';
  draggable?: boolean;
}

/** MapLibre HTML marker wrapped as TrackMarker. */
export function createMapMarker(options: CreateMapMarkerOptions): TrackMarker {
  const marker = new maplibregl.Marker({
    element: options.element,
    anchor: options.anchor ?? 'center',
    draggable: options.draggable ?? false,
    rotationAlignment: 'viewport',
    pitchAlignment: 'viewport',
    subpixelPositioning: true,
  });

  const trackMarker: TrackMarker = {
    setLngLat(lngLat: [number, number]) {
      marker.setLngLat(lngLat);
      return trackMarker;
    },
    addTo(map: TrackMap) {
      const host = getMapLibreMap(map) ?? (map as unknown as maplibregl.Map);
      marker.addTo(host);
      return trackMarker;
    },
    remove() {
      marker.remove();
    },
    getElement() {
      return marker.getElement();
    },
  };

  return trackMarker;
}
