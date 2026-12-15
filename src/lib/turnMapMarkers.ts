import { createMapMarker } from './createMapMarker';
import type { TrackMap, TrackMarker } from './trackMap';
import type { ManualTurn, RoutePoint } from '../types';
import type { ManualTurnDirection } from './manualTurns';

export type TurnMarkerHandle = {
  marker: TrackMarker;
  root: HTMLElement;
  turnId: string;
};

export type TurnMarkerGeometry = {
  points: RoutePoint[];
  cumulativeDistances: number[];
};

function directionClass(direction: ManualTurnDirection): string {
  switch (direction) {
    case 'left':
      return 'editor-turn-dot-left';
    case 'right':
      return 'editor-turn-dot-right';
    case 'turn-around':
      return 'editor-turn-dot-around';
  }
}

function createTurnDotElement(turn: ManualTurn): HTMLElement {
  const root = document.createElement('div');
  root.className = `maplibre-turn-marker editor-turn-dot ${directionClass(turn.direction)}`;
  root.title = 'Tap to continue drawing from here';
  return root;
}

export function attachTurnMarker(
  map: TrackMap,
  turn: ManualTurn,
  _geometry: TurnMarkerGeometry,
  options?: {
    draggable?: boolean;
    onClick?: (turnId: string) => void;
  },
): TurnMarkerHandle {
  const root = createTurnDotElement(turn);
  const draggable = options?.draggable ?? false;

  const marker = createMapMarker({
    element: root,
    anchor: 'center',
    draggable,
  })
    .setLngLat([turn.lon, turn.lat])
    .addTo(map);

  if (options?.onClick) {
    root.style.cursor = 'pointer';
    root.addEventListener('click', (event) => {
      event.stopPropagation();
      options.onClick?.(turn.id);
    });
  }

  return { marker, root, turnId: turn.id };
}

export function syncTurnMarkers(
  map: TrackMap,
  turns: ManualTurn[],
  markers: Map<string, TurnMarkerHandle>,
  geometry: TurnMarkerGeometry,
  draggingTurnId: string | null,
  onTurnClick?: (turnId: string) => void,
): void {
  const nextIds = new Set(turns.map((turn) => turn.id));

  for (const [id, handle] of markers) {
    if (!nextIds.has(id)) {
      handle.marker.remove();
      markers.delete(id);
    }
  }

  // Keep turn marker positions fixed at placed lat/lon — never reproject from routeIndex.
  for (const turn of turns) {
    if (!Number.isFinite(turn.lat) || !Number.isFinite(turn.lon)) continue;

    const existing = markers.get(turn.id);
    if (existing) {
      if (draggingTurnId === turn.id) continue;

      existing.root.className = `maplibre-turn-marker editor-turn-dot ${directionClass(turn.direction)}`;
      // Do not call setLngLat on every sync — dots must stay where placed.
      continue;
    }

    markers.set(
      turn.id,
      attachTurnMarker(map, turn, geometry, {
        onClick: onTurnClick,
      }),
    );
  }
}

/** Kept for callers that refresh on map move — dots need no rotation. */
export function refreshTurnMarkerRotations(
  _map: TrackMap,
  _markers: Map<string, TurnMarkerHandle>,
  _turns: ManualTurn[],
  _geometry: TurnMarkerGeometry,
): void {
  // no-op
}
