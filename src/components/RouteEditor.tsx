import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import '../lib/maplibreWorker';
import { useRouteSimulation } from '../hooks/useRouteSimulation';
import {
  buildDoubleCoverTour,
  buildManualTour,
  buildSingleCoverTourAsync,
  nearestSelectedNode,
  resolveManualArcs,
  veinSignature,
  type DoubleCoverTour,
  type TourExploreOptions,
} from '../lib/doubleCoverTour';
import {
  arcIndexAt,
  COVERAGE_COLORS,
  coverageColor,
  partialArcPoints,
  timesDrivenBefore,
} from '../lib/editorCoverage';
import {
  addDrawnStreet,
  buildEditedGraph,
  cutPieceAt,
  cutUnderBrush,
  EMPTY_EDITS,
  inheritSelection,
  migrateLegacyIds,
  parseEditorEdits,
  piecesUnderBrush,
  type EditorEdits,
} from '../lib/editorEdits';
import { RoadSnapIndex, type RoadWay } from '../lib/editorRoadSnap';
import { bearing, buildCumulativeDistances } from '../lib/geoUtils';
import { AreaOrder } from './AreaOrder';
import { RouteCreatorGuide } from './RouteCreatorGuide';
import areaIcon from '../assets/editor-area.png';
import penIcon from '../assets/editor-pen.png';
import eraserIcon from '../assets/editor-eraser.png';
import selectIcon from '../assets/editor-select.png';
import { areaColor, parseManualRoadPoint, parseManualSteps, parsePlanAreas } from '../lib/editorPlanAreas';
import { connectRoadPoints, lastLegStart, manualVisitSlices, remapManualRoute, reverseLastLeg, roadPointLocation,
  snapRoadPoint, stepBounds, stepGeometry, stepPoint } from '../lib/manualRoute';
import { APP_BUILD, APP_NAME, APP_VERSION, APP_VERSION_CODE } from '../lib/appBuild';
import { applyMainRoadPaint, pickupWithoutMain, restoreManualMainRoad, streetsForBuild } from '../lib/mainRoadSelection';
import {
  cycleOneDirection,
  graphForOneDirection,
  parseOneDirectionMarks,
  remapOneDirectionMarks,
  type OneDirectionMarks,
} from '../lib/oneDirectionRoads';
import { shortRoadSelectionGaps } from '../lib/roadSelectionGaps';
import { Capacitor } from '@capacitor/core';
import { useGpxFileInput } from '../hooks/useGpxFileInput';
import { createSavedRoute, extractGpxName, extractSmartGpxMeta, parseGpx } from '../lib/gpxParser';
import { guessServiceArea, matchGpxToStreetSelection } from '../lib/gpxStreetMatch';
import { downloadGpx } from '../lib/gpxWriter';
import { buildCoverageFromTour } from '../lib/routeCoverage';
import { DEFAULT_MAP_CENTER } from '../lib/mapDefaults';
import {
  SERVICE_AREA_MAX_BOUNDS,
  areaMaxBounds,
  type ServiceAreaId,
} from '../lib/nackaBounds';
import {
  arcPiece,
  distanceToPolyline,
  type LatLon,
  type RoadGraph,
  type StreetPiece,
} from '../lib/roadGraph';
import { normalizeRoute } from '../lib/routeUtils';
import type { EditorPlanArea, ManualDriveStep, ManualRoadPoint, PlowMode, SavedRoute, VeinMode } from '../types';
import { DEFAULT_DRIVING_SPEED_MPS } from '../lib/routeMatching';

const OSM_TILES = ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'];
const DRAFT_KEY = 'smartgpx-editor-draft';
const DRAFT_VERSION = 4;
const RAMP_GRAPH_VERSION = 1;
const EDITOR_LANGUAGE_KEY = 'smartgpx-editor-language';
const CLICK_TOLERANCE_PX = 14;
const PEN_SNAP_PX = 18;
const ERASER_RADIUS_PX = 12;
const START_SNAP_PX = 30;
const PREVIEW_SPEEDS = [1, 4, 16] as const;
const PREVIEW_BASE_MPS = 12;
const MAX_UNDO = 60;
const DRAWN_COLOR = '#c084fc';
const CONNECTOR_COLOR = '#e11d48';
const CONNECTOR_CASING_COLOR = '#ffffff';
const TOUR_OUTLINE_COLOR = '#FF4060';
const MAIN_VEIN_COLOR = '#ff4db8';
const MANUAL_PATH_COLOR = '#22d3ee';
const MANUAL_REPEAT_COLOR = '#f5c518';
const GAP_COLOR = '#f59e0b';
const GAP_STROKE_COLOR = '#111827';
const GAP_LINE_COLOR = '#f59e0b';
const ONE_DIRECTION_COLOR = '#14b8a6';

function formatIrlDriveTime(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  return `${m}:${String(sec).padStart(2, '0')}`;
}

interface EditorDraft {
  version?: number;
  streetGraphVersion?: number;
  name: string;
  plowMode?: PlowMode;
  veinMode?: VeinMode;
  selected: string[];
  mainRoad: string[];
  connectorIds: string[];
  oneDirection?: OneDirectionMarks;
  planAreas?: EditorPlanArea[];
  serviceArea?: ServiceAreaId;
  routeMode?: 'auto' | 'manual';
  manualSteps?: ManualDriveStep[];
  manualStart?: ManualRoadPoint | null;
  startNode: number | null;
  edits: EditorEdits;
}

interface Snapshot {
  edits: EditorEdits;
  selected: string[];
  mainRoad: string[];
  connectorIds: string[];
  oneDirection: OneDirectionMarks;
  startNode: number | null;
  planAreas: EditorPlanArea[];
}

type Tool = 'select' | 'pen' | 'eraser' | 'main' | 'oneway' | 'area' | 'start' | 'drive';

const roadIndex = new RoadSnapIndex();
const cachedBaseWaysByArea: Partial<Record<ServiceAreaId, RoadWay[]>> = {};

function legacyGraph(base: RoadWay[] | null, edits: EditorEdits, version?: number): RoadGraph | null {
  if (!base || (version ?? 0) >= RAMP_GRAPH_VERSION || !base.some((way) => way.routingAddition)) return null;
  return buildEditedGraph(base.filter((way) => !way.routingAddition), edits);
}

function loadDraft(): EditorDraft {
  const empty: EditorDraft = {
    name: '',
    plowMode: 'side',
    veinMode: 'auto',
    selected: [],
    mainRoad: [],
    connectorIds: [],
    oneDirection: {},
    planAreas: [],
    startNode: null,
    edits: EMPTY_EDITS,
  };
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (!raw) return empty;
    const parsed = { ...empty, ...JSON.parse(raw) } as EditorDraft & {
      planStyle?: string;
      mainRoad?: string[];
    };
    const veinMode: VeinMode =
      parsed.veinMode === 'manual' || parsed.veinMode === 'auto'
        ? parsed.veinMode
        : Array.isArray(parsed.mainRoad) && parsed.mainRoad.length > 0
          ? 'manual'
          : 'auto';
    const restored = veinMode === 'auto'
      ? restoreManualMainRoad(parsed.selected ?? [], parsed.mainRoad ?? [])
      : null;
    return {
      ...empty,
      ...parsed,
      veinMode,
      selected: restored
        ? [...restored.selected]
        : [...pickupWithoutMain(parsed.selected ?? [], parsed.mainRoad ?? [])],
      mainRoad: restored ? [] : (parsed.mainRoad ?? []),
      oneDirection: parseOneDirectionMarks(parsed.oneDirection),
      planAreas: parsePlanAreas(parsed.planAreas) ?? [],
      manualSteps: parseManualSteps(parsed.manualSteps) ?? [],
      manualStart: parseManualRoadPoint(parsed.manualStart),
      edits: parseEditorEdits(parsed.edits) ?? EMPTY_EDITS,
      serviceArea: parsed.serviceArea === 'nacka' || parsed.serviceArea === 'tyreso'
        ? parsed.serviceArea : undefined,
    };
  } catch {
    /* ignore */
  }
  return empty;
}

function lineFeature(points: LatLon[], properties: Record<string, unknown> = {}) {
  return {
    type: 'Feature' as const,
    properties,
    geometry: {
      type: 'LineString' as const,
      coordinates: points.map((p) => [p.lon, p.lat]),
    },
  };
}

function polygonFeature(ring: LatLon[], properties: Record<string, unknown> = {}) {
  const coords = ring.map((p) => [p.lon, p.lat] as [number, number]);
  if (coords.length > 0) {
    const first = coords[0];
    const last = coords[coords.length - 1];
    if (first[0] !== last[0] || first[1] !== last[1]) coords.push([first[0], first[1]]);
  }
  return {
    type: 'Feature' as const,
    properties,
    geometry: {
      type: 'Polygon' as const,
      coordinates: [coords],
    },
  };
}

function collection(
  features: Array<ReturnType<typeof lineFeature> | ReturnType<typeof polygonFeature>>,
) {
  return { type: 'FeatureCollection' as const, features };
}

function pointFeature(point: LatLon, properties = {}) {
  return {
    type: 'Feature' as const, properties,
    geometry: { type: 'Point' as const, coordinates: [point.lon, point.lat] },
  };
}

function pointCollection(point: LatLon | null) {
  return {
    type: 'FeatureCollection' as const,
    features: point ? [pointFeature(point)] : [],
  };
}

/** Connected pieces sharing a street name (two-way only). */
function wholeStreet(graph: RoadGraph, seed: StreetPiece): StreetPiece[] {
  if (!seed.name || seed.custom) return [seed];
  const found = new Map<number, StreetPiece>([[seed.index, seed]]);
  const queue = [seed];
  while (queue.length > 0) {
    const piece = queue.shift()!;
    for (const node of [piece.fromNode, piece.toNode]) {
      for (const arc of graph.outgoingArcs(node)) {
        const next = graph.pieces[arcPiece(arc)];
        if (found.has(next.index) || next.name !== seed.name || next.oneway !== 0) continue;
        found.set(next.index, next);
        queue.push(next);
      }
    }
  }
  return [...found.values()];
}

interface RouteEditorProps {
  onBack?: () => void;
  onSaveRoute: (route: SavedRoute) => void;
}

export function RouteEditor({ onBack, onSaveRoute }: RouteEditorProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const resultRef = useRef<HTMLElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const [mapReady, setMapReady] = useState(false);
  const initialDraft = useMemo(loadDraft, []);
  const [area, setArea] = useState<ServiceAreaId | null>(initialDraft.serviceArea ?? null);
  const [baseWays, setBaseWays] = useState<RoadWay[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadProgress, setLoadProgress] = useState({ done: 0, total: 0 });

  const [language, setLanguage] = useState<'en' | 'sv'>(() =>
    localStorage.getItem(EDITOR_LANGUAGE_KEY) === 'sv' ? 'sv' : 'en');
  const t = useCallback((en: string, sv: string) => language === 'sv' ? sv : en, [language]);
  const setEditorLanguage = useCallback((next: 'en' | 'sv') => {
    setLanguage(next);
    localStorage.setItem(EDITOR_LANGUAGE_KEY, next);
    setNotice(null);
  }, []);
  const [routeMode, setRouteMode] = useState<'auto' | 'manual'>(initialDraft.routeMode === 'manual' ? 'manual' : 'auto');
  const [manualSteps, setManualSteps] = useState<ManualDriveStep[]>(initialDraft.manualSteps ?? []);
  const [manualStart, setManualStart] = useState<ManualRoadPoint | null>(() =>
    initialDraft.manualSteps?.length ? stepPoint(initialDraft.manualSteps[0], 'start') : initialDraft.manualStart ?? null);
  const [guideOpen, setGuideOpen] = useState(false);
  const [name, setName] = useState(initialDraft.name);
  const [plowMode, setPlowMode] = useState<PlowMode>(initialDraft.plowMode ?? 'side');
  const [veinMode, setVeinMode] = useState<VeinMode>(initialDraft.veinMode ?? 'auto');
  const [planAreas, setPlanAreas] = useState<EditorPlanArea[]>(initialDraft.planAreas ?? []);
  const [exploreVersion, setExploreVersion] = useState(0);
  const lastTourSigRef = useRef<string | null>(null);
  const [edits, setEdits] = useState<EditorEdits>(initialDraft.edits);
  const [graph, setGraph] = useState<RoadGraph | null>(null);
  const [selected, setSelected] = useState<Set<string>>(() => new Set(initialDraft.selected));
  const [mainRoad, setMainRoad] = useState<Set<string>>(
    () => new Set(initialDraft.mainRoad ?? []),
  );
  const [connectorIds, setConnectorIds] = useState<Set<string>>(
    () => new Set(initialDraft.connectorIds ?? []),
  );
  const [oneDirection, setOneDirection] = useState<OneDirectionMarks>(
    () => parseOneDirectionMarks(initialDraft.oneDirection),
  );
  const [startNode, setStartNode] = useState<number | null>(initialDraft.startNode);
  const [tool, setTool] = useState<Tool>(initialDraft.routeMode === 'manual' ? 'drive' : 'select');
  const [notice, setNotice] = useState<string | null>(null);
  const [built, setBuilt] = useState<{ tour: DoubleCoverTour; graph: RoadGraph } | null>(null);
  const [planning, setPlanning] = useState(false);
  const [planProgress, setPlanProgress] = useState(0);
  const [undoStack, setUndoStack] = useState<Snapshot[]>([]);
  const pendingGpxRef = useRef<{
    name: string;
    points: { lat: number; lon: number }[];
    metaText?: string;
  } | null>(null);
  const { inputRef: gpxInputRef, openFilePicker, handleFileChange } = useGpxFileInput();

  const [isPlaying, setIsPlaying] = useState(false);
  const [speedIndex, setSpeedIndex] = useState(1);

  const toolRef = useRef(tool);
  toolRef.current = tool;
  const toolBeforeStartRef = useRef<Tool>('select');
  const spaceHeldRef = useRef(false);
  const restoreDraftGraphRef = useRef(true);
  const buildRequestRef = useRef(0);
  const invalidateBuild = useCallback(() => {
    buildRequestRef.current++;
    setPlanning(false);
    setPlanProgress(0);
    setBuilt(null);
    setIsPlaying(false);
  }, []);
  const stateRef = useRef({
    edits,
    graph,
    selected,
    mainRoad,
    connectorIds,
    oneDirection,
    startNode,
    baseWays,
    area,
    plowMode,
    veinMode,
    planAreas,
    manualSteps,
    manualStart,
    routeMode,
  });
  stateRef.current = {
    edits,
    graph,
    selected,
    mainRoad,
    connectorIds,
    oneDirection,
    startNode,
    baseWays,
    area,
    plowMode,
    veinMode,
    planAreas,
    manualSteps,
    manualStart,
    routeMode,
  };

  // Autosave the work in progress (only once streets are loaded, so ids are migrated).
  useEffect(() => {
    if (!graph) return;
    const draft: EditorDraft = {
      version: DRAFT_VERSION,
      streetGraphVersion: baseWays?.some((way) => way.routingAddition) ? RAMP_GRAPH_VERSION : initialDraft.streetGraphVersion,
      name,
      plowMode,
      veinMode,
      selected: [...selected],
      mainRoad: [...mainRoad],
      connectorIds: [...connectorIds],
      oneDirection,
      planAreas,
      manualSteps,
      manualStart,
      routeMode,
      serviceArea: area ?? undefined,
      startNode,
      edits,
    };
    localStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
  }, [name, plowMode, veinMode, selected, mainRoad, connectorIds, oneDirection, planAreas, manualSteps, manualStart, routeMode, area, startNode, edits, graph,
    baseWays, initialDraft.streetGraphVersion]);

  // Load selected municipality streets once per session.
  useEffect(() => {
    if (!area) return;
    setGraph(null);
    invalidateBuild();
    const cached = cachedBaseWaysByArea[area];
    if (cached) {
      setLoadError(null);
      setLoadProgress({ done: 1, total: 1 });
      setBaseWays(cached);
      return;
    }
    let cancelled = false;
    setBaseWays(null);
    setLoadError(null);
    setLoadProgress({ done: 0, total: 1 });
    void roadIndex
      .ensureArea(area, (done, total) => {
        if (!cancelled) setLoadProgress({ done, total });
      })
      .then((ok) => {
        if (cancelled) return;
        if (!ok) {
          setLoadError(roadIndex.lastError ?? 'Could not load streets');
          return;
        }
        const ways = roadIndex.getWays();
        cachedBaseWaysByArea[area] = ways;
        setBaseWays(ways);
      });
    return () => {
      cancelled = true;
    };
  }, [area, invalidateBuild]);

  // First graph build (with saved edits).
  useEffect(() => {
    if (!baseWays || graph) return;
    const first = buildEditedGraph(baseWays, edits);
    if (restoreDraftGraphRef.current) {
      restoreDraftGraphRef.current = false;
      const { selected: pickup, mainRoad: main, connectorIds: links, manualSteps: steps, manualStart: start } = stateRef.current;
      const before = pickup.size || main.size || links.size || steps.length || start
        ? legacyGraph(baseWays, edits, initialDraft.streetGraphVersion) : null;
      const restoreIds = (ids: ReadonlySet<string>) => {
        const migrated = initialDraft.version === DRAFT_VERSION ? ids
          : new Set(migrateLegacyIds([...ids], baseWays, before ?? first));
        return before ? inheritSelection(before, first, migrated) : new Set(migrated);
      };
      const restoredMain = restoreIds(main);
      setSelected(pickupWithoutMain(restoreIds(pickup), restoredMain));
      setMainRoad(restoredMain);
      setConnectorIds(restoreIds(links));
      const restoredMarks: OneDirectionMarks = {};
      for (const [id, dir] of Object.entries(stateRef.current.oneDirection)) {
        for (const inherited of restoreIds(new Set([id]))) restoredMarks[inherited] = dir;
      }
      setOneDirection(restoredMarks);
      if (before && (steps.length || start)) {
        const manual = remapManualRoute(before, first, steps, start);
        if (manual) {
          setManualSteps(manual.steps);
          setManualStart(manual.start);
        }
      }
    }
    setGraph(first);
  }, [baseWays, graph, edits, initialDraft.streetGraphVersion, initialDraft.version]);

  /** Apply a change that may alter streets; keeps an undo step. */
  const commit = useCallback(
    (next: {
      edits?: EditorEdits;
      graph?: RoadGraph;
      selected?: Set<string>;
      mainRoad?: Set<string>;
      connectorIds?: Set<string>;
      oneDirection?: OneDirectionMarks;
      startNode?: number | null;
      planAreas?: EditorPlanArea[];
      protectManual?: boolean;
    }) => {
      const cur = stateRef.current;
      const manual = cur.graph && next.graph && (cur.manualStart || cur.manualSteps.length)
        ? remapManualRoute(cur.graph, next.graph, cur.manualSteps, cur.manualStart)
        : undefined;
      const valid = manual && next.graph && resolveManualArcs(
        graphForOneDirection(next.graph, next.oneDirection ?? cur.oneDirection), manual.steps);
      if (next.protectManual && manual !== undefined && !valid) return false;
      if (manual && valid) {
        setManualSteps(manual.steps);
        setManualStart(manual.start);
      }
      setUndoStack((stack) =>
        [
          ...stack,
          {
            edits: cur.edits,
            selected: [...cur.selected],
            mainRoad: [...cur.mainRoad],
            connectorIds: [...cur.connectorIds],
            oneDirection: { ...cur.oneDirection },
            startNode: cur.startNode,
            planAreas: cur.planAreas,
          },
        ].slice(-MAX_UNDO),
      );
      if (next.edits) setEdits(next.edits);
      if (next.graph) setGraph(next.graph);
      if (next.selected) {
        const mainForPickup = next.mainRoad ?? cur.mainRoad;
        setSelected(pickupWithoutMain(next.selected, mainForPickup));
        if (!next.connectorIds) {
          setConnectorIds((prev) => new Set([...prev].filter((id) =>
            !next.selected!.has(id) && !mainForPickup.has(id))));
        }
      }
      if (next.mainRoad) {
        setMainRoad(next.mainRoad);
        if (!next.selected) {
          setSelected((prev) => pickupWithoutMain(prev, next.mainRoad!));
        }
      }
      if (next.connectorIds) setConnectorIds(next.connectorIds);
      if (next.oneDirection) setOneDirection(next.oneDirection);
      if (next.startNode !== undefined) setStartNode(next.startNode);
      if (next.planAreas) setPlanAreas(next.planAreas);
      invalidateBuild();
      return true;
    },
    [invalidateBuild],
  );

  const undo = useCallback(() => {
    invalidateBuild();
    setUndoStack((stack) => {
      const last = stack[stack.length - 1];
      if (!last) return stack;
      const cur = stateRef.current;
      if (last.edits !== cur.edits && cur.baseWays) {
        const next = buildEditedGraph(cur.baseWays, last.edits);
        const manual = cur.graph && remapManualRoute(cur.graph, next, cur.manualSteps, cur.manualStart);
        if (manual && resolveManualArcs(graphForOneDirection(next, parseOneDirectionMarks(last.oneDirection)), manual.steps)) {
          setManualSteps(manual.steps);
          setManualStart(manual.start);
        }
        setGraph(next);
      }
      setEdits(last.edits);
      setSelected(new Set(last.selected));
      setMainRoad(new Set(last.mainRoad ?? []));
      setConnectorIds(new Set(last.connectorIds ?? []));
      setOneDirection(parseOneDirectionMarks(last.oneDirection));
      setStartNode(last.startNode);
      setPlanAreas(last.planAreas);
      return stack.slice(0, -1);
    });
  }, [invalidateBuild]);

  const updateManual = useCallback((steps: ManualDriveStep[], start?: ManualRoadPoint | null) => {
    setManualSteps(steps);
    if (start !== undefined) setManualStart(start);
    invalidateBuild();
    setNotice(null);
  }, [invalidateBuild]);

  const undoManual = useCallback(() => {
    const { manualSteps: steps } = stateRef.current;
    if (steps.length) updateManual(steps.slice(0, lastLegStart(steps)));
    else updateManual([], null);
  }, [updateManual]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        if ((e.target as HTMLElement | null)?.closest('input, textarea, [contenteditable="true"], dialog')) return;
        e.preventDefault();
        if (stateRef.current.routeMode === 'manual') {
          undoManual();
        } else undo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo, undoManual]);

  // Map setup.
  useEffect(() => {
    if (!containerRef.current) return;
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: {
        version: 8,
        sources: {
          osm: { type: 'raster', tiles: OSM_TILES, tileSize: 256,
            attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>' },
        },
        layers: [
          {
            id: 'osm-tiles',
            type: 'raster',
            source: 'osm',
            paint: { 'raster-brightness-max': 0.6, 'raster-saturation': -0.5 },
          },
        ],
      },
      center: DEFAULT_MAP_CENTER,
      zoom: 14,
      maxBounds: SERVICE_AREA_MAX_BOUNDS,
      doubleClickZoom: false,
    });
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
    mapRef.current = map;
    const mapSize = new ResizeObserver(() => map.resize());
    mapSize.observe(containerRef.current);
    map.on('load', () => {
      const empty = collection([]);
      for (const id of [
        'streets',
        'drawn',
        'selected',
        'connectors',
        'vein',
        'one-direction',
        'plan-areas',
        'marks',
        'coverage',
        'manual-path',
        'partial',
        'stroke',
      ]) {
        map.addSource(id, { type: 'geojson', data: empty });
      }
      map.addSource('vehicle', { type: 'geojson', data: pointCollection(null) });
      map.addSource('cursor', { type: 'geojson', data: pointCollection(null) });
      map.addSource('selection-gaps', { type: 'geojson', data: pointCollection(null) });
      map.addSource('selection-gap-lines', { type: 'geojson', data: empty });

      const width = (min: number, max: number) =>
        ['interpolate', ['linear'], ['zoom'], 12, min, 17, max] as maplibregl.ExpressionSpecification;
      const round = { 'line-cap': 'round', 'line-join': 'round' } as const;
      const selectionStroke = { 'line-cap': 'butt', 'line-join': 'round' } as const;

      map.addLayer({
        id: 'streets',
        type: 'line',
        source: 'streets',
        paint: {
          'line-color': ['case', ['get', 'oneway'], '#b05050', '#dbe4f0'],
          'line-width': width(1, 4),
          'line-opacity': 0.85,
        },
      });
      map.addLayer({
        id: 'drawn',
        type: 'line',
        source: 'drawn',
        layout: round,
        paint: { 'line-color': DRAWN_COLOR, 'line-width': width(2, 5) },
      });
      map.addLayer({
        id: 'selected',
        type: 'line',
        source: 'selected',
        layout: selectionStroke,
        paint: { 'line-color': COVERAGE_COLORS[0], 'line-width': width(3, 9) },
      });
      map.addLayer({
        id: 'connectors-casing',
        type: 'line',
        source: 'connectors',
        layout: round,
        paint: {
          'line-color': CONNECTOR_CASING_COLOR,
          'line-width': width(4, 10),
          'line-opacity': 0.95,
        },
      });
      map.addLayer({
        id: 'connectors',
        type: 'line',
        source: 'connectors',
        layout: round,
        paint: {
          'line-color': CONNECTOR_COLOR,
          'line-width': width(2, 6),
          'line-dasharray': [1.2, 1.2],
        },
      });
      map.addLayer({
        id: 'one-direction',
        type: 'line',
        source: 'one-direction',
        layout: selectionStroke,
        paint: {
          'line-color': ONE_DIRECTION_COLOR,
          'line-width': width(4, 11),
          'line-opacity': 0.9,
        },
      });
      map.addLayer({
        id: 'vein',
        type: 'line',
        source: 'vein',
        layout: selectionStroke,
        paint: {
          'line-color': MAIN_VEIN_COLOR,
          'line-width': width(5, 12),
          'line-opacity': 0.85,
        },
      });
      map.addLayer({
        id: 'plan-areas-fill',
        type: 'fill',
        source: 'plan-areas',
        paint: {
          'fill-color': ['get', 'color'],
          'fill-opacity': 0.12,
        },
      });
      map.addLayer({
        id: 'plan-areas-outline',
        type: 'line',
        source: 'plan-areas',
        layout: round,
        paint: {
          'line-color': ['get', 'color'],
          'line-width': width(2, 4),
          'line-dasharray': [2, 1.2],
        },
      });
      map.addLayer({
        id: 'manual-path', type: 'line', source: 'manual-path', layout: selectionStroke,
        paint: { 'line-width': width(3, 10), 'line-color': ['get', 'color'] },
      });
      map.addLayer({
        id: 'marks',
        type: 'line',
        source: 'marks',
        layout: round,
        paint: {
          'line-color': TOUR_OUTLINE_COLOR,
          'line-width': width(2, 5),
          'line-opacity': 0.9,
          'line-dasharray': [1.2, 1.4],
        },
      });
      map.addLayer({
        id: 'coverage',
        type: 'line',
        source: 'coverage',
        layout: round,
        paint: { 'line-color': ['get', 'color'], 'line-width': width(3, 9) },
      });
      map.addLayer({
        id: 'partial',
        type: 'line',
        source: 'partial',
        layout: round,
        paint: { 'line-color': ['get', 'color'], 'line-width': width(3, 9) },
      });
      map.addLayer({
        id: 'selection-gap-lines',
        type: 'line',
        source: 'selection-gap-lines',
        layout: round,
        paint: {
          'line-color': GAP_LINE_COLOR,
          'line-width': width(5, 14),
          'line-opacity': 0.95,
          'line-dasharray': [0.8, 0.8],
        },
      });
      map.addLayer({
        id: 'selection-gaps',
        type: 'circle',
        source: 'selection-gaps',
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 12, 6, 17, 11],
          'circle-color': GAP_COLOR,
          'circle-stroke-width': 2.5,
          'circle-stroke-color': GAP_STROKE_COLOR,
          'circle-opacity': 0.98,
        },
      });
      map.addLayer({
        id: 'vehicle',
        type: 'circle',
        source: 'vehicle',
        paint: { 'circle-radius': 7, 'circle-color': '#ffffff', 'circle-stroke-color': '#000', 'circle-stroke-width': 2 },
      });
      map.addLayer({
        id: 'stroke',
        type: 'line',
        source: 'stroke',
        layout: round,
        paint: {
          'line-color': ['case', ['==', ['get', 'kind'], 'eraser'], '#ff4060', DRAWN_COLOR],
          'line-width': ['case', ['==', ['get', 'kind'], 'eraser'], ERASER_RADIUS_PX * 2, 4],
          'line-opacity': ['case', ['==', ['get', 'kind'], 'eraser'], 0.35, 0.95],
        },
      });
      map.addLayer({
        id: 'cursor',
        type: 'circle',
        source: 'cursor',
        paint: {
          'circle-radius': ERASER_RADIUS_PX,
          'circle-color': 'rgba(255, 64, 96, 0.15)',
          'circle-stroke-color': '#ff4060',
          'circle-stroke-width': 1.5,
        },
      });
      setMapReady(true);
    });

    return () => {
      mapSize.disconnect();
      map.remove();
      mapRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !area) return;
    const bounds = areaMaxBounds(area);
    map.setMaxBounds(bounds);
    map.fitBounds(bounds, { padding: 20, duration: 350, maxZoom: 13.8 });
  }, [area, mapReady]);

  const metersPerPixel = useCallback((lat: number) => {
    const map = mapRef.current;
    if (!map) return 1;
    return (156543.03 * Math.cos((lat * Math.PI) / 180)) / 2 ** map.getZoom();
  }, []);

  const clickToleranceM = useCallback(
    (lat: number) => Math.min(80, Math.max(4, metersPerPixel(lat) * CLICK_TOLERANCE_PX)),
    [metersPerPixel],
  );

  const finishPen = useCallback(
    (stroke: LatLon[]) => {
      const { edits: curEdits, graph: g, selected: sel, baseWays: base,
        routeMode: mode, mainRoad: main, connectorIds: links } = stateRef.current;
      if (!g || !base || stroke.length < 2) return;
      const snapM = Math.min(60, Math.max(4, metersPerPixel(stroke[0].lat) * PEN_SNAP_PX));
      const result = addDrawnStreet(curEdits, g, stroke, snapM);
      if (!result) {
        setNotice(t('Start or end the line on a street so it connects to the route.',
          'Börja eller sluta linjen på en gata så att den ansluter till rutten.'));
        return;
      }
      const nextGraph = buildEditedGraph(base, result.edits);
      const nextSel = inheritSelection(g, nextGraph, sel);
      if (mode === 'auto') {
        for (const index of nextGraph.piecesByWay.get(result.wayId) ?? []) nextSel.add(nextGraph.pieces[index].id);
      }
      if (!commit({ edits: result.edits, graph: nextGraph, selected: nextSel, protectManual: mode === 'manual',
        mainRoad: inheritSelection(g, nextGraph, main), connectorIds: inheritSelection(g, nextGraph, links),
        oneDirection: remapOneDirectionMarks(g, nextGraph, stateRef.current.oneDirection) })) {
        setNotice(t('This road would change the existing route. Try connecting at a nearby junction.',
          'Vägen skulle ändra den befintliga rutten. Prova att ansluta vid en närliggande korsning.'));
        return;
      }
      if (mode === 'manual') {
        setTool('drive');
        setNotice(t('Road added. Tap a point to continue your route.', 'Vägen har lagts till. Tryck på en punkt för att fortsätta rutten.'));
      } else setNotice(null);
    },
    [commit, metersPerPixel, t],
  );

  const finishEraser = useCallback(
    (brush: LatLon[]) => {
      const { edits: curEdits, graph: g, selected: sel, mainRoad: main, oneDirection: marks, baseWays: base } = stateRef.current;
      if (!g || !base || brush.length === 0) return;
      const path = brush.length === 1 ? [brush[0], brush[0]] : brush;
      const radiusM = metersPerPixel(path[0].lat) * ERASER_RADIUS_PX;
      const marked = new Set([...sel, ...main, ...Object.keys(marks)]);

      let nextEdits = cutUnderBrush(curEdits, g, marked, path, radiusM);
      let nextGraph = buildEditedGraph(base, nextEdits);
      let nextSel = inheritSelection(g, nextGraph, sel);
      let nextMain = inheritSelection(g, nextGraph, main);
      let nextMarks = remapOneDirectionMarks(g, nextGraph, marks);
      for (const id of piecesUnderBrush(nextGraph, new Set([...nextSel, ...nextMain, ...Object.keys(nextMarks)]), path, radiusM)) {
        nextSel.delete(id);
        nextMain.delete(id);
        delete nextMarks[id];
      }

      // A drawn street with nothing selected left is removed entirely.
      const emptyDrawn = nextEdits.drawn.filter(
        (d) => !(nextGraph.piecesByWay.get(d.id) ?? []).some((i) =>
          nextSel.has(nextGraph.pieces[i].id) || nextMain.has(nextGraph.pieces[i].id)),
      );
      if (emptyDrawn.length > 0) {
        const gone = new Set(emptyDrawn.map((d) => d.id));
        nextEdits = {
          ...nextEdits,
          drawn: nextEdits.drawn.filter((d) => !gone.has(d.id)),
          cuts: nextEdits.cuts.filter((c) => !gone.has(c.wayId)),
        };
        const pruned = buildEditedGraph(base, nextEdits);
        nextSel = inheritSelection(nextGraph, pruned, nextSel);
        nextMain = inheritSelection(nextGraph, pruned, nextMain);
        nextMarks = remapOneDirectionMarks(nextGraph, pruned, nextMarks);
        nextGraph = pruned;
      }

      if (nextSel.size === sel.size && nextMain.size === main.size && nextEdits === curEdits &&
        Object.keys(nextMarks).length === Object.keys(marks).length) return;
      commit({ edits: nextEdits, graph: nextGraph, selected: nextSel, mainRoad: nextMain, oneDirection: nextMarks });
    },
    [commit, metersPerPixel],
  );

  const runBuild = useCallback(
    async (
      g: RoadGraph,
      sel: ReadonlySet<string>,
      start: number | null,
      fitMap: boolean,
      explore?: TourExploreOptions,
    ) => {
      const request = ++buildRequestRef.current;
      const isCurrent = () => buildRequestRef.current === request;
      setPlanning(true);
      setPlanProgress(0);
      setIsPlaying(false);
      setNotice(t('Planning route…', 'Planerar rutten…'));
      await new Promise((r) => setTimeout(r, 30));
      if (!isCurrent()) return;

      const selForBuild = streetsForBuild(sel, veinMode === 'manual' ? mainRoad : []);
      const exploreOpts: TourExploreOptions = {
        version: explore?.version ?? exploreVersion,
        avoidSignature: explore?.avoidSignature ?? undefined,
        veinMode: explore?.veinMode ?? veinMode,
        manualVeinIds:
          explore?.manualVeinIds ??
          (veinMode === 'manual' && mainRoad.size > 0 ? [...mainRoad] : undefined),
        areas: explore?.areas ?? planAreas,
        oneDirection: explore?.oneDirection ?? oneDirection,
      };

      try {
        const result =
          plowMode === 'back'
            ? await buildSingleCoverTourAsync(
                g,
                selForBuild,
                start,
                (_, progress01) => {
                  if (isCurrent()) setPlanProgress(progress01);
                },
                undefined,
                exploreOpts,
              )
            : await (async () => {
                setPlanProgress(0.25);
                await new Promise((r) => setTimeout(r, 20));
                if (!isCurrent()) return null;
                setPlanProgress(0.6);
                await new Promise((r) => setTimeout(r, 20));
                if (!isCurrent()) return null;
                const tour = buildDoubleCoverTour(g, selForBuild, start, undefined, exploreOpts);
                setPlanProgress(1);
                return tour;
              })();

        if (!isCurrent()) return;
        if (!result) {
          setNotice(t('No route found. Select a reachable two-way main road.',
            'Ingen rutt hittades. Välj en nåbar dubbelriktad huvudväg.'));
          return;
        }
        if (start === null) setStartNode(result.startNode);
        setBuilt({ tour: result, graph: g });
        lastTourSigRef.current = veinSignature(result);
        const problems: string[] = [];
        setConnectorIds(new Set(result.connectorPieceIds));
        if (result.connectorPieceIds.length > 0)
          problems.push(t('Red and white lines are links, not pickup streets.',
            'Röda och vita linjer är förbindelser utan hämtning.'));
        if (result.unreachablePieceIds.length > 0) {
          problems.push(
            t(`${result.unreachablePieceIds.length} segments could not be served.`,
              `${result.unreachablePieceIds.length} delsträckor kunde inte hämtas.`),
          );
        }
        if (result.transitArcIndices.some((i) => sel.has(g.pieces[arcPiece(result.arcs[i])].id))) {
          problems.push(t('A link also drives over selected streets.', 'En förbindelse kör även över valda gator.'));
        }
        if (exploreOpts.version > 0) {
          problems.push(t(`Version ${exploreOpts.version + 1}.`, `Version ${exploreOpts.version + 1}.`));
        }
        setNotice(problems.length > 0 ? problems.join(' ') : null);
        if (fitMap) {
          const bounds = new maplibregl.LngLatBounds();
          for (const p of result.points) bounds.extend([p.lon, p.lat]);
          mapRef.current?.fitBounds(bounds, { padding: 60, duration: 500 });
        }
      } finally {
        if (isCurrent()) {
          setPlanning(false);
          setPlanProgress(0);
        }
      }
    },
    [plowMode, veinMode, exploreVersion, mainRoad, oneDirection, planAreas, t],
  );

  const builtRef = useRef(built);
  builtRef.current = built;
  const manualArcs = useMemo(
    () => graph ? resolveManualArcs(graphForOneDirection(graph, oneDirection), manualSteps) : [],
    [graph, manualSteps, oneDirection],
  );
  const lastStep = manualSteps.at(-1);
  const returnLeg = useMemo(() => graph && manualArcs && manualSteps.length
    ? reverseLastLeg(graphForOneDirection(graph, oneDirection), manualSteps) : [], [graph, manualArcs, manualSteps, oneDirection]);

  /** Put the start exactly where clicked/dropped on a selected street. Works any time. */
  const placeStart = useCallback(
    (lat: number, lon: number) => {
      const { edits: curEdits, graph: g, selected: sel, mainRoad: main, baseWays: base } = stateRef.current;
      if (!g || !base) return;
      const toleranceM = metersPerPixel(lat) * START_SNAP_PX;
      const marked = streetsForBuild(sel, main);
      let nearest: StreetPiece | null = null;
      let nearestDist = toleranceM;
      for (const id of marked) {
        const piece = g.getPiece(id);
        if (!piece) continue;
        const d = distanceToPolyline(lat, lon, piece.points);
        if (d < nearestDist) {
          nearestDist = d;
          nearest = piece;
        }
      }

      let nextEdits = curEdits;
      let nextGraph = g;
      let nextSel: Set<string> = new Set(sel);
      let nextMain: Set<string> = new Set(main);
      let node: number | null;
      if (nearest) {
        const cut = cutPieceAt(curEdits, nearest, lat, lon);
        node = cut.node;
        if (cut.edits !== curEdits) {
          nextEdits = cut.edits;
          nextGraph = buildEditedGraph(base, nextEdits);
          nextSel = inheritSelection(g, nextGraph, sel);
          nextMain = inheritSelection(g, nextGraph, main);
        }
      } else {
        node = nearestSelectedNode(g, marked, lat, lon);
      }
      if (node === null) {
        setNotice(t('Select streets before setting the start.', 'Välj gator innan du anger start.'));
        return;
      }

      const hadRoute = builtRef.current !== null;
      setNotice(null);
      commit({
        edits: nextEdits, graph: nextGraph, selected: nextSel, mainRoad: nextMain, startNode: node,
        oneDirection: nextGraph === g ? stateRef.current.oneDirection : remapOneDirectionMarks(g, nextGraph, stateRef.current.oneDirection),
      });
      if (hadRoute) void runBuild(nextGraph, nextSel, node, false);
    },
    [commit, metersPerPixel, runBuild, t],
  );
  const placeStartRef = useRef(placeStart);
  placeStartRef.current = placeStart;

  // Draggable start marker.
  const startMarkerRef = useRef<maplibregl.Marker | null>(null);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const el = document.createElement('div');
    el.className = 'route-editor-start-marker';
    const marker = new maplibregl.Marker({ element: el, draggable: true });
    marker.on('dragend', () => {
      const { lat, lng } = marker.getLngLat();
      placeStartRef.current(lat, lng);
      // If the drop was rejected, snap the marker back to the current start.
      requestAnimationFrame(() => {
        const { graph: g, startNode: s } = stateRef.current;
        const start = g && s !== null ? g.nodeCoords.get(s) : undefined;
        if (start) marker.setLngLat([start.lon, start.lat]);
      });
    });
    startMarkerRef.current = marker;
    return () => {
      marker.remove();
      startMarkerRef.current = null;
    };
  }, [mapReady]);

  useEffect(() => {
    const element = startMarkerRef.current?.getElement();
    if (!element) return;
    element.title = t('Start — drag to move', 'Start – dra för att flytta');
    element.setAttribute('aria-label', element.title);
  }, [mapReady, t]);

  useEffect(() => {
    const map = mapRef.current;
    const marker = startMarkerRef.current;
    if (!map || !marker) return;
    const start = routeMode === 'auto' && graph && startNode !== null ? graph.nodeCoords.get(startNode) ?? null : null;
    if (start) marker.setLngLat([start.lon, start.lat]).addTo(map);
    else marker.remove();
  }, [graph, startNode, mapReady, routeMode]);

  // Mouse: select / start clicks, pen and eraser drags.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    let stroke: LatLon[] | null = null;
    let grab: { x: number; y: number } | null = null;
    const canvasContainer = map.getCanvasContainer();
    const mapContainer = map.getContainer();

    const setStroke = (points: LatLon[] | null, kind: 'pen' | 'eraser') => {
      const src = map.getSource('stroke') as maplibregl.GeoJSONSource;
      src.setData(collection(points && points.length >= 2 ? [lineFeature(points, { kind })] : []));
    };

    const onClick = (e: maplibregl.MapMouseEvent) => {
      if (e.originalEvent.button !== 0 || grab || spaceHeldRef.current) return;
      const { graph: g, selected: sel } = stateRef.current;
      if (!g) return;
      const { lat, lng } = e.lngLat;

      if (toolRef.current === 'drive') {
        const { manualSteps: steps, manualStart: start } = stateRef.current;
        const target = snapRoadPoint(g, lat, lng, clickToleranceM(lat));
        if (!target) {
          setNotice(t('Tap a street on the map. Try zooming in if the streets are close together.',
            'Tryck på en gata på kartan. Zooma in om gatorna ligger nära varandra.'));
          return;
        }
        const last = steps.at(-1);
        const current = last ? stepPoint(last, 'end') : start;
        if (!current) {
          updateManual([], target);
          return;
        }
        if (!resolveManualArcs(graphForOneDirection(g, stateRef.current.oneDirection), steps) || !g.getPiece(current.pieceId)) {
          setNotice(t('A saved point no longer matches the map. Undo or clear the route.',
            'En sparad punkt stämmer inte längre med kartan. Ångra eller rensa rutten.'));
          return;
        }
        const leg = connectRoadPoints(graphForOneDirection(g, stateRef.current.oneDirection), current, target);
        if (leg?.length) updateManual([...steps, ...leg]);
        else setNotice(leg
          ? t('This is the current point. Tap farther along the street.', 'Det här är den aktuella punkten. Tryck längre fram på gatan.')
          : t('No driveable connection. Try another point or check one-way streets.',
            'Ingen körbar förbindelse. Prova en annan punkt eller kontrollera enkelriktade gator.'));
        return;
      }

      if (toolRef.current === 'start') {
        placeStart(lat, lng);
        setTool(toolBeforeStartRef.current);
        return;
      }
      if (toolRef.current === 'main') {
        const piece = g.nearestPiece(lat, lng, clickToleranceM(lat));
        if (!piece) return;
        if (piece.oneway !== 0) {
          setNotice(t(`${piece.name ?? 'This street'} is one-way.`,
            `${piece.name ?? 'Gatan'} är enkelriktad.`));
          return;
        }
        setNotice(null);
        const { mainRoad: main } = stateRef.current;
        const painted = applyMainRoadPaint(sel, main, [piece.id], !main.has(piece.id));
        commit({ selected: painted.selected, mainRoad: painted.mainRoad });
        setBuilt(null);
        return;
      }

      if (toolRef.current === 'oneway') {
        const piece = g.nearestPiece(lat, lng, clickToleranceM(lat));
        if (!piece) return;
        if (piece.oneway !== 0) {
          setNotice(t(`${piece.name ?? 'This street'} is already one-way on the map.`,
            `${piece.name ?? 'Gatan'} är redan enkelriktad på kartan.`));
          return;
        }
        const { oneDirection: marks } = stateRef.current;
        const nextMarks = { ...marks };
        const cycled = cycleOneDirection(nextMarks[piece.id]);
        if (cycled) nextMarks[piece.id] = cycled;
        else delete nextMarks[piece.id];
        commit({ oneDirection: nextMarks });
        setNotice(cycled === 1
          ? t('One direction: along the street arrows. Click again to reverse.',
            'En riktning: längs pilarna. Klicka igen för att vända.')
          : cycled === -1
            ? t('One direction: reversed. Click again to clear.',
              'En riktning: omvänd. Klicka igen för att ta bort.')
            : t('One-direction mark cleared.', 'Markeringen för en riktning är borttagen.'));
        return;
      }

      if (toolRef.current !== 'select') return;

      const piece = g.nearestPiece(lat, lng, clickToleranceM(lat));
      if (!piece) return;
      if (piece.oneway !== 0) {
        setNotice(t(`${piece.name ?? 'This street'} is one-way.`,
          `${piece.name ?? 'Gatan'} är enkelriktad.`));
        return;
      }
      setNotice(null);
      const { mainRoad: main, connectorIds: connectors } = stateRef.current;
      if (main.has(piece.id)) {
        setNotice(t('This stretch is the pink main road. Use Main road to unpaint it.',
          'Den här delsträckan är den rosa huvudvägen. Använd Huvudväg för att ta bort den.'));
        return;
      }
      const next = new Set(sel);
      const nextConnectors = new Set(connectors);
      if (next.has(piece.id)) next.delete(piece.id);
      else {
        next.add(piece.id);
        nextConnectors.delete(piece.id);
      }
      commit({ selected: next, connectorIds: nextConnectors });
    };

    const onDoubleClick = (e: maplibregl.MapMouseEvent) => {
      if (e.originalEvent.button !== 0 || grab || spaceHeldRef.current) return;
      const { graph: g, selected: sel, mainRoad: main } = stateRef.current;
      if (!g) return;
      const piece = g.nearestPiece(e.lngLat.lat, e.lngLat.lng, clickToleranceM(e.lngLat.lat));
      if (!piece || piece.oneway !== 0) return;
      if (toolRef.current === 'main') {
        const painted = applyMainRoadPaint(sel, main, wholeStreet(g, piece).map((p) => p.id), true);
        commit({ selected: painted.selected, mainRoad: painted.mainRoad });
        setBuilt(null);
        return;
      }
      if (toolRef.current === 'oneway') {
        const { oneDirection: marks } = stateRef.current;
        const nextMarks = { ...marks };
        const cycled = cycleOneDirection(nextMarks[piece.id]);
        for (const stretch of wholeStreet(g, piece)) {
          if (stretch.oneway !== 0) continue;
          if (cycled) nextMarks[stretch.id] = cycled;
          else delete nextMarks[stretch.id];
        }
        commit({ oneDirection: nextMarks });
        setNotice(null);
        return;
      }
      if (toolRef.current !== 'select') return;
      const next = new Set(sel);
      for (const p of wholeStreet(g, piece)) {
        if (!main.has(p.id)) next.add(p.id);
      }
      commit({ selected: next });
    };

    const onDown = (e: maplibregl.MapMouseEvent) => {
      const t = toolRef.current;
      if (t !== 'pen' && t !== 'eraser' && t !== 'area') return;
      if (grab || spaceHeldRef.current) return;
      if (e.originalEvent.button !== 0) return;
      stroke = [{ lat: e.lngLat.lat, lon: e.lngLat.lng }];
    };

    const onMove = (e: maplibregl.MapMouseEvent) => {
      if (grab) return;
      const point = { lat: e.lngLat.lat, lon: e.lngLat.lng };
      const cursor = map.getSource('cursor') as maplibregl.GeoJSONSource;
      cursor.setData(pointCollection(toolRef.current === 'eraser' ? point : null));
      if (!stroke) return;
      stroke.push(point);
      const kind =
        toolRef.current === 'eraser' ? 'eraser' : toolRef.current === 'area' ? 'area' : 'pen';
      setStroke(stroke, kind === 'eraser' ? 'eraser' : 'pen');
    };

    const onUp = () => {
      if (!stroke) return;
      const finished = stroke;
      stroke = null;
      setStroke(null, 'pen');
      if (toolRef.current === 'pen') finishPen(finished);
      else if (toolRef.current === 'eraser') finishEraser(finished);
      else if (toolRef.current === 'area' && finished.length >= 3) {
        const areas = stateRef.current.planAreas;
        const number = Math.max(0, ...areas.map((a) => a.number ?? 0)) + 1;
        commit({ planAreas: [...areas, { id: crypto.randomUUID(), number, ring: finished }] });
        setNotice(t(`Area ${number} added.`, `Område ${number} tillagt.`));
      }
    };

    const onMouseUp = (e: maplibregl.MapMouseEvent) => {
      if (!grab && e.originalEvent.button === 0) onUp();
    };

    const endGrab = () => {
      grab = null;
      mapContainer.classList.remove('route-editor-middle-grab');
    };
    const onMiddleDown = (e: MouseEvent) => {
      if (e.button !== 1) return;
      e.preventDefault(); // suppress browser auto-scroll
      e.stopPropagation();
      stroke = null;
      setStroke(null, 'pen');
      (map.getSource('cursor') as maplibregl.GeoJSONSource).setData(pointCollection(null));
      map.stop();
      grab = { x: e.clientX, y: e.clientY };
      mapContainer.classList.add('route-editor-middle-grab');
    };
    const onMiddleMove = (e: MouseEvent) => {
      if (!grab) return;
      if ((e.buttons & 4) === 0) {
        endGrab();
        return;
      }
      e.preventDefault();
      const offset: [number, number] = [grab.x - e.clientX, grab.y - e.clientY];
      grab = { x: e.clientX, y: e.clientY };
      if (offset[0] || offset[1]) map.panBy(offset, { duration: 0 });
    };
    const onMiddleUp = (e: MouseEvent) => {
      if (e.button !== 1 || !grab) return;
      e.preventDefault();
      e.stopPropagation();
      endGrab();
    };
    const suppressMiddleClick = (e: MouseEvent) => { if (e.button === 1) e.preventDefault(); };
    canvasContainer.addEventListener('mousedown', onMiddleDown, true);
    canvasContainer.addEventListener('auxclick', suppressMiddleClick);
    window.addEventListener('mousemove', onMiddleMove, true);
    window.addEventListener('mouseup', onMiddleUp, true);
    window.addEventListener('blur', endGrab);

    const onTouchStart = (e: maplibregl.MapTouchEvent) => {
      if (!['area', 'pen'].includes(toolRef.current) || e.points.length !== 1) return;
      e.preventDefault();
      stroke = [{ lat: e.lngLat.lat, lon: e.lngLat.lng }];
    };
    const onTouchMove = (e: maplibregl.MapTouchEvent) => {
      if (!stroke || !['area', 'pen'].includes(toolRef.current) || e.points.length !== 1) return;
      e.preventDefault();
      stroke.push({ lat: e.lngLat.lat, lon: e.lngLat.lng });
      setStroke(stroke, 'pen');
    };
    const cancelTouch = () => { stroke = null; setStroke(null, 'pen'); };
    map.on('click', onClick);
    map.on('dblclick', onDoubleClick);
    map.on('mousedown', onDown);
    map.on('mousemove', onMove);
    map.on('mouseup', onMouseUp);
    map.on('touchstart', onTouchStart);
    map.on('touchmove', onTouchMove);
    map.on('touchend', onUp);
    map.on('touchcancel', cancelTouch);
    return () => {
      map.off('click', onClick);
      map.off('dblclick', onDoubleClick);
      map.off('mousedown', onDown);
      map.off('mousemove', onMove);
      map.off('mouseup', onMouseUp);
      map.off('touchstart', onTouchStart);
      map.off('touchmove', onTouchMove);
      map.off('touchend', onUp);
      map.off('touchcancel', cancelTouch);
      canvasContainer.removeEventListener('mousedown', onMiddleDown, true);
      canvasContainer.removeEventListener('auxclick', suppressMiddleClick);
      window.removeEventListener('mousemove', onMiddleMove, true);
      window.removeEventListener('mouseup', onMiddleUp, true);
      window.removeEventListener('blur', endGrab);
      endGrab();
    };
  }, [mapReady, clickToleranceM, commit, finishPen, finishEraser, placeStart, updateManual, t]);

  // Pen and eraser draw on drag; holding Space pans the map instead.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const drawing = tool === 'pen' || tool === 'eraser' || tool === 'area';
    if (drawing) map.dragPan.disable();
    else map.dragPan.enable();

    const onKeyDown = (e: KeyboardEvent) => {
      if (!drawing || e.code !== 'Space' ||
        (e.target as HTMLElement | null)?.closest('.route-editor-panel, [contenteditable="true"]')) return;
      e.preventDefault();
      if (spaceHeldRef.current) return;
      spaceHeldRef.current = true;
      if (drawing) {
        map.dragPan.enable();
        map.getCanvas().style.cursor = 'grab';
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code !== 'Space') return;
      spaceHeldRef.current = false;
      if (drawing) {
        map.dragPan.disable();
        map.getCanvas().style.cursor = tool === 'eraser' ? 'none' : 'crosshair';
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    map.getCanvas().style.cursor =
      tool === 'start' || tool === 'pen' || tool === 'main' || tool === 'oneway' || tool === 'area'
        ? 'crosshair'
        : tool === 'eraser'
          ? 'none'
          : tool === 'drive' ? 'crosshair' : 'pointer';
    if (tool !== 'eraser') {
      (map.getSource('cursor') as maplibregl.GeoJSONSource).setData(pointCollection(null));
    }
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [tool, mapReady]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    map.getCanvas().setAttribute('aria-label', t('Map', 'Karta'));
    for (const [selector, label] of [
      ['.maplibregl-ctrl-zoom-in', t('Zoom in', 'Zooma in')],
      ['.maplibregl-ctrl-zoom-out', t('Zoom out', 'Zooma ut')],
      ['.maplibregl-ctrl-attrib-button', t('Toggle attribution', 'Visa eller dölj kartkällor')],
    ]) {
      const control = map.getContainer().querySelector<HTMLElement>(selector);
      control?.setAttribute('aria-label', label);
      if (control) control.title = label;
    }
  }, [mapReady, t]);

  // Map streets (drawn once; edits don't change how they look).
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    (map.getSource('streets') as maplibregl.GeoJSONSource).setData(
      collection(baseWays ? baseWays.map((w) => lineFeature(w.points, { oneway: (w.oneway ?? 0) !== 0 })) : []),
    );
  }, [baseWays, mapReady]);

  // Drawn streets and selection.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    (map.getSource('drawn') as maplibregl.GeoJSONSource).setData(
      collection(graph ? edits.drawn.map((d) => lineFeature(d.points)) : []),
    );
    const builtVeinIds = new Set<string>();
    if (built?.tour.veinArcs?.length && built.graph) {
      for (const arc of built.tour.veinArcs) {
        builtVeinIds.add(built.graph.pieces[arcPiece(arc)].id);
      }
    }
    const features = routeMode === 'auto' && graph
      ? [...selected]
          .filter((id) => (veinMode !== 'manual' || !mainRoad.has(id)) && !builtVeinIds.has(id) && !connectorIds.has(id))
          .map((id) => graph.getPiece(id))
          .filter((p): p is StreetPiece => p !== undefined)
          .map((p) => lineFeature(p.points))
      : [];
    (map.getSource('selected') as maplibregl.GeoJSONSource).setData(collection(features));
  }, [selected, mainRoad, connectorIds, graph, edits.drawn, built, mapReady, routeMode, veinMode]);

  // Ordered Area-pen rings.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const src = map.getSource('plan-areas') as maplibregl.GeoJSONSource | undefined;
    if (!src) return;
    const visible = routeMode === 'auto' ? planAreas : [];
    src.setData(collection(visible.map((a, i) =>
      polygonFeature(a.ring, { color: areaColor(a.number ?? i + 1) }))));
    const markers = visible.map((a, i) => {
      const number = a.number ?? i + 1;
      const element = document.createElement('span');
      element.className = 'ui-map-area-label';
      element.style.setProperty('--area-color', areaColor(number));
      element.textContent = String(number);
      element.title = t(`Area ${number} · Stop ${i + 1}`, `Område ${number} · Stopp ${i + 1}`);
      element.setAttribute('role', 'img');
      element.setAttribute('aria-label', element.title);
      return new maplibregl.Marker({ element, anchor: 'bottom' })
        .setLngLat([a.ring[0].lon, a.ring[0].lat]).addTo(map);
    });
    return () => { markers.forEach((marker) => marker.remove()); };
  }, [planAreas, mapReady, routeMode, t]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const g = routeMode === 'manual' && manualArcs ? graph : null;
    const slices = new Map((g ? manualVisitSlices(manualSteps) : []).map((slice) => [slice.key, slice]));
    (map.getSource('manual-path') as maplibregl.GeoJSONSource).setData(collection(g
      ? [...slices.values()].map(({ pieceId, from, to, count }) => lineFeature(stepGeometry(g.getPiece(pieceId)!, from, to),
        { color: count > 1 ? MANUAL_REPEAT_COLOR : MANUAL_PATH_COLOR })) : []));
    if (!g || !manualStart) return;
    const start = roadPointLocation(g, manualStart);
    if (!start) return;
    const label = (className: string, text: string) => {
      const el = document.createElement('span');
      el.className = className;
      el.setAttribute('role', 'img');
      el.setAttribute('aria-label', text);
      return el;
    };
    const origin = new maplibregl.Marker({ element: label('ui-manual-start', t('Route start', 'Ruttstart')) })
      .setLngLat([start.lon, start.lat]).addTo(map);
    const tip = lastStep && g.getPiece(lastStep.pieceId);
    let arrow: maplibregl.Marker | undefined;
    if (tip && lastStep) {
      const { fraction: from } = stepPoint(lastStep, 'start');
      const { fraction: to } = stepPoint(lastStep, 'end');
      const points = stepGeometry(tip, from, to);
      const end = points.at(-1)!;
      const before = points.findLast((p) => p.lat !== end.lat || p.lon !== end.lon) ?? points[0];
      arrow = new maplibregl.Marker({
        element: label('ui-manual-arrow', t('Route end and direction', 'Ruttslut och färdriktning')),
        rotationAlignment: 'map',
        rotation: bearing(before.lat, before.lon, end.lat, end.lon),
      }).setLngLat([end.lon, end.lat]).addTo(map);
    }
    return () => { origin.remove(); arrow?.remove(); };
  }, [graph, lastStep, manualStart, manualSteps, manualArcs, mapReady, routeMode, t]);

  // Link-only connectors (red/white) — from build or GPX import.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const ids = new Set(connectorIds);
    if (built?.tour.connectorPieceIds?.length) {
      for (const id of built.tour.connectorPieceIds) ids.add(id);
    }
    const g = built?.graph ?? graph;
    const connectorFeatures = g && routeMode === 'auto'
      ? [...ids]
          .map((id) => g.getPiece(id))
          .filter((p): p is StreetPiece => p !== undefined)
          .map((p) => lineFeature(p.points))
      : [];
    (map.getSource('connectors') as maplibregl.GeoJSONSource).setData(collection(connectorFeatures));

    // Pink main vein: keep the user's full painted spine visible after build.
    // (Planner may use a path through it; UI still shows every marked main road.)
    let veinFeatures: ReturnType<typeof lineFeature>[] = [];
    if (routeMode === 'auto' && veinMode === 'manual' && graph && mainRoad.size > 0) {
      veinFeatures = [...mainRoad]
        .map((id) => graph.getPiece(id))
        .filter((p): p is StreetPiece => p !== undefined)
        .map((p) => lineFeature(p.points));
    } else if (built?.tour.veinArcs?.length) {
      veinFeatures = built.tour.veinArcs.map((arc) => lineFeature(built.graph.arcPoints(arc)));
    }
    (map.getSource('vein') as maplibregl.GeoJSONSource | undefined)?.setData(
      collection(veinFeatures),
    );
    (map.getSource('marks') as maplibregl.GeoJSONSource).setData(collection([]));
  }, [built, graph, mainRoad, connectorIds, mapReady, routeMode, veinMode]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const features = graph
      ? Object.entries(oneDirection).flatMap(([id, dir]) => {
        const piece = graph.getPiece(id);
        if (!piece) return [];
        const points = dir === 1 ? piece.points : [...piece.points].reverse();
        return [lineFeature(points, { dir })];
      })
      : [];
    (map.getSource('one-direction') as maplibregl.GeoJSONSource | undefined)?.setData(collection(features));
    const markers = graph
      ? Object.entries(oneDirection).flatMap(([id, dir]) => {
        const piece = graph.getPiece(id);
        if (!piece) return [];
        const mid = piece.points[Math.floor(piece.points.length / 2)] ?? piece.points[0];
        const next = piece.points[Math.min(piece.points.length - 1, Math.floor(piece.points.length / 2) + 1)] ?? mid;
        const from = dir === 1 ? mid : next;
        const to = dir === 1 ? next : mid;
        const element = document.createElement('span');
        element.textContent = '▶';
        element.style.color = ONE_DIRECTION_COLOR;
        element.style.fontSize = '14px';
        element.style.textShadow = '0 0 2px #042f2e';
        element.setAttribute('role', 'img');
        element.setAttribute('aria-label', t('One-direction road', 'Väg i en riktning'));
        return [new maplibregl.Marker({
          element,
          rotationAlignment: 'map',
          rotation: bearing(from.lat, from.lon, to.lat, to.lon) - 90,
        }).setLngLat([mid.lon, mid.lat]).addTo(map)];
      })
      : [];
    return () => { markers.forEach((marker) => marker.remove()); };
  }, [graph, mapReady, oneDirection, t]);

  // Preview playback (same simulation as the driving app).
  const tour = built?.tour ?? null;
  useEffect(() => {
    if (routeMode === 'manual' && tour) resultRef.current?.scrollIntoView({ block: 'nearest' });
  }, [routeMode, tour]);
  const previewRoute = useMemo(
    () => (tour ? normalizeRoute(createSavedRoute('Preview', tour.points, { plowMode })) : null),
    [tour, plowMode],
  );
  const tourCumulative = useMemo(() => (tour ? buildCumulativeDistances(tour.points) : []), [tour]);
  const noop = useCallback(() => {}, []);
  const {
    isSimulating,
    simPosition,
    simAlongRouteM,
    startSimulation,
    stopSimulation,
    syncSimToDistance,
  } = useRouteSimulation({
    route: previewRoute,
    startIndex: 0,
    enabled: previewRoute !== null,
    paused: !isPlaying,
    skipBackupDemo: true,
    playbackSpeedMps: PREVIEW_BASE_MPS * PREVIEW_SPEEDS[speedIndex],
    bidirectionalProgress: true,
    onProgressUpdate: noop,
  });

  useEffect(() => {
    if (isPlaying && !isSimulating) startSimulation();
  }, [isPlaying, isSimulating, startSimulation]);

  useEffect(() => {
    if (!previewRoute) stopSimulation();
  }, [previewRoute, stopSimulation]);

  // Coverage: blue = not driven yet, green = driven once, yellow = driven twice.
  const currentArc = tour && isSimulating ? arcIndexAt(tour, tourCumulative, simAlongRouteM) : -1;

  useEffect(() => {
    const map = mapReady ? mapRef.current : null;
    const points = map?.getSource<maplibregl.GeoJSONSource>('selection-gaps');
    const lines = map?.getSource<maplibregl.GeoJSONSource>('selection-gap-lines');
    if (!points || !lines) return;
    let gaps: ReturnType<typeof shortRoadSelectionGaps> = [];
    if (graph && !isSimulating) {
      if (routeMode === 'manual') {
        if (manualArcs) gaps = shortRoadSelectionGaps(graph, manualSteps.map((step) => {
          const [from, to] = stepBounds(step);
          return { pieceId: step.pieceId, from, to };
        }));
      } else {
        // Planned red/white links are not omitted pickups — keep them out of gap marks.
        // Before build, only the user's selection is covered so tiny missed pieces stay marked.
        const ids = built
          ? new Set([...selected, ...mainRoad, ...connectorIds, ...(built.tour.connectorPieceIds ?? [])])
          : new Set([...selected, ...mainRoad]);
        gaps = shortRoadSelectionGaps(graph, [...ids].map((pieceId) => ({ pieceId, from: 0, to: 1 })));
      }
    }
    points.setData({
      type: 'FeatureCollection',
      features: gaps.map(({ center, lengthM }) => pointFeature(center, { lengthM })),
    });
    lines.setData(collection(gaps.map(({ points: gapPoints, lengthM }) =>
      lineFeature(gapPoints, { lengthM }))));
  }, [built, connectorIds, graph, isSimulating, mainRoad, manualArcs, manualSteps, mapReady, routeMode, selected]);
  const timesDriven = useMemo(
    () => (tour && currentArc >= 0 ? timesDrivenBefore(tour, currentArc) : new Map<number, number>()),
    [tour, currentArc],
  );

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const features = built && routeMode === 'auto'
      ? [...timesDriven].map(([index, count]) =>
          lineFeature(built.graph.pieces[index].points, { color: coverageColor(count) }),
        )
      : [];
    (map.getSource('coverage') as maplibregl.GeoJSONSource).setData(collection(features));
  }, [timesDriven, built, mapReady, routeMode]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    let features: ReturnType<typeof lineFeature>[] = [];
    if (routeMode === 'auto' && built && tour && isSimulating && currentArc >= 0 && currentArc < tour.arcs.length) {
      const piece = arcPiece(tour.arcs[currentArc]);
      const driven = partialArcPoints(tour, tourCumulative, currentArc, simAlongRouteM, simPosition);
      if (driven.length >= 2) {
        features = [lineFeature(driven, { color: coverageColor((timesDriven.get(piece) ?? 0) + 1) })];
      }
    }
    (map.getSource('partial') as maplibregl.GeoJSONSource).setData(collection(features));
    (map.getSource('vehicle') as maplibregl.GeoJSONSource).setData(
      pointCollection(isSimulating && simPosition ? simPosition : null),
    );
  }, [built, tour, tourCumulative, isSimulating, currentArc, simAlongRouteM, simPosition, timesDriven, mapReady, routeMode]);

  const handleBuild = useCallback(() => {
    if (!graph || planning) return;
    setExploreVersion(0);
    lastTourSigRef.current = null;
    void runBuild(graph, selected, startNode, true, { version: 0 });
  }, [graph, selected, mainRoad, startNode, runBuild, planning]);

  const handleNewVersion = useCallback(() => {
    if (!graph || planning || (selected.size === 0 && mainRoad.size === 0)) return;
    const next = exploreVersion + 1;
    setExploreVersion(next);
    void runBuild(graph, selected, startNode, true, {
      version: next,
      avoidSignature: lastTourSigRef.current ?? undefined,
    });
  }, [graph, selected, mainRoad, startNode, runBuild, planning, exploreVersion]);

  const handleClear = useCallback(() => {
    if (selected.size === 0 && mainRoad.size === 0 && edits.drawn.length === 0 && planAreas.length === 0
      && Object.keys(oneDirection).length === 0) return;
    if (!window.confirm(t('Clear all selected streets, drawn streets, and areas?',
      'Rensa alla valda gator, ritade gator och områden?'))) return;
      commit({
      edits: EMPTY_EDITS,
      graph: baseWays ? buildEditedGraph(baseWays, EMPTY_EDITS) : undefined,
      selected: new Set(),
      mainRoad: new Set(),
      connectorIds: new Set(),
      oneDirection: {},
      startNode: null,
      planAreas: [],
    });
    setNotice(null);
  }, [selected.size, mainRoad.size, edits.drawn.length, planAreas.length, oneDirection, baseWays, commit, t]);

  const applyGpxToEditor = useCallback(
    (
      routeNameFromFile: string,
      points: { lat: number; lon: number }[],
      metaText?: string,
    ) => {
      const g = stateRef.current.graph;
      if (!g) {
        pendingGpxRef.current = { name: routeNameFromFile, points, metaText };
        setNotice(t('Loading streets, then applying GPX…', 'Läser in gator och sedan GPX…'));
        return;
      }

      const meta = metaText ? extractSmartGpxMeta(metaText) : {};
      const { baseWays: base, edits: currentEdits } = stateRef.current;
      if (meta.manualSteps?.length) {
        const mode = meta.plowMode ?? stateRef.current.plowMode;
        const { selected: sel, mainRoad: main, connectorIds: links } = stateRef.current;
        const importedGraph = meta.editorEdits && base ? buildEditedGraph(base, meta.editorEdits) : g;
        const before = legacyGraph(base, meta.editorEdits ?? currentEdits, meta.streetGraphVersion);
        const steps = before ? remapManualRoute(before, importedGraph, meta.manualSteps, null)?.steps : meta.manualSteps;
        const tour = steps ? buildManualTour(
          graphForOneDirection(importedGraph, parseOneDirectionMarks(meta.oneDirection)), steps, mode) : null;
        if (!tour || !steps) {
          setNotice(t('This GPX has manual steps that no longer match the map.',
            'Den här GPX-filen har manuella steg som inte längre stämmer med kartan.'));
          return;
        }
        const importedMarks = parseOneDirectionMarks(meta.oneDirection);
        const remappedMarks = importedGraph !== g ? remapOneDirectionMarks(g, importedGraph, importedMarks) : importedMarks;
        if (importedGraph !== g) commit({ graph: importedGraph, edits: meta.editorEdits,
          selected: inheritSelection(g, importedGraph, sel), mainRoad: inheritSelection(g, importedGraph, main),
          connectorIds: inheritSelection(g, importedGraph, links), oneDirection: remappedMarks });
        else commit({ oneDirection: remappedMarks });
        setRouteMode('manual');
        setTool('drive');
        setPlowMode(mode);
        setName(routeNameFromFile);
        updateManual(steps, stepPoint(steps[0], 'start'));
        setBuilt({ tour, graph: importedGraph });
        const bounds = new maplibregl.LngLatBounds();
        tour.points.forEach(({ lat, lon }) => bounds.extend([lon, lat]));
        mapRef.current?.fitBounds(bounds, { padding: 60, maxZoom: 16 });
        return;
      }

      const before = legacyGraph(base, currentEdits, meta.streetGraphVersion);
      const resolveIds = (ids: string[] | undefined): string[] => {
        const migrated = migrateLegacyIds(ids ?? [], base ?? [], before ?? g);
        return before ? [...inheritSelection(before, g, new Set(migrated))]
          : migrated.filter((id) => Boolean(g.getPiece(id)));
      };

      let selectedList = resolveIds(meta.selectedIds);
      let connectorList = resolveIds(meta.connectorIds);
      let mainList = resolveIds(meta.mainRoadIds);
      let start = null as number | null;

      if (selectedList.length === 0) {
        const match = matchGpxToStreetSelection(g, points, 28, 8, meta.coverageSegments);
        selectedList = match.ids;
        if (connectorList.length === 0) connectorList = match.connectorIds;
        start = match.startNode;
      } else if (meta.selectedIds?.length) {
        // Prefer stored start from first selected piece endpoint nearest track start.
        const first = points[0];
        if (first) {
          let bestNode: number | null = null;
          let bestD = Infinity;
          for (const id of selectedList.slice(0, 40)) {
            const piece = g.getPiece(id);
            if (!piece) continue;
            for (const node of [piece.fromNode, piece.toNode]) {
              const c = g.nodeCoords.get(node)!;
              const d = Math.hypot(c.lat - first.lat, c.lon - first.lon);
              if (d < bestD) {
                bestD = d;
                bestNode = node;
              }
            }
          }
          start = bestNode;
        }
      }

      // Connectors must never be treated as bin-collection selection.
      const connectorSet = new Set(connectorList);
      selectedList = selectedList.filter((id) => !connectorSet.has(id));
      mainList = mainList.filter((id) => !connectorSet.has(id));
      const importVeinMode = meta.veinMode ?? (mainList.length ? 'manual' : 'auto');
      if (importVeinMode === 'auto' && mainList.length > 0) {
        const restored = restoreManualMainRoad(selectedList, mainList);
        selectedList = [...restored.selected];
        mainList = [];
      } else {
        selectedList = [...pickupWithoutMain(selectedList, mainList)];
      }

      if (selectedList.length === 0 && mainList.length === 0) {
        setNotice(t('Could not match that GPX to loaded streets. Check the municipality and try again.',
          'GPX-filen kunde inte matchas mot kartan. Kontrollera kommunen och försök igen.'));
        return;
      }

      commit({
        selected: new Set(selectedList),
        mainRoad: new Set(mainList),
        connectorIds: connectorSet,
        oneDirection: parseOneDirectionMarks(meta.oneDirection),
        startNode: start,
        planAreas: meta.planAreas ?? [],
      });
      setRouteMode('auto');
      setTool('select');
      if (meta.plowMode) setPlowMode(meta.plowMode);
      setVeinMode(importVeinMode);
      setName(routeNameFromFile);
      setBuilt(null);
      setIsPlaying(false);
      setNotice(t(`Loaded ${selectedList.length} segments and ${connectorSet.size} links. Check the selection before building.`,
        `Läste in ${selectedList.length} delsträckor och ${connectorSet.size} förbindelser. Kontrollera urvalet innan du bygger rutten.`));
      const map = mapRef.current;
      if (map && points.length > 0) {
        const bounds = points.reduce(
          (b, p) => b.extend([p.lon, p.lat]),
          new maplibregl.LngLatBounds([points[0].lon, points[0].lat], [points[0].lon, points[0].lat]),
        );
        map.fitBounds(bounds, { padding: 60, duration: 500, maxZoom: 16 });
      }
    },
    [commit, t, updateManual],
  );

  // Apply a queued GPX once streets finish loading.
  useEffect(() => {
    if (!graph || !pendingGpxRef.current) return;
    const pending = pendingGpxRef.current;
    pendingGpxRef.current = null;
    applyGpxToEditor(pending.name, pending.points, pending.metaText);
  }, [graph, applyGpxToEditor]);

  const handleUploadGpx = useCallback(
    async (file: File) => {
      try {
        const text = await file.text();
        const points = parseGpx(text);
        const routeNameFromFile = extractGpxName(text, file.name.replace(/\.gpx$/i, ''));
        const meta = extractSmartGpxMeta(text);
        const guessed = meta.serviceArea ?? guessServiceArea(points);
        if (!area) {
          if (!guessed) {
            setNotice(t('Choose Nacka or Tyresö first, then upload the GPX again.',
              'Välj Nacka eller Tyresö först och läs sedan in GPX-filen igen.'));
            return;
          }
          pendingGpxRef.current = { name: routeNameFromFile, points, metaText: text };
          setArea(guessed);
          setNotice(t('Loading streets for this GPX…', 'Läser in gator för den här GPX-filen…'));
          return;
        }
        if (guessed && guessed !== area) {
          const switchArea = window.confirm(
            t('The GPX belongs to another municipality. Switch and load it?',
              'GPX-filen hör till en annan kommun. Byta kommun och läsa in filen?'),
          );
          if (switchArea) {
            pendingGpxRef.current = { name: routeNameFromFile, points, metaText: text };
            setEdits(EMPTY_EDITS);
            setSelected(new Set());
            setMainRoad(new Set());
            setConnectorIds(new Set());
            setOneDirection({});
            setPlanAreas([]);
            setManualSteps([]);
            setManualStart(null);
            setStartNode(null);
            setUndoStack([]);
            setBuilt(null);
            setArea(guessed);
            setNotice(t('Switching municipality…', 'Byter kommun…'));
          }
          return;
        }
        applyGpxToEditor(routeNameFromFile, points, text);
      } catch (e) {
        setNotice(t('Failed to read GPX.', 'GPX-filen kunde inte läsas.'));
        console.warn(e);
      }
    },
    [area, applyGpxToEditor, t],
  );

  const routeName = name.trim() || t('New route', 'Ny rutt');

  const handlePlayPause = useCallback(() => {
    if (!isPlaying && previewRoute) {
      const endM = previewRoute.cumulativeDistances.at(-1) ?? 0;
      if (simAlongRouteM >= endM - 1) {
        syncSimToDistance(0);
      }
      if (!isSimulating) {
        startSimulation();
      }
    }
    setIsPlaying((v) => !v);
  }, [isPlaying, previewRoute, simAlongRouteM, syncSimToDistance, isSimulating, startSimulation]);

  const previewTotalM = previewRoute?.cumulativeDistances.at(-1) ?? 0;
  const handlePreviewScrub = useCallback(
    (distanceM: number) => {
      const clamped = Math.max(0, Math.min(previewTotalM, distanceM));
      setIsPlaying(false);
      if (!isSimulating) startSimulation();
      // Defer scrub so startSimulation's reset does not wipe the scrub position.
      requestAnimationFrame(() => syncSimToDistance(clamped));
    },
    [previewTotalM, isSimulating, startSimulation, syncSimToDistance],
  );

  const isLoadingStreets = Boolean(area && !graph && !loadError);
  const loadPercent =
    loadProgress.total > 0
      ? Math.min(100, Math.round((loadProgress.done / loadProgress.total) * 100))
      : 0;
  const loadingText = loadError
    ? t('Could not load streets. Check your connection.', 'Gatorna kunde inte läsas in. Kontrollera anslutningen.')
    : !area
      ? t('Choose a municipality to load its streets.', 'Välj en kommun för att läsa in gatorna.')
      : graph
        ? null
        : t('Loading streets…', 'Läser in gator…') +
          (loadProgress.total > 1 ? ` ${loadProgress.done}/${loadProgress.total}` : '');

  const toggleStartTool = () => {
    if (tool === 'start') {
      setTool(toolBeforeStartRef.current);
    } else {
      toolBeforeStartRef.current = tool;
      setTool('start');
    }
  };

  const toolHelp: Record<Tool, string> = {
    select: t('Click a segment or double-click to select the whole street.',
      'Klicka på en delsträcka eller dubbelklicka för att välja hela gatan.'),
    pen: t('Draw a missing street. Start or end the line on an existing street.',
      'Rita en gata som saknas. Börja eller sluta linjen på en befintlig gata.'),
    eraser: t('Drag over the part of a street you want to exclude.', 'Dra över den del av gatan som ska hoppas över.'),
    main: t('Click street segments to paint the pink main road. Painting replaces a blue selection. Double-click to mark a whole street.',
      'Klicka på delsträckor för att måla huvudvägen rosa. Målningen ersätter ett blått urval. Dubbelklicka för att markera hela gatan.'),
    oneway: t('Click a street to mark one driving direction. Click again to reverse, and once more to clear.',
      'Klicka på en gata för att markera en körriktning. Klicka igen för att vända och en gång till för att ta bort.'),
    area: t('Draw around a neighborhood. Reorder areas below.', 'Rita runt ett kvarter. Ändra ordning nedan.'),
    start: t('Click a selected street or drag the green start marker.',
      'Klicka på en vald gata eller dra den gröna startmarkören.'),
    drive: '',
  };

  const tools: Array<[Tool, string, string | null]> = [
    ['oneway', t('One direction', 'En riktning'), null],
    ['select', t('Select', 'Välj'), selectIcon],
    ['area', t('Area', 'Område'), areaIcon],
    ['pen', t('Pen', 'Penna'), penIcon],
    ['eraser', t('Eraser', 'Sudd'), eraserIcon],
  ];

  return (
    <div className="route-editor" lang={language}>
      <header className="route-creator-header">
        <svg className="route-creator-waves" viewBox="0 0 1280 72" preserveAspectRatio="none" aria-hidden="true">
          <path fill="var(--sr-navy)" d="M368 72C430 72 462 34 528 24C604 12 668 52 752 30C840 8 924 46 1016 22C1100 2 1192 18 1280 10V72Z" />
          <path fill="var(--sr-blue)" d="M456 72C514 72 542 16 612 12C690 8 748 50 834 28C922 6 1004 40 1096 18C1172 2 1232 12 1280 8V72Z" />
        </svg>
        <div className="route-creator-header-inner">
          <div className="route-creator-brand">
            {onBack ? (
              <button type="button" className="ui-nav-back" onClick={onBack}>
                <span aria-hidden="true">‹</span> {t('Home', 'Hem')}
              </button>
            ) : null}
            <div className="route-creator-banner">
              <h1>{APP_NAME}</h1>
              <p className="route-creator-banner-meta">
                {t(`Version: ${APP_VERSION} (${APP_VERSION_CODE})`, `Version: ${APP_VERSION} (${APP_VERSION_CODE})`)}
                {' · '}
                {t(`Build: ${APP_BUILD}`, `Bygge: ${APP_BUILD}`)}
              </p>
            </div>
          </div>
          <div className="route-creator-lang" role="group" aria-label={t('Language', 'Språk')}>
            <button type="button" className={language === 'sv' ? 'active' : ''} aria-pressed={language === 'sv'} onClick={() => setEditorLanguage('sv')}>SV</button>
            <button type="button" className={language === 'en' ? 'active' : ''} aria-pressed={language === 'en'} onClick={() => setEditorLanguage('en')}>EN</button>
          </div>
        </div>
      </header>

      <div className="route-editor-dock">
        <div className="route-creator-mode">
        <div className="ui-segmented ui-creator-mode" role="group" aria-label={t('Route creation mode', 'Läge för ruttskapande')}>
          {(['auto', 'manual'] as const).map((id) => (
            <button key={id} type="button" className={`${routeMode === id ? 'active' : ''}${id === 'manual' ? ' ui-manual-mode' : ''}`}
              aria-pressed={routeMode === id}
              onClick={() => {
                if (routeMode === id) return;
                setRouteMode(id);
                setTool(id === 'manual' ? 'drive' : 'select');
                invalidateBuild();
                setNotice(null);
              }}>
              {id === 'auto' ? t('Automatic', 'Automatisk') : t('Manual', 'Manuell')}
            </button>
          ))}
        </div>
      </div>
      <aside className="route-editor-panel" aria-label={routeMode === 'manual' ? t('Manual settings', 'Manuella inställningar')
        : t('Automatic settings', 'Automatiska inställningar')}>
        {routeMode === 'auto' && <button type="button" className="ui-button ui-button-tinted" onClick={() => setGuideOpen(true)}>
          {t('Watch automatic demo', 'Visa demo för automatisk rutt')}
        </button>}
        <section className="ui-section">
          <h2 className="ui-section-header">{t('Municipality', 'Kommun')}</h2>
          <div className="ui-segmented" aria-label={t('Municipality', 'Kommun')}>
            {(['nacka', 'tyreso'] as ServiceAreaId[]).map((id) => (
              <button
                key={id}
                type="button"
                className={area === id ? 'active' : ''}
                onClick={() => {
                  if (area === id) return;
                  setArea(id);
                  if (area === null) return;
                  setName('');
                  setEdits(EMPTY_EDITS);
                  setSelected(new Set());
                  setMainRoad(new Set());
                  setConnectorIds(new Set());
                  setOneDirection({});
                  setPlanAreas([]);
                  setManualSteps([]);
                  setManualStart(null);
                  setStartNode(null);
                  setUndoStack([]);
                  setNotice(null);
                  setIsPlaying(false);
                }}
              >
                {id === 'tyreso' ? 'Tyresö' : 'Nacka'}
              </button>
            ))}
          </div>
          <p className="ui-footnote">{t('Choose which streets to load.', 'Välj vilka gator som ska läsas in.')}</p>
        </section>

        {loadError && (
          <p className="route-editor-status is-error">{loadingText}</p>
        )}
        {!loadError && !area && loadingText && (
          <p className="route-editor-status">{loadingText}</p>
        )}
        {isLoadingStreets && (
          <div className="route-editor-load" role="status" aria-live="polite">
            <p className="route-editor-load-text">{loadingText}</p>
            <div
              className="route-editor-load-track"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={loadPercent}
            >
              <div
                className="route-editor-load-fill"
                style={{ width: `${Math.max(loadPercent, loadPercent === 0 ? 8 : loadPercent)}%` }}
              />
            </div>
          </div>
        )}

        {routeMode === 'manual' && (
          <section className="ui-section ui-manual-builder">
            <div className="ui-manual-heading">
              <h2 className="ui-section-header">{t('Build your route', 'Bygg din rutt')}</h2>
              <button type="button" className="ui-button ui-button-tinted" onClick={() => setGuideOpen(true)}>
                {t('Watch demo', 'Visa demo')}
              </button>
            </div>
            <div className="ui-panel-block">
            <div className="ui-segmented ui-editor-tools" role="group" aria-label={t('Manual tools', 'Manuella verktyg')}>
              <button type="button" className={tool === 'drive' ? 'active' : ''} aria-pressed={tool === 'drive'}
                onClick={() => { setTool('drive'); setNotice(null); }}>{t('Route points', 'Ruttpunkter')}</button>
              <button type="button" className={tool === 'pen' ? 'active' : ''} aria-pressed={tool === 'pen'}
                disabled={!graph} onClick={() => { setTool('pen'); setNotice(null); }}>
                <img src={penIcon} alt="" />{t('Pen', 'Penna')}
              </button>
              <button type="button" className={tool === 'oneway' ? 'active' : ''} aria-pressed={tool === 'oneway'}
                disabled={!graph} onClick={() => { setTool('oneway'); setNotice(null); }}>
                {t('One direction', 'En riktning')}
              </button>
            </div>
            </div>
            <details className="ui-instructions">
              <summary>{t('Instructions', 'Instruktioner')}</summary>
              <ol className="ui-manual-steps">
                <li aria-current={graph && tool === 'drive' && !manualStart ? 'step' : undefined}>
                  {t('Tap the street where you want to start.', 'Tryck på gatan där du vill börja.')}
                </li>
                <li aria-current={graph && tool === 'drive' && manualStart ? 'step' : undefined}>
                  {t('Tap your next point. Keep tapping to extend the route.', 'Tryck på nästa punkt. Fortsätt trycka för att förlänga rutten.')}
                </li>
                <li>{t('Preview, then save or download.', 'Förhandsvisa och spara eller ladda ner.')}</li>
              </ol>
              <p className="ui-footnote">{t('Route points: tap the street where you want to start, then keep tapping to extend the route. Tap both ends of a street to connect it in one go. The arrow shows the route’s end and direction.',
                'Ruttpunkter: tryck på gatan där du vill börja och fortsätt trycka för att förlänga rutten. Tryck vid gatans båda ändar för att ansluta hela gatan. Pilen visar ruttens slut och färdriktning.')}</p>
              <p className="ui-footnote">{t('Pen: draw the missing road. Start or end the line on an existing street to connect it.',
                'Penna: rita vägen som saknas. Börja eller sluta på en befintlig gata så att vägen ansluts.')}</p>
              <p className="ui-footnote">{toolHelp.oneway}</p>
              <p className="ui-footnote">{t('Hold the mouse wheel and drag to pan with any tool.',
                'Håll ned mushjulet och dra för att flytta kartan med valfritt verktyg.')}</p>
              <p className="ui-footnote">{t('Tap a street on the map. Try zooming in if the streets are close together.',
                'Tryck på en gata på kartan. Zooma in om gatorna ligger nära varandra.')}</p>
              <p className="ui-footnote">{t('This is the current point. Tap farther along the street.',
                'Det här är den aktuella punkten. Tryck längre fram på gatan.')}</p>
              <p className="ui-footnote">{t('No driveable connection. Try another point or check one-way streets.',
                'Ingen körbar förbindelse. Prova en annan punkt eller kontrollera enkelriktade gator.')}</p>
              <p className="ui-footnote">{t('Start or end the line on a street so it connects to the route.',
                'Börja eller sluta linjen på en gata så att den ansluter till rutten.')}</p>
              <p className="ui-footnote">{t('Road added. Tap a point to continue your route.',
                'Vägen har lagts till. Tryck på en punkt för att fortsätta rutten.')}</p>
              <p className="ui-footnote">{t('This road would change the existing route. Try connecting at a nearby junction.',
                'Vägen skulle ändra den befintliga rutten. Prova att ansluta vid en närliggande korsning.')}</p>
            </details>
            {manualStart && <p className="ui-footnote" aria-live="polite">
              {lastStep ? t(`Connections: ${manualSteps.filter((s) => s.endOfLeg !== false).length}`,
                `Anslutningar: ${manualSteps.filter((s) => s.endOfLeg !== false).length}`)
                : t('Start set', 'Starten är vald')}
            </p>}
            <div className="ui-panel-block ui-panel-actions">
            <div className="ui-manual-actions">
              <button type="button" className="ui-button ui-button-tinted" disabled={!returnLeg.length}
                onClick={() => updateManual([...manualSteps, ...returnLeg])}>
                {t('Retrace last leg', 'Kör tillbaka')}
              </button>
              <button type="button" className="ui-button ui-button-tinted" disabled={!manualStart && !manualSteps.length}
                onClick={undoManual}>{t('Undo', 'Ångra')}</button>
              <button type="button" className="ui-button ui-button-plain" disabled={!manualStart && !manualSteps.length}
                onClick={() => {
                  if (window.confirm(t('Clear this manual route?', 'Rensa den manuella rutten?'))) updateManual([], null);
                }}>{t('Clear route', 'Rensa rutten')}</button>
            </div>
            <button type="button" className="ui-button ui-button-filled"
              disabled={!graph || !manualSteps.length}
              onClick={() => {
                if (!graph) return;
                const tour = buildManualTour(graphForOneDirection(graph, oneDirection), manualSteps, plowMode);
                if (!tour) {
                  setNotice(t('A saved point no longer matches the map. Undo or clear the route.',
                    'En sparad punkt stämmer inte längre med kartan. Ångra eller rensa rutten.'));
                  return;
                }
                setBuilt({ tour, graph });
                setIsPlaying(false);
                setNotice(null);
              }}>{t('Preview route', 'Förhandsvisa rutten')}</button>
            </div>
            {notice && ![
              t('Tap a street on the map. Try zooming in if the streets are close together.',
                'Tryck på en gata på kartan. Zooma in om gatorna ligger nära varandra.'),
              t('This is the current point. Tap farther along the street.',
                'Det här är den aktuella punkten. Tryck längre fram på gatan.'),
              t('No driveable connection. Try another point or check one-way streets.',
                'Ingen körbar förbindelse. Prova en annan punkt eller kontrollera enkelriktade gator.'),
              t('Start or end the line on a street so it connects to the route.',
                'Börja eller sluta linjen på en gata så att den ansluter till rutten.'),
              t('This road would change the existing route. Try connecting at a nearby junction.',
                'Vägen skulle ändra den befintliga rutten. Prova att ansluta vid en närliggande korsning.'),
              t('Road added. Tap a point to continue your route.',
                'Vägen har lagts till. Tryck på en punkt för att fortsätta rutten.'),
            ].includes(notice) && <p className="ui-notice" role="status">{notice}</p>}
            <ul className="route-editor-legend ui-manual-legend">
              <li><span style={{ background: MANUAL_PATH_COLOR }} /> {t('One pass', 'En körning')}</li>
              <li><span style={{ background: MANUAL_REPEAT_COLOR }} /> {t('Two or more passes', 'Två körningar eller fler')}</li>
              <li><span style={{ background: ONE_DIRECTION_COLOR }} /> {t('One-direction road', 'Väg i en riktning')}</li>
              <li><span style={{
                background: GAP_COLOR, border: `2px solid ${GAP_STROKE_COLOR}`, borderRadius: '50%',
                width: 12, height: 12, boxShadow: `0 0 0 2px ${GAP_LINE_COLOR}`,
              }} />
                {t('Short unselected stretch', 'Kort ej vald sträcka')}</li>
            </ul>
          </section>
        )}

        <section className="ui-section">
          <h2 className="ui-section-header">{t('Truck type', 'Fordonstyp')}</h2>
          <div className="ui-segmented" aria-label={t('Truck type', 'Fordonstyp')}>
            <button
              type="button"
              className={plowMode === 'side' ? 'active' : ''}
              onClick={() => {
                if (plowMode === 'side') return;
                setPlowMode('side');
                setExploreVersion(0);
                lastTourSigRef.current = null;
                invalidateBuild();
                setNotice(null);
              }}
            >
              {t('Side-loader', 'Sidlastare')}
            </button>
            <button
              type="button"
              className={plowMode === 'back' ? 'active' : ''}
              onClick={() => {
                if (plowMode === 'back') return;
                setPlowMode('back');
                setExploreVersion(0);
                lastTourSigRef.current = null;
                invalidateBuild();
                setNotice(null);
              }}
            >
              {t('Back-loader', 'Baklastare')}
            </button>
          </div>
          {routeMode === 'auto' && <p className="ui-footnote">
            {plowMode === 'side'
              ? t('Side-loader collects on the right, with one pass in each direction.',
                'Sidlastaren hämtar på höger sida och kör en gång i vardera riktningen.')
              : t('Back-loader needs one pickup pass. Returning to the entry can require an extra drive.',
                'Baklastaren hämtar en gång per gata. Återfärden till infarten kan kräva en extra körning.')}
          </p>}
        </section>

        {routeMode === 'auto' && <section className="ui-section">
          <h2 className="ui-section-header">{t('Main road', 'Huvudväg')}</h2>
          <div className="ui-segmented" aria-label={t('Main road mode', 'Val av huvudväg')}>
            {(
              [
                ['auto', t('Auto', 'Auto')],
                ['manual', t('Manual', 'Manuell')],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                className={`${veinMode === id ? 'active' : ''}${id === 'manual' ? ' ui-pink-mode' : ''}`}
                aria-pressed={veinMode === id}
                onClick={() => {
                  setTool(id === 'manual' ? 'main' : 'select');
                  if (veinMode === id) return;
                  if (id === 'auto') {
                    const cur = stateRef.current;
                    if (cur.mainRoad.size > 0) {
                      const restored = restoreManualMainRoad(cur.selected, cur.mainRoad);
                      commit({ selected: restored.selected, mainRoad: restored.mainRoad });
                    } else {
                      invalidateBuild();
                    }
                  } else {
                    invalidateBuild();
                  }
                  setVeinMode(id);
                  setExploreVersion(0);
                  lastTourSigRef.current = null;
                  setNotice(null);
                }}
              >
                {label}
              </button>
            ))}
          </div>
          <p className="ui-footnote">
            {veinMode === 'auto'
              ? t('The planner chooses a main road inside each area.', 'Ruttplaneraren väljer en huvudväg i varje område.')
              : toolHelp.main}
          </p>
        </section>}

        <div className="ui-group">
          <input
            className="ui-field"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t('Route name', 'Ruttnamn')}
            aria-label={t('Route name', 'Ruttnamn')}
            disabled={!graph}
          />
          <button
            type="button"
            className="ui-button ui-button-tinted"
            onClick={() => openFilePicker((file) => void handleUploadGpx(file))}
          >
            {t('Upload GPX', 'Läs in GPX')}
          </button>
          <input
            ref={gpxInputRef}
            type="file"
            accept={Capacitor.isNativePlatform() ? undefined : '.gpx,application/gpx+xml'}
            style={{ display: 'none' }}
            onChange={(e) => handleFileChange(e, (file) => void handleUploadGpx(file))}
          />
        </div>

        {routeMode === 'auto' && <>
        <div className="ui-panel-block ui-panel-tools">
        <div className="ui-manual-heading">
          <h2 className="ui-section-header">{t('Map tools', 'Kartverktyg')}</h2>
        </div>
        <div className="ui-editor-tool-cluster" role="tablist" aria-label={t('Tool', 'Verktyg')}>
          {tools.map(([id, label, icon]) => (
            <button
              key={id}
              type="button"
              role="tab"
              data-tool={id}
              aria-selected={tool === id}
              className={tool === id ? 'active' : ''}
              onClick={() => setTool(id)}
              disabled={!graph}
            >
              {icon
                ? <img src={icon} alt="" />
                : <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M4 12h13" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
                    <path d="M13 6.5 20 12l-7 5.5" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>}
              <span>{label}</span>
            </button>
          ))}
        </div>
        </div>
        <p className="ui-footnote">
          {toolHelp[tool]}{' '}
          {t('Hold the mouse wheel and drag to pan.', 'Håll ned mushjulet och dra för att flytta kartan.')}
          {(tool === 'pen' || tool === 'eraser' || tool === 'area') &&
            t(' Hold Space and drag to pan, or switch tools on touch.',
              ' Håll mellanslag och dra för att flytta kartan, eller byt verktyg på pekskärm.')}
        </p>
        <AreaOrder areas={planAreas} onChange={(next) => commit({ planAreas: next })} t={t} />

        <div className="ui-group">
          <div className="ui-row">
            <span>{t('Selected', 'Valt')}</span>
            <span className="ui-row-value">
              {t(`${selected.size} segments`, `${selected.size} delsträckor`)}
              {mainRoad.size > 0 ? t(` · ${mainRoad.size} main`, ` · ${mainRoad.size} huvudväg`) : ''}
              {edits.drawn.length > 0 ? t(` · ${edits.drawn.length} drawn`, ` · ${edits.drawn.length} ritade`) : ''}
            </span>
          </div>
          <button
            type="button"
            className={tool === 'start' ? 'ui-row ui-row-button active' : 'ui-row ui-row-button'}
            onClick={toggleStartTool}
            disabled={!graph}
          >
            <span>{tool === 'start' ? t('Click the map…', 'Klicka på kartan…') : t('Set start', 'Ange start')}</span>
            <span className="ui-row-value">
              {startNode !== null ? t('Placed', 'Angiven') : t('Automatic', 'Automatisk')}
            </span>
          </button>
          <button type="button" className="ui-row ui-row-button" onClick={undo} disabled={undoStack.length === 0}>
            <span>{t('Undo', 'Ångra')}</span>
            <span className="ui-row-value">Ctrl+Z</span>
          </button>
          <button type="button" className="ui-row ui-row-button ui-row-danger" onClick={handleClear}>
            <span>{t('Clear all', 'Rensa allt')}</span>
          </button>
        </div>

        <div className="ui-panel-block ui-panel-actions">
        <button
          type="button"
          className="ui-button ui-button-filled"
          onClick={handleBuild}
          disabled={!graph || (selected.size === 0 && mainRoad.size === 0) || planning}
        >
          {planning
            ? t('Planning…', 'Planerar…')
            : built
              ? t('Rebuild route', 'Bygg om rutten')
              : plowMode === 'back'
                ? t('Build back-loader route', 'Bygg rutt för baklastare')
                : t('Build side-loader route', 'Bygg rutt för sidlastare')}
        </button>
        <button
          type="button"
          className="ui-button ui-button-tinted"
          onClick={handleNewVersion}
          disabled={!graph || (selected.size === 0 && mainRoad.size === 0) || planning}
        >
          {planning ? t('Planning…', 'Planerar…') : exploreVersion > 0
            ? t(`New version (${exploreVersion + 1})`, `Ny version (${exploreVersion + 1})`)
            : t('New version', 'Ny version')}
        </button>
        </div>
        <p className="ui-footnote">
          {t('New version tries a different main road. Side streets still follow Right → Straight → Left → Back.',
            'En ny version provar en annan huvudväg. Sidogator följer fortfarande Höger → Rakt fram → Vänster → Tillbaka.')}
        </p>
        </>}

        {planning && (
          <div className="route-editor-load" role="status" aria-live="polite">
            <p className="route-editor-load-text">{notice ?? t('Planning route…', 'Planerar rutten…')}</p>
            <div
              className="route-editor-load-track"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(planProgress * 100)}
            >
              <div
                className="route-editor-load-fill"
                style={{ width: `${Math.max(8, Math.round(planProgress * 100))}%` }}
              />
            </div>
          </div>
        )}

        {routeMode === 'auto' && !planning && notice && <p className="ui-notice">{notice}</p>}

        {tour && previewRoute && (
          <section className="route-editor-result" ref={resultRef}>
            <div className="ui-stats">
              <div>
                <span className="ui-stat-value">{(tour.lengthM / 1000).toFixed(1)}</span>
                <span className="ui-stat-label">km</span>
              </div>
              <div>
                <span className="ui-stat-value">{tour.uTurns}</span>
                <span className="ui-stat-label">{t('U-turns', 'Vändningar')}</span>
              </div>
              <div>
                <span className="ui-stat-value">
                  {formatIrlDriveTime(simAlongRouteM / DEFAULT_DRIVING_SPEED_MPS)}
                  <span className="ui-stat-split"> / </span>
                  {formatIrlDriveTime(tour.lengthM / DEFAULT_DRIVING_SPEED_MPS)}
                </span>
                <span className="ui-stat-label">{t('Drive time', 'Körtid')}</span>
              </div>
            </div>
            <div className="ui-inline">
              <button type="button" className="ui-button ui-button-tinted" onClick={handlePlayPause}>
                {isPlaying ? t('Pause', 'Pausa') : t('Play preview', 'Spela upp')}
              </button>
              <div className="ui-segmented ui-segmented-compact" aria-label={t('Preview speed', 'Uppspelningshastighet')}>
                {PREVIEW_SPEEDS.map((speed, i) => (
                  <button
                    key={speed}
                    type="button"
                    className={speedIndex === i ? 'active' : ''}
                    onClick={() => setSpeedIndex(i)}
                  >
                    {speed}×
                  </button>
                ))}
              </div>
            </div>
            <label className="route-editor-scrub">
              <span className="ui-footnote">
                {t('Preview', 'Förhandsvisning')} {previewTotalM > 0 ? `${Math.round((simAlongRouteM / previewTotalM) * 100)}%` : '0%'} · {t('Drive time', 'Körtid')} {formatIrlDriveTime(simAlongRouteM / DEFAULT_DRIVING_SPEED_MPS)} / {formatIrlDriveTime(previewTotalM / DEFAULT_DRIVING_SPEED_MPS)}
              </span>
              <input
                type="range"
                min={0}
                max={Math.max(1, Math.round(previewTotalM))}
                step={1}
                value={Math.round(Math.min(simAlongRouteM, previewTotalM))}
                onChange={(e) => handlePreviewScrub(Number(e.target.value))}
                aria-label={t('Preview progress', 'Position i förhandsvisning')}
              />
            </label>
            <button
              type="button"
              className="ui-button ui-button-filled"
              onClick={() => {
                const coverageSegments = built
                  ? buildCoverageFromTour(built.graph, tour)
                  : undefined;
                const exportConnectors = routeMode === 'manual' ? [] : [
                  ...new Set([
                    ...connectorIds,
                    ...(tour.connectorPieceIds ?? []),
                  ]),
                ];
                downloadGpx(routeName, tour.points, {
                  plowMode,
                  veinMode: routeMode === 'auto' ? veinMode : undefined,
                  coverageSegments,
                  selectedIds: routeMode === 'manual' ? [...new Set(manualSteps.map((step) => step.pieceId))]
                    : streetsForBuild(selected, mainRoad).filter((id) => !exportConnectors.includes(id)),
                  connectorIds: exportConnectors,
                  mainRoadIds: routeMode === 'auto' ? [...mainRoad] : undefined,
                  oneDirection,
                  planAreas: routeMode === 'auto' ? planAreas : undefined,
                  manualSteps: routeMode === 'manual' ? manualSteps : undefined,
                  editorEdits: routeMode === 'manual' && (edits.cuts.length || edits.drawn.length) ? edits : undefined,
                  serviceArea: area ?? undefined,
                  streetGraphVersion: baseWays?.some((way) => way.routingAddition) ? RAMP_GRAPH_VERSION : undefined,
                });
              }}
            >
              {t('Download GPX', 'Ladda ner GPX')}
            </button>
            <button
              type="button"
              className="ui-button ui-button-plain"
              onClick={() => {
                const coverageSegments = built
                  ? buildCoverageFromTour(built.graph, tour)
                  : undefined;
                onSaveRoute(
                  normalizeRoute(
                    createSavedRoute(routeName, tour.points, { plowMode, coverageSegments }),
                  ),
                );
              }}
            >
              {t('Save to my routes', 'Spara i mina rutter')}
            </button>
          </section>
        )}

        {routeMode === 'auto' && <ul className="route-editor-legend">
          <li><span style={{ background: COVERAGE_COLORS[0] }} /> {t('Not driven', 'Inte körd')}</li>
          <li><span style={{
            background: GAP_COLOR, border: `2px solid ${GAP_STROKE_COLOR}`, borderRadius: '50%',
            width: 12, height: 12, boxShadow: `0 0 0 2px ${GAP_LINE_COLOR}`,
          }} />
            {t('Short unselected stretch', 'Kort ej vald sträcka')}</li>
          <li><span style={{ background: COVERAGE_COLORS[1] }} /> {t('Driven once', 'Körd en gång')}</li>
          <li><span style={{ background: COVERAGE_COLORS[2] }} /> {t('Driven twice', 'Körd två gånger')}</li>
          <li><span style={{ background: MAIN_VEIN_COLOR }} /> {t('Main road', 'Huvudväg')}</li>
          <li><span style={{ background: ONE_DIRECTION_COLOR }} /> {t('One-direction road', 'Väg i en riktning')}</li>
          <li>
            <span
              style={{
                background: `repeating-linear-gradient(90deg, ${CONNECTOR_COLOR} 0 6px, ${CONNECTOR_CASING_COLOR} 6px 12px)`,
              }}
            />{' '}
            {t('Link only', 'Endast förbindelse')}
          </li>
          <li><span style={{ background: DRAWN_COLOR }} /> {t('Drawn', 'Ritad gata')}</li>
          <li><span style={{ background: '#b05050' }} /> {t('One-way', 'Enkelriktad')}</li>
        </ul>}
      </aside>
      </div>
      <div ref={containerRef} className="route-editor-map" />
      <footer className="route-creator-footer">
        <p>
          Street geometry is ©{' '}
          <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>
          , available under the Open Database License (ODbL).
          {' '}
          through-roads-v1.json is derived from the{' '}
          <a href="https://download.bbbike.org/osm/bbbike/Stockholm/">BBBike Stockholm extract</a>
          {' '}dated December 12, 2026.
        </p>
      </footer>
      {guideOpen && <RouteCreatorGuide key={routeMode} mode={routeMode} t={t} onClose={() => setGuideOpen(false)} />}
    </div>
  );
}
