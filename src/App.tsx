import { Capacitor } from '@capacitor/core';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { HomeScreen } from './components/HomeScreen';
import { LoadStarsDialog } from './components/StarPackages';
import { MapView } from './components/MapView';
import { SettingsPanel } from './components/SettingsPanel';
import { useAppState, useProgressSync } from './hooks/useAppState';
import { useGeolocation } from './hooks/useGeolocation';
import { useRouteSimulation } from './hooks/useRouteSimulation';
import { useTimeTravel } from './hooks/useTimeTravel';
import { loadGpxFile } from './lib/gpxParser';
import {
  applyStopPackageStops,
  findStopPackagesForRouteName,
  loadStopPackage,
} from './lib/stopPackageStorage';
import { normalizeRoute } from './lib/routeUtils';
import { getMatchingGeometry, getProgressAlongRouteM, routeForSimulation } from './lib/routeGeometry';
import { getRouteTurns, getUpcomingTurnHint } from './lib/turnDetection';
import { estimateSpeedMps } from './lib/routeMatching';
import { getArrivedStop, isWithinStopArrivalRadius } from './lib/stopUtils';
import {
  setAppSoundsEnabled,
  setStopArrivalSoundEnabled,
} from './lib/appSounds';
import { findSimTeleportTarget } from './lib/simTeleport';
import { clearMapTileCache } from './lib/cacheCleanup';
import { breadcrumb, getLastCrashReport } from './lib/crashLog';
import type { RouteStop, SavedRoute } from './types';
import type { ContinueFromHereResult } from './lib/progressEngine';
import type { Screen } from './types';

const IS_NATIVE = Capacitor.isNativePlatform();

const RouteEditor = lazy(() =>
  import('./components/RouteEditor').then((m) => ({ default: m.RouteEditor })),
);

function App() {
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pendingSimStart, setPendingSimStart] = useState(false);
  // Route id whose map graphics we keep alive after the first open (Android).
  const [heldMapId, setHeldMapId] = useState<string | null>(null);
  const [trackingPaused, setTrackingPaused] = useState(false);
  const [arrivedStop, setArrivedStop] = useState<RouteStop | null>(null);
  const dismissedUntilExitRef = useRef<Set<string>>(new Set());
  const [pendingRouteLoad, setPendingRouteLoad] = useState<{
    route: SavedRoute;
    packages: ReturnType<typeof findStopPackagesForRouteName>;
  } | null>(null);
  const {
    routes,
    activeRoute,
    progressIndex,
    liveRouteFrame,
    settings,
    screen,
    canResume,
    actions,
  } = useAppState();

  const gpsEnabled = screen === 'map' || screen === 'settings';
  const { position, error: gpsError, isWatching } = useGeolocation({
    enabled: gpsEnabled,
  });

  const simulationRoute = useMemo(
    () => (activeRoute ? routeForSimulation(activeRoute) : null),
    [activeRoute],
  );

  const {
    isSimulating,
    simPosition,
    simAlongRouteM,
    getSimulationFrame,
    isSimBackingUp,
    isSimPlaying,
    lastSimPlaybackDirection,
    startSimulation,
    stopSimulation,
    syncSimToIndex,
    syncSimToDistance,
    playSimulation,
    stopSimulationPlayback,
    scrubSimulationToIndex,
  } = useRouteSimulation({
    route: simulationRoute,
    startIndex: progressIndex,
    enabled: screen === 'map' && activeRoute !== null,
    paused: trackingPaused,
    onProgressUpdate: actions.setProgressIndex,
    onLookAheadEnabledChange: actions.setLookAheadEnabled,
    skipBackupDemo: true,
    manualPlayback: true,
    simGpsEffects: false,
    bidirectionalProgress: true,
  });

  const {
    isTimeTraveling,
    timeTravelPosition,
    isTimeTravelPlaying,
    lastPlaybackDirection,
    enterTimeTravel,
    exitTimeTravel,
    playTimeTravel,
    stopTimeTravelPlayback,
    scrubTimeTravelToIndex,
  } = useTimeTravel({
    route: activeRoute,
    progressIndex,
    onSetProgressIndex: actions.setProgressIndex,
  });

  const liveNavigation = screen === 'map' && !isSimulating && !isTimeTraveling && !trackingPaused;
  const liveFrame = liveNavigation && position ? liveRouteFrame : null;
  const activePosition = isTimeTraveling
    ? timeTravelPosition
    : isSimulating
      ? simPosition
      : liveFrame?.position ?? position;

  useProgressSync(actions.updateGpsProgress, liveNavigation, activeRoute?.id, position);

  const routeTurns = useMemo(
    () => (activeRoute ? getRouteTurns(activeRoute) : []),
    [activeRoute],
  );

  const turnHint = useMemo(() => {
    if (!activeRoute || trackingPaused || isTimeTraveling) return null;
    const speed = estimateSpeedMps(
      activeRoute,
      progressIndex,
      activePosition?.speedMps,
    );
    const matching = getMatchingGeometry(activeRoute);
    const progressDistM = liveFrame?.alongRouteM ?? (activePosition
      ? getProgressAlongRouteM(
          activeRoute,
          progressIndex,
          activePosition.lat,
          activePosition.lon,
        )
      : matching.cumulativeDistances[progressIndex] ?? 0);
    return getUpcomingTurnHint(
      routeTurns,
      progressIndex,
      matching.cumulativeDistances,
      speed,
      progressDistM,
    );
  }, [
    activeRoute,
    routeTurns,
    progressIndex,
    activePosition,
    liveFrame?.alongRouteM,
    trackingPaused,
    isTimeTraveling,
  ]);

  useEffect(() => {
    const stopPosition = isSimulating ? activePosition : position;
    if (
      screen !== 'map' ||
      !activeRoute ||
      !stopPosition ||
      trackingPaused ||
      isTimeTraveling ||
      (!isSimulating && liveFrame?.position.timestamp !== stopPosition.timestamp)
    ) {
      return;
    }

    const stops = activeRoute.stops ?? [];
    // Validate proximity with the real device fix, not the projected marker.
    const { lat, lon } = stopPosition;
    const progressDistM = liveFrame?.alongRouteM ?? getProgressAlongRouteM(
      activeRoute,
      progressIndex,
      lat,
      lon,
    );

    for (const stop of stops) {
      if (
        dismissedUntilExitRef.current.has(stop.id) &&
        !isWithinStopArrivalRadius(lat, lon, stop)
      ) {
        dismissedUntilExitRef.current.delete(stop.id);
      }
    }

    const stop = getArrivedStop(
      stops,
      lat,
      lon,
      progressDistM,
      activeRoute.visitedStopIds ?? [],
    );

    if (stop && !dismissedUntilExitRef.current.has(stop.id)) {
      setArrivedStop((prev) => (prev?.id === stop.id ? prev : stop));
    } else if (arrivedStop && !isWithinStopArrivalRadius(lat, lon, arrivedStop)) {
      setArrivedStop(null);
    }
  }, [
    screen,
    activeRoute,
    activePosition,
    position,
    liveFrame,
    isSimulating,
    progressIndex,
    trackingPaused,
    isTimeTraveling,
    arrivedStop,
  ]);

  const navigate = useCallback(
    (next: Screen) => actions.setScreen(next),
    [actions],
  );

  const handleLoadRoute = useCallback(
    async (file: File) => {
      try {
        setLoadError(null);
        const route = await loadGpxFile(file);
        const packages = findStopPackagesForRouteName(route.name);
        if (packages.length > 0) {
          setPendingRouteLoad({ route, packages });
          return;
        }
        actions.importRoute(route);
        setTrackingPaused(false);
      } catch (e) {
        setLoadError(e instanceof Error ? e.message : 'Failed to load GPX file');
      }
    },
    [actions],
  );

  const finishRouteLoad = useCallback(
    (route: SavedRoute, packageId?: string) => {
      let nextRoute = route;
      if (packageId) {
        const pkg = loadStopPackage(packageId);
        if (pkg) {
          nextRoute = normalizeRoute({
            ...route,
            stops: applyStopPackageStops([], packageId),
            visitedStopIds: [],
          });
        }
      }
      actions.importRoute(nextRoute);
      setPendingRouteLoad(null);
      setTrackingPaused(false);
    },
    [actions],
  );

  const handleSimulationToggle = useCallback(() => {
    if (isSimulating) {
      stopSimulation();
      return;
    }
    if (!activeRoute) return;
    setPendingSimStart(true);
    setTrackingPaused(false);
    navigate('map');
  }, [isSimulating, stopSimulation, activeRoute, navigate]);

  const handleSimTeleport = useCallback(
    (lat: number, lon: number) => {
      if (!simulationRoute) return;
      const target = findSimTeleportTarget(lat, lon, simulationRoute);
      if (!target) return;
      syncSimToDistance(target.cumulativeDistM);
    },
    [simulationRoute, syncSimToDistance],
  );

  const handleClearMapCache = useCallback(() => {
    void clearMapTileCache();
  }, []);

  const handleRestartRoute = useCallback(() => {
    stopSimulation();
    setTrackingPaused(false);
    setArrivedStop(null);
    dismissedUntilExitRef.current.clear();
    actions.restartRoute();
  }, [actions, stopSimulation]);

  const handleStopArrivalDone = useCallback(
    (stopId: string) => {
      actions.markStopVisited(stopId);
      dismissedUntilExitRef.current.delete(stopId);
      setArrivedStop(null);
    },
    [actions],
  );

  const handleStopArrivalDismiss = useCallback((stopId: string) => {
    dismissedUntilExitRef.current.add(stopId);
    setArrivedStop(null);
  }, []);

  const handleUnmarkStopVisited = useCallback(
    (stopId: string) => {
      actions.unmarkStopVisited(stopId);
      dismissedUntilExitRef.current.delete(stopId);
    },
    [actions],
  );

  const handleContinueFromHere = useCallback(
    (lat: number, lon: number): ContinueFromHereResult => {
      const result = actions.handleContinueFromHere(lat, lon);
      if (isSimulating) {
        syncSimToIndex(result.index);
      }
      setTrackingPaused(false);
      return result;
    },
    [actions, isSimulating, syncSimToIndex],
  );

  const handleToggleTrackingPause = useCallback(() => {
    if (isTimeTraveling) {
      exitTimeTravel();
      setTrackingPaused(false);
      return;
    }
    setTrackingPaused((p) => !p);
  }, [isTimeTraveling, exitTimeTravel]);

  const handleEnterTimeTravel = useCallback(() => {
    if (!activeRoute || isTimeTraveling) return;
    stopSimulation();
    enterTimeTravel();
    setTrackingPaused(true);
  }, [activeRoute, isTimeTraveling, stopSimulation, enterTimeTravel]);

  useEffect(() => {
    if (screen === 'map' && pendingSimStart && activeRoute) {
      setPendingSimStart(false);
      startSimulation();
    }
  }, [screen, pendingSimStart, activeRoute, startSimulation]);

  const handleExitTimeTravel = useCallback(() => {
    exitTimeTravel();
    setTrackingPaused(false);
  }, [exitTimeTravel]);

  useEffect(() => {
    setArrivedStop(null);
    dismissedUntilExitRef.current.clear();
  }, [activeRoute?.id]);

  useEffect(() => {
    if (screen !== 'map') {
      setTrackingPaused(false);
      exitTimeTravel();
      setArrivedStop(null);
    }
  }, [screen, exitTimeTravel]);

  useEffect(() => {
    setAppSoundsEnabled(settings.soundsEnabled);
  }, [settings.soundsEnabled]);

  useEffect(() => {
    setStopArrivalSoundEnabled(settings.stopArrivalSoundEnabled);
  }, [settings.stopArrivalSoundEnabled]);

  useEffect(() => {
    // Service workers fight Capacitor's WebView asset server and can crash/loop the APK.
    void (async () => {
      if (IS_NATIVE) {
        if ('serviceWorker' in navigator) {
          const regs = await navigator.serviceWorker.getRegistrations();
          await Promise.all(regs.map((r) => r.unregister()));
        }
        return;
      }
      if ('serviceWorker' in navigator) {
        import('virtual:pwa-register')
          .then(({ registerSW }) => {
            registerSW({ immediate: true });
          })
          .catch(() => {});
      }
    })();
  }, []);

  useEffect(() => {
    breadcrumb(
      `screen ${screen}${activeRoute ? `, route ${activeRoute.points.length} pts` : ''}`,
      true,
    );
  }, [screen, activeRoute?.id]);

  useEffect(() => {
    breadcrumb(`simulation ${isSimulating ? 'on' : 'off'}`, true);
  }, [isSimulating]);

  useEffect(() => {
    if (isSimPlaying) breadcrumb('simulation playing');
  }, [isSimPlaying]);

  // After the WebView restarts from a crash, land on home instead of a half-restored map that plays alerts.
  useEffect(() => {
    const goHomeAfterCrash = () => {
      const report = getLastCrashReport();
      if (report && Date.now() - report.at < 60_000) {
        stopSimulation();
        actions.setScreen('home');
      }
    };
    goHomeAfterCrash();
    window.addEventListener('smartgpx-crash-report', goHomeAfterCrash);
    return () => window.removeEventListener('smartgpx-crash-report', goHomeAfterCrash);
  }, [actions, stopSimulation]);

  // The editor is a PC (browser) tool; the Android build never shows it.
  useEffect(() => {
    if (screen === 'editor' && IS_NATIVE) {
      actions.setScreen('home');
    }
  }, [screen, actions]);

  // The website lands in the editor. The unused home screen stays only in the Android shell.
  if (!IS_NATIVE) {
    return (
      <Suspense fallback={null}>
        <RouteEditor onSaveRoute={(route) => actions.importRoute(route)} />
      </Suspense>
    );
  }

  const mapRoute = activeRoute && activeRoute.points.length >= 2 ? activeRoute : null;
  const mapVisible = screen === 'map' && mapRoute !== null;
  // Create the map on the first open, then keep it (hidden) so BlueStacks never rebuilds the graphics.
  if (IS_NATIVE && mapRoute && mapVisible && heldMapId !== mapRoute.id) {
    setHeldMapId(mapRoute.id);
  } else if (heldMapId && (!IS_NATIVE || !mapRoute)) {
    setHeldMapId(null);
  }
  const keepMapAlive = IS_NATIVE && mapRoute !== null && heldMapId === mapRoute.id;

  const mapView = mapRoute ? (
    <MapView
      key={mapRoute.id}
      active={mapVisible}
      route={mapRoute}
      progressIndex={progressIndex}
      settings={settings}
      gpsPosition={activePosition}
      liveGpsPosition={position}
      liveAlongRouteM={liveFrame?.alongRouteM}
      gpsError={gpsError}
      isGpsWatching={isWatching}
      isSimulating={isSimulating}
      simAlongRouteM={simAlongRouteM}
      getSimulationFrame={getSimulationFrame}
      isSimBackingUp={isSimBackingUp}
      isSimPlaying={isSimPlaying}
      lastSimPlaybackDirection={lastSimPlaybackDirection}
      onSimPlay={playSimulation}
      onSimStopPlay={stopSimulationPlayback}
      onSimScrub={scrubSimulationToIndex}
      onSimTeleport={handleSimTeleport}
      isTimeTraveling={isTimeTraveling}
      isTimeTravelPlaying={isTimeTravelPlaying}
      lastPlaybackDirection={lastPlaybackDirection}
      trackingPaused={trackingPaused}
      onToggleTrackingPause={handleToggleTrackingPause}
      onEnterTimeTravel={handleEnterTimeTravel}
      onTimeTravelPlay={playTimeTravel}
      onTimeTravelStopPlay={stopTimeTravelPlayback}
      onTimeTravelScrub={scrubTimeTravelToIndex}
      onExitTimeTravel={handleExitTimeTravel}
      onContinueFromHere={handleContinueFromHere}
      onRestartRoute={handleRestartRoute}
      onLookAheadChange={actions.setLookAhead}
      onLookAheadEnabledChange={actions.setLookAheadEnabled}
      onRotationChange={actions.setRotationMode}
      soundsEnabled={settings.soundsEnabled}
      onToggleSounds={() => actions.setSoundsEnabled(!settings.soundsEnabled)}
      onBack={() => {
        stopSimulation();
        exitTimeTravel();
        setTrackingPaused(false);
        navigate('home');
      }}
      turnHint={turnHint}
      stopArrival={arrivedStop}
      onStopArrivalDone={handleStopArrivalDone}
      onStopArrivalDismiss={handleStopArrivalDismiss}
      onAddStop={actions.addStop}
      onUpdateStop={actions.updateStop}
      onRemoveStop={actions.removeStop}
      onMarkStopVisited={actions.markStopVisited}
      onUnmarkStopVisited={handleUnmarkStopVisited}
    />
  ) : null;

  return (
    <>
      {keepMapAlive && (
        <div className={mapVisible ? 'map-slot' : 'map-slot map-slot-parked'}>{mapView}</div>
      )}
      {mapVisible && !keepMapAlive && mapView}
      {screen === 'settings' && (
        <SettingsPanel
          gpsAccuracy={position?.accuracy ?? null}
          gpsError={gpsError}
          isWatching={isWatching}
          hasActiveRoute={activeRoute !== null}
          isSimulating={isSimulating}
          stopArrivalSoundEnabled={settings.stopArrivalSoundEnabled}
          onStopArrivalSoundChange={actions.setStopArrivalSoundEnabled}
          onSimulationToggle={handleSimulationToggle}
          onResetProgress={actions.restartRoute}
          onClearMapCache={handleClearMapCache}
          onClearRoutes={actions.clearAllRoutes}
          onBack={() => navigate('home')}
        />
      )}
      {(screen === 'home' || (screen === 'map' && !mapVisible)) && (
        <>
          <HomeScreen
            routes={routes}
            activeRouteId={activeRoute?.id ?? null}
            canResume={canResume}
            onLoadRoute={handleLoadRoute}
            onSelectRoute={actions.selectRoute}
            onDeleteRoute={actions.deleteRoute}
            onDeleteStarPackage={actions.deleteStarPackage}
            onOpenSettings={() => navigate('settings')}
            onOpenEditor={IS_NATIVE ? undefined : () => navigate('editor')}
            onResume={actions.resumeRoute}
          />
          {pendingRouteLoad ? (
            <LoadStarsDialog
              routeName={pendingRouteLoad.route.name}
              packages={pendingRouteLoad.packages}
              onLoad={(packageId) => finishRouteLoad(pendingRouteLoad.route, packageId)}
              onSkip={() => finishRouteLoad(pendingRouteLoad.route)}
            />
          ) : null}
          {loadError && (
            <div className="toast" role="alert">
              {loadError}
            </div>
          )}
        </>
      )}
    </>
  );
}

export default App;
