import type { EditorPlanArea, ManualDriveStep, ManualRoadPoint } from '../types';

export function parsePlanAreas(raw: unknown): EditorPlanArea[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const parsed: EditorPlanArea[] = [];
  const ids = new Set<string>();
  const used = new Set<number>();
  for (const row of raw) {
    if (!row || typeof row !== 'object' || !Array.isArray(row.ring)) continue;
    const ring = row.ring.filter((point: { lat?: number; lon?: number } | null) =>
      point && Number.isFinite(point.lat) && Number.isFinite(point.lon) &&
      Math.abs(point.lat!) <= 90 && Math.abs(point.lon!) <= 180);
    if (ring.length < 3) continue;
    const id = typeof row.id === 'string' && row.id && !ids.has(row.id)
      ? row.id : crypto.randomUUID();
    ids.add(id);
    const number = Number.isSafeInteger(row.number) && row.number > 0 && !used.has(row.number)
      ? row.number as number : undefined;
    if (number !== undefined) used.add(number);
    parsed.push({ id, ring, number });
  }
  let next = 1;
  for (const area of parsed) {
    if (area.number !== undefined) continue;
    while (used.has(next)) next++;
    area.number = next++;
  }
  return parsed;
}

export function parseManualSteps(raw: unknown): ManualDriveStep[] | undefined {
  if (!Array.isArray(raw) || !raw.every((s) => s && typeof s.pieceId === 'string' &&
    typeof s.reverse === 'boolean' &&
    (s.from === undefined || isFraction(s.from)) && (s.to === undefined || isFraction(s.to)) &&
    (s.endOfLeg === undefined || typeof s.endOfLeg === 'boolean'))) return undefined;
  return raw.map(({ pieceId, reverse, from, to, endOfLeg }) => ({
    pieceId, reverse, ...(from === undefined ? {} : { from }), ...(to === undefined ? {} : { to }),
    ...(endOfLeg === undefined ? {} : { endOfLeg }),
  }));
}

function isFraction(value: unknown): value is number {
  return typeof value === 'number' && value >= 0 && value <= 1;
}

export function parseManualRoadPoint(raw: unknown): ManualRoadPoint | null {
  if (!raw || typeof raw !== 'object') return null;
  const { pieceId, fraction } = raw as Partial<ManualRoadPoint>;
  return typeof pieceId === 'string' && isFraction(fraction) ? { pieceId, fraction } : null;
}

const AREA_COLORS = ['#fb923c', '#38bdf8', '#a78bfa', '#facc15', '#2dd4bf', '#fb7185',
  '#a3e635', '#818cf8', '#f472b6', '#eab308', '#22d3ee', '#c084fc'];

export function areaColor(number: number): string {
  return AREA_COLORS[number - 1] ?? `hsl(${(number * 137.508) % 360}, 76%, 67%)`;
}

export function movePlanArea(areas: EditorPlanArea[], id: string, index: number): EditorPlanArea[] {
  const from = areas.findIndex((area) => area.id === id);
  if (from < 0 || from === index || index < 0 || index >= areas.length) return areas;
  const next = [...areas];
  next.splice(index, 0, ...next.splice(from, 1));
  return next;
}
