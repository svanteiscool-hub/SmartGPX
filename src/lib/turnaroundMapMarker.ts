import turnAroundMapMarkerIcon from '../assets/turn/turn-around-map-marker.png';
import { createMapMarker } from './createMapMarker';
import { getStopMarkerScale } from './routeStyle';
import type { TrackMap, TrackMarker } from './trackMap';

export type TurnaroundMarkerHandle = {
  marker: TrackMarker;
  root: HTMLElement;
};

export function attachTurnaroundMarker(
  map: TrackMap,
  lat: number,
  lon: number,
): TurnaroundMarkerHandle {
  const root = document.createElement('div');
  root.className = 'maplibre-turnaround-marker';

  const icon = document.createElement('img');
  icon.className = 'map-turnaround-pin-icon';
  icon.src = turnAroundMapMarkerIcon;
  icon.alt = '';
  icon.draggable = false;
  root.appendChild(icon);

  root.style.setProperty(
    '--stop-marker-scale',
    String(getStopMarkerScale(map.getZoom())),
  );

  const marker = createMapMarker({ element: root, anchor: 'bottom' })
    .setLngLat([lon, lat])
    .addTo(map);

  return { marker, root };
}

export function updateTurnaroundMarkerScale(
  handle: TurnaroundMarkerHandle,
  zoom: number,
): void {
  handle.root.style.setProperty(
    '--stop-marker-scale',
    String(getStopMarkerScale(zoom)),
  );
}
