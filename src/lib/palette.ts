/** SmartGPX brand palette (from design reference) */
export const PALETTE = {
  green: '#10F38D',
  pink: '#FF4060',
  navy: '#212332',
  blue: '#4C91F0',
  black: '#000000',
  white: '#FFFFFF',
} as const;

export const ROUTE_COLORS = {
  active: PALETTE.green,
  activeCasing: '#0a6b45',
  fullDim: '#3a9f78',
  tip: PALETTE.blue,
  traveled: '#F5C518',
  /** Dim cyan — lane slot +1 */
  lane1: '#4a9fc9',
  /** Dim orange — lane slot -1 */
  lane2: '#c9904a',
  lane3: '#9f78c9',
  lane4: '#78c99f',
} as const;

/** Stroke color for a parallel lane slot (0 = center / fullDim). */
export function getLaneStrokeColor(slot: number): string {
  if (slot <= 0) return ROUTE_COLORS.fullDim;
  const alternates = [
    ROUTE_COLORS.lane1,
    ROUTE_COLORS.lane2,
    ROUTE_COLORS.lane3,
    ROUTE_COLORS.lane4,
  ];
  return alternates[(slot - 1) % alternates.length];
}
