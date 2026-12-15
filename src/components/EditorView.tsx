import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { RoutePoint, SavedRoute } from '../types';
import {
  getTraveledSegmentFromDistance,
  getUpcomingSegmentFromDistance,
  haversineDistance,
} from '../lib/geoUtils';
import {
  buildDraftGeometry,
  connectTipToTarget,
  cutOpenGap,
  eraseNearPoint,
  findNearestOpenEnd,
  MIN_DRAW_STEP_M,
  normalizeSegmentStarts,
  normalizeSegmentTimes,
  nextDrawPointTime,
  removeLastDrawPortion,
  splitRouteSegments,
} from '../lib/editorDraw';
import {
  clearRouteTurnCache,
  getRouteTurns,
  getUpcomingTurnHint,
} from '../lib/turnDetection';
import { findNearestRoutePosition } from '../lib/stopUtils';
import { RoadSnapIndex } from '../lib/editorRoadSnap';
import { snapStrokeToRoads } from '../lib/snapStrokeToRoads';
import {
  createManualTurn,
  sortManualTurns,
  type ManualTurnDirection,
} from '../lib/manualTurns';
import { getDisplayGeometry, routeForSimulation } from '../lib/routeGeometry';
import { ROUTE_COLORS } from '../lib/palette';
import { wrapMapLibreMap } from '../lib/maplibreTrackMap';
import {
  attachRouteSvgOverlay,
  bindRouteSvgRedraw,
  drawRouteSvg,
  fitMapToRoutePoints,
  type SvgRouteUpdate,
} from '../lib/routeSvgOverlay';
import { TurnAlert } from './TurnAlert';
import { DEFAULT_MAP_CENTER, DEFAULT_MAP_ZOOM } from '../lib/mapDefaults';
import { SERVICE_AREA_MAX_BOUNDS } from '../lib/nackaBounds';
import { useRouteSimulation } from '../hooks/useRouteSimulation';
import playIcon from '../assets/play.png';
import pauseIcon from '../assets/pause.png';
import backwardsIcon from '../assets/backwards.png';

const OSM_TILES = ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'];
const EDITOR_BASE_SPEED_MPS = 22;
const PLAYBACK_SPEED_OPTIONS = [1, 2, 10] as const;
const EDITOR_FOLLOW_ZOOM = 16.5;
const FOLLOW_CENTER_SMOOTH_MS = 280;
const DRAW_DRAG_PX = 10;
const ERASER_RADIUS_M = 18;
const PEN_JOIN_MAX_M = 55;
const CONNECT_TAP_MAX_M = 45;

type EditorTool = 'pen' | 'scissors' | 'eraser' | 'hand';

function waitForElementSize(element: HTMLElement, timeoutMs = 5000): Promise<void> {
  return new Promise((resolve) => {
    const started = performance.now();
    const tick = () => {
      if (element.clientWidth > 0 && element.clientHeight > 0) {
        resolve();
        return;
      }
      if (performance.now() - started >= timeoutMs) {
        resolve();
        return;
      }
      requestAnimationFrame(tick);
    };
    tick();
  });
}

interface EditorViewProps {
  draft: SavedRoute;
  onDraftChange: (draft: SavedRoute) => void;
  onSave: () => void;
  onBack: () => void;
}

export function EditorView({
  draft,
  onDraftChange,
  onSave,
  onBack,
}: EditorViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const unbindSvgRef = useRef<(() => void) | null>(null);
  const markerRef = useRef<HTMLDivElement>(null);
  const startMarkerRef = useRef<HTMLDivElement>(null);
  const roadSnapRef = useRef(new RoadSnapIndex());
  const draftRef = useRef(draft);
  /** When true, props are stale vs an eager edit — don't clobber draftRef / route refs. */
  const draftAheadRef = useRef(false);
  if (!draftAheadRef.current) {
    draftRef.current = draft;
  } else if (
    draft.points === draftRef.current.points &&
    draft.manualTurns === draftRef.current.manualTurns
  ) {
    draftAheadRef.current = false;
    draftRef.current = draft;
  }

  const [mapReady, setMapReady] = useState(false);
  const [editorTool, setEditorTool] = useState<EditorTool>('pen');
  const [progressIndex, setProgressIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isReverse, setIsReverse] = useState(false);
  const [followPlayhead, setFollowPlayhead] = useState(true);
  const [playbackMultiplier, setPlaybackMultiplier] =
    useState<(typeof PLAYBACK_SPEED_OPTIONS)[number]>(1);
  const [isMatching, setIsMatching] = useState(false);
  const [matchStatus, setMatchStatus] = useState<string | null>(null);
  const [autoSnap, setAutoSnap] = useState(false);

  const routeGeometry = useMemo(() => getDisplayGeometry(draft), [draft]);
  const simRoute = useMemo(() => routeForSimulation(draft), [draft]);
  const effectivePlaybackSpeedMps = EDITOR_BASE_SPEED_MPS * playbackMultiplier;
  const totalRouteM = routeGeometry.cumulativeDistances.at(-1) ?? 0;
  const canSave = routeGeometry.points.length >= 2;
  const segmentCount = splitRouteSegments(
    routeGeometry.points,
    draft.drawSegmentStarts,
  ).filter((group) => group.length >= 2).length;

  const {
    isSimulating,
    simPosition,
    simAlongRouteM,
    startSimulation,
    syncSimToIndex,
    syncSimToDistance,
  } = useRouteSimulation({
    route: simRoute,
    startIndex: progressIndex,
    enabled: routeGeometry.points.length >= 2,
    paused: !isPlaying,
    skipBackupDemo: true,
    playbackSpeedMps: effectivePlaybackSpeedMps,
    reversePlayback: isReverse,
    bidirectionalProgress: true,
    onProgressUpdate: setProgressIndex,
  });

  const editorTurnHint = useMemo(() => {
    if ((draft.manualTurns?.length ?? 0) === 0) return null;
    if (routeGeometry.points.length < 2) return null;
    return getUpcomingTurnHint(
      getRouteTurns(draft),
      progressIndex,
      routeGeometry.cumulativeDistances,
      EDITOR_BASE_SPEED_MPS * playbackMultiplier,
      simAlongRouteM,
      isReverse,
    );
  }, [
    draft,
    progressIndex,
    routeGeometry.points.length,
    routeGeometry.cumulativeDistances,
    simAlongRouteM,
    playbackMultiplier,
    isReverse,
  ]);

  const progressIndexRef = useRef(progressIndex);
  progressIndexRef.current = progressIndex;
  const routePointsRef = useRef(routeGeometry.points);
  const routeDistancesRef = useRef(routeGeometry.cumulativeDistances);
  if (!draftAheadRef.current) {
    routePointsRef.current = routeGeometry.points;
    routeDistancesRef.current = routeGeometry.cumulativeDistances;
  }
  const simPositionRef = useRef(simPosition);
  simPositionRef.current = simPosition;
  const simAlongRouteMRef = useRef(simAlongRouteM);
  simAlongRouteMRef.current = simAlongRouteM;
  const isPlayingRef = useRef(isPlaying);
  isPlayingRef.current = isPlaying;
  const followPlayheadRef = useRef(followPlayhead);
  followPlayheadRef.current = followPlayhead;
  const smoothedCenterRef = useRef<{ lat: number; lon: number } | null>(null);
  const followFrameRef = useRef<number | null>(null);
  const redrawFrameRef = useRef<number | null>(null);
  const editorToolRef = useRef(editorTool);
  editorToolRef.current = editorTool;
  /** Next freehand stroke continues from a tapped turn marker (same continuous line). */
  const continueFromTurnRef = useRef(false);
  const handleTurnMarkerClickRef = useRef<(turnId: string) => void>(() => {});
  const drawCommitRafRef = useRef<number | null>(null);
  const flushDrawCommitRef = useRef(() => {});
  /** Index of the first point of the current freehand stroke (set on stroke begin). */
  const strokeStartIndexRef = useRef(-1);
  /** When joining a gap, points are inserted after this index instead of appended. */
  const strokeInsertAfterRef = useRef<number | null>(null);
  const strokeMergeSegmentStartRef = useRef<number | null>(null);
  const snapFinishedStrokeRef = useRef<() => Promise<void>>(async () => {});
  const isMatchingRef = useRef(false);
  isMatchingRef.current = isMatching;
  const autoSnapRef = useRef(false);
  autoSnapRef.current = autoSnap;
  const scissorsFirstIndexRef = useRef<number | null>(null);
  /** After drawing, tip index waiting for an explicit tap-to-connect. */
  const pendingConnectTipRef = useRef<number | null>(null);
  /** Explicit “draw from here” — insert after this index (set by pen tap). */
  const pendingDrawFromRef = useRef<number | null>(null);
  const penGestureRef = useRef({
    active: false,
    drawing: false,
    startX: 0,
    startY: 0,
    startLat: 0,
    startLon: 0,
  });

  const getSvgUpdate = useCallback((): SvgRouteUpdate => {
    const pos = simPositionRef.current;
    const endDist =
      simAlongRouteMRef.current ??
      routeDistancesRef.current[progressIndexRef.current] ??
      0;
    const activePoints = getUpcomingSegmentFromDistance(
      routePointsRef.current,
      routeDistancesRef.current,
      endDist,
      90,
      pos ? { lat: pos.lat, lon: pos.lon } : undefined,
    );
    const traveledPoints = getTraveledSegmentFromDistance(
      routePointsRef.current,
      routeDistancesRef.current,
      endDist,
      pos ? { lat: pos.lat, lon: pos.lon } : undefined,
    );
    const segments = splitRouteSegments(
      routePointsRef.current,
      draftRef.current.drawSegmentStarts,
    ).filter((g) => g.length >= 2);
    return {
      fullPoints: routePointsRef.current,
      fullPointGroups: segments.length > 0 ? segments : undefined,
      fullPointGroupColors:
        segments.length > 0
          ? segments.map(() => ROUTE_COLORS.fullDim)
          : undefined,
      activePoints,
      showFullBackground: routePointsRef.current.length >= 2,
      traveledPoints,
      turnDots: draftRef.current.manualTurns ?? [],
      onTurnDotClick: (turnId) => handleTurnMarkerClickRef.current(turnId),
    };
  }, []);

  const redrawRoute = useCallback(() => {
    const map = mapRef.current;
    const svg = svgRef.current;
    if (!map || !svg || !mapReady) return;
    drawRouteSvg(wrapMapLibreMap(map), svg, getSvgUpdate());
  }, [mapReady, getSvgUpdate]);

  const syncMarker = useCallback(() => {
    const map = mapRef.current;
    const marker = markerRef.current;
    const pos = simPositionRef.current;
    if (!map || !marker || !pos) {
      markerRef.current?.style.setProperty('display', 'none');
      return;
    }
    marker.style.display = 'block';
    const point = map.project([pos.lon, pos.lat]);
    marker.style.transform = `translate(${point.x}px, ${point.y}px) translate(-50%, -50%)`;
  }, []);

  const syncStartMarker = useCallback(() => {
    const map = mapRef.current;
    const marker = startMarkerRef.current;
    const start = draftRef.current.points?.[0];
    if (!map || !marker || !start) {
      startMarkerRef.current?.style.setProperty('display', 'none');
      return;
    }
    marker.style.display = 'block';
    const point = map.project([start.lon, start.lat]);
    marker.style.transform = `translate(${point.x}px, ${point.y}px) translate(-50%, -50%)`;
  }, []);

  const redrawRouteRef = useRef(redrawRoute);
  redrawRouteRef.current = redrawRoute;
  const syncMarkerRef = useRef(syncMarker);
  syncMarkerRef.current = syncMarker;
  const syncStartMarkerRef = useRef(syncStartMarker);
  syncStartMarkerRef.current = syncStartMarker;

  const commitDraftGeometry = useCallback(
    (
      points: RoutePoint[],
      segmentStarts: number[],
      segmentTimes: number[],
      segmentLanes: number[],
      routeStartPoint: RoutePoint | null | undefined,
      options?: { immediate?: boolean },
    ) => {
      const geometry = buildDraftGeometry(
        points,
        segmentStarts,
        segmentTimes,
        segmentLanes,
        routeStartPoint,
      );
      // Eagerly update the ref so rapid draw events don't wipe turns / lose points
      // against a stale React state snapshot.
      const next = {
        ...draftRef.current,
        ...geometry,
        manualTurns: draftRef.current.manualTurns,
      };
      draftAheadRef.current = true;
      draftRef.current = next;
      routePointsRef.current = next.points ?? [];
      routeDistancesRef.current = next.cumulativeDistances ?? [];
      redrawRouteRef.current();

      if (options?.immediate) {
        if (drawCommitRafRef.current !== null) {
          cancelAnimationFrame(drawCommitRafRef.current);
          drawCommitRafRef.current = null;
        }
        onDraftChange(next);
        return;
      }

      if (drawCommitRafRef.current !== null) return;
      drawCommitRafRef.current = requestAnimationFrame(() => {
        drawCommitRafRef.current = null;
        onDraftChange(draftRef.current);
      });
    },
    [onDraftChange],
  );

  flushDrawCommitRef.current = () => {
    if (drawCommitRafRef.current !== null) {
      cancelAnimationFrame(drawCommitRafRef.current);
      drawCommitRafRef.current = null;
    }
    draftAheadRef.current = true;
    onDraftChange(draftRef.current);
    redrawRouteRef.current();
  };

  /** After freehand stroke ends: one Overpass centerline snap (no OSRM). */
  const snapFinishedStroke = useCallback(async () => {
    const from = strokeStartIndexRef.current;
    const insertAfter = strokeInsertAfterRef.current;
    const mergeStart = strokeMergeSegmentStartRef.current;
    strokeStartIndexRef.current = -1;
    strokeInsertAfterRef.current = null;
    strokeMergeSegmentStartRef.current = null;

    if (from < 0 || isMatchingRef.current) return;
    if (!autoSnapRef.current) {
      flushDrawCommitRef.current();
      // Still try to merge gap if freehand join landed near next piece
      const current = draftRef.current;
      const pts = current.points ?? [];
      if (mergeStart !== null && insertAfter !== null) {
        const starts = normalizeSegmentStarts(pts, current.drawSegmentStarts);
        const afterStroke = starts.find((s) => s > insertAfter + 1);
        const strokeEndIdx =
          afterStroke !== undefined ? afterStroke - 1 : pts.length - 1;
        const strokeEnd = pts[strokeEndIdx];
        if (afterStroke !== undefined && strokeEnd && pts[afterStroke]) {
          const d = haversineDistance(
            strokeEnd.lat,
            strokeEnd.lon,
            pts[afterStroke].lat,
            pts[afterStroke].lon,
          );
          if (d <= PEN_JOIN_MAX_M) {
            const newStarts = starts.filter((s) => s !== afterStroke);
            commitDraftGeometry(
              pts,
              newStarts,
              normalizeSegmentTimes(pts, newStarts, current.drawSegmentTimes),
              newStarts.map(() => 0),
              current.routeStartPoint,
              { immediate: true },
            );
            pendingConnectTipRef.current = null;
            setMatchStatus('Joined gap');
            window.setTimeout(() => setMatchStatus(null), 1600);
            return;
          }
        }
        pendingConnectTipRef.current = strokeEndIdx;
        setMatchStatus('Tap the route where this line should connect');
        return;
      }
      const starts = normalizeSegmentStarts(pts, current.drawSegmentStarts);
      const next = starts.find((s) => s > from);
      pendingConnectTipRef.current =
        next !== undefined ? next - 1 : pts.length - 1;
      setMatchStatus('Tap the route where this line should connect');
      return;
    }

    flushDrawCommitRef.current();
    const current = draftRef.current;
    const points = current.points ?? [];

    // Stroke occupies [from, from+strokeLen) when appended, or inserted block
    let strokeEndExclusive = points.length;
    if (insertAfter !== null) {
      // Find how far the stroke goes: from `from` until next original segment or end
      const starts = normalizeSegmentStarts(points, current.drawSegmentStarts);
      const nextSeg = starts.find((s) => s > from);
      strokeEndExclusive = nextSeg ?? points.length;
    }

    if (strokeEndExclusive - from < 2) return;

    setIsMatching(true);
    setMatchStatus('Snapping…');
    try {
      await roadSnapRef.current.ensureServiceArea();
      if (!roadSnapRef.current.hasRoads) {
        setMatchStatus('Street data not ready — kept freehand');
        window.setTimeout(() => setMatchStatus(null), 2200);
        return;
      }

      const stroke = points.slice(from, strokeEndExclusive);
      const result = snapStrokeToRoads(stroke, roadSnapRef.current);

      if (!result.ok || result.points.length < 2) {
        setMatchStatus(result.ok ? null : result.error || 'Snap failed — kept freehand');
        window.setTimeout(() => setMatchStatus(null), 2200);
        return;
      }

      const baseTime = stroke[0]?.time ?? Date.now();
      const snappedStroke = result.points.map((p, i) => ({
        ...p,
        time: stroke[Math.min(i, stroke.length - 1)]?.time ?? baseTime + i,
      }));

      const nextPoints = [
        ...points.slice(0, from),
        ...snappedStroke,
        ...points.slice(strokeEndExclusive),
      ];

      const delta = snappedStroke.length - (strokeEndExclusive - from);
      let starts = normalizeSegmentStarts(points, current.drawSegmentStarts)
        .filter((index) => index <= from || index >= strokeEndExclusive)
        .map((index) => (index >= strokeEndExclusive ? index + delta : index));

      let joined = false;
      const afterJoin = starts.find((s) => s > from + snappedStroke.length - 1);
      if (afterJoin !== undefined) {
        const tip = snappedStroke[snappedStroke.length - 1];
        const head = nextPoints[afterJoin];
        if (
          tip &&
          head &&
          haversineDistance(tip.lat, tip.lon, head.lat, head.lon) <= PEN_JOIN_MAX_M
        ) {
          starts = starts.filter((s) => s !== afterJoin);
          joined = true;
        }
      }

      starts = normalizeSegmentStarts(nextPoints, starts);
      const times = normalizeSegmentTimes(
        nextPoints,
        starts,
        current.drawSegmentTimes,
      );
      const lanes = starts.map(() => 0);

      commitDraftGeometry(
        nextPoints,
        starts,
        times,
        lanes,
        current.routeStartPoint ??
          (nextPoints[0]
            ? { lat: nextPoints[0].lat, lon: nextPoints[0].lon }
            : null),
        { immediate: true },
      );

      const committed = draftRef.current;
      if ((committed.manualTurns?.length ?? 0) > 0) {
        const routeForNearest = {
          ...committed,
          points: committed.points,
          cumulativeDistances: committed.cumulativeDistances,
        };
        const manualTurns = sortManualTurns(
          (committed.manualTurns ?? []).map((turn) => {
            const nearest = findNearestRoutePosition(
              turn.lat,
              turn.lon,
              routeForNearest,
            );
            return {
              ...turn,
              routeIndex: nearest.routeIndex,
              cumulativeDistM: nearest.cumulativeDistM,
            };
          }),
        );
        const withTurns = { ...committed, manualTurns };
        draftAheadRef.current = true;
        draftRef.current = withTurns;
        onDraftChange(withTurns);
        clearRouteTurnCache(committed.id);
      }

      if (joined) {
        pendingConnectTipRef.current = null;
        setMatchStatus('Joined gap');
        window.setTimeout(() => setMatchStatus(null), 1600);
      } else {
        pendingConnectTipRef.current = from + snappedStroke.length - 1;
        setMatchStatus('Tap the route where this line should connect');
      }
    } finally {
      setIsMatching(false);
    }
  }, [commitDraftGeometry, onDraftChange]);

  snapFinishedStrokeRef.current = snapFinishedStroke;

  /** Freehand only while drawing — snap happens once on stroke end. */
  const appendDrawPoint = useCallback(
    (lat: number, lon: number, beginStroke: boolean) => {
      if (isMatchingRef.current) return;

      let points = [...(draftRef.current.points ?? [])];
      let segmentStarts = normalizeSegmentStarts(
        points,
        draftRef.current.drawSegmentStarts,
      );
      let segmentTimes = normalizeSegmentTimes(
        points,
        segmentStarts,
        draftRef.current.drawSegmentTimes,
      );
      let segmentLanes = segmentStarts.map(() => 0);
      let routeStartPoint = draftRef.current.routeStartPoint ?? null;

      if (beginStroke) {
        strokeInsertAfterRef.current = null;
        strokeMergeSegmentStartRef.current = null;
        strokeStartIndexRef.current = -1;
        if (continueFromTurnRef.current) {
          continueFromTurnRef.current = false;
        }

        // Prefer an explicit tap-to-start; never silently append mid-map strokes
        // onto the absolute route end.
        const pinnedFrom = pendingDrawFromRef.current;
        if (pinnedFrom !== null && pinnedFrom >= 0 && pinnedFrom < points.length) {
          strokeInsertAfterRef.current = pinnedFrom;
          const starts = segmentStarts;
          const nextSeg = starts.find((s) => s > pinnedFrom);
          strokeMergeSegmentStartRef.current = nextSeg ?? null;
          strokeStartIndexRef.current = pinnedFrom + 1;
        } else {
          const open = findNearestOpenEnd(
            points,
            segmentStarts,
            lat,
            lon,
            PEN_JOIN_MAX_M,
          );
          if (open && points.length > 0) {
            strokeInsertAfterRef.current = open.insertAfter;
            strokeMergeSegmentStartRef.current = open.mergeSegmentStart;
            strokeStartIndexRef.current = open.insertAfter + 1;
          } else if (points.length === 0) {
            strokeStartIndexRef.current = 0;
          } else {
            // No anchor — refuse to invent a join at route end
            setMatchStatus('Tap the route first where the line should start');
            window.setTimeout(() => setMatchStatus(null), 2200);
            return;
          }
        }
      }

      const insertAfter = strokeInsertAfterRef.current;

      if (points.length > 0) {
        const anchorIndex =
          insertAfter !== null
            ? Math.min(
                points.length - 1,
                Math.max(
                  insertAfter,
                  (strokeStartIndexRef.current >= 0
                    ? strokeStartIndexRef.current
                    : insertAfter + 1) - 1,
                ),
              )
            : points.length - 1;
        const last = points[anchorIndex];
        if (
          last &&
          haversineDistance(last.lat, last.lon, lat, lon) <
            MIN_DRAW_STEP_M * 0.35
        ) {
          return;
        }
      }

      const newPoint = { lat, lon, time: nextDrawPointTime(points) };

      if (points.length === 0) {
        routeStartPoint = { lat, lon };
        segmentStarts = [0];
        segmentTimes = [newPoint.time!];
        segmentLanes = [0];
        points.push(newPoint);
        strokeStartIndexRef.current = 0;
        commitDraftGeometry(
          points,
          segmentStarts,
          segmentTimes,
          segmentLanes,
          routeStartPoint,
        );
        return;
      }

      if (insertAfter !== null) {
        const at = Math.min(points.length, insertAfter + 1);
        segmentStarts = segmentStarts.map((s) => (s >= at ? s + 1 : s));
        points = [...points.slice(0, at), newPoint, ...points.slice(at)];
        if (strokeStartIndexRef.current < 0) strokeStartIndexRef.current = at;
        strokeInsertAfterRef.current = at;
        if (
          strokeMergeSegmentStartRef.current !== null &&
          strokeMergeSegmentStartRef.current >= at
        ) {
          strokeMergeSegmentStartRef.current += 1;
        }
      } else {
        points.push(newPoint);
        if (strokeStartIndexRef.current < 0) {
          strokeStartIndexRef.current = points.length - 1;
        }
      }

      commitDraftGeometry(
        points,
        segmentStarts,
        segmentTimes,
        segmentLanes,
        routeStartPoint,
      );
    },
    [commitDraftGeometry],
  );

  const applyScissorsCut = useCallback(
    (lat: number, lon: number) => {
      const points = draftRef.current.points ?? [];
      if (points.length < 3) {
        setMatchStatus('Need a longer route to cut');
        window.setTimeout(() => setMatchStatus(null), 1800);
        return;
      }
      const nearest = findNearestRoutePosition(lat, lon, draftRef.current);
      const first = scissorsFirstIndexRef.current;
      if (first === null) {
        scissorsFirstIndexRef.current = nearest.routeIndex;
        setMatchStatus('Sax: tap the other end of the stretch to remove');
        return;
      }
      scissorsFirstIndexRef.current = null;
      const cut = cutOpenGap(
        points,
        draftRef.current.drawSegmentStarts,
        draftRef.current.drawSegmentTimes,
        draftRef.current.drawSegmentLanes,
        first,
        nearest.routeIndex,
      );
      if (!cut) {
        setMatchStatus('Cut too short — try farther apart');
        window.setTimeout(() => setMatchStatus(null), 1800);
        return;
      }
      commitDraftGeometry(
        cut.points,
        cut.segmentStarts,
        cut.segmentTimes,
        cut.segmentLanes,
        cut.routeStartPoint,
        { immediate: true },
      );
      setMatchStatus('Gap opened — use Pen to draw the join');
      window.setTimeout(() => setMatchStatus(null), 2200);
      setEditorTool('pen');
    },
    [commitDraftGeometry],
  );

  const applyEraserAt = useCallback(
    (lat: number, lon: number) => {
      const erased = eraseNearPoint(
        draftRef.current.points ?? [],
        draftRef.current.drawSegmentStarts,
        draftRef.current.drawSegmentTimes,
        draftRef.current.drawSegmentLanes,
        lat,
        lon,
        ERASER_RADIUS_M,
      );
      if (erased.removed === 0) return;
      commitDraftGeometry(
        erased.points,
        erased.segmentStarts,
        erased.segmentTimes,
        erased.segmentLanes,
        erased.routeStartPoint,
      );
    },
    [commitDraftGeometry],
  );

  /** Pen tap: 1) pick start on route, or 2) connect drawn tip to pressed point. */
  const applyConnectTap = useCallback(
    (lat: number, lon: number) => {
      const points = draftRef.current.points ?? [];
      if (points.length < 2) return;

      const nearest = findNearestRoutePosition(lat, lon, draftRef.current);
      const target = points[nearest.routeIndex];
      if (!target) return;
      const dist = haversineDistance(lat, lon, target.lat, target.lon);
      if (dist > CONNECT_TAP_MAX_M) {
        setMatchStatus('Tap closer to the route line');
        window.setTimeout(() => setMatchStatus(null), 1600);
        return;
      }

      const tip = pendingConnectTipRef.current;
      if (tip !== null && tip >= 0 && tip < points.length) {
        if (Math.abs(tip - nearest.routeIndex) < 1) {
          setMatchStatus('Pick a different point to connect to');
          window.setTimeout(() => setMatchStatus(null), 1600);
          return;
        }

        const linked = connectTipToTarget(
          points,
          draftRef.current.drawSegmentStarts,
          draftRef.current.drawSegmentTimes,
          draftRef.current.drawSegmentLanes,
          tip,
          nearest.routeIndex,
        );
        if (!linked) {
          setMatchStatus('Could not connect there');
          window.setTimeout(() => setMatchStatus(null), 1600);
          return;
        }

        pendingConnectTipRef.current = null;
        pendingDrawFromRef.current = null;
        commitDraftGeometry(
          linked.points,
          linked.segmentStarts,
          linked.segmentTimes,
          linked.segmentLanes,
          linked.routeStartPoint,
          { immediate: true },
        );
        setMatchStatus('Connected');
        window.setTimeout(() => setMatchStatus(null), 1600);
        return;
      }

      // No drawn tip yet — pin where the next stroke should start (insert after).
      pendingDrawFromRef.current = nearest.routeIndex;
      pendingConnectTipRef.current = null;
      setMatchStatus('Start set — draw the link, then tap where it should join');
    },
    [commitDraftGeometry],
  );

  const getSvgUpdateRef = useRef(getSvgUpdate);
  getSvgUpdateRef.current = getSvgUpdate;

  useEffect(() => {
    const container = containerRef.current;
    const stage = container?.parentElement;
    if (!container) return;

    let cancelled = false;
    let map: maplibregl.Map | null = null;
    let resizeObserver: ResizeObserver | null = null;

    const initMap = async () => {
      await waitForElementSize(container);
      if (cancelled) return;

      container.replaceChildren();

      const points = draftRef.current.points ?? [];
      const start = points[0];

      map = new maplibregl.Map({
        container,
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
              paint: {
                'raster-brightness-min': 0.22,
                'raster-brightness-max': 0.62,
                'raster-saturation': -0.35,
              },
            },
          ],
        },
        center: start ? [start.lon, start.lat] : DEFAULT_MAP_CENTER,
        zoom: start ? 14 : DEFAULT_MAP_ZOOM,
        maxBounds: SERVICE_AREA_MAX_BOUNDS,
        bearing: 0,
        attributionControl: false,
      });

      map.addControl(
        new maplibregl.AttributionControl({ compact: true }),
        'bottom-left',
      );

      const resizeMap = () => {
        if (cancelled || !map) return;
        map.resize();
      };

      resizeObserver = new ResizeObserver(resizeMap);
      resizeObserver.observe(container);
      if (stage) resizeObserver.observe(stage);

      const finishMapSetup = () => {
        if (cancelled || !map) return;

        mapRef.current = map;
        resizeMap();
        const track = wrapMapLibreMap(map);
        if (points.length >= 2) {
          fitMapToRoutePoints(track, points);
        }
        setMapReady(true);

        const svg = attachRouteSvgOverlay(track);
        svgRef.current = svg;
        unbindSvgRef.current?.();
        unbindSvgRef.current = bindRouteSvgRedraw(track, svg, () =>
          getSvgUpdateRef.current(),
        );
        drawRouteSvg(track, svg, getSvgUpdateRef.current());
        syncMarkerRef.current();
        syncStartMarkerRef.current();

        requestAnimationFrame(resizeMap);
        window.setTimeout(resizeMap, 50);
        window.setTimeout(resizeMap, 250);

        void roadSnapRef.current.ensureServiceArea();
      };

      if (map.loaded()) {
        finishMapSetup();
      } else {
        map.once('load', finishMapSetup);
      }
    };

    void initMap();

    return () => {
      cancelled = true;
      resizeObserver?.disconnect();
      if (followFrameRef.current !== null) {
        cancelAnimationFrame(followFrameRef.current);
        followFrameRef.current = null;
      }
      if (redrawFrameRef.current !== null) {
        cancelAnimationFrame(redrawFrameRef.current);
        redrawFrameRef.current = null;
      }
      if (drawCommitRafRef.current !== null) {
        cancelAnimationFrame(drawCommitRafRef.current);
        drawCommitRafRef.current = null;
      }
      unbindSvgRef.current?.();
      unbindSvgRef.current = null;
      map?.remove();
      mapRef.current = null;
      svgRef.current = null;
      setMapReady(false);
    };
  }, []);

  useEffect(() => {
    if (!mapReady) return;
    const len = routeGeometry.points.length;
    // Only reset playhead when the route first becomes playable or is cleared —
    // never on every drawn point (that caused lag and playhead jumps).
    if (len === 0) {
      syncSimToIndex(0);
      return;
    }
  }, [mapReady, routeGeometry.points.length, syncSimToIndex]);

  useEffect(() => {
    redrawRoute();
    syncMarker();
    syncStartMarker();
  }, [
    redrawRoute,
    syncMarker,
    syncStartMarker,
    draft.points,
    draft.drawSegmentStarts,
    draft.manualTurns,
    progressIndex,
    simPosition,
    simAlongRouteM,
    mapReady,
  ]);

  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    const map = mapRef.current;
    const onMove = () => syncStartMarkerRef.current();
    map.on('move', onMove);
    map.on('zoom', onMove);
    return () => {
      map.off('move', onMove);
      map.off('zoom', onMove);
    };
  }, [mapReady]);

  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    const map = mapRef.current;

    const setInteraction = (handMode: boolean) => {
      if (handMode) {
        map.dragPan.enable();
        map.scrollZoom.enable();
        map.boxZoom.enable();
        map.doubleClickZoom.enable();
        map.getCanvas().style.cursor = 'grab';
        map.getCanvas().style.touchAction = 'pan-x pan-y pinch-zoom';
      } else {
        map.dragPan.disable();
        map.scrollZoom.enable();
        map.boxZoom.disable();
        map.doubleClickZoom.disable();
        const tool = editorToolRef.current;
        map.getCanvas().style.cursor =
          tool === 'eraser' ? 'cell' : tool === 'scissors' ? 'copy' : 'crosshair';
        map.getCanvas().style.touchAction = 'none';
      }
    };

    setInteraction(editorTool === 'hand');
    if (editorTool === 'hand') return;

    const projectPoint = (clientX: number, clientY: number) => {
      const rect = map.getCanvas().getBoundingClientRect();
      return map.unproject([clientX - rect.left, clientY - rect.top]);
    };

    const resetPenGesture = () => {
      penGestureRef.current.active = false;
      penGestureRef.current.drawing = false;
    };

    const beginFreehandStroke = (lat: number, lon: number) => {
      const gesture = penGestureRef.current;
      if (gesture.drawing) return;
      if (isMatchingRef.current) return;
      const lenBefore = draftRef.current.points?.length ?? 0;
      appendDrawPoint(lat, lon, true);
      const lenAfter = draftRef.current.points?.length ?? 0;
      if (lenAfter <= lenBefore && strokeStartIndexRef.current < 0) {
        return;
      }
      gesture.drawing = true;
      pendingDrawFromRef.current = null;
    };

    const continueFreehandStroke = (lat: number, lon: number) => {
      appendDrawPoint(lat, lon, false);
    };

    const pointerDistancePx = (clientX: number, clientY: number) => {
      const gesture = penGestureRef.current;
      return Math.hypot(clientX - gesture.startX, clientY - gesture.startY);
    };

    const middlePanRef = { active: false, x: 0, y: 0 };

    const onPointerDown = (event: MouseEvent | TouchEvent) => {
      if ('button' in event && event.button !== 0) return;
      if (isMatchingRef.current) return;

      const touch = 'touches' in event ? event.touches[0] : event;
      if (!touch) return;
      if ('touches' in event) event.preventDefault();

      const lngLat = projectPoint(touch.clientX, touch.clientY);
      const tool = editorToolRef.current;

      if (tool === 'scissors') {
        applyScissorsCut(lngLat.lat, lngLat.lng);
        return;
      }

      const gesture = penGestureRef.current;
      gesture.active = true;
      gesture.drawing = false;
      gesture.startX = touch.clientX;
      gesture.startY = touch.clientY;
      gesture.startLat = lngLat.lat;
      gesture.startLon = lngLat.lng;

      if (tool === 'eraser') {
        gesture.drawing = true;
        applyEraserAt(lngLat.lat, lngLat.lng);
      }
    };

    const onPointerMove = (event: MouseEvent | TouchEvent) => {
      const touch = 'touches' in event ? event.touches[0] : event;
      if (!touch) return;

      if (middlePanRef.active) {
        event.preventDefault();
        const dx = touch.clientX - middlePanRef.x;
        const dy = touch.clientY - middlePanRef.y;
        middlePanRef.x = touch.clientX;
        middlePanRef.y = touch.clientY;
        map.panBy([-dx, -dy], { animate: false });
        return;
      }

      const gesture = penGestureRef.current;
      if (!gesture.active) return;

      const lngLat = projectPoint(touch.clientX, touch.clientY);
      const tool = editorToolRef.current;

      if (tool === 'eraser') {
        event.preventDefault();
        applyEraserAt(lngLat.lat, lngLat.lng);
        return;
      }

      if (tool !== 'pen') return;

      const movedPx = pointerDistancePx(touch.clientX, touch.clientY);
      if (movedPx >= DRAW_DRAG_PX || gesture.drawing) {
        event.preventDefault();
        if (!gesture.drawing) {
          beginFreehandStroke(lngLat.lat, lngLat.lng);
        } else {
          continueFreehandStroke(lngLat.lat, lngLat.lng);
        }
      }
    };

    const onPointerUp = (event: MouseEvent | TouchEvent) => {
      if ('button' in event && event.button === 1) {
        middlePanRef.active = false;
        setInteraction(editorToolRef.current === 'hand');
        return;
      }

      const gesture = penGestureRef.current;
      if (!gesture.active) return;

      const tool = editorToolRef.current;
      const wasDrawing = gesture.drawing;
      const tapLat = gesture.startLat;
      const tapLon = gesture.startLon;
      const movedPx = pointerDistancePx(
        'changedTouches' in event && event.changedTouches[0]
          ? event.changedTouches[0].clientX
          : 'clientX' in event
            ? event.clientX
            : gesture.startX,
        'changedTouches' in event && event.changedTouches[0]
          ? event.changedTouches[0].clientY
          : 'clientY' in event
            ? event.clientY
            : gesture.startY,
      );

      flushDrawCommitRef.current();
      resetPenGesture();

      if (tool === 'pen' && wasDrawing) {
        void snapFinishedStrokeRef.current();
        return;
      }

      // Pen tap (no drag): pick where the drawn line connects
      if (tool === 'pen' && !wasDrawing && movedPx < DRAW_DRAG_PX) {
        applyConnectTap(tapLat, tapLon);
      }
    };

    const onMouseDown = (event: MouseEvent) => {
      if (event.button === 1) {
        event.preventDefault();
        middlePanRef.active = true;
        middlePanRef.x = event.clientX;
        middlePanRef.y = event.clientY;
        map.getCanvas().style.cursor = 'grabbing';
        return;
      }
      onPointerDown(event);
    };

    const canvas = map.getCanvas();
    canvas.addEventListener('mousedown', onMouseDown);
    canvas.addEventListener('mousemove', onPointerMove);
    window.addEventListener('mouseup', onPointerUp);
    canvas.addEventListener('touchstart', onPointerDown as EventListener, {
      passive: false,
    });
    canvas.addEventListener('touchmove', onPointerMove as EventListener, {
      passive: false,
    });
    canvas.addEventListener('touchend', onPointerUp as EventListener);
    const onAuxClick = (event: MouseEvent) => {
      if (event.button === 1) event.preventDefault();
    };
    canvas.addEventListener('auxclick', onAuxClick);

    return () => {
      resetPenGesture();
      canvas.removeEventListener('mousedown', onMouseDown);
      canvas.removeEventListener('mousemove', onPointerMove);
      window.removeEventListener('mouseup', onPointerUp);
      canvas.removeEventListener('touchstart', onPointerDown as EventListener);
      canvas.removeEventListener('touchmove', onPointerMove as EventListener);
      canvas.removeEventListener('touchend', onPointerUp as EventListener);
      canvas.removeEventListener('auxclick', onAuxClick);
      setInteraction(true);
    };
  }, [editorTool, mapReady, appendDrawPoint, applyScissorsCut, applyEraserAt, applyConnectTap]);

  useEffect(() => {
    if (!isPlaying || !mapReady || routeGeometry.points.length < 2) {
      if (redrawFrameRef.current !== null) {
        cancelAnimationFrame(redrawFrameRef.current);
        redrawFrameRef.current = null;
      }
      return;
    }

    if (isPlaying && !isSimulating) {
      startSimulation();
    }

    let lastTick = performance.now();
    const tick = (now: number) => {
      redrawRouteRef.current();
      syncMarkerRef.current();

      const map = mapRef.current;
      const pos = simPositionRef.current;
      if (
        map &&
        pos &&
        followPlayheadRef.current &&
        isPlayingRef.current &&
        !map.dragPan.isActive()
      ) {
        const dt = Math.min(now - lastTick, 50);
        lastTick = now;
        const alpha = 1 - Math.exp(-dt / FOLLOW_CENTER_SMOOTH_MS);

        if (!smoothedCenterRef.current) {
          smoothedCenterRef.current = { lat: pos.lat, lon: pos.lon };
        } else {
          smoothedCenterRef.current = {
            lat:
              smoothedCenterRef.current.lat +
              (pos.lat - smoothedCenterRef.current.lat) * alpha,
            lon:
              smoothedCenterRef.current.lon +
              (pos.lon - smoothedCenterRef.current.lon) * alpha,
          };
        }

        map.setCenter([
          smoothedCenterRef.current.lon,
          smoothedCenterRef.current.lat,
        ]);
        if (map.getZoom() < EDITOR_FOLLOW_ZOOM - 0.05) {
          map.setZoom(EDITOR_FOLLOW_ZOOM);
        }
      }

      redrawFrameRef.current = requestAnimationFrame(tick);
    };

    redrawFrameRef.current = requestAnimationFrame(tick);

    return () => {
      if (redrawFrameRef.current !== null) {
        cancelAnimationFrame(redrawFrameRef.current);
        redrawFrameRef.current = null;
      }
    };
  }, [isPlaying, isSimulating, mapReady, routeGeometry.points.length, startSimulation]);

  const handlePlaceTurn = useCallback(
    (direction: ManualTurnDirection) => {
      flushDrawCommitRef.current();
      const current = draftRef.current;
      const points = current.points ?? [];
      const distances = current.cumulativeDistances ?? [];
      if (points.length < 2 || distances.length !== points.length) return;

      const routeIndex = points.length - 1;
      const end = points[routeIndex];
      const cumulativeDistM = distances[routeIndex] ?? 0;
      const withoutSame = (current.manualTurns ?? []).filter(
        (t) => Math.abs(t.placedAtCumulativeDistM - cumulativeDistM) > 0.5,
      );
      const next = {
        ...current,
        manualTurns: sortManualTurns([
          ...withoutSame,
          createManualTurn(
            routeIndex,
            cumulativeDistM,
            end.lat,
            end.lon,
            direction,
            cumulativeDistM,
          ),
        ]),
        isEditedVersion: true,
      };
      draftAheadRef.current = true;
      draftRef.current = next;
      onDraftChange(next);
      clearRouteTurnCache(current.id);
      setMatchStatus('Dot placed — tap it, then keep drawing');
      window.setTimeout(() => setMatchStatus(null), 2200);
      setEditorTool('pen');
    },
    [onDraftChange],
  );

  const handleTurnMarkerClick = useCallback(
    (turnId: string) => {
      const turn = draftRef.current.manualTurns?.find((t) => t.id === turnId);
      if (!turn) return;
      continueFromTurnRef.current = true;
      setEditorTool('pen');
      setIsPlaying(false);
      syncSimToDistance(turn.cumulativeDistM);
      setMatchStatus('Continue from this turn — drag on the road');
      window.setTimeout(() => setMatchStatus(null), 2200);
    },
    [syncSimToDistance],
  );
  handleTurnMarkerClickRef.current = handleTurnMarkerClick;

  const handleTogglePlay = useCallback(() => {
    if (routeGeometry.points.length < 2) return;
    setIsPlaying((playing) => {
      if (playing) return false;
      syncSimToDistance(simAlongRouteMRef.current ?? 0);
      smoothedCenterRef.current = simPositionRef.current
        ? { lat: simPositionRef.current.lat, lon: simPositionRef.current.lon }
        : null;
      return true;
    });
  }, [routeGeometry.points.length, syncSimToDistance]);

  const handleScrubDistance = useCallback(
    (distanceM: number) => {
      const clamped = Math.max(0, Math.min(distanceM, totalRouteM));
      setIsPlaying(false);
      syncSimToDistance(clamped);
      requestAnimationFrame(() => {
        redrawRouteRef.current();
        syncMarkerRef.current();
      });
    },
    [syncSimToDistance, totalRouteM],
  );

  const handleBackspaceSegment = useCallback(() => {
    setIsPlaying(false);
    flushDrawCommitRef.current();
    const { points, segmentStarts, segmentTimes, segmentLanes, routeStartPoint } =
      removeLastDrawPortion(
        draftRef.current.points ?? [],
        draftRef.current.drawSegmentStarts,
        draftRef.current.drawSegmentTimes,
        draftRef.current.drawSegmentLanes,
      );
    commitDraftGeometry(
      points,
      segmentStarts,
      segmentTimes,
      segmentLanes,
      routeStartPoint,
      { immediate: true },
    );
    if (points.length >= 2) syncSimToIndex(0);
  }, [commitDraftGeometry, syncSimToIndex]);

  const handleClearRoute = useCallback(() => {
    setIsPlaying(false);
    continueFromTurnRef.current = false;
    if (drawCommitRafRef.current !== null) {
      cancelAnimationFrame(drawCommitRafRef.current);
      drawCommitRafRef.current = null;
    }
    roadSnapRef.current.clear();
    const next = {
      ...draftRef.current,
      ...buildDraftGeometry([], [], [], [], null),
      manualTurns: [],
    };
    draftAheadRef.current = true;
    draftRef.current = next;
    routePointsRef.current = [];
    routeDistancesRef.current = [];
    onDraftChange(next);
    syncSimToIndex(0);
  }, [onDraftChange, syncSimToIndex]);

  const progressLabel = useMemo(() => {
    const dist = simAlongRouteM;
    if (dist >= 1000) return `${(dist / 1000).toFixed(2)} km`;
    return `${Math.round(dist)} m`;
  }, [simAlongRouteM]);

  return (
    <div className="editor-view">
      <header className="editor-header">
        <button type="button" className="editor-back-btn" onClick={onBack}>
          ← Back
        </button>
        <div className="editor-header-text">
          <h1>{draft.name}</h1>
        </div>
        <button
          type="button"
          className="editor-save-btn"
          onClick={onSave}
          disabled={!canSave}
        >
          Save
        </button>
      </header>

      <div className="editor-map-stage">
        <div ref={containerRef} className="editor-map-container map-container" />
        <div ref={markerRef} className="editor-playhead-marker" aria-hidden="true" />
        <div
          ref={startMarkerRef}
          className="editor-start-marker"
          title="Route start"
          aria-hidden="true"
        />
        <TurnAlert hint={editorTurnHint} />

        {(isMatching || matchStatus) && (
          <div className="editor-status-toast" role="status" aria-live="polite">
            {isMatching ? matchStatus || 'Snapping…' : matchStatus}
          </div>
        )}

        <div className="editor-tool-strip" role="toolbar" aria-label="Drawing tools">
          <button
            type="button"
            className={`editor-tool-btn ${editorTool === 'pen' ? 'active' : ''}`}
            onClick={() => {
              scissorsFirstIndexRef.current = null;
              setEditorTool('pen');
            }}
            aria-pressed={editorTool === 'pen'}
            title="Tap start on route → draw → tap where to connect"
          >
            Penna
          </button>
          <button
            type="button"
            className={`editor-tool-btn ${editorTool === 'scissors' ? 'active' : ''}`}
            onClick={() => {
              scissorsFirstIndexRef.current = null;
              setEditorTool('scissors');
              setMatchStatus('Sax: tap start, then end of stretch to remove');
            }}
            aria-pressed={editorTool === 'scissors'}
            title="Two taps — remove the stretch between and open a gap"
          >
            Sax
          </button>
          <button
            type="button"
            className={`editor-tool-btn ${editorTool === 'eraser' ? 'active' : ''}`}
            onClick={() => {
              scissorsFirstIndexRef.current = null;
              setEditorTool('eraser');
            }}
            aria-pressed={editorTool === 'eraser'}
            title="Drag to erase route near the pointer"
          >
            Sudd
          </button>
          <button
            type="button"
            className={`editor-tool-btn ${editorTool === 'hand' ? 'active' : ''}`}
            onClick={() => {
              scissorsFirstIndexRef.current = null;
              setEditorTool('hand');
            }}
            aria-pressed={editorTool === 'hand'}
          >
            Hand
          </button>
          <button
            type="button"
            className={`editor-tool-btn ${autoSnap ? 'active' : ''}`}
            onClick={() => setAutoSnap((v) => !v)}
            aria-pressed={autoSnap}
            title={
              autoSnap
                ? 'Auto-snap on — release snaps stroke to roads'
                : 'Auto-snap off — freehand stays as drawn'
            }
          >
            {autoSnap ? 'Auto-snap' : 'Freehand'}
          </button>
        </div>

        <div className="editor-chip-row" role="toolbar" aria-label="Route actions">
          <button
            type="button"
            className="editor-chip"
            onClick={() => handlePlaceTurn('left')}
            disabled={routeGeometry.points.length < 2}
          >
            Turn L
          </button>
          <button
            type="button"
            className="editor-chip"
            onClick={() => handlePlaceTurn('right')}
            disabled={routeGeometry.points.length < 2}
          >
            Turn R
          </button>
          <button
            type="button"
            className="editor-chip"
            onClick={() => handlePlaceTurn('turn-around')}
            disabled={routeGeometry.points.length < 2}
          >
            Around
          </button>
          <button
            type="button"
            className="editor-chip"
            onClick={handleBackspaceSegment}
            disabled={segmentCount === 0}
          >
            Undo
          </button>
          <button
            type="button"
            className="editor-chip editor-chip-danger"
            onClick={handleClearRoute}
          >
            Clear
          </button>
        </div>
      </div>

      <div className="editor-playback">
        <button
          type="button"
          className="editor-transport-btn"
          onClick={handleTogglePlay}
          disabled={!canSave}
          aria-label={isPlaying ? 'Pause route playback' : 'Play route playback'}
        >
          <img
            src={isPlaying ? pauseIcon : playIcon}
            alt=""
            className="editor-transport-icon"
          />
        </button>
        <button
          type="button"
          className={`editor-reverse-btn ${isReverse ? 'active' : ''}`}
          onClick={() => setIsReverse((v) => !v)}
          disabled={!canSave}
          aria-pressed={isReverse}
          aria-label={isReverse ? 'Switch to forward playback' : 'Reverse playback'}
        >
          <img src={backwardsIcon} alt="" className="editor-reverse-icon" />
        </button>
        <div className="editor-scrub-wrap">
          <label className="editor-scrub-label" htmlFor="editor-scrub">
            {progressLabel}
          </label>
          <input
            id="editor-scrub"
            type="range"
            className="editor-scrub"
            min={0}
            max={Math.max(1, Math.round(totalRouteM))}
            value={Math.round(simAlongRouteM)}
            disabled={!canSave}
            onChange={(e) => handleScrubDistance(Number(e.target.value))}
          />
        </div>
        <button
          type="button"
          className={`editor-follow-btn ${followPlayhead ? 'active' : ''}`}
          onClick={() => setFollowPlayhead((v) => !v)}
          disabled={!canSave}
          aria-pressed={followPlayhead}
        >
          Track
        </button>
        <div className="editor-speed-group" role="group" aria-label="Playback speed">
          {PLAYBACK_SPEED_OPTIONS.map((speed) => (
            <button
              key={speed}
              type="button"
              className={`editor-speed-btn ${playbackMultiplier === speed ? 'active' : ''}`}
              onClick={() => setPlaybackMultiplier(speed)}
              disabled={!canSave}
              aria-pressed={playbackMultiplier === speed}
            >
              {speed}x
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
