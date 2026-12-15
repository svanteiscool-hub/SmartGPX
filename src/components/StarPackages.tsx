import type { RouteStopPackage } from '../lib/stopPackageStorage';

interface LoadStarsDialogProps {
  routeName: string;
  packages: RouteStopPackage[];
  onLoad: (packageId: string) => void;
  onSkip: () => void;
}

export function LoadStarsDialog({
  routeName,
  packages,
  onLoad,
  onSkip,
}: LoadStarsDialogProps) {
  return (
    <div className="load-stars-backdrop" role="presentation">
      <div className="load-stars-dialog" role="dialog" aria-labelledby="load-stars-title">
        <h2 id="load-stars-title" className="load-stars-title">
          Load special locations?
        </h2>
        <p className="load-stars-subtitle">
          Saved stars were found for <strong>{routeName}</strong>. Choose a set to attach to this route.
        </p>
        <ul className="ui-group ui-list load-stars-list">
          {packages.map((pkg) => (
            <li key={pkg.packageId} className="ui-list-item">
              <button
                type="button"
                className="ui-row ui-row-button"
                onClick={() => onLoad(pkg.packageId)}
              >
                <span>{pkg.routeName}</span>
                <span className="ui-row-value">
                  {pkg.stops.length} star{pkg.stops.length === 1 ? '' : 's'} ›
                </span>
              </button>
            </li>
          ))}
        </ul>
        <button type="button" className="ui-button ui-button-plain" onClick={onSkip}>
          Skip — start without stars
        </button>
      </div>
    </div>
  );
}

interface StarPackageListProps {
  packages: RouteStopPackage[];
  onDelete: (packageId: string) => void;
}

export function StarPackageList({ packages, onDelete }: StarPackageListProps) {
  if (packages.length === 0) {
    return (
      <p className="ui-footnote">
        No saved star locations yet. Stars are stored separately and stay available even if a route is deleted.
      </p>
    );
  }

  return (
    <ul className="ui-group ui-list">
      {packages.map((pkg) => (
        <li key={pkg.packageId} className="ui-list-item">
          <div className="ui-list-main">
            <span className="ui-list-title">{pkg.routeName}</span>
            <span className="ui-list-meta">
              {pkg.stops.length} star{pkg.stops.length === 1 ? '' : 's'}
            </span>
          </div>
          <button
            type="button"
            className="ui-list-delete"
            onClick={() => onDelete(pkg.packageId)}
            aria-label={`Delete saved stars for ${pkg.routeName}`}
          >
            Delete
          </button>
        </li>
      ))}
    </ul>
  );
}
