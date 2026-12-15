import type { RoutePoint } from '../types';
import { haversineDistance } from './geoUtils';
import { BACKSPACE_CHUNK_POINTS, normalizeSegmentLanes } from './editorRoadSnap';

/** Points closer than this continue the same stroke segment. */
export const SEGMENT_JOIN_M = 40;

/** Minimum spacing between user waypoints. */
export const MIN_WAYPOINT_STEP_M = 4;

/** Minimum spacing between freehand draw points. */
export const MIN_DRAW_STEP_M = 4;

export function findSegmentWaypointIndices(
  points: RoutePoint[],
  segmentStart: number,
  segmentEnd: number,
): number[] {
  const indices: number[] = [];
  for (let i = segmentStart; i < segmentEnd; i++) {
    if (i === segmentStart || points[i].isWaypoint) indices.push(i);
  }
  return indices;
}

function segmentUsesWaypoints(
  points: RoutePoint[],
  segmentStart: number,
  segmentEnd: number,
): boolean {
  for (let i = segmentStart; i < segmentEnd; i++) {
    if (points[i].isWaypoint) return true;
  }
  return false;
}

export function normalizeSegmentStarts(
  points: RoutePoint[],
  segmentStarts: number[] | undefined,
): number[] {
  if (points.length === 0) return [];
  const starts = (segmentStarts ?? [0]).filter(
    (index) => index >= 0 && index < points.length,
  );
  if (!starts.includes(0)) starts.unshift(0);
  return [...new Set(starts)].sort((a, b) => a - b);
}

export function normalizeSegmentTimes(
  points: RoutePoint[],
  segmentStarts: number[] | undefined,
  segmentTimes: number[] | undefined,
): number[] {
  const starts = normalizeSegmentStarts(points, segmentStarts);
  if (starts.length === 0) return [];

  const times = segmentTimes ?? [];
  return starts.map((startIndex, i) => {
    const fromTime = points[startIndex]?.time;
    const stored = times[i];
    if (stored !== undefined && Number.isFinite(stored)) return stored;
    if (fromTime !== undefined) return fromTime;
    return i;
  });
}

/** Monotonic draw timestamp — preserves stroke order even when points are added quickly. */
export function nextDrawPointTime(points: RoutePoint[], now = Date.now()): number {
  const lastTime = points.at(-1)?.time;
  if (lastTime === undefined) return now;
  return Math.max(now, lastTime + 1);
}

export function splitRouteSegments(
  points: RoutePoint[],
  segmentStarts: number[] | undefined,
): RoutePoint[][] {
  if (points.length === 0) return [];
  const starts = normalizeSegmentStarts(points, segmentStarts);
  const segments: RoutePoint[][] = [];
  for (let i = 0; i < starts.length; i++) {
    const from = starts[i];
    const to = i + 1 < starts.length ? starts[i + 1] : points.length;
    const slice = points.slice(from, to);
    if (slice.length >= 1) segments.push(slice);
  }
  return segments;
}

export function removeLastDrawSegment(
  points: RoutePoint[],
  segmentStarts: number[] | undefined,
  segmentTimes: number[] | undefined,
  segmentLanes: number[] | undefined,
): {
  points: RoutePoint[];
  segmentStarts: number[];
  segmentTimes: number[];
  segmentLanes: number[];
  routeStartPoint: RoutePoint | null;
} {
  const starts = normalizeSegmentStarts(points, segmentStarts);
  const times = normalizeSegmentTimes(points, starts, segmentTimes);
  const lanes = normalizeSegmentLanes(starts, segmentLanes);
  if (starts.length <= 1) {
    return {
      points: [],
      segmentStarts: [],
      segmentTimes: [],
      segmentLanes: [],
      routeStartPoint: null,
    };
  }

  const lastStart = starts[starts.length - 1];
  const newPoints = points.slice(0, lastStart);
  const newStarts = normalizeSegmentStarts(newPoints, starts.slice(0, -1));
  const newTimes = normalizeSegmentTimes(newPoints, newStarts, times.slice(0, -1));
  const newLanes = normalizeSegmentLanes(newStarts, lanes.slice(0, -1));
  const routeStartPoint = newPoints[0] ? { ...newPoints[0] } : null;

  return {
    points: newPoints,
    segmentStarts: newStarts,
    segmentTimes: newTimes,
    segmentLanes: newLanes,
    routeStartPoint,
  };
}

/** Remove trailing draw points first; only drops a whole line when its stroke is empty. */
export function removeLastDrawPortion(
  points: RoutePoint[],
  segmentStarts: number[] | undefined,
  segmentTimes: number[] | undefined,
  segmentLanes: number[] | undefined,
): {
  points: RoutePoint[];
  segmentStarts: number[];
  segmentTimes: number[];
  segmentLanes: number[];
  routeStartPoint: RoutePoint | null;
} {
  if (points.length === 0) {
    return {
      points: [],
      segmentStarts: [],
      segmentTimes: [],
      segmentLanes: [],
      routeStartPoint: null,
    };
  }

  const starts = normalizeSegmentStarts(points, segmentStarts);
  const times = normalizeSegmentTimes(points, starts, segmentTimes);
  const lanes = normalizeSegmentLanes(starts, segmentLanes);
  const lastStart = starts[starts.length - 1] ?? 0;
  const pointsInLastSegment = points.length - lastStart;
  const usesWaypoints = segmentUsesWaypoints(points, lastStart, points.length);

  if (usesWaypoints) {
    const waypointIndices = findSegmentWaypointIndices(
      points,
      lastStart,
      points.length,
    );

    if (waypointIndices.length >= 2) {
      const keepThrough = waypointIndices[waypointIndices.length - 2];
      const newPoints = points.slice(0, keepThrough + 1);
      return {
        points: newPoints,
        segmentStarts: normalizeSegmentStarts(newPoints, starts),
        segmentTimes: normalizeSegmentTimes(newPoints, starts, times),
        segmentLanes: normalizeSegmentLanes(starts, lanes),
        routeStartPoint: newPoints[0] ? { ...newPoints[0] } : null,
      };
    }

    if (waypointIndices.length === 1) {
      if (starts.length > 1) {
        return removeLastDrawSegment(points, segmentStarts, segmentTimes, segmentLanes);
      }
      return {
        points: [],
        segmentStarts: [],
        segmentTimes: [],
        segmentLanes: [],
        routeStartPoint: null,
      };
    }
  }

  if (pointsInLastSegment > 2) {
    const removeTo = Math.max(
      lastStart + 2,
      points.length - BACKSPACE_CHUNK_POINTS,
    );
    const newPoints = points.slice(0, removeTo);
    return {
      points: newPoints,
      segmentStarts: normalizeSegmentStarts(newPoints, starts),
      segmentTimes: normalizeSegmentTimes(newPoints, starts, times),
      segmentLanes: normalizeSegmentLanes(starts, lanes),
      routeStartPoint: newPoints[0] ? { ...newPoints[0] } : null,
    };
  }

  if (pointsInLastSegment > 1) {
    const newPoints = points.slice(0, -1);
    return {
      points: newPoints,
      segmentStarts: normalizeSegmentStarts(newPoints, starts),
      segmentTimes: normalizeSegmentTimes(newPoints, starts, times),
      segmentLanes: normalizeSegmentLanes(starts, lanes),
      routeStartPoint: newPoints[0] ? { ...newPoints[0] } : null,
    };
  }

  if (starts.length > 1) {
    return removeLastDrawSegment(points, segmentStarts, segmentTimes, segmentLanes);
  }

  if (points.length > 1) {
    const newPoints = points.slice(0, -1);
    return {
      points: newPoints,
      segmentStarts: [0],
      segmentTimes: normalizeSegmentTimes(newPoints, [0], times),
      segmentLanes: [lanes[0] ?? 0],
      routeStartPoint: newPoints[0] ? { ...newPoints[0] } : null,
    };
  }

  return {
    points: [],
    segmentStarts: [],
    segmentTimes: [],
    segmentLanes: [],
    routeStartPoint: null,
  };
}

export function buildSegmentAwareCumulativeDistances(
  points: RoutePoint[],
  segmentStarts: number[] | undefined,
): number[] {
  if (points.length === 0) return [];
  const jumpIndices = new Set(
    normalizeSegmentStarts(points, segmentStarts).filter((index) => index > 0),
  );

  const distances = [0];
  for (let i = 1; i < points.length; i++) {
    if (jumpIndices.has(i)) {
      distances.push(distances[i - 1]);
      continue;
    }
    distances.push(
      distances[i - 1] +
        haversineDistance(
          points[i - 1].lat,
          points[i - 1].lon,
          points[i].lat,
          points[i].lon,
        ),
    );
  }
  return distances;
}

/** Split a point list at pen-stroke jumps (zero-distance segment boundaries). */
export function splitPointsAtDrawJumps(
  points: RoutePoint[],
  cumulativeDistances: number[],
): RoutePoint[][] {
  if (points.length === 0) return [];
  const groups: RoutePoint[][] = [[{ ...points[0] }]];

  for (let i = 1; i < points.length; i++) {
    const jump =
      (cumulativeDistances[i] ?? 0) === (cumulativeDistances[i - 1] ?? 0);
    if (jump) {
      groups.push([{ ...points[i] }]);
    } else {
      groups[groups.length - 1].push({ ...points[i] });
    }
  }

  return groups;
}

export function buildDraftGeometry(
  points: RoutePoint[],
  segmentStarts: number[] | undefined,
  segmentTimes: number[] | undefined,
  segmentLanes: number[] | undefined,
  _routeStartPoint?: RoutePoint | null,
) {
  const normalizedStarts = normalizeSegmentStarts(points, segmentStarts);
  const normalizedTimes = normalizeSegmentTimes(points, normalizedStarts, segmentTimes);
  const normalizedLanes = normalizeSegmentLanes(normalizedStarts, segmentLanes);
  const cumulativeDistances = buildSegmentAwareCumulativeDistances(
    points,
    normalizedStarts,
  );
  const start = points[0]
    ? { lat: points[0].lat, lon: points[0].lon }
    : undefined;

  return {
    points,
    // Same geometry reference — avoid cloning every freehand point (was a major lag source).
    rawPoints: points,
    cumulativeDistances,
    rawCumulativeDistances: cumulativeDistances,
    drawSegmentStarts: normalizedStarts,
    drawSegmentTimes: normalizedTimes,
    drawSegmentLanes: normalizedLanes,
    // Always the first point of the line — not a separately pinned coordinate.
    routeStartPoint: start,
    hasTimestamps: points.some((p) => p.time !== undefined),
  };
}

export function shouldStartNewSegment(
  points: RoutePoint[],
  lat: number,
  lon: number,
  forceNewSegment: boolean,
): boolean {
  if (points.length === 0) return true;
  if (forceNewSegment) return true;
  const last = points[points.length - 1];
  return haversineDistance(last.lat, last.lon, lat, lon) > SEGMENT_JOIN_M;
}

function remapStartsAfterDelete(
  starts: number[],
  deleteFrom: number,
  deleteCount: number,
): number[] {
  if (deleteCount <= 0) return starts;
  const deleteTo = deleteFrom + deleteCount;
  const next: number[] = [];
  for (const s of starts) {
    if (s >= deleteFrom && s < deleteTo) continue;
    if (s >= deleteTo) next.push(s - deleteCount);
    else next.push(s);
  }
  if (!next.includes(0) && next.length > 0) next.unshift(0);
  return [...new Set(next)].sort((a, b) => a - b);
}

/**
 * Scissors: remove points strictly between two indices and open a segment
 * break so no chord is drawn across the hole.
 */
export function cutOpenGap(
  points: RoutePoint[],
  segmentStarts: number[] | undefined,
  segmentTimes: number[] | undefined,
  segmentLanes: number[] | undefined,
  indexA: number,
  indexB: number,
): {
  points: RoutePoint[];
  segmentStarts: number[];
  segmentTimes: number[];
  segmentLanes: number[];
  routeStartPoint: RoutePoint | null;
} | null {
  if (points.length < 3) return null;
  const lo = Math.min(indexA, indexB);
  const hi = Math.max(indexA, indexB);
  if (hi - lo < 2) return null;

  const starts = normalizeSegmentStarts(points, segmentStarts);
  const times = normalizeSegmentTimes(points, starts, segmentTimes);
  const lanes = normalizeSegmentLanes(starts, segmentLanes);

  const deleteFrom = lo + 1;
  const deleteCount = hi - lo - 1;
  const newPoints = [
    ...points.slice(0, deleteFrom),
    ...points.slice(hi).map((p) => ({ ...p })),
  ];
  let newStarts = remapStartsAfterDelete(starts, deleteFrom, deleteCount);
  // Open gap: second piece starts at the kept hi point (now at deleteFrom)
  if (deleteFrom < newPoints.length) {
    newStarts = normalizeSegmentStarts(newPoints, [...newStarts, deleteFrom]);
  } else {
    newStarts = normalizeSegmentStarts(newPoints, newStarts);
  }

  return {
    points: newPoints,
    segmentStarts: newStarts,
    segmentTimes: normalizeSegmentTimes(newPoints, newStarts, times),
    segmentLanes: normalizeSegmentLanes(newStarts, lanes),
    routeStartPoint: newPoints[0]
      ? { lat: newPoints[0].lat, lon: newPoints[0].lon }
      : null,
  };
}

/** Eraser: drop points within radius; open segment breaks across large leftover gaps. */
export function eraseNearPoint(
  points: RoutePoint[],
  segmentStarts: number[] | undefined,
  segmentTimes: number[] | undefined,
  segmentLanes: number[] | undefined,
  lat: number,
  lon: number,
  radiusM: number,
): {
  points: RoutePoint[];
  segmentStarts: number[];
  segmentTimes: number[];
  segmentLanes: number[];
  routeStartPoint: RoutePoint | null;
  removed: number;
} {
  if (points.length === 0) {
    return {
      points: [],
      segmentStarts: [],
      segmentTimes: [],
      segmentLanes: [],
      routeStartPoint: null,
      removed: 0,
    };
  }

  const starts = normalizeSegmentStarts(points, segmentStarts);
  const times = normalizeSegmentTimes(points, starts, segmentTimes);
  const lanes = normalizeSegmentLanes(starts, segmentLanes);

  const keepFlags = points.map(
    (p) => haversineDistance(p.lat, p.lon, lat, lon) > radiusM,
  );
  // Never erase the very first point of the whole route if it would empty it oddly
  if (points.length >= 2 && !keepFlags.some(Boolean)) {
    return {
      points: [...points],
      segmentStarts: starts,
      segmentTimes: times,
      segmentLanes: lanes,
      routeStartPoint: points[0]
        ? { lat: points[0].lat, lon: points[0].lon }
        : null,
      removed: 0,
    };
  }

  const newPoints: RoutePoint[] = [];
  const oldToNew = new Map<number, number>();
  for (let i = 0; i < points.length; i++) {
    if (!keepFlags[i]) continue;
    oldToNew.set(i, newPoints.length);
    newPoints.push({ ...points[i] });
  }

  const removed = points.length - newPoints.length;
  if (removed === 0) {
    return {
      points,
      segmentStarts: starts,
      segmentTimes: times,
      segmentLanes: lanes,
      routeStartPoint: points[0]
        ? { lat: points[0].lat, lon: points[0].lon }
        : null,
      removed: 0,
    };
  }

  let newStarts = starts
    .map((s) => oldToNew.get(s))
    .filter((s): s is number => s !== undefined);

  // Break wherever a large gap appears between kept neighbors
  for (let i = 1; i < newPoints.length; i++) {
    const gap = haversineDistance(
      newPoints[i - 1].lat,
      newPoints[i - 1].lon,
      newPoints[i].lat,
      newPoints[i].lon,
    );
    if (gap > SEGMENT_JOIN_M && !newStarts.includes(i)) {
      newStarts.push(i);
    }
  }

  newStarts = normalizeSegmentStarts(newPoints, newStarts);

  return {
    points: newPoints,
    segmentStarts: newStarts,
    segmentTimes: normalizeSegmentTimes(newPoints, newStarts, times),
    segmentLanes: normalizeSegmentLanes(newStarts, lanes),
    routeStartPoint: newPoints[0]
      ? { lat: newPoints[0].lat, lon: newPoints[0].lon }
      : null,
    removed,
  };
}

export type OpenEndHit = {
  /** Index of the endpoint in the points array */
  index: number;
  /** Insert strokes after this index (end of a piece) */
  insertAfter: number;
  /** Next segment start index to merge away when joining, or null */
  mergeSegmentStart: number | null;
};

/** Nearest open segment end useful for pen-joining a scissors gap. */
export function findNearestOpenEnd(
  points: RoutePoint[],
  segmentStarts: number[] | undefined,
  lat: number,
  lon: number,
  maxM: number,
): OpenEndHit | null {
  if (points.length === 0) return null;
  const starts = normalizeSegmentStarts(points, segmentStarts);
  const candidates: OpenEndHit[] = [];

  for (let i = 0; i < starts.length; i++) {
    const from = starts[i];
    const to = i + 1 < starts.length ? starts[i + 1] : points.length;
    const endIndex = to - 1;
    if (endIndex < from) continue;

    // End of this piece — good place to continue drawing toward the next piece
    if (i < starts.length - 1 || endIndex < points.length - 1) {
      candidates.push({
        index: endIndex,
        insertAfter: endIndex,
        mergeSegmentStart: i + 1 < starts.length ? starts[i + 1] : null,
      });
    }
    // Start of a later piece — allow joining from the other side
    if (i > 0) {
      candidates.push({
        index: from,
        insertAfter: from - 1,
        mergeSegmentStart: from,
      });
    }
  }

  // Always allow continuing from absolute route end *only if close enough*
  // (distance filter below). Do not treat far-away route end as a magnet.
  candidates.push({
    index: points.length - 1,
    insertAfter: points.length - 1,
    mergeSegmentStart: null,
  });

  let best: OpenEndHit | null = null;
  let bestD = Infinity;
  for (const c of candidates) {
    const p = points[c.index];
    if (!p) continue;
    const d = haversineDistance(p.lat, p.lon, lat, lon);
    if (d < bestD && d <= maxM) {
      bestD = d;
      best = c;
    }
  }
  return best;
}

/**
 * Attach a drawn tip to an explicit tap target on the route.
 * Drops points strictly between tip and target, snaps the join onto the
 * target coordinates, and clears segment breaks across that join.
 */
export function connectTipToTarget(
  points: RoutePoint[],
  segmentStarts: number[] | undefined,
  segmentTimes: number[] | undefined,
  segmentLanes: number[] | undefined,
  tipIndex: number,
  targetIndex: number,
): {
  points: RoutePoint[];
  segmentStarts: number[];
  segmentTimes: number[];
  segmentLanes: number[];
  routeStartPoint: RoutePoint | null;
} | null {
  if (points.length < 2) return null;
  if (
    tipIndex < 0 ||
    tipIndex >= points.length ||
    targetIndex < 0 ||
    targetIndex >= points.length
  ) {
    return null;
  }
  if (tipIndex === targetIndex) return null;

  const starts = normalizeSegmentStarts(points, segmentStarts);
  const times = normalizeSegmentTimes(points, starts, segmentTimes);
  const lanes = normalizeSegmentLanes(starts, segmentLanes);

  const lo = Math.min(tipIndex, targetIndex);
  const hi = Math.max(tipIndex, targetIndex);
  const tipIsLow = tipIndex < targetIndex;
  const target = points[targetIndex];
  const tipTime = points[tipIndex]?.time ?? nextDrawPointTime(points);

  const joined: RoutePoint = {
    lat: target.lat,
    lon: target.lon,
    ele: target.ele,
    osmWayId: target.osmWayId,
    time: tipTime,
  };

  let built: RoutePoint[];
  if (tipIsLow) {
    // Keep through tip (snapped to target), drop (tip+1..target), keep after target
    built = [
      ...points.slice(0, tipIndex).map((p) => ({ ...p })),
      { ...joined },
      ...points.slice(targetIndex + 1).map((p) => ({ ...p })),
    ];
  } else {
    // Keep through target as join, drop (target+1..tip), keep after tip
    built = [
      ...points.slice(0, targetIndex).map((p) => ({ ...p })),
      { ...joined },
      ...points.slice(tipIndex + 1).map((p) => ({ ...p })),
    ];
  }

  const deleteFrom = lo + 1;
  const deleteCount = hi - lo;
  let newStarts = remapStartsAfterDelete(starts, deleteFrom, deleteCount);
  const joinAt = tipIsLow ? tipIndex : targetIndex;
  newStarts = newStarts.filter((s) => s !== joinAt + 1);
  newStarts = normalizeSegmentStarts(built, newStarts);

  return {
    points: built,
    segmentStarts: newStarts,
    segmentTimes: normalizeSegmentTimes(built, newStarts, times),
    segmentLanes: normalizeSegmentLanes(newStarts, lanes),
    routeStartPoint: built[0]
      ? { lat: built[0].lat, lon: built[0].lon }
      : null,
  };
}
