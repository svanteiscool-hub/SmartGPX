/** A single coordinate along a GPX route */
export interface RoutePoint {
  lat: number;
  lon: number;
  ele?: number;
  /** Unix timestamp in milliseconds from GPX `<time>` if available */
  time?: number;
  /** OSM way id when editor snap matched a road */
  osmWayId?: number;
  /** User-placed waypoint in the route editor (not routed intermediate) */
  isWaypoint?: boolean;
}

export type PlowMode = 'side' | 'back';

/**
 * Legacy plan style (GPX / drafts). New builds use VeinMode + drawn areas.
 */
export type PlanStyle = 'area' | 'speed';

/** How the pink main vein inside each drawn area is chosen. */
export type VeinMode = 'auto' | 'manual';

/** Ordered lasso area for the RSLB planner. */
export interface EditorPlanArea {
  id: string;
  number?: number;
  ring: { lat: number; lon: number }[];
}

export interface ManualDriveStep {
  pieceId: string;
  reverse: boolean;
  /** Positions along the forward geometry (0–1); omitted for older full-street steps. */
  from?: number;
  to?: number;
  /** False for connecting segments before the user-picked endpoint. */
  endOfLeg?: boolean;
}

export interface ManualRoadPoint {
  pieceId: string;
  fraction: number;
}

/** Static route-mark roles from the editor (persisted in GPX). */
export type RouteCoverageRole = 'cover' | 'repeat' | 'connector' | 'drawn' | 'oneway';

export interface RouteCoverageSegment {
  startIndex: number;
  endIndex: number;
  role: RouteCoverageRole;
}

/** User-placed turn from the route editor — fixed map position with raw-route ordering. */
export interface ManualTurn {
  id: string;
  /** Map position on the route line */
  lat: number;
  lon: number;
  /** Nearest index on the raw GPX track (for loop ordering) */
  routeIndex: number;
  /** Along-route distance on raw track (meters) */
  cumulativeDistM: number;
  /** Playhead distance when the turn was placed — drag stays within 30 m of this */
  placedAtCumulativeDistM: number;
  direction: 'left' | 'right' | 'turn-around';
  createdAt: number;
}

/** A saved route stored in localStorage */
export interface SavedRoute {
  id: string;
  name: string;
  /** Display / navigation geometry — edited when available, else same as raw */
  points: RoutePoint[];
  /** Cumulative distance in meters from start to each point index */
  cumulativeDistances: number[];
  /** Original uploaded GPX — always kept for matching and loop ordering */
  rawPoints?: RoutePoint[];
  rawCumulativeDistances?: number[];
  /** True if GPX points included timestamps */
  hasTimestamps: boolean;
  createdAt: number;
  /** User-placed named stops along or near the route */
  stops?: RouteStop[];
  /** Stop IDs the driver has already reached this session */
  visitedStopIds?: string[];
  /** Manual turns from the editor — disables auto turn detection when set */
  manualTurns?: ManualTurn[];
  /** Saved from editor with manual turn instructions */
  isEditedVersion?: boolean;
  /** Route id this version was created from */
  parentRouteId?: string;
  /** Point indices where a new pen stroke started (drawn routes) */
  drawSegmentStarts?: number[];
  /** Unix ms when each pen stroke started — parallel to drawSegmentStarts */
  drawSegmentTimes?: number[];
  /** Parallel lane slot per pen stroke — parallel to drawSegmentStarts */
  drawSegmentLanes?: number[];
  /** First point of the route — defines travel origin / direction */
  routeStartPoint?: Pick<RoutePoint, 'lat' | 'lon'>;
  /** Editor route-build mode: side = both directions, back = one pass. */
  plowMode?: PlowMode;
  /** Colored drive marks from the editor (cover / repeat / connector / …). */
  coverageSegments?: RouteCoverageSegment[];
}

/** A named stop placed by the user on the map */
export interface RouteStop {
  id: string;
  name: string;
  lat: number;
  lon: number;
  /** Nearest route point index — used for arrival ordering */
  routeIndex: number;
  /** Along-route distance in meters from route start */
  cumulativeDistM: number;
  createdAt: number;
}

/** Detected turn along the route */
export interface TurnHint {
  index: number;
  direction: 'left' | 'right' | 'turn-around';
  /** Meters from progress index to the turn */
  distanceFromProgress: number;
  /** Turn angle in degrees */
  angle: number;
  /** Exact along-route distance at the maneuver (meters) */
  cumulativeDistM?: number;
}

export type RotationMode = 'north' | 'heading';

export type LookAheadMeters = 50 | 100 | 150 | 200 | 250 | 300 | 400 | 500;

export interface AppSettings {
  lookAheadMeters: LookAheadMeters;
  rotationMode: RotationMode;
  /** When false, show the full route instead of limited look-ahead */
  lookAheadEnabled: boolean;
  /** When false, turn and wrong-turn alert sounds are muted (map toggle) */
  soundsEnabled: boolean;
  /** When false, stop arrival (star) sound is not played */
  stopArrivalSoundEnabled: boolean;
}

export interface PersistedState {
  routes: SavedRoute[];
  activeRouteId: string | null;
  progressIndex: number;
  settings: AppSettings;
  lastScreen: Screen;
}

export interface GpsPosition {
  lat: number;
  lon: number;
  accuracy: number;
  heading: number | null;
  timestamp: number;
  /** Estimated speed in m/s when available */
  speedMps?: number;
}

export type Screen = 'home' | 'map' | 'settings' | 'editor';

export const LOOK_AHEAD_OPTIONS: LookAheadMeters[] = [
  50, 100, 150, 200, 250, 300, 400, 500,
];

export const DEFAULT_SETTINGS: AppSettings = {
  lookAheadMeters: 200,
  rotationMode: 'north',
  lookAheadEnabled: true,
  soundsEnabled: true,
  stopArrivalSoundEnabled: true,
};
