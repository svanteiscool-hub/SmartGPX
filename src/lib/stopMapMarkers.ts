import { createMapMarker } from './createMapMarker';
import type { TrackMap, TrackMarker } from './trackMap';
import type { RouteStop } from '../types';
import { getStopMarkerScale } from './routeStyle';

export type StopMarkerHandle = {
  marker: TrackMarker;
  root: HTMLElement;
  label: HTMLElement;
  stopId: string;
};

export type PendingMarkerHandle = {
  marker: TrackMarker;
  root: HTMLElement;
};

export function applyStopMarkerScale(root: HTMLElement, zoom: number): void {
  root.style.setProperty('--stop-marker-scale', String(getStopMarkerScale(zoom)));
}

export function setStopLabelVisible(root: HTMLElement, visible: boolean): void {
  root.classList.toggle('label-visible', visible);
}

export function setStopMarkerVisited(root: HTMLElement, visited: boolean): void {
  root.classList.toggle('visited', visited);
}

function createStopMarkerElement(
  stop: RouteStop,
  onStarClick: (stop: RouteStop) => void,
): HTMLElement {
  const root = document.createElement('div');
  root.className = 'maplibre-stop-marker';

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'route-stop-pin-btn';
  btn.setAttribute('aria-label', `Stop ${stop.name}`);

  const pin = document.createElement('span');
  pin.className = 'route-stop-pin';
  pin.setAttribute('aria-hidden', 'true');
  pin.textContent = '⭐';
  btn.appendChild(pin);

  btn.addEventListener('click', (event) => {
    event.stopPropagation();
    onStarClick(stop);
  });

  const label = document.createElement('span');
  label.className = 'route-stop-name';
  label.textContent = stop.name;

  root.appendChild(btn);
  root.appendChild(label);
  return root;
}

export function attachStopMarker(
  map: TrackMap,
  stop: RouteStop,
  onStarClick: (stop: RouteStop) => void,
): StopMarkerHandle {
  const root = createStopMarkerElement(stop, onStarClick);
  const label = root.querySelector('.route-stop-name') as HTMLElement;
  const marker = createMapMarker({ element: root, anchor: 'bottom' })
    .setLngLat([stop.lon, stop.lat])
    .addTo(map);

  applyStopMarkerScale(root, map.getZoom());
  return { marker, root, label, stopId: stop.id };
}

export function attachPendingMarker(
  map: TrackMap,
  lat: number,
  lon: number,
): PendingMarkerHandle {
  const root = document.createElement('div');
  root.className = 'maplibre-stop-marker pending';

  const pin = document.createElement('span');
  pin.className = 'route-stop-pin';
  pin.setAttribute('aria-hidden', 'true');
  pin.textContent = '⭐';
  root.appendChild(pin);

  const marker = createMapMarker({ element: root, anchor: 'bottom' })
    .setLngLat([lon, lat])
    .addTo(map);

  applyStopMarkerScale(root, map.getZoom());
  return { marker, root };
}
