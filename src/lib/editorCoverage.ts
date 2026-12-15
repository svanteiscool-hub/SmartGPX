import type { DoubleCoverTour } from './doubleCoverTour';
import { arcPiece, type LatLon } from './roadGraph';

export const COVERAGE_COLORS = ['#3b82f6', '#22c55e', '#F5C518'] as const;

export function coverageColor(timesDriven: number): string {
  return COVERAGE_COLORS[Math.min(2, Math.max(0, timesDriven))];
}

/** Index of the arc being driven at `distM` (arcs.length when finished). */
export function arcIndexAt(tour: DoubleCoverTour, cumulative: number[], distM: number): number {
  let lo = 0;
  let hi = tour.arcs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cumulative[tour.arcEndIndex[mid]] <= distM) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** How many times each piece (by graph index) was fully driven before arc `k`. */
export function timesDrivenBefore(tour: DoubleCoverTour, k: number): Map<number, number> {
  const counts = new Map<number, number>();
  for (let i = 0; i < k && i < tour.arcs.length; i++) {
    const piece = arcPiece(tour.arcs[i]);
    counts.set(piece, (counts.get(piece) ?? 0) + 1);
  }
  return counts;
}

/** Driven part of arc `k`, from its start up to the vehicle. */
export function partialArcPoints(
  tour: DoubleCoverTour,
  cumulative: number[],
  k: number,
  distM: number,
  vehicle: LatLon | null,
): LatLon[] {
  if (k >= tour.arcs.length) return [];
  const start = tour.arcStartIndex[k];
  const end = tour.arcEndIndex[k];
  const out: LatLon[] = [];
  for (let i = start; i <= end && cumulative[i] <= distM; i++) out.push(tour.points[i]);
  if (vehicle && out.length > 0) out.push(vehicle);
  return out.length >= 2 ? out : [];
}
