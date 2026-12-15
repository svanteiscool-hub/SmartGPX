import { GpsIndicator } from './GpsIndicator';

interface SettingsPanelProps {
  gpsAccuracy: number | null;
  gpsError: string | null;
  isWatching: boolean;
  hasActiveRoute: boolean;
  isSimulating: boolean;
  stopArrivalSoundEnabled: boolean;
  onStopArrivalSoundChange: (enabled: boolean) => void;
  onSimulationToggle: () => void;
  onResetProgress: () => void;
  onClearMapCache: () => void;
  onClearRoutes: () => void;
  onBack: () => void;
}

export function SettingsPanel({
  gpsAccuracy,
  gpsError,
  isWatching,
  hasActiveRoute,
  isSimulating,
  stopArrivalSoundEnabled,
  onStopArrivalSoundChange,
  onSimulationToggle,
  onResetProgress,
  onClearMapCache,
  onClearRoutes,
  onBack,
}: SettingsPanelProps) {
  return (
    <div className="ui-screen">
      <nav className="ui-nav">
        <button type="button" className="ui-nav-back" onClick={onBack}>
          <span aria-hidden="true">‹</span> Home
        </button>
      </nav>
      <h1 className="ui-large-title">Settings</h1>

      <section className="ui-section">
        <h2 className="ui-section-header">Route Simulation</h2>
        {hasActiveRoute ? (
          <button
            type="button"
            className={isSimulating ? 'ui-button ui-button-danger' : 'ui-button ui-button-filled'}
            onClick={onSimulationToggle}
          >
            {isSimulating ? 'Stop Simulation' : 'Start Simulation'}
          </button>
        ) : (
          <div className="ui-group">
            <div className="ui-row ui-row-muted">Load or select a route first.</div>
          </div>
        )}
        <p className="ui-footnote">Drives the active route at 3× speed for testing.</p>
      </section>

      <section className="ui-section">
        <h2 className="ui-section-header">Stop Arrival Sound</h2>
        <div className="ui-segmented">
          <button
            type="button"
            className={stopArrivalSoundEnabled ? 'active' : ''}
            onClick={() => onStopArrivalSoundChange(true)}
          >
            On
          </button>
          <button
            type="button"
            className={!stopArrivalSoundEnabled ? 'active' : ''}
            onClick={() => onStopArrivalSoundChange(false)}
          >
            Off
          </button>
        </div>
        <p className="ui-footnote">
          Plays when you reach a named stop. Navigation sounds are controlled on the map.
        </p>
      </section>

      <section className="ui-section">
        <h2 className="ui-section-header">GPS</h2>
        <div className="ui-group">
          <div className="ui-row">
            <span>Status</span>
            <GpsIndicator
              accuracy={gpsAccuracy}
              error={gpsError}
              isWatching={isWatching}
              className="settings-gps"
            />
          </div>
        </div>
      </section>

      <section className="ui-section">
        <h2 className="ui-section-header">Data</h2>
        <div className="ui-group">
          <button type="button" className="ui-row ui-row-button ui-row-accent" onClick={onResetProgress}>
            Reset Progress
          </button>
          <button type="button" className="ui-row ui-row-button ui-row-accent" onClick={onClearMapCache}>
            Clear Map Cache
          </button>
          <button type="button" className="ui-row ui-row-button ui-row-danger" onClick={onClearRoutes}>
            Clear All Saved Routes
          </button>
        </div>
        <p className="ui-footnote">Look-ahead and rotation are controlled on the map.</p>
      </section>
    </div>
  );
}
