import type { DoubleCoverTour } from './doubleCoverTour';
import { arcPiece, type RoadGraph } from './roadGraph';
import type { RouteCoverageRole, RouteCoverageSegment } from '../types';

/** Same colors as the editor legend. */
export const ROUTE_MARK_COLORS = {
  notDriven: '#3b82f6',
  cover: '#22c55e',
  repeat: '#F5C518',
  connector: '#e11d48',
  drawn: '#c084fc',
  oneway: '#b05050',
} as const;

export function coverageRoleColor(role: RouteCoverageRole): string {
  return ROUTE_MARK_COLORS[role];
}

/** Build static coverage marks for a finished editor tour (for GPX + main app). */
export function buildCoverageFromTour(
  graph: RoadGraph,
  tour: DoubleCoverTour,
): RouteCoverageSegment[] {
  const connector = new Set(tour.connectorPieceIds);
  const passCount = new Map<number, number>();
  const segments: RouteCoverageSegment[] = [];

  for (let i = 0; i < tour.arcs.length; i++) {
    const piece = graph.pieces[arcPiece(tour.arcs[i])];
    const nextPass = tour.manualPasses?.[i] ?? ((passCount.get(piece.index) ?? 0) + 1);
    passCount.set(piece.index, nextPass);

    let role: RouteCoverageRole;
    if (connector.has(piece.id)) role = 'connector';
    else if (tour.manualPasses && nextPass >= 2) role = 'repeat';
    else if (piece.custom) role = 'drawn';
    else if (piece.oneway !== 0) role = 'oneway';
    else if (nextPass >= 2) role = 'repeat';
    else role = 'cover';

    const startIndex = tour.arcStartIndex[i];
    const endIndex = tour.arcEndIndex[i];
    const prev = segments[segments.length - 1];
    if (prev && prev.role === role && prev.endIndex === startIndex) {
      prev.endIndex = endIndex;
    } else {
      segments.push({ startIndex, endIndex, role });
    }
  }

  return segments;
}

/** Split route points into colored groups for SVG / map drawing. */
export function coverageToPointGroups<T extends { lat: number; lon: number }>(
  points: T[],
  segments: RouteCoverageSegment[] | undefined,
): { groups: T[][]; colors: string[] } | null {
  if (!segments || segments.length === 0 || points.length < 2) return null;

  const groups: T[][] = [];
  const colors: string[] = [];
  for (const seg of segments) {
    const start = Math.max(0, Math.min(points.length - 1, seg.startIndex));
    const end = Math.max(start, Math.min(points.length - 1, seg.endIndex));
    if (end - start < 1) continue;
    groups.push(points.slice(start, end + 1));
    colors.push(coverageRoleColor(seg.role));
  }
  return groups.length > 0 ? { groups, colors } : null;
}
