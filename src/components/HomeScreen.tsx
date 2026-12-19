import { Capacitor } from '@capacitor/core';
import { useCallback, useState } from 'react';
import { useGpxFileInput } from '../hooks/useGpxFileInput';
import { APP_BUILD } from '../lib/appBuild';
import { listStopPackages } from '../lib/stopPackageStorage';
import type { SavedRoute } from '../types';
import { CrashReportBanner } from './CrashReportBanner';
import { RouteList } from './RouteList';
import { StarPackageList } from './StarPackages';

interface HomeScreenProps {
  routes: SavedRoute[];
  activeRouteId: string | null;
  canResume: boolean;
  onLoadRoute: (file: File) => Promise<void>;
  onSelectRoute: (routeId: string) => void;
  onDeleteRoute: (routeId: string) => void;
  onDeleteStarPackage: (packageId: string) => void;
  onOpenSettings: () => void;
  /** Only provided in the browser (PC) build. */
  onOpenEditor?: () => void;
  onResume: () => void;
}

export function HomeScreen({
  routes,
  activeRouteId,
  canResume,
  onLoadRoute,
  onSelectRoute,
  onDeleteRoute,
  onDeleteStarPackage,
  onOpenSettings,
  onOpenEditor,
  onResume,
}: HomeScreenProps) {
  const { inputRef, openFilePicker, handleFileChange } = useGpxFileInput();
  const [packageRefresh, setPackageRefresh] = useState(0);
  const starPackages = listStopPackages();

  const handleDeleteStarPackage = useCallback(
    (packageId: string) => {
      onDeleteStarPackage(packageId);
      setPackageRefresh((v) => v + 1);
    },
    [onDeleteStarPackage],
  );

  return (
    <div className="ui-screen">
      <header className="home-header">
        <div className="home-top-bar">
          <div>
            <h1 className="ui-large-title">
              Smart Route GPX <span className="ui-build-number">Build: {APP_BUILD}</span>
            </h1>
            <p className="ui-subtitle">Follow your route — no rerouting</p>
          </div>
          <button
            type="button"
            className="ui-icon-button"
            onClick={onOpenSettings}
            aria-label="Settings"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Zm8.94 4.5a8.96 8.96 0 0 0-.12-1l2.03-1.58a.75.75 0 0 0 .18-.96l-1.92-3.32a.75.75 0 0 0-.9-.33l-2.39.96a9.07 9.07 0 0 0-1.73-1l-.36-2.54a.75.75 0 0 0-.74-.64h-3.84a.75.75 0 0 0-.74.64l-.36 2.54a9.07 9.07 0 0 0-1.73 1l-2.39-.96a.75.75 0 0 0-.9.33L2.95 9.46a.75.75 0 0 0 .18.96L5.16 12a8.96 8.96 0 0 0 0 2l-2.03 1.58a.75.75 0 0 0-.18.96l1.92 3.32a.75.75 0 0 0 .9.33l2.39-.96c.54.43 1.12.78 1.73 1l.36 2.54a.75.75 0 0 0 .74.64h3.84a.75.75 0 0 0 .74-.64l.36-2.54c.61-.22 1.19-.57 1.73-1l2.39.96a.75.75 0 0 0 .9-.33l1.92-3.32a.75.75 0 0 0-.18-.96L19.84 14c.08-.33.12-.66.12-1Z" />
            </svg>
          </button>
        </div>
      </header>

      <CrashReportBanner />

      <div className="home-actions">
        <button
          type="button"
          className="ui-button ui-button-filled ui-button-large"
          onClick={() => openFilePicker(onLoadRoute)}
        >
          Load GPX File
        </button>
        <input
          ref={inputRef}
          type="file"
          accept={Capacitor.isNativePlatform() ? undefined : '.gpx,application/gpx+xml'}
          hidden
          onChange={(e) => handleFileChange(e, onLoadRoute)}
        />

        {onOpenEditor && (
          <button type="button" className="ui-button ui-button-tinted ui-button-large" onClick={onOpenEditor}>
            Route Creator
          </button>
        )}

        {canResume && (
          <button type="button" className="ui-button ui-button-tinted ui-button-large" onClick={onResume}>
            Resume Previous Route
          </button>
        )}
      </div>

      <section className="ui-section">
        <h2 className="ui-section-header">Saved Routes</h2>
        <RouteList
          routes={routes}
          activeRouteId={activeRouteId}
          onSelect={onSelectRoute}
          onDelete={onDeleteRoute}
        />
      </section>

      <section className="ui-section">
        <h2 className="ui-section-header">Saved Star Locations</h2>
        <StarPackageList
          key={packageRefresh}
          packages={starPackages}
          onDelete={handleDeleteStarPackage}
        />
      </section>
    </div>
  );
}
