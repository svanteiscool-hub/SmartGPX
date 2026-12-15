import { Capacitor } from '@capacitor/core';
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import '../lib/maplibreWorker';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { wrapMapLibreMap } from '../lib/maplibreTrackMap';
import type { TrackMap } from '../lib/trackMap';
import type {
  AppSettings,
  GpsPosition,
  LookAheadMeters,
  RouteStop,
  SavedRoute,
  TurnHint,
} from '../types';
import { distanceToRouteAtProgress } from '../lib/routeMatching';
import { haversineDistance } from '../lib/geoUtils';
import type { SimulationFrame } from '../lib/routeSimulation';
import {
  createFollowCameraPlanner,
  followCameraBearing,
  isUserCameraGesture,
  normalizeHeading,
  shortestHeadingDelta,
} from '../lib/navigationCamera';
import { nextLookAheadMeters } from '../lib/lookAhead';
import type { ContinueFromHereResult } from '../lib/progressEngine';
import {
  AUTO_LOOK_AHEAD_OFF_M,
  getDrawnRouteSvgGroups,
  getFitPoints,
  getRouteDisplayConfig,
  ROUTE_START_PROGRESS_THRESHOLD,
} from '../lib/routeDisplay';
import {
  attachRouteSvgOverlay,
  bindRouteSvgRedraw,
  drawRouteSvg,
  fitMapToRoutePoints,
} from '../lib/routeSvgOverlay';
import { DEFAULT_MAP_CENTER, DEFAULT_MAP_ZOOM } from '../lib/mapDefaults';
import { breadcrumb } from '../lib/crashLog';
import {
  LOCATION_MARKER_BORDER_PX,
  LOCATION_MARKER_PX,
  LOCATION_MARKER_TOTAL_PX,
} from '../lib/routeStyle';
import {
  applyStopMarkerScale,
  attachPendingMarker,
  attachStopMarker,
  setStopLabelVisible,
  setStopMarkerVisited,
  type PendingMarkerHandle,
  type StopMarkerHandle,
} from '../lib/stopMapMarkers';
import { GpsIndicator } from './GpsIndicator';
import { WrongTurnAlert } from './WrongTurnAlert';
import { TurnAlert } from './TurnAlert';
import { AddStopDialog } from './AddStopDialog';
import { EditStopDialog } from './EditStopDialog';
import { StopArrivalAlert } from './StopArrivalAlert';
import { StopTurnOnPrompt } from './StopTurnOnPrompt';
import { TrackingOffPrompt } from './TrackingOffPrompt';
import compassIcon from '../assets/compass.png';
import backwardsIcon from '../assets/backwards.png';
import forwardsIcon from '../assets/forwards.png';
import pauseIcon from '../assets/pause.png';
import playIcon from '../assets/play.png';
import timeTravelIcon from '../assets/time-travel.png';
import startHereBtnIcon from '../assets/start-here-btn.png';
import resetBtnIcon from '../assets/reset-btn.png';
import distanceBtnIcon from '../assets/distance-btn.png';
import soundOnIcon from '../assets/sound-on.png';
import soundOffIcon from '../assets/sound-off.png';
import {
  getMatchingGeometry,
  getAlongRouteMFromGpsPosition,
  routeForSimulation,
} from '../lib/routeGeometry';
import { buildSimulationOutline } from '../lib/simulationOutline';
import {
  getRotationTargetHeadingAtDist,
  getRouteTurns,
} from '../lib/turnDetection';
import {
  createWrongTurnTracker,
  updateWrongTurnTracker,
} from '../lib/wrongTurnDetection';
import {
  getNavigationProgressDistM,
} from '../lib/turnaroundManeuver';
import {
  cameraForTurnClusterOverview,
  getImminentMultiTurnCluster,
  getImminentMultiTurnClusterForNavigation,
  getJunctionRouteExtendDistM,
  getMultiTurnClusterActiveAheadM,
  isPastMultiTurnCluster,
  MULTI_TURN_OVERVIEW_MAX_MS,
  multiTurnClusterKey,
  type MultiTurnCluster,
} from '../lib/multiTurnZoom';

interface MapViewProps {
  route: SavedRoute;
  progressIndex: number;
  settings: AppSettings;
  gpsPosition: GpsPosition | null;
  liveGpsPosition: GpsPosition | null;
  liveAlongRouteM?: number;
  gpsError: string | null;
  isGpsWatching: boolean;
  isSimulating: boolean;
  simAlongRouteM: number;
  getSimulationFrame: () => SimulationFrame | null;
  isSimBackingUp: boolean;
  isSimPlaying: boolean;
  lastSimPlaybackDirection: 'forward' | 'backward' | null;
  onSimPlay: (direction: 'forward' | 'backward') => void;
  onSimStopPlay: () => void;
  onSimScrub: (index: number) => void;
  onSimTeleport: (lat: number, lon: number) => void;
  isTimeTraveling: boolean;
  isTimeTravelPlaying: boolean;
  lastPlaybackDirection: 'forward' | 'backward' | null;
  trackingPaused: boolean;
  onToggleTrackingPause: () => void;
  onExitTimeTravel: () => void;
  onEnterTimeTravel: () => void;
  onTimeTravelPlay: (direction: 'forward' | 'backward') => void;
  onTimeTravelStopPlay: () => void;
  onTimeTravelScrub: (index: number) => void;
  onContinueFromHere: (lat: number, lon: number) => ContinueFromHereResult;
  onRestartRoute: () => void;
  onLookAheadChange: (meters: LookAheadMeters) => void;
  onLookAheadEnabledChange: (enabled: boolean) => void;
  onRotationChange: (mode: 'north' | 'heading') => void;
  soundsEnabled: boolean;
  onToggleSounds: () => void;
  onBack: () => void;
  turnHint: TurnHint | null;
  stopArrival: RouteStop | null;
  onStopArrivalDone: (stopId: string) => void;
  onStopArrivalDismiss: (stopId: string) => void;
  onAddStop: (lat: number, lon: number, name: string) => void;
  onUpdateStop: (stopId: string, name: string) => void;
  onRemoveStop: (stopId: string) => void;
  onMarkStopVisited: (stopId: string) => void;
  onUnmarkStopVisited: (stopId: string) => void;
  /** When false the map stays mounted but hidden, so Android does not destroy the graphics. */
  active?: boolean;
}

const OSM_TILES = ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'];
const FOLLOW_THRESHOLD_M = 400;
const DRIVING_ZOOM = 17;
const STOP_ARRIVAL_ZOOM_OUT = 2.5;
const STOP_ARRIVAL_ZOOM_MS = 3500;
const MULTI_TURN_EXIT_MS = 1500;
const FOLLOW_BEARING_SMOOTH_MS = 800;
const FOLLOW_CENTER_SMOOTH_MS = 180;
const FOLLOW_CENTER_CATCHUP_PX = 48;
const GPS_OFFSCREEN_MARGIN_PX = 36;

function getCenterSmoothAlpha(
  map: TrackMap,
  smoothed: MapCenter,
  target: MapCenter,
  dt: number,
  smoothMs: number,
  native: boolean,
): number {
  const baseAlpha = 1 - Math.exp(-dt / smoothMs);
  const point = map.project([target.lon, target.lat]);
  const canvas = map.getCanvas();
  const width = canvas.clientWidth || map.getContainer().clientWidth;
  const height = canvas.clientHeight || map.getContainer().clientHeight;
  if (
    point.x < GPS_OFFSCREEN_MARGIN_PX ||
    point.x > width - GPS_OFFSCREEN_MARGIN_PX ||
    point.y < GPS_OFFSCREEN_MARGIN_PX ||
    point.y > height - GPS_OFFSCREEN_MARGIN_PX
  ) {
    // On Android, hard-snapping every time the marker leaves the frame feels choppy.
    return native ? Math.min(1, baseAlpha * 4) : 1;
  }

  const current = map.project([smoothed.lon, smoothed.lat]);
  const pxDist = Math.hypot(point.x - current.x, point.y - current.y);
  const catchup = native ? FOLLOW_CENTER_CATCHUP_PX * 1.5 : FOLLOW_CENTER_CATCHUP_PX;
  if (pxDist > catchup * 2) {
    return native ? Math.min(1, baseAlpha * 5) : 1;
  }
  if (pxDist > catchup) {
    return Math.min(1, baseAlpha * 3.5);
  }
  if (pxDist > catchup * 0.5) {
    return Math.min(1, baseAlpha * 2);
  }
  return baseAlpha;
}

interface MapCenter {
  lat: number;
  lon: number;
}

function applyMarkerHeading(
  icon: HTMLElement,
  travelHeading: number,
  mapBearing: number,
): void {
  const transform = `rotate(${travelHeading - mapBearing - 45}deg)`;
  if (icon.style.transform !== transform) icon.style.transform = transform;
}

export function MapView({
  route,
  progressIndex,
  settings,
  gpsPosition,
  liveGpsPosition,
  liveAlongRouteM,
  gpsError,
  isGpsWatching,
  isSimulating,
  simAlongRouteM,
  getSimulationFrame,
  isSimBackingUp,
  isSimPlaying,
  lastSimPlaybackDirection,
  onSimPlay,
  onSimStopPlay,
  onSimScrub,
  onSimTeleport,
  isTimeTraveling,
  isTimeTravelPlaying,
  lastPlaybackDirection,
  trackingPaused,
  onToggleTrackingPause,
  onExitTimeTravel,
  onEnterTimeTravel,
  onTimeTravelPlay,
  onTimeTravelStopPlay,
  onTimeTravelScrub,
  onContinueFromHere,
  onRestartRoute,
  onLookAheadChange,
  onLookAheadEnabledChange,
  onRotationChange,
  soundsEnabled,
  onToggleSounds,
  onBack,
  turnHint,
  stopArrival,
  onStopArrivalDone,
  onStopArrivalDismiss,
  onAddStop,
  onUpdateStop,
  onRemoveStop,
  onMarkStopVisited,
  onUnmarkStopVisited,
  active = true,
}: MapViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const mapRef = useRef<TrackMap | null>(null);
  const markerOverlayRef = useRef<HTMLDivElement>(null);
  const markerIconRef = useRef<HTMLDivElement>(null);
  const stopMarkersMapRef = useRef<Map<string, StopMarkerHandle>>(new Map());
  const pendingMapMarkerRef = useRef<PendingMarkerHandle | null>(null);
  const labelVisibleStopIdRef = useRef<string | null>(null);
  const unbindSvgRef = useRef<(() => void) | null>(null);
  const drivingZoomSetRef = useRef(false);
  const userMapControlRef = useRef(false);
  const targetHeadingRef = useRef<number | null>(null);
  const smoothedHeadingRef = useRef(0);
  const smoothedCenterRef = useRef<MapCenter | null>(null);
  const rotationModeRef = useRef(settings.rotationMode);
  const headingFrameRef = useRef<number | null>(null);
  const writingFollowCameraRef = useRef(false);
  const wrongTurnTrackerRef = useRef(createWrongTurnTracker());
  const [wrongTurnActive, setWrongTurnActive] = useState(false);
  const northLocked = settings.rotationMode === 'north';
  const [placingStop, setPlacingStop] = useState(false);
  const [pendingStop, setPendingStop] = useState<{ lat: number; lon: number } | null>(null);
  const [nameDialogOpen, setNameDialogOpen] = useState(false);
  const [editingStop, setEditingStop] = useState<RouteStop | null>(null);
  const [labelVisibleStopId, setLabelVisibleStopId] = useState<string | null>(null);
  const [manualStopAlert, setManualStopAlert] = useState<RouteStop | null>(null);
  const [stopTurnOnPrompt, setStopTurnOnPrompt] = useState<RouteStop | null>(null);
  const lastStarTapRef = useRef<{ id: string; time: number } | null>(null);
  const [stopAlertVisible, setStopAlertVisible] = useState(false);

  const routeRef = useRef(route);
  const progressRef = useRef(progressIndex);
  const settingsRef = useRef(settings);
  const gpsRef = useRef(gpsPosition);
  const followGpsRef = useRef(false);
  const followWasActiveRef = useRef(false);
  const didInitialFollowRef = useRef(false);
  const startFollowRef = useRef<() => void>(() => {});
  const trackingPausedRef = useRef(trackingPaused);
  const isSimulatingRef = useRef(isSimulating);
  const isTimeTravelingRef = useRef(isTimeTraveling);
  const timeTravelEnteredRef = useRef(false);
  const preTimeTravelCameraRef = useRef<{
    zoom: number;
    bearing: number;
    center: MapCenter;
  } | null>(null);
  const stopArrivalZoomRef = useRef<{
    targetZoom: number;
    restoreZoom: number;
    restoreAt: number;
    restoring: boolean;
    center: { lat: number; lon: number };
    restoreCenter: { lat: number; lon: number };
  } | null>(null);
  const stopZoomFrameRef = useRef<number | null>(null);
  const multiTurnOverviewRef = useRef<{
    cluster: MultiTurnCluster;
    clusterKey: string;
    frozenBearing: number;
    wasFollowing: boolean;
    startedAt: number;
  } | null>(null);
  const completedMultiTurnKeysRef = useRef<Set<string>>(new Set());
  const multiTurnExitRef = useRef<{
    cluster: MultiTurnCluster;
    fromCenter: { lat: number; lon: number };
    toCenter: { lat: number; lon: number };
    fromZoom: number;
    toZoom: number;
    fromBearing: number;
    toBearing: number;
    startedAt: number;
    wasFollowing: boolean;
  } | null>(null);
  const multiTurnExitFrameRef = useRef<number | null>(null);
  const multiTurnSafetyTimerRef = useRef<number | null>(null);
  const placingStopRef = useRef(placingStop);
  const virtualRouteMode = isSimulating || isTimeTraveling;

  const [mapReady, setMapReady] = useState(false);
  const [mapEpoch, setMapEpoch] = useState(0);
  const glLostRef = useRef(false);
  const activeRef = useRef(active);
  activeRef.current = active;
  const [followGps, setFollowGps] = useState(false);
  const [trackingOffVisible, setTrackingOffVisible] = useState(false);
  const [continueMsg, setContinueMsg] = useState<string | null>(null);
  routeRef.current = route;
  progressRef.current = progressIndex;
  settingsRef.current = settings;
  gpsRef.current = gpsPosition;
  const liveGpsRef = useRef(liveGpsPosition);
  liveGpsRef.current = liveGpsPosition;
  const liveAlongRouteRef = useRef(liveAlongRouteM);
  liveAlongRouteRef.current = liveAlongRouteM;
  followGpsRef.current = followGps;
  trackingPausedRef.current = trackingPaused;
  isSimulatingRef.current = isSimulating;
  isTimeTravelingRef.current = isTimeTraveling;
  const simAlongRouteMRef = useRef(simAlongRouteM);
  simAlongRouteMRef.current = simAlongRouteM;
  placingStopRef.current = placingStop;
  rotationModeRef.current = settings.rotationMode;
  labelVisibleStopIdRef.current = labelVisibleStopId;

  const stops = route.stops ?? [];
  const visitedStopIds = useMemo(
    () => new Set(route.visitedStopIds ?? []),
    [route.visitedStopIds],
  );
  const routeTurns = useMemo(() => getRouteTurns(route), [route]);
  const routeTurnsRef = useRef(routeTurns);
  routeTurnsRef.current = routeTurns;

  const getVisualSimulationFrame = useCallback(
    () => isSimulatingRef.current && !isTimeTravelingRef.current ? getSimulationFrame() : null,
    [getSimulationFrame],
  );
  const { points: simulationPoints, cumulativeDistances: simulationDistances } =
    useMemo(() => routeForSimulation(route), [route]);
  const showSimulationOutline = isSimulating && !isTimeTraveling && !route.drawSegmentStarts?.length;
  const simulationOutline = useMemo(
    () => showSimulationOutline ? buildSimulationOutline(simulationPoints, simulationDistances) : null,
    [showSimulationOutline, simulationPoints, simulationDistances],
  );
  const simulationOutlineRef = useRef(simulationOutline);
  simulationOutlineRef.current = simulationOutline;
  const getVisualGps = useCallback(
    () => getVisualSimulationFrame()?.position ?? gpsRef.current,
    [getVisualSimulationFrame],
  );
  const canMoveFollowCamera = useCallback(() => (
    activeRef.current &&
    !glLostRef.current &&
    !trackingPausedRef.current &&
    !isTimeTravelingRef.current &&
    !multiTurnOverviewRef.current &&
    !multiTurnExitRef.current &&
    !stopArrivalZoomRef.current
  ), []);

  useEffect(() => {
    setStopAlertVisible(stopArrival !== null);
  }, [stopArrival?.id, stopArrival]);

  useEffect(() => () => {
    if (stopZoomFrameRef.current !== null) {
      cancelAnimationFrame(stopZoomFrameRef.current);
      stopZoomFrameRef.current = null;
    }
    stopArrivalZoomRef.current = null;
  }, [active, mapReady, mapEpoch]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !active) return;
    if (!stopArrival) {
      // Dismissing an arrival should return the camera, not leave follow blocked.
      if (stopArrivalZoomRef.current) stopArrivalZoomRef.current.restoring = true;
      return;
    }

    if (stopZoomFrameRef.current !== null) cancelAnimationFrame(stopZoomFrameRef.current);
    const mapCenter = map.getCenter();
    const priorStopZoom = stopArrivalZoomRef.current;
    const restoreZoom = priorStopZoom?.restoreZoom ?? map.getZoom();
    const targetZoom = Math.max(restoreZoom - STOP_ARRIVAL_ZOOM_OUT, 12);

    stopArrivalZoomRef.current = {
      targetZoom,
      restoreZoom,
      restoreAt: performance.now() + STOP_ARRIVAL_ZOOM_MS,
      restoring: false,
      center: { lat: stopArrival.lat, lon: stopArrival.lon },
      restoreCenter: priorStopZoom?.restoreCenter ?? { lat: mapCenter.lat, lon: mapCenter.lng },
    };

    const minInterval = Capacitor.isNativePlatform() ? 48 : 0;
    let lastTick = performance.now();

    const tick = (now: number) => {
      const state = stopArrivalZoomRef.current;
      const activeMap = mapRef.current;
      if (!state || activeMap !== map || !activeRef.current) {
        stopZoomFrameRef.current = null;
        return;
      }

      if (glLostRef.current || map.dragPan.isActive() || map.isRotating()) {
        lastTick = now;
        stopZoomFrameRef.current = requestAnimationFrame(tick);
        return;
      }

      if (now - lastTick < minInterval) {
        stopZoomFrameRef.current = requestAnimationFrame(tick);
        return;
      }

      const dt = Math.max(0, Math.min(now - lastTick, 50));
      lastTick = now;
      const alpha = 1 - Math.exp(-dt / 250);
      const restoring = state.restoring || now >= state.restoreAt;

      const desiredZoom = restoring ? state.restoreZoom : state.targetZoom;
      const desiredCenter = restoring ? state.restoreCenter : state.center;

      const currentZoom = activeMap.getZoom();
      const currentCenter = activeMap.getCenter();
      const nextZoom = currentZoom + (desiredZoom - currentZoom) * alpha;
      const nextLat = currentCenter.lat + (desiredCenter.lat - currentCenter.lat) * alpha;
      const nextLon = currentCenter.lng + (desiredCenter.lon - currentCenter.lng) * alpha;

      const settled =
        Math.abs(nextZoom - desiredZoom) < 0.05 &&
        haversineDistance(nextLat, nextLon, desiredCenter.lat, desiredCenter.lon) < 2;
      if (restoring && settled) {
        activeMap.jumpTo({
          zoom: state.restoreZoom,
          center: [state.restoreCenter.lon, state.restoreCenter.lat],
        });
        smoothedCenterRef.current = { ...state.restoreCenter };
        stopArrivalZoomRef.current = null;
        stopZoomFrameRef.current = null;
        return;
      }

      if (!settled) activeMap.jumpTo({ zoom: nextZoom, center: [nextLon, nextLat] });
      stopZoomFrameRef.current = requestAnimationFrame(tick);
    };

    stopZoomFrameRef.current = requestAnimationFrame(tick);
  }, [stopArrival, active, mapReady, mapEpoch]);

  const showToast = useCallback((msg: string) => {
    setContinueMsg(msg);
    window.setTimeout(() => setContinueMsg(null), 3500);
  }, []);

  const clearMultiTurnSafetyTimer = useCallback(() => {
    if (multiTurnSafetyTimerRef.current !== null) {
      window.clearTimeout(multiTurnSafetyTimerRef.current);
      multiTurnSafetyTimerRef.current = null;
    }
  }, []);

  const forceEndMultiTurnCamera = useCallback(
    (resumeFollow: boolean) => {
      clearMultiTurnSafetyTimer();

      if (multiTurnExitFrameRef.current !== null) {
        cancelAnimationFrame(multiTurnExitFrameRef.current);
        multiTurnExitFrameRef.current = null;
      }

      const exitState = multiTurnExitRef.current;
      const overviewState = multiTurnOverviewRef.current;
      const shouldFollow =
        resumeFollow &&
        (exitState?.wasFollowing ??
          overviewState?.wasFollowing ??
          followWasActiveRef.current);

      multiTurnOverviewRef.current = null;
      multiTurnExitRef.current = null;

      if (shouldFollow && !trackingPausedRef.current) {
        userMapControlRef.current = false;
        followWasActiveRef.current = true;
        breadcrumb('multi-turn back to track', true);
        startFollowRef.current();
      } else if (shouldFollow) {
        followWasActiveRef.current = true;
        setTrackingOffVisible(true);
      }
    },
    [clearMultiTurnSafetyTimer],
  );

  const scheduleMultiTurnSafetyReset = useCallback(
    (delayMs: number, resumeFollow: boolean) => {
      clearMultiTurnSafetyTimer();
      multiTurnSafetyTimerRef.current = window.setTimeout(() => {
        if (multiTurnOverviewRef.current || multiTurnExitRef.current) {
          forceEndMultiTurnCamera(resumeFollow);
        }
      }, delayMs);
    },
    [clearMultiTurnSafetyTimer, forceEndMultiTurnCamera],
  );

  const beginMultiTurnExit = useCallback(
    (
      map: TrackMap,
      gps: { lat: number; lon: number },
      overview: NonNullable<typeof multiTurnOverviewRef.current>,
    ) => {
      completedMultiTurnKeysRef.current.add(overview.clusterKey);
      multiTurnOverviewRef.current = null;

      const northUp = rotationModeRef.current === 'north';
      const targetBearing = northUp
        ? 0
        : (targetHeadingRef.current ?? smoothedHeadingRef.current);

      const center = map.getCenter();
      multiTurnExitRef.current = {
        cluster: overview.cluster,
        fromCenter: { lat: center.lat, lon: center.lng },
        toCenter: { lat: gps.lat, lon: gps.lon },
        fromZoom: map.getZoom(),
        toZoom: DRIVING_ZOOM,
        fromBearing: map.getBearing(),
        toBearing: targetBearing,
        startedAt: performance.now(),
        wasFollowing: overview.wasFollowing,
      };

      followGpsRef.current = false;
      setFollowGps(false);
      setTrackingOffVisible(false);

      if (multiTurnExitFrameRef.current !== null) {
        cancelAnimationFrame(multiTurnExitFrameRef.current);
      }

      scheduleMultiTurnSafetyReset(MULTI_TURN_EXIT_MS + 800, true);

      let lastExitApply = 0;
      const tick = (now: number) => {
        const state = multiTurnExitRef.current;
        const activeMap = mapRef.current;
        if (!state || !activeMap) {
          multiTurnExitFrameRef.current = null;
          return;
        }

        const liveGps = getVisualGps();
        const toCenter = liveGps
          ? { lat: liveGps.lat, lon: liveGps.lon }
          : state.toCenter;

        const t = Math.min((now - state.startedAt) / MULTI_TURN_EXIT_MS, 1);
        const ease = 1 - (1 - t) ** 3;

        const lat =
          state.fromCenter.lat + (toCenter.lat - state.fromCenter.lat) * ease;
        const lon =
          state.fromCenter.lon + (toCenter.lon - state.fromCenter.lon) * ease;
        const zoom = state.fromZoom + (state.toZoom - state.fromZoom) * ease;
        const bearingDelta = shortestHeadingDelta(
          state.fromBearing,
          state.toBearing,
        );
        const bearing = state.fromBearing + bearingDelta * ease;

        const native = Capacitor.isNativePlatform();
        if (!glLostRef.current && (!native || t >= 1 || now - lastExitApply >= 120)) {
          lastExitApply = now;
          try {
            if (native) {
              activeMap.jumpTo({ center: [lon, lat], zoom, bearing: 0 });
            } else {
              activeMap.jumpTo({ center: [lon, lat], zoom, bearing });
            }
          } catch (err) {
            console.error('Camera update failed', err);
          }
        }

        if (t >= 1) {
          const snapGps = getVisualGps();
          if (snapGps) {
            smoothedCenterRef.current = { lat: snapGps.lat, lon: snapGps.lon };
          } else {
            smoothedCenterRef.current = { ...toCenter };
          }
          smoothedHeadingRef.current = normalizeHeading(state.toBearing);
          multiTurnExitRef.current = null;
          multiTurnExitFrameRef.current = null;
          clearMultiTurnSafetyTimer();

          if (state.wasFollowing && !trackingPausedRef.current) {
            userMapControlRef.current = false;
            followWasActiveRef.current = true;
            breadcrumb('multi-turn back to track', true);
            startFollowRef.current();
          } else if (state.wasFollowing) {
            followWasActiveRef.current = true;
            setTrackingOffVisible(true);
          }
          return;
        }

        multiTurnExitFrameRef.current = requestAnimationFrame(tick);
      };

      multiTurnExitFrameRef.current = requestAnimationFrame(tick);
    },
    [clearMultiTurnSafetyTimer, getVisualGps, scheduleMultiTurnSafetyReset],
  );

  const resolveProgressDistM = useCallback(
    (gps: GpsPosition | null): number => {
      if (!gps) return route.cumulativeDistances[progressIndex] ?? 0;
      if (isSimulating) return simAlongRouteM;
      if (isTimeTraveling) {
        return getAlongRouteMFromGpsPosition(route, gps.lat, gps.lon);
      }
      return liveAlongRouteM ?? getNavigationProgressDistM(
        route,
        progressIndex,
        gps.lat,
        gps.lon,
      );
    },
    [route, progressIndex, isSimulating, isTimeTraveling, simAlongRouteM, liveAlongRouteM],
  );

  const resolveTravelHeading = useCallback(
    (gps: GpsPosition, alongRouteM?: number): number | null => {
      const currentRoute = routeRef.current;
      const matching = getMatchingGeometry(currentRoute);
      const progressDistM = alongRouteM ?? (
        isSimulatingRef.current
          ? simAlongRouteMRef.current
          : isTimeTravelingRef.current
            ? getAlongRouteMFromGpsPosition(currentRoute, gps.lat, gps.lon)
            : liveAlongRouteRef.current ?? getNavigationProgressDistM(currentRoute, progressRef.current, gps.lat, gps.lon)
      );
      return getRotationTargetHeadingAtDist(
        matching.points,
        matching.cumulativeDistances,
        routeTurnsRef.current,
        progressDistM,
        gps.heading ?? null,
        { followRoute: rotationModeRef.current === 'heading' },
      );
    },
    [],
  );

  const offerTrackAgain = useCallback(() => {
    if (trackingPausedRef.current) return;
    if (multiTurnOverviewRef.current || multiTurnExitRef.current) return;
    setTrackingOffVisible(true);
  }, []);

  const stopFollow = useCallback(
    (userInitiated = false, showTrackAgain = true) => {
      if (userInitiated) {
        userMapControlRef.current = true;
        if (multiTurnOverviewRef.current) {
          completedMultiTurnKeysRef.current.add(
            multiTurnOverviewRef.current.clusterKey,
          );
          multiTurnOverviewRef.current = null;
        }
        if (multiTurnExitFrameRef.current !== null) {
          cancelAnimationFrame(multiTurnExitFrameRef.current);
          multiTurnExitFrameRef.current = null;
        }
        multiTurnExitRef.current = null;
      }

      if (followGpsRef.current) {
        followGpsRef.current = false;
        setFollowGps(false);
      }

      if (showTrackAgain) {
        followWasActiveRef.current = true;
        offerTrackAgain();
      } else {
        setTrackingOffVisible(false);
      }
    },
    [offerTrackAgain],
  );

  const startFollow = useCallback(() => {
    if (glLostRef.current) return;
    userMapControlRef.current = false;
    followGpsRef.current = true;
    followWasActiveRef.current = true;
    didInitialFollowRef.current = true;
    setFollowGps(true);
    setTrackingOffVisible(false);

    if (multiTurnOverviewRef.current) {
      completedMultiTurnKeysRef.current.add(
        multiTurnOverviewRef.current.clusterKey,
      );
      multiTurnOverviewRef.current = null;
    }
    if (multiTurnExitFrameRef.current !== null) {
      cancelAnimationFrame(multiTurnExitFrameRef.current);
      multiTurnExitFrameRef.current = null;
    }
    multiTurnExitRef.current = null;

    const map = mapRef.current;
    if (!map) return;
    const frame = getVisualSimulationFrame();
    const gps = frame?.position ?? gpsRef.current;
    const heading = gps ? resolveTravelHeading(gps, frame?.alongRouteM) : null;
    targetHeadingRef.current = heading;
    if (heading !== null) smoothedHeadingRef.current = heading;

    if (!canMoveFollowCamera()) return;

    const bearing = followCameraBearing(rotationModeRef.current, heading);
    if (gps) {
      smoothedCenterRef.current = { lat: gps.lat, lon: gps.lon };
      drivingZoomSetRef.current = true;
      map.jumpTo({ center: [gps.lon, gps.lat], zoom: DRIVING_ZOOM, bearing });
    } else if (bearing !== undefined) {
      map.jumpTo({ bearing });
    }
  }, [canMoveFollowCamera, getVisualSimulationFrame, resolveTravelHeading]);

  startFollowRef.current = startFollow;

  const releaseCameraFollowNow = useCallback(() => {
    if (!gpsRef.current && !isSimulatingRef.current && !isTimeTravelingRef.current) {
      return;
    }
    if (placingStopRef.current) return;
    stopFollow(true);
  }, [stopFollow]);

  const offRouteGps = virtualRouteMode ? gpsPosition : liveGpsPosition;
  const distFromRoute = useMemo(() => {
    if (!offRouteGps) return null;
    return distanceToRouteAtProgress(
      offRouteGps.lat,
      offRouteGps.lon,
      route.points,
      route.cumulativeDistances,
      progressIndex,
    );
  }, [offRouteGps, route, progressIndex]);

  const distFromRouteStart = useMemo(() => {
    if (!gpsPosition || route.points.length === 0) return null;
    const start = route.points[0];
    return haversineDistance(gpsPosition.lat, gpsPosition.lon, start.lat, start.lon);
  }, [gpsPosition, route.points]);

  // The UI needs only the setting here, not a traveled-path slice at every GPS sample.
  const lookAheadActive = settings.lookAheadEnabled && (
    virtualRouteMode ||
    progressIndex > ROUTE_START_PROGRESS_THRESHOLD ||
    distFromRouteStart === null ||
    distFromRouteStart <= AUTO_LOOK_AHEAD_OFF_M
  );

  const isOffRoute =
    !virtualRouteMode &&
    distFromRoute !== null &&
    distFromRoute > FOLLOW_THRESHOLD_M;

  useEffect(() => {
    wrongTurnTrackerRef.current = createWrongTurnTracker();
    multiTurnOverviewRef.current = null;
    multiTurnExitRef.current = null;
    if (multiTurnExitFrameRef.current !== null) {
      cancelAnimationFrame(multiTurnExitFrameRef.current);
      multiTurnExitFrameRef.current = null;
    }
    completedMultiTurnKeysRef.current.clear();
    didInitialFollowRef.current = false;
    followWasActiveRef.current = false;
    setTrackingOffVisible(false);
  }, [route.id]);

  useEffect(() => {
    if (virtualRouteMode || trackingPaused || distFromRoute === null) {
      wrongTurnTrackerRef.current = {
        ...wrongTurnTrackerRef.current,
        offTrackSince: null,
      };
      setWrongTurnActive(false);
      return;
    }

    const { tracker, isWrongTurn } = updateWrongTurnTracker(
      wrongTurnTrackerRef.current,
      distFromRoute,
      Date.now(),
    );
    wrongTurnTrackerRef.current = tracker;
    setWrongTurnActive(isWrongTurn);
  }, [
    distFromRoute,
    virtualRouteMode,
    trackingPaused,
    gpsPosition?.timestamp,
  ]);

  const getDistFromStart = useCallback(() => {
    const gps = gpsRef.current;
    const r = routeRef.current;
    if (!gps || r.points.length === 0) return null;
    return haversineDistance(gps.lat, gps.lon, r.points[0].lat, r.points[0].lon);
  }, []);

  const getDisplayConfig = useCallback(() => {
    const gps = gpsRef.current;
    const progressDistM = gps
      ? isSimulatingRef.current
        ? simAlongRouteMRef.current
        : isTimeTravelingRef.current
          ? getAlongRouteMFromGpsPosition(routeRef.current, gps.lat, gps.lon)
          : liveAlongRouteRef.current ?? getNavigationProgressDistM(
              routeRef.current,
              progressRef.current,
              gps.lat,
              gps.lon,
            )
      : routeRef.current.cumulativeDistances[progressRef.current] ?? 0;
    const minActiveAheadMFromJunction = getJunctionRouteExtendDistM(
      routeTurnsRef.current,
      routeRef.current,
      progressRef.current,
      progressDistM,
    );

    const overviewCluster =
      multiTurnOverviewRef.current?.cluster ??
      multiTurnExitRef.current?.cluster ??
      null;

    const minActiveAheadM = overviewCluster
      ? getMultiTurnClusterActiveAheadM(
          overviewCluster,
          routeRef.current,
          progressDistM,
        )
      : minActiveAheadMFromJunction;

    return getRouteDisplayConfig(
      routeRef.current,
      progressRef.current,
      settingsRef.current.lookAheadMeters,
      settingsRef.current.lookAheadEnabled,
      getDistFromStart(),
      {
        skipFarFromStartCheck: virtualRouteMode,
        minActiveAheadM,
        progressDistM,
        liveProgressDistM: liveAlongRouteRef.current,
        livePosition: gps ? { lat: gps.lat, lon: gps.lon } : null,
        useGpsProjectedDistance: isTimeTravelingRef.current,
      },
    );
  }, [getDistFromStart, virtualRouteMode]);

  const syncMarkerPosition = useCallback((gps = getVisualGps()) => {
    const map = mapRef.current;
    const overlay = markerOverlayRef.current;
    if (!map || !overlay || !gps || !activeRef.current || glLostRef.current) return;

    const point = map.project([gps.lon, gps.lat]);
    const transform = `translate(${point.x}px, ${point.y}px) translate(-50%, -50%)`;
    if (overlay.style.transform !== transform) overlay.style.transform = transform;
    const icon = markerIconRef.current;
    if (icon && targetHeadingRef.current !== null) {
      applyMarkerHeading(icon, smoothedHeadingRef.current, map.getBearing());
    }
  }, [getVisualGps]);

  const handleStopStarClick = useCallback(
    (stop: RouteStop) => {
      const now = performance.now();
      const last = lastStarTapRef.current;
      const isDoubleTap =
        last !== null &&
        last.id === stop.id &&
        now - last.time < 400;
      lastStarTapRef.current = { id: stop.id, time: now };

      if (visitedStopIds.has(stop.id)) {
        setManualStopAlert(null);
        setLabelVisibleStopId(null);
        setEditingStop(null);
        setStopTurnOnPrompt(stop);
        return;
      }

      if (isDoubleTap) {
        setManualStopAlert(null);
        setStopTurnOnPrompt(null);
        setLabelVisibleStopId(null);
        setEditingStop(stop);
        return;
      }

      setEditingStop(null);
      setLabelVisibleStopId(null);
      setStopTurnOnPrompt(null);
      setManualStopAlert(stop);
    },
    [visitedStopIds],
  );

  const handleStopStarClickRef = useRef(handleStopStarClick);
  handleStopStarClickRef.current = handleStopStarClick;

  /** Stable handler so map markers always call the latest visited-state logic. */
  const stableStopStarClick = useCallback((stop: RouteStop) => {
    handleStopStarClickRef.current(stop);
  }, []);

  const handleManualStopDone = useCallback(() => {
    if (!manualStopAlert) return;
    onMarkStopVisited(manualStopAlert.id);
    showToast(`Stop "${manualStopAlert.name}" marked done`);
    setManualStopAlert(null);
  }, [manualStopAlert, onMarkStopVisited, showToast]);

  const handleManualStopDismiss = useCallback(() => {
    setManualStopAlert(null);
  }, []);

  const handleStopTurnOn = useCallback(() => {
    if (!stopTurnOnPrompt) return;
    onUnmarkStopVisited(stopTurnOnPrompt.id);
    showToast(`Stop "${stopTurnOnPrompt.name}" turned on`);
    setStopTurnOnPrompt(null);
  }, [stopTurnOnPrompt, onUnmarkStopVisited, showToast]);

  const handleStopTurnOnCancel = useCallback(() => {
    setStopTurnOnPrompt(null);
  }, []);

  const handleStartAddStop = useCallback(() => {
    if (placingStop) {
      placingStopRef.current = false;
      setPlacingStop(false);
      setPendingStop(null);
      setNameDialogOpen(false);
      return;
    }

    placingStopRef.current = true;
    setPlacingStop(true);
    setPendingStop(null);
    setNameDialogOpen(false);

    const map = mapRef.current;
    if (map) {
      const center = map.getCenter();
      map.easeTo({
        center: [center.lng, center.lat],
        zoom: Math.max(map.getZoom(), DRIVING_ZOOM),
        duration: 500,
        essential: true,
      });
    }

    showToast('Tap the map to place the stop marker');
  }, [placingStop, showToast]);

  const handleCancelAddStop = useCallback(() => {
    placingStopRef.current = false;
    setPlacingStop(false);
    setPendingStop(null);
    setNameDialogOpen(false);
  }, []);

  const handleSaveStop = useCallback(
    (name: string) => {
      if (!pendingStop) return;
      onAddStop(pendingStop.lat, pendingStop.lon, name);
      placingStopRef.current = false;
      setPlacingStop(false);
      setPendingStop(null);
      setNameDialogOpen(false);
      showToast(`Stop "${name.trim()}" saved`);
    },
    [pendingStop, onAddStop, showToast],
  );

  const handleSaveEditedStop = useCallback(
    (name: string) => {
      if (!editingStop) return;
      onUpdateStop(editingStop.id, name);
      setEditingStop(null);
      setLabelVisibleStopId(null);
      showToast(`Stop renamed to "${name.trim()}"`);
    },
    [editingStop, onUpdateStop, showToast],
  );

  const handleDeleteStop = useCallback(() => {
    if (!editingStop) return;
    const name = editingStop.name;
    onRemoveStop(editingStop.id);
    setEditingStop(null);
    setLabelVisibleStopId(null);
    showToast(`Stop "${name}" deleted`);
  }, [editingStop, onRemoveStop, showToast]);
  const getSimulationLookAheadM = useCallback((distance: number) => {
    const { lookAheadEnabled, lookAheadMeters } = settingsRef.current;
    if (!lookAheadEnabled) return 0;
    const cluster = multiTurnOverviewRef.current?.cluster ?? multiTurnExitRef.current?.cluster;
    return cluster
      ? Math.max(lookAheadMeters, getMultiTurnClusterActiveAheadM(cluster, routeRef.current, distance))
      : lookAheadMeters;
  }, []);

  const getSvgUpdate = useCallback(() => {
    const outline = simulationOutlineRef.current;
    if (outline) {
      const distance = getVisualSimulationFrame()?.alongRouteM ?? simAlongRouteMRef.current;
      return {
        simulationOutline: outline,
        distance,
        lookAheadM: getSimulationLookAheadM(distance),
      };
    }
    const config = getDisplayConfig();
    const route = routeRef.current;
    const groups = getDrawnRouteSvgGroups(
      route,
      config.fullPoints,
      config.activePoints,
    );

    return {
      fullPoints: config.fullPoints,
      activePoints: config.activePoints,
      showFullBackground: config.showFullBackground || config.fullPoints.length >= 2,
      traveledPoints: config.traveledPoints,
      traveledPointGroups: config.traveledPointGroups,
      ...groups,
    };
  }, [getDisplayConfig, getSimulationLookAheadM, getVisualSimulationFrame]);

  const getSvgUpdateRef = useRef(getSvgUpdate);
  getSvgUpdateRef.current = getSvgUpdate;

  useEffect(() => {
    if (!mapReady || !gpsPosition) return;
    if (simulationOutlineRef.current) return;
    if (!multiTurnOverviewRef.current && !multiTurnExitRef.current) return;

    const map = mapRef.current;
    const svg = svgRef.current;
    if (!map || !svg) return;

    drawRouteSvg(map, svg, getSvgUpdate());
  }, [mapReady, gpsPosition, getSvgUpdate]);

  const syncRouteToMap = useCallback(
    (fitCamera: boolean) => {
      const map = mapRef.current;
      const svg = svgRef.current;
      if (!map || !svg) return;

      drawRouteSvg(map, svg, getSvgUpdate());

      if (fitCamera) {
        const config = getDisplayConfig();
        const fitPoints = getFitPoints(config);
        const includeGps =
          !isOffRoute && config.lookAheadActive ? gpsRef.current : null;
        fitMapToRoutePoints(map, fitPoints, includeGps);
        map.once('moveend', () => {
          drawRouteSvg(map, svg, getSvgUpdate());
        });
        stopFollow(true);
        drivingZoomSetRef.current = false;
      }
    },
    [getDisplayConfig, getSvgUpdate, isOffRoute, stopFollow],
  );

  const cycleLookAhead = useCallback(() => {
    const next = nextLookAheadMeters(settings.lookAheadMeters);
    onLookAheadEnabledChange(true);
    onLookAheadChange(next);
    requestAnimationFrame(() => syncRouteToMap(false));
  }, [
    settings.lookAheadMeters,
    onLookAheadChange,
    onLookAheadEnabledChange,
    syncRouteToMap,
  ]);

  const handleFitNorthPress = useCallback(() => {
    const mode = rotationModeRef.current === 'north' ? 'heading' : 'north';
    rotationModeRef.current = mode;
    onRotationChange(mode);
    if (!mapReady || !canMoveFollowCamera()) return;
    startFollow();
  }, [canMoveFollowCamera, mapReady, onRotationChange, startFollow]);

  useEffect(() => {
    drivingZoomSetRef.current = false;
  }, [isSimulating]);

  // Initialize MapLibre (same engine on Android/MuMu and in the browser).
  useEffect(() => {
    if (!containerRef.current) return;

    const startPoint = route.points[progressIndex] ?? route.points[0];
    const mapCenter: [number, number] = startPoint
      ? [startPoint.lon, startPoint.lat]
      : DEFAULT_MAP_CENTER;
    const startZoom = startPoint ? 14 : DEFAULT_MAP_ZOOM;
    const native = Capacitor.isNativePlatform();

    let map: TrackMap;
    let rebuildTimer: number | null = null;
    let onGlLost: (() => void) | null = null;
    let onGlRestored: (() => void) | null = null;

    try {
      const ml = new maplibregl.Map({
        container: containerRef.current,
        style: {
          version: 8,
          sources: {
            osm: {
              type: 'raster',
              tiles: OSM_TILES,
              tileSize: 256,
              attribution: '© OpenStreetMap contributors',
            },
          },
          layers: [
            {
              id: 'osm-tiles',
              type: 'raster',
              source: 'osm',
              // Skip per-tile color shaders on Android WebView; dim with CSS instead.
              paint: native
                ? {}
                : {
                    'raster-brightness-min': 0.1,
                    'raster-brightness-max': 0.45,
                    'raster-saturation': -0.6,
                  },
            },
          ],
        },
        center: mapCenter,
        zoom: startZoom,
        bearing: 0,
        attributionControl: false,
        fadeDuration: 0,
        // Keep tile RAM small — the browser PWA once grew to tens of GB from tile caches.
        maxTileCacheSize: native ? 40 : 80,
        ...(native
          ? {
              pixelRatio: 1,
              maxCanvasSize: [2048, 2048] as [number, number],
              refreshExpiredTiles: false,
            }
          : {}),
        canvasContextAttributes: {
          antialias: false,
          powerPreference: 'low-power',
          failIfMajorPerformanceCaveat: false,
        },
      });
      ml.addControl(
        new maplibregl.AttributionControl({ compact: true }),
        'bottom-left',
      );
      if (native) {
        const dim = document.createElement('div');
        dim.className = 'map-native-dim';
        ml.getCanvasContainer().appendChild(dim);
      }
      map = wrapMapLibreMap(ml);
      breadcrumb('map create', true);

      onGlLost = () => {
        glLostRef.current = true;
        breadcrumb('webgl lost', true);
        // Stop hammering a dead GL context (this is what leaves a blank MuMu screen).
        followGpsRef.current = false;
        setFollowGps(false);
        if (headingFrameRef.current !== null) {
          cancelAnimationFrame(headingFrameRef.current);
          headingFrameRef.current = null;
        }
        if (rebuildTimer !== null) window.clearTimeout(rebuildTimer);
        rebuildTimer = window.setTimeout(() => {
          if (glLostRef.current) setMapEpoch((epoch) => epoch + 1);
        }, 700);
      };
      onGlRestored = () => {
        glLostRef.current = false;
        if (rebuildTimer !== null) {
          window.clearTimeout(rebuildTimer);
          rebuildTimer = null;
        }
        breadcrumb('webgl restored', true);
      };
      map.on('webglcontextlost', onGlLost);
      map.on('webglcontextrestored', onGlRestored);
    } catch (err) {
      console.error('Map init failed', err);
      return;
    }

    map.on('load', () => {
      breadcrumb('map loaded', true);
      const gps = gpsRef.current;
      const farFromStart =
        gps &&
        routeRef.current.points.length > 0 &&
        haversineDistance(
          gps.lat,
          gps.lon,
          routeRef.current.points[0].lat,
          routeRef.current.points[0].lon,
        ) > AUTO_LOOK_AHEAD_OFF_M;

      if (farFromStart && settingsRef.current.lookAheadEnabled) {
        onLookAheadEnabledChange(false);
      }

      const svg = attachRouteSvgOverlay(map);
      svgRef.current = svg;
      if (svg) {
        unbindSvgRef.current?.();
        unbindSvgRef.current = bindRouteSvgRedraw(map, svg, () =>
          getSvgUpdateRef.current(),
        );

        const config = getRouteDisplayConfig(
          routeRef.current,
          progressRef.current,
          settingsRef.current.lookAheadMeters,
          farFromStart ? false : settingsRef.current.lookAheadEnabled,
          gps && routeRef.current.points.length > 0
            ? haversineDistance(
                gps.lat,
                gps.lon,
                routeRef.current.points[0].lat,
                routeRef.current.points[0].lon,
              )
            : null,
        );

        const drawNow = () => {
          drawRouteSvg(map, svg, getSvgUpdateRef.current());
        };

        drawNow();
        fitMapToRoutePoints(map, getFitPoints(config), null);
        map.once('idle', drawNow);
      }

      setMapReady(true);
    });

    mapRef.current = map;

    return () => {
      if (rebuildTimer !== null) window.clearTimeout(rebuildTimer);
      if (onGlLost) map.off('webglcontextlost', onGlLost);
      if (onGlRestored) map.off('webglcontextrestored', onGlRestored);
      glLostRef.current = false;
      unbindSvgRef.current?.();
      unbindSvgRef.current = null;
      breadcrumb('map remove', true);
      try {
        map.stop();
        map.remove();
      } catch (err) {
        console.error('Map remove failed', err);
      }
      mapRef.current = null;
      setMapReady(false);
    };
  }, [route.id, onLookAheadEnabledChange, mapEpoch]);

  // Leaving the map used to destroy the graphics and crash BlueStacks on the next open.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    if (!active) {
      map.stop();
      breadcrumb('map hidden', true);
      return;
    }
    map.resize();
    breadcrumb('map shown', true);
  }, [active, mapReady]);

  useEffect(() => {
    if (!active || !mapReady || simulationOutlineRef.current) return;
    syncRouteToMap(false);
  }, [
    active,
    mapReady,
    syncRouteToMap,
    lookAheadActive,
    progressIndex,
    liveAlongRouteM,
    settings.lookAheadMeters,
    settings.lookAheadEnabled,
    route.points.length,
    showSimulationOutline,
  ]);

  // Start, seek and pause don't necessarily move the camera or cross a GPX vertex.
  useLayoutEffect(() => {
    const map = mapRef.current;
    const svg = svgRef.current;
    if (!active || !mapReady || !map || !svg || !simulationOutline) return;
    if (isSimPlaying && !trackingPaused) return;
    drawRouteSvg(map, svg, getSvgUpdate());
  }, [active, mapReady, simulationOutline, isSimPlaying, trackingPaused, simAlongRouteM,
    settings.lookAheadEnabled, settings.lookAheadMeters, getSvgUpdate]);

  useEffect(() => {
    if (isSimulating) return;
    if (progressIndex > ROUTE_START_PROGRESS_THRESHOLD) return;
    if (
      distFromRouteStart !== null &&
      distFromRouteStart > AUTO_LOOK_AHEAD_OFF_M &&
      settings.lookAheadEnabled
    ) {
      onLookAheadEnabledChange(false);
      syncRouteToMap(true);
    }
  }, [
    isSimulating,
    progressIndex,
    distFromRouteStart,
    settings.lookAheadEnabled,
    onLookAheadEnabledChange,
    syncRouteToMap,
  ]);

  useEffect(() => {
    if (!active || !mapReady || (isSimulating && isSimPlaying && !trackingPaused)) return;
    const frame = getVisualSimulationFrame();
    const gps = frame?.position ?? gpsPosition;
    const heading = gps ? resolveTravelHeading(gps, frame?.alongRouteM) : null;
    targetHeadingRef.current = heading;
    if (heading !== null && (!followGpsRef.current || trackingPaused)) {
      smoothedHeadingRef.current = heading;
    }
    syncMarkerPosition(gps);
  }, [
    active,
    mapReady,
    route,
    progressIndex,
    gpsPosition,
    settings.rotationMode,
    isSimulating,
    isSimPlaying,
    trackingPaused,
    followGps,
    getVisualSimulationFrame,
    resolveTravelHeading,
    syncMarkerPosition,
  ]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !active || !mapReady || trackingPaused) return;
    if (!followGps && !(isSimulating && isSimPlaying)) return;

    const native = Capacitor.isNativePlatform();
    const planCamera = createFollowCameraPlanner(native);
    const centerSmoothMs = native ? 260 : FOLLOW_CENTER_SMOOTH_MS;
    let lastTick = performance.now();
    let lastHeadingSampleMs = -Infinity;
    let lastHeadingSample: SimulationFrame | null = null;

    const tick = (now: number) => {
      headingFrameRef.current = null;
      if (
        mapRef.current !== map ||
        !activeRef.current ||
        glLostRef.current ||
        trackingPausedRef.current
      ) return;

      // Rotation is handled by rotatestart with originalEvent; isRotating also
      // reports programmatic camera animations (e.g. returning from time travel).
      if (followGpsRef.current && map.dragPan.isActive()) {
        releaseCameraFollowNow();
      }

      const frame = getVisualSimulationFrame();
      const gps = frame?.position ?? gpsRef.current;
      // Center and marker use every visual sample. Route heading is more expensive;
      // sample it at a bounded rate, using the distance that belongs to that position.
      if (
        frame &&
        (!lastHeadingSample ||
          frame.alongRouteM !== lastHeadingSample.alongRouteM ||
          frame.position.heading !== lastHeadingSample.position.heading) &&
        (!native || now - lastHeadingSampleMs >= 32)
      ) {
        targetHeadingRef.current = resolveTravelHeading(frame.position, frame.alongRouteM);
        lastHeadingSample = frame;
        lastHeadingSampleMs = now;
      }

      const dt = Math.max(0, Math.min(now - lastTick, 50));
      lastTick = now;
      const targetHeading = targetHeadingRef.current;
      if (targetHeading !== null) {
        const delta = shortestHeadingDelta(smoothedHeadingRef.current, targetHeading);
        smoothedHeadingRef.current =
          followGpsRef.current && Math.abs(delta) > 0.05
            ? normalizeHeading(
                smoothedHeadingRef.current + delta * (1 - Math.exp(-dt / FOLLOW_BEARING_SMOOTH_MS)),
              )
            : targetHeading;
      }

      if (
        gps &&
        followGpsRef.current &&
        !userMapControlRef.current &&
        canMoveFollowCamera()
      ) {
        const current = smoothedCenterRef.current;
        let center = current ?? { lat: gps.lat, lon: gps.lon };
        if (current && (gps.lat !== current.lat || gps.lon !== current.lon)) {
          const alpha = getCenterSmoothAlpha(map, current, gps, dt, centerSmoothMs, native);
          center = {
            lat: current.lat + (gps.lat - current.lat) * alpha,
            lon: current.lon + (gps.lon - current.lon) * alpha,
          };
        }
        smoothedCenterRef.current = center;
        const bearing = followCameraBearing(
          rotationModeRef.current,
          targetHeading === null ? null : smoothedHeadingRef.current,
        );
        const camera = planCamera(map, now, center, bearing);
        if (camera) {
          writingFollowCameraRef.current = true;
          try {
            map.jumpTo(camera);
          } finally {
            writingFollowCameraRef.current = false;
          }
        }
      }

      const svg = svgRef.current;
      const outline = simulationOutlineRef.current;
      if (frame && outline && svg) {
        drawRouteSvg(map, svg, {
          simulationOutline: outline,
          distance: frame.alongRouteM,
          lookAheadM: getSimulationLookAheadM(frame.alongRouteM),
        });
      }
      syncMarkerPosition(gps);
      if (!glLostRef.current) {
        headingFrameRef.current = requestAnimationFrame(tick);
      }
    };

    const scheduleFrame = () => {
      if (headingFrameRef.current === null && !glLostRef.current) {
        headingFrameRef.current = requestAnimationFrame(tick);
      }
    };
    scheduleFrame();
    map.on('webglcontextrestored', scheduleFrame);

    return () => {
      map.off('webglcontextrestored', scheduleFrame);
      if (headingFrameRef.current !== null) {
        cancelAnimationFrame(headingFrameRef.current);
        headingFrameRef.current = null;
      }
    };
  }, [
    active,
    mapReady,
    mapEpoch,
    followGps,
    trackingPaused,
    isSimulating,
    isSimPlaying,
    isTimeTraveling,
    route,
    settings.rotationMode,
    canMoveFollowCamera,
    getSimulationLookAheadM,
    getVisualSimulationFrame,
    releaseCameraFollowNow,
    resolveTravelHeading,
    syncMarkerPosition,
  ]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !active) return;

    const update = () => {
      if (!writingFollowCameraRef.current) syncMarkerPosition();
    };
    map.on('move', update);
    map.on('resize', update);
    map.on('webglcontextrestored', update);

    return () => {
      map.off('move', update);
      map.off('resize', update);
      map.off('webglcontextrestored', update);
    };
  }, [active, mapReady, mapEpoch, syncMarkerPosition]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;

    const markers = stopMarkersMapRef.current;
    const stopIds = new Set(stops.map((stop) => stop.id));

    for (const [id, handle] of markers) {
      if (!stopIds.has(id)) {
        handle.marker.remove();
        markers.delete(id);
      }
    }

    for (const stop of stops) {
      const existing = markers.get(stop.id);
      if (existing) {
        existing.marker.setLngLat([stop.lon, stop.lat]);
        existing.label.textContent = stop.name;
        existing.root
          .querySelector('.route-stop-pin-btn')
          ?.setAttribute('aria-label', `Stop ${stop.name}`);
        setStopLabelVisible(existing.root, stop.id === labelVisibleStopId);
        setStopMarkerVisited(existing.root, visitedStopIds.has(stop.id));
      } else {
        const handle = attachStopMarker(map, stop, stableStopStarClick);
        setStopLabelVisible(handle.root, stop.id === labelVisibleStopId);
        setStopMarkerVisited(handle.root, visitedStopIds.has(stop.id));
        markers.set(stop.id, handle);
      }
    }
  }, [mapReady, stops, stableStopStarClick, labelVisibleStopId, visitedStopIds]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;

    if (!pendingStop) {
      pendingMapMarkerRef.current?.marker.remove();
      pendingMapMarkerRef.current = null;
      return;
    }

    if (pendingMapMarkerRef.current) {
      pendingMapMarkerRef.current.marker.setLngLat([
        pendingStop.lon,
        pendingStop.lat,
      ]);
    } else {
      pendingMapMarkerRef.current = attachPendingMarker(
        map,
        pendingStop.lat,
        pendingStop.lon,
      );
    }
  }, [mapReady, pendingStop]);

  useEffect(() => {
    for (const [id, handle] of stopMarkersMapRef.current) {
      setStopLabelVisible(handle.root, id === labelVisibleStopId);
    }
  }, [labelVisibleStopId]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;

    const updateScales = () => {
      const zoom = map.getZoom();
      for (const handle of stopMarkersMapRef.current.values()) {
        applyStopMarkerScale(handle.root, zoom);
      }
      if (pendingMapMarkerRef.current) {
        applyStopMarkerScale(pendingMapMarkerRef.current.root, zoom);
      }
    };

    updateScales();
    map.on('zoom', updateScales);
    return () => {
      map.off('zoom', updateScales);
    };
  }, [mapReady]);

  useEffect(() => {
    return () => {
      for (const handle of stopMarkersMapRef.current.values()) {
        handle.marker.remove();
      }
      stopMarkersMapRef.current.clear();
      pendingMapMarkerRef.current?.marker.remove();
      pendingMapMarkerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;

    const releaseCameraFollow = (event?: unknown) => {
      // Programmatic jumps also fire rotatestart; they must not cancel their own follow.
      if (isUserCameraGesture(event)) releaseCameraFollowNow();
    };

    const onPointerDown = (event: Event) => {
      if (!followGpsRef.current) return;
      const pe = event as PointerEvent;
      // Touch uses dragstart for pan; ignore so pinch-zoom can change height while following.
      if (pe.pointerType === 'touch') return;
      if (pe.button !== 0) return;
      releaseCameraFollowNow();
    };

    const canvas = map.getCanvas();

    map.on('dragstart', releaseCameraFollow);
    map.on('rotatestart', releaseCameraFollow);
    canvas.addEventListener('pointerdown', onPointerDown, { capture: true });

    return () => {
      map.off('dragstart', releaseCameraFollow);
      map.off('rotatestart', releaseCameraFollow);
      canvas.removeEventListener('pointerdown', onPointerDown, { capture: true });
    };
  }, [mapReady, releaseCameraFollowNow]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !placingStop) return;

    const onClick = (event?: unknown) => {
      const lngLat = (event as { lngLat?: { lng: number; lat: number } } | undefined)
        ?.lngLat;
      if (!lngLat) return;
      setPendingStop({ lat: lngLat.lat, lon: lngLat.lng });
      setNameDialogOpen(true);
    };

    map.getCanvas().style.cursor = 'crosshair';
    map.on('click', onClick);

    return () => {
      map.off('click', onClick);
      map.getCanvas().style.cursor = '';
    };
  }, [mapReady, placingStop]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !isSimulating || placingStop) return;

    const onClick = (event?: unknown) => {
      if (isSimPlaying) return;
      const lngLat = (event as { lngLat?: { lng: number; lat: number } } | undefined)
        ?.lngLat;
      if (!lngLat) return;
      onSimTeleport(lngLat.lat, lngLat.lng);
    };

    map.getCanvas().style.cursor = 'pointer';
    map.on('click', onClick);

    return () => {
      map.off('click', onClick);
      if (!placingStopRef.current) {
        map.getCanvas().style.cursor = '';
      }
    };
  }, [mapReady, isSimulating, isSimPlaying, placingStop, onSimTeleport]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;

    const dismissStopLabel = () => {
      setLabelVisibleStopId(null);
      setEditingStop(null);
      setManualStopAlert(null);
      setStopTurnOnPrompt(null);
    };

    map.on('click', dismissStopLabel);

    return () => {
      map.off('click', dismissStopLabel);
    };
  }, [mapReady]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !active || !mapReady || !gpsPosition || glLostRef.current) return;

    if (!canMoveFollowCamera() || userMapControlRef.current) return;

    const onRoute =
      virtualRouteMode ||
      (distFromRoute !== null && distFromRoute <= FOLLOW_THRESHOLD_M);

    if (!onRoute && !virtualRouteMode) return;

    if (onRoute && !didInitialFollowRef.current) {
      didInitialFollowRef.current = true;
      startFollow();
      return;
    }

    if (!followGpsRef.current) return;

    if (onRoute || (virtualRouteMode && !isTimeTraveling)) {
      const useDrivingZoom =
        lookAheadActive ||
        (virtualRouteMode && !isTimeTraveling);

      if (!drivingZoomSetRef.current && useDrivingZoom) {
        const gps = getVisualGps() ?? gpsPosition;
        drivingZoomSetRef.current = true;
        smoothedCenterRef.current = { lat: gps.lat, lon: gps.lon };
        map.jumpTo({
          center: [gps.lon, gps.lat],
          zoom: DRIVING_ZOOM,
        });
      }
    }
  }, [
    gpsPosition,
    active,
    mapReady,
    followGps,
    distFromRoute,
    lookAheadActive,
    virtualRouteMode,
    isTimeTraveling,
    trackingPaused,
    canMoveFollowCamera,
    getVisualGps,
    startFollow,
  ]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !active || !mapReady || !gpsPosition || glLostRef.current) return;
    if (stopArrivalZoomRef.current || isTimeTraveling) return;
    // Multi-turn zoom jumpTo crashes MapLibre on Android WebView (setPitch null) and blanks the app.
    if (Capacitor.isNativePlatform()) return;

    const overview = multiTurnOverviewRef.current;
    if (overview) {
      const progressDistM = resolveProgressDistM(gpsPosition);
      const elapsed = performance.now() - overview.startedAt;
      if (
        isPastMultiTurnCluster(overview.cluster, route, progressDistM) ||
        elapsed >= MULTI_TURN_OVERVIEW_MAX_MS
      ) {
        beginMultiTurnExit(map, gpsPosition, overview);
      }
      return;
    }

    const useDrivingZoom =
      lookAheadActive || (virtualRouteMode && !isTimeTraveling);
    if (!useDrivingZoom) return;

    if (multiTurnExitRef.current) return;
    if (trackingPaused || userMapControlRef.current || !followGpsRef.current) return;

    const cluster = liveAlongRouteM === undefined
      ? getImminentMultiTurnClusterForNavigation(routeTurns, route, progressIndex, gpsPosition.lat, gpsPosition.lon)
      : getImminentMultiTurnCluster(routeTurns, route, progressIndex, liveAlongRouteM);
    if (!cluster) return;

    const clusterKey = multiTurnClusterKey(cluster);
    if (completedMultiTurnKeysRef.current.has(clusterKey)) return;
    const camera = cameraForTurnClusterOverview(map, route, cluster, DRIVING_ZOOM);
    if (!camera) return;

    const northUp = settings.rotationMode === 'north';
    const frozenBearing = northUp ? 0 : smoothedHeadingRef.current;
    const resumeFollow = followGpsRef.current || isSimulatingRef.current;

    multiTurnOverviewRef.current = {
      cluster,
      clusterKey,
      frozenBearing,
      wasFollowing: resumeFollow,
      startedAt: performance.now(),
    };

    stopFollow(false, false);

    // stopFollow clears the follow flag, so the return timer must use the value from before that.
    scheduleMultiTurnSafetyReset(MULTI_TURN_OVERVIEW_MAX_MS, resumeFollow);
    breadcrumb('multi-turn zoom out', true);

    if (Capacitor.isNativePlatform()) {
      map.jumpTo({
        center: [camera.center.lng, camera.center.lat],
        zoom: camera.zoom,
        bearing: 0,
      });
    } else {
      map.easeTo({
        center: [camera.center.lng, camera.center.lat],
        zoom: camera.zoom,
        bearing: frozenBearing,
        duration: 600,
        essential: true,
      });
    }
  }, [
    gpsPosition,
    liveAlongRouteM,
    active,
    progressIndex,
    mapReady,
    route,
    routeTurns,
    lookAheadActive,
    virtualRouteMode,
    resolveProgressDistM,
    settings.rotationMode,
    trackingPaused,
    isTimeTraveling,
    beginMultiTurnExit,
    stopFollow,
    scheduleMultiTurnSafetyReset,
  ]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;

    if (!isTimeTraveling) {
      timeTravelEnteredRef.current = false;
      return;
    }

    if (timeTravelEnteredRef.current) return;

    preTimeTravelCameraRef.current = {
      zoom: map.getZoom(),
      bearing: map.getBearing(),
      center: {
        lat: map.getCenter().lat,
        lon: map.getCenter().lng,
      },
    };

    timeTravelEnteredRef.current = true;
    userMapControlRef.current = true;
    stopFollow(false, false);
    setTrackingOffVisible(false);
  }, [isTimeTraveling, mapReady, stopFollow]);

  const handleTurnOnTracking = useCallback(() => {
    startFollow();
  }, [startFollow]);

  useEffect(() => {
    return () => {
      clearMultiTurnSafetyTimer();
    };
  }, [clearMultiTurnSafetyTimer]);

  useEffect(() => {
    if (trackingPaused) {
      setTrackingOffVisible(false);
      return;
    }

    const hasPosition =
      gpsRef.current || isSimulatingRef.current || isTimeTravelingRef.current;
    const autoMultiTurnCamera =
      multiTurnOverviewRef.current !== null ||
      multiTurnExitRef.current !== null;

    if (
      !followGps &&
      followWasActiveRef.current &&
      hasPosition &&
      !autoMultiTurnCamera
    ) {
      setTrackingOffVisible(true);
    } else if (followGps || autoMultiTurnCamera) {
      setTrackingOffVisible(false);
    }
  }, [trackingPaused, followGps, gpsPosition, isSimulating, isTimeTraveling]);

  const handleRestartRoute = () => {
    didInitialFollowRef.current = false;
    onRestartRoute();
    showToast('Route restarted from the beginning');
    requestAnimationFrame(() => syncRouteToMap(true));
  };

  const handleContinueFromHereClick = useCallback(
    (positionOverride?: GpsPosition | null, quiet = false) => {
      const gps = positionOverride ?? liveGpsRef.current ?? gpsPosition;
      if (!gps) return;
      const prevIndex = progressIndex;
      const result = onContinueFromHere(gps.lat, gps.lon);

      if (!quiet) {
        if (result.candidates.length === 0) {
          showToast('Could not match your position to the route');
        } else if (result.usedAlternate) {
          showToast('Switched to alternate route direction');
        } else if (result.index !== prevIndex) {
          showToast(
            prevIndex >= route.points.length - 1
              ? 'Route restarted from your current position on the path'
              : result.alternateAvailable
                ? 'Progress reset — tap again within 3s for the other direction'
                : 'Progress reset to closest point on route',
          );
        } else if (result.alternateAvailable) {
          showToast('Tap again within 3s to pick the other direction');
        } else {
          showToast('Already at the closest point on the route');
        }
      }

      requestAnimationFrame(() => syncRouteToMap(false));
      return result;
    },
    [
      gpsPosition,
      progressIndex,
      onContinueFromHere,
      showToast,
      syncRouteToMap,
      route.points.length,
    ],
  );

  const restorePreTimeTravelCamera = useCallback(() => {
    const map = mapRef.current;
    const saved = preTimeTravelCameraRef.current;
    if (!map || !saved) return;

    map.easeTo({
      center: [saved.center.lon, saved.center.lat],
      zoom: saved.zoom,
      bearing: saved.bearing,
      duration: 450,
      essential: true,
    });
    targetHeadingRef.current = saved.bearing;
    smoothedHeadingRef.current = saved.bearing;
    drivingZoomSetRef.current = saved.zoom >= DRIVING_ZOOM - 0.5;
    preTimeTravelCameraRef.current = null;
  }, []);

  const handleExitTimeTravelFromStart = useCallback(
    (liveGps: GpsPosition) => {
      onExitTimeTravel();
      restorePreTimeTravelCamera();
      startFollow();
      handleContinueFromHereClick(liveGps, true);
      showToast('Live GPS tracking resumed from your current location');
    },
    [
      onExitTimeTravel,
      restorePreTimeTravelCamera,
      handleContinueFromHereClick,
      showToast,
      startFollow,
    ],
  );

  const handleEnterTimeTravelClick = () => {
    onEnterTimeTravel();
    showToast('Time travel — scrub the route, then tap Resume');
  };

  const handleStartButtonClick = () => {
    const liveGps = liveGpsRef.current;
    if (!liveGps) return;

    if (isTimeTraveling) {
      handleExitTimeTravelFromStart(liveGps);
      return;
    }

    if (trackingPaused) {
      onToggleTrackingPause();
    }

    startFollow();
    handleContinueFromHereClick(liveGps);
  };

  const startButtonLabel = isTimeTraveling
    ? 'Continue from GPS location'
    : 'Start here';

  const progressPercent =
    route.points.length > 1
      ? Math.round((progressIndex / (route.points.length - 1)) * 100)
      : 0;

  const isRouteFinished =
    route.points.length > 0 && progressIndex >= route.points.length - 1;

  const hasStatusBanner =
    isSimulating ||
    isTimeTraveling ||
    trackingPaused;

  const maxProgressIndex = Math.max(route.points.length - 1, 0);

  return (
    <div className="map-view">
      <div className="map-stage">
        <div ref={containerRef} className="map-container" />
        {gpsPosition && (
          <div
            ref={markerOverlayRef}
            className="location-marker-overlay"
            style={{
              width: LOCATION_MARKER_TOTAL_PX,
              height: LOCATION_MARKER_TOTAL_PX,
            }}
          >
            <div
              ref={markerIconRef}
              className="marker-arrow"
              style={{
                width: LOCATION_MARKER_PX,
                height: LOCATION_MARKER_PX,
                borderWidth: LOCATION_MARKER_BORDER_PX,
              }}
            />
          </div>
        )}
      </div>

      <button
        type="button"
        className={`compass-btn ${northLocked ? 'compass-btn-north' : 'compass-btn-follow'}`}
        onClick={handleFitNorthPress}
        aria-label={
          northLocked
            ? 'North up — tap to follow your heading'
            : 'Following heading — tap for north up'
        }
        title={northLocked ? 'North up' : 'Follow heading'}
      >
        <img src={compassIcon} alt="" className="compass-btn-icon" aria-hidden="true" />
      </button>

      <button
        type="button"
        className={`sound-toggle-btn ${soundsEnabled ? 'sound-toggle-btn-on' : 'sound-toggle-btn-off'}`}
        onClick={onToggleSounds}
        aria-label={soundsEnabled ? 'Turn off navigation sounds' : 'Turn on navigation sounds'}
        title={soundsEnabled ? 'Navigation sounds on' : 'Navigation sounds off'}
      >
        <span
          className="sound-toggle-btn-icon"
          style={{
            WebkitMaskImage: `url(${soundsEnabled ? soundOnIcon : soundOffIcon})`,
            maskImage: `url(${soundsEnabled ? soundOnIcon : soundOffIcon})`,
          }}
          aria-hidden="true"
        />
      </button>

      <button
        type="button"
        className={`add-stop-circle-btn ${placingStop ? 'add-stop-circle-btn-active' : ''}`}
        onClick={handleStartAddStop}
        aria-label={placingStop ? 'Cancel adding stop' : 'Add named stop'}
        title={placingStop ? 'Cancel' : 'Add stop'}
      >
        {placingStop ? '×' : '+'}
      </button>

      {!isTimeTraveling && (
        <button
          type="button"
          className="time-travel-btn"
          onClick={handleEnterTimeTravelClick}
          aria-label="Time travel — review route history"
          title="Time travel"
        >
          <img src={timeTravelIcon} alt="" className="time-travel-btn-icon" aria-hidden="true" />
        </button>
      )}

      <div className="map-overlay top-bar">
        <button type="button" className="map-btn map-btn-home" onClick={onBack}>
          ← Home
        </button>
        <span className="route-title">{route.name}</span>
        <GpsIndicator
          className="gps-indicator-compact"
          accuracy={gpsPosition?.accuracy ?? null}
          error={virtualRouteMode ? null : gpsError}
          isWatching={virtualRouteMode || isGpsWatching}
        />
        {isRouteFinished ? (
          <span className="progress-badge progress-badge-finished" role="status">
            <span aria-hidden="true">🏁</span> Finished
          </span>
        ) : (
          <span className="progress-badge">{progressPercent}%</span>
        )}
      </div>

      {hasStatusBanner && (
        <div className="map-status-strip">
          {isSimulating && (
            <div className="sim-banner" role="status">
              {isSimBackingUp
                ? 'Backing up along route'
                : isSimPlaying
                  ? 'Simulation driving'
                  : 'Simulation — tap map/route to teleport · use ▶ controls below'}
            </div>
          )}

          {isTimeTraveling && (
            <div className="time-travel-banner" role="status">
              Time travel — scrub the route, then tap Resume
            </div>
          )}

          {trackingPaused && !isSimulating && !isTimeTraveling && (
            <div className="paused-banner" role="status">
              Route paused at {progressPercent}% — tap Start Here when ready
            </div>
          )}
        </div>
      )}

      {placingStop && (
        <div className="add-stop-banner" role="status">
          Tap the map to place your stop
          <button type="button" className="add-stop-banner-cancel" onClick={handleCancelAddStop}>
            Cancel
          </button>
        </div>
      )}

      {stopTurnOnPrompt ? (
        <StopTurnOnPrompt
          stopName={stopTurnOnPrompt.name}
          onTurnOn={handleStopTurnOn}
          onCancel={handleStopTurnOnCancel}
        />
      ) : null}

      {trackingOffVisible && !trackingPaused && (
        <TrackingOffPrompt onTurnOn={handleTurnOnTracking} />
      )}

      <WrongTurnAlert
        active={
          wrongTurnActive &&
          !(stopAlertVisible && stopArrival) &&
          !manualStopAlert
        }
      />

      {stopAlertVisible && stopArrival ? (
        <StopArrivalAlert
          stop={stopArrival}
          onDone={() => onStopArrivalDone(stopArrival.id)}
          onDismiss={() => onStopArrivalDismiss(stopArrival.id)}
        />
      ) : manualStopAlert ? (
        <StopArrivalAlert
          stop={manualStopAlert}
          playSound={false}
          onDone={handleManualStopDone}
          onDismiss={handleManualStopDismiss}
        />
      ) : wrongTurnActive ? null : (
        <TurnAlert hint={turnHint} />
      )}

      <AddStopDialog
        open={nameDialogOpen}
        onCancel={handleCancelAddStop}
        onSave={handleSaveStop}
      />

      <EditStopDialog
        stop={editingStop}
        onCancel={() => {
          setEditingStop(null);
          setLabelVisibleStopId(null);
        }}
        onSave={handleSaveEditedStop}
        onDelete={handleDeleteStop}
      />

      <div className="map-overlay bottom-bar">
        {isSimulating && (
          <div
            className={`time-travel-controls${isSimPlaying ? ' time-travel-controls--compact' : ''}`}
          >
            <div className="time-travel-playback-row">
              <button
                type="button"
                className="time-travel-control-btn"
                onClick={() => onSimPlay('backward')}
                aria-label="Simulate backward"
              >
                <img
                  src={backwardsIcon}
                  alt=""
                  className="time-travel-control-icon"
                  aria-hidden="true"
                />
              </button>
              {isSimPlaying ? (
                <button
                  type="button"
                  className="time-travel-control-btn time-travel-control-btn-stop"
                  onClick={onSimStopPlay}
                  aria-label="Pause simulation"
                >
                  <img
                    src={pauseIcon}
                    alt=""
                    className="time-travel-control-icon"
                    aria-hidden="true"
                  />
                </button>
              ) : lastSimPlaybackDirection ? (
                <button
                  type="button"
                  className="time-travel-control-btn time-travel-control-btn-play"
                  onClick={() => onSimPlay(lastSimPlaybackDirection)}
                  aria-label="Resume simulation"
                >
                  <img
                    src={playIcon}
                    alt=""
                    className="time-travel-control-icon"
                    aria-hidden="true"
                  />
                </button>
              ) : (
                <span className="time-travel-progress-label">{progressPercent}%</span>
              )}
              <button
                type="button"
                className="time-travel-control-btn"
                onClick={() => onSimPlay('forward')}
                aria-label="Simulate forward"
              >
                <img
                  src={forwardsIcon}
                  alt=""
                  className="time-travel-control-icon"
                  aria-hidden="true"
                />
              </button>
            </div>
            <input
              type="range"
              className="time-travel-slider"
              min={0}
              max={maxProgressIndex}
              value={progressIndex}
              onChange={(event) => onSimScrub(Number(event.target.value))}
              aria-label="Scrub simulation progress"
            />
          </div>
        )}

        {isTimeTraveling && (
          <div className="time-travel-controls">
            <div className="time-travel-playback-row">
              <button
                type="button"
                className="time-travel-control-btn"
                onClick={() => onTimeTravelPlay('backward')}
                aria-label="Play route backward"
              >
                <img
                  src={backwardsIcon}
                  alt=""
                  className="time-travel-control-icon"
                  aria-hidden="true"
                />
              </button>
              {isTimeTravelPlaying ? (
                <button
                  type="button"
                  className="time-travel-control-btn time-travel-control-btn-stop"
                  onClick={onTimeTravelStopPlay}
                  aria-label="Pause playback"
                >
                  <img
                    src={pauseIcon}
                    alt=""
                    className="time-travel-control-icon"
                    aria-hidden="true"
                  />
                </button>
              ) : lastPlaybackDirection ? (
                <button
                  type="button"
                  className="time-travel-control-btn time-travel-control-btn-play"
                  onClick={() => onTimeTravelPlay(lastPlaybackDirection)}
                  aria-label="Resume playback"
                >
                  <img
                    src={playIcon}
                    alt=""
                    className="time-travel-control-icon"
                    aria-hidden="true"
                  />
                </button>
              ) : (
                <span className="time-travel-progress-label">{progressPercent}%</span>
              )}
              <button
                type="button"
                className="time-travel-control-btn"
                onClick={() => onTimeTravelPlay('forward')}
                aria-label="Play route forward"
              >
                <img
                  src={forwardsIcon}
                  alt=""
                  className="time-travel-control-icon"
                  aria-hidden="true"
                />
              </button>
            </div>
            <input
              type="range"
              className="time-travel-slider"
              min={0}
              max={maxProgressIndex}
              value={progressIndex}
              onChange={(event) => onTimeTravelScrub(Number(event.target.value))}
              aria-label="Scrub route progress"
            />
          </div>
        )}

        <div className="map-primary-controls">
          <div className="map-primary-controls-left">
            <button
              type="button"
              className="map-action-btn map-action-btn-distance"
              onClick={cycleLookAhead}
              aria-label={`Look ahead ${settings.lookAheadMeters} meters, tap to change`}
            >
              <img
                src={distanceBtnIcon}
                alt=""
                className="map-action-circle-img"
                aria-hidden="true"
              />
            </button>
          </div>
          <button
            type="button"
            className="map-action-btn map-action-btn-start"
            onClick={handleStartButtonClick}
            disabled={!liveGpsPosition && !isTimeTraveling && !isSimulating}
            aria-label={startButtonLabel}
          >
            <img
              src={startHereBtnIcon}
              alt=""
              className="map-action-start-img"
              aria-hidden="true"
            />
          </button>
          <div className="map-primary-controls-right">
            <button
              type="button"
              className="map-action-btn map-action-btn-reset"
              onClick={handleRestartRoute}
              aria-label="Reset route from beginning"
            >
              <img
                src={resetBtnIcon}
                alt=""
                className="map-action-circle-img"
                aria-hidden="true"
              />
            </button>
          </div>
        </div>
      </div>

      {continueMsg && (
        <div
          className={`continue-toast${isTimeTraveling ? ' continue-toast-elevated' : ''}`}
          role="status"
        >
          {continueMsg}
        </div>
      )}
    </div>
  );
}
