import type { SavedRoute } from '../types';

interface RouteListProps {
  routes: SavedRoute[];
  activeRouteId: string | null;
  onSelect: (routeId: string) => void;
  onDelete: (routeId: string) => void;
}

export function RouteList({
  routes,
  activeRouteId,
  onSelect,
  onDelete,
}: RouteListProps) {
  if (routes.length === 0) {
    return <p className="ui-footnote">No saved routes yet.</p>;
  }

  return (
    <ul className="ui-group ui-list">
      {routes.map((route) => (
        <li
          key={route.id}
          className={`ui-list-item ${route.id === activeRouteId ? 'active' : ''}`}
        >
          <button
            type="button"
            className="ui-list-main"
            onClick={() => onSelect(route.id)}
          >
            <span className="ui-list-title">
              {route.name}
              {route.isEditedVersion ? (
                <span className="route-edited-badge">Edited</span>
              ) : null}
            </span>
            <span className="ui-list-meta">
              {((route.cumulativeDistances.at(-1) ?? 0) / 1000).toFixed(1)} km
              {' · '}
              {route.points.length.toLocaleString()} points
              {(route.manualTurns?.length ?? 0) > 0
                ? ` · ${route.manualTurns!.length} turns`
                : ''}
            </span>
          </button>
          {!route.id.startsWith('preset-') && (
            <button
              type="button"
              className="ui-list-delete"
              onClick={() => onDelete(route.id)}
              aria-label={`Delete ${route.name}`}
            >
              Delete
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}
