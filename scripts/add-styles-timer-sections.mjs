import fs from 'fs';

// --- types ---
{
  let t = fs.readFileSync('src/types/index.ts', 'utf8');
  if (!t.includes("export type PlanStyle")) {
    t = t.replace(
      "export type PlowMode = 'side' | 'back';",
      `export type PlowMode = 'side' | 'back';

/** Route planner focus: easy-to-follow, fastest time, or balanced auto. */
export type PlanStyle = 'simple' | 'fast' | 'auto';`,
    );
    fs.writeFileSync('src/types/index.ts', t);
    console.log('types ok');
  }
}

// --- doubleCoverTour core helpers/scoring ---
{
  let d = fs.readFileSync('src/lib/doubleCoverTour.ts', 'utf8');
  d = d.replace(
    "import type { PlowMode } from '../types';",
    "import type { PlanStyle, PlowMode } from '../types';",
  );

  // Insert clustering + turn counting + new score after repeatMeters
  const oldScore = `function scoreBakPlan(graph: RoadGraph, tour: DoubleCoverTour): number {
  // 1) Maximize one-pass (green) → heavily punish repeats
  // 2) Prefer fewer U-turns and shorter overall drive
  return repeatMeters(graph, tour.arcs) * 12 + tour.uTurns * 180 + tour.lengthM;
}`;

  const newScore = `/** Link nearby selected streets into map "sections" (like circled neighborhoods). */
const SECTION_LINK_M = 170;

function pieceMid(graph: RoadGraph, pieceIndex: number): LatLon {
  const pts = graph.pieces[pieceIndex].points;
  return pts[Math.floor(pts.length / 2)] ?? pts[0];
}

function clusterSections(graph: RoadGraph, pieces: number[]): Map<number, number> {
  const parent = new Map<number, number>();
  const find = (a: number): number => {
    let r = a;
    while (parent.get(r) !== r) r = parent.get(r)!;
    let cur = a;
    while (cur !== r) {
      const next = parent.get(cur)!;
      parent.set(cur, r);
      cur = next;
    }
    return r;
  };
  const union = (a: number, b: number) => {
    parent.set(find(a), find(b));
  };
  for (const p of pieces) parent.set(p, p);

  // Share a node → same section.
  const atNode = new Map<number, number[]>();
  for (const p of pieces) {
    const piece = graph.pieces[p];
    for (const node of [piece.fromNode, piece.toNode]) {
      const list = atNode.get(node);
      if (list) list.push(p);
      else atNode.set(node, [p]);
    }
  }
  for (const list of atNode.values()) {
    for (let i = 1; i < list.length; i++) union(list[0], list[i]);
  }

  // Nearby midpoints → same section (forms the circled blobs).
  const mids = pieces.map((p) => ({ p, mid: pieceMid(graph, p) }));
  for (let i = 0; i < mids.length; i++) {
    for (let j = i + 1; j < mids.length; j++) {
      const d = haversineDistance(mids[i].mid.lat, mids[i].mid.lon, mids[j].mid.lat, mids[j].mid.lon);
      if (d <= SECTION_LINK_M) union(mids[i].p, mids[j].p);
    }
  }

  const out = new Map<number, number>();
  const roots = new Map<number, number>();
  let next = 0;
  for (const p of pieces) {
    const r = find(p);
    if (!roots.has(r)) roots.set(r, next++);
    out.set(p, roots.get(r)!);
  }
  return out;
}

/** Penalty for leaving a section while it still has unfinished streets. */
function unfinishedSectionLeavePenalty(
  arcs: number[],
  pieceSection: Map<number, number>,
  selectedPieces: number[],
): number {
  const remaining = new Map<number, number>();
  for (const p of selectedPieces) {
    const s = pieceSection.get(p);
    if (s === undefined) continue;
    remaining.set(s, (remaining.get(s) ?? 0) + 1);
  }
  const firstCovered = new Set<number>();
  let penalty = 0;
  let curSection: number | null = null;
  for (const arc of arcs) {
    const p = arcPiece(arc);
    const s = pieceSection.get(p);
    if (s === undefined) continue;
    if (curSection !== null && s !== curSection) {
      const left = remaining.get(curSection) ?? 0;
      if (left > 0) penalty += left * 6000;
    }
    curSection = s;
    if (!firstCovered.has(p)) {
      firstCovered.add(p);
      remaining.set(s, Math.max(0, (remaining.get(s) ?? 1) - 1));
    }
  }
  return penalty;
}

function nonStraightTurnCount(graph: RoadGraph, arcs: number[]): number {
  let n = 0;
  for (let i = 1; i < arcs.length; i++) {
    const kind = turnKind(graph, arcs[i - 1], arcs[i]);
    if (kind !== 'straight') n++;
  }
  return n;
}

function scoreBakPlan(
  graph: RoadGraph,
  tour: DoubleCoverTour,
  selectedPieces: number[],
  style: PlanStyle,
): number {
  const sections = clusterSections(graph, selectedPieces);
  const leave = unfinishedSectionLeavePenalty(tour.arcs, sections, selectedPieces);
  const repeats = repeatMeters(graph, tour.arcs);
  const turns = nonStraightTurnCount(graph, tour.arcs);

  if (style === 'simple') {
    // Easy to follow: finish sections, few turns; ignore time/repeats.
    return leave * 20000 + turns * 500 + tour.uTurns * 1200 + tour.lengthM * 0.01;
  }
  if (style === 'fast') {
    // Fastest finish time (~ length); light other pressures.
    return tour.lengthM + leave * 400 + tour.uTurns * 25 + repeats * 0.5;
  }
  // Auto: sections + one-pass green + u-turns + length + orderly turns.
  return leave * 12000 + repeats * 12 + tour.uTurns * 180 + tour.lengthM + turns * 35;
}

function sidLocalWeights(style: PlanStyle): {
  turn: number;
  spur: number;
  connector: number;
  length: number;
} {
  if (style === 'simple') return { turn: 25000, spur: 80, connector: 2, length: 0.005 };
  if (style === 'fast') return { turn: 200, spur: 40, connector: 800, length: 1.2 };
  return { turn: 10000, spur: 100, connector: 5, length: 0.01 };
}`;

  if (!d.includes(oldScore)) {
    console.error('scoreBakPlan block missing');
    process.exit(1);
  }
  d = d.replace(oldScore, newScore);

  // Update buildDoubleCoverTour signature and Hierholzer scoring
  d = d.replace(
    `export function buildDoubleCoverTour(
  graph: RoadGraph,
  selectedIds: Iterable<string>,
  requestedStartNode?: number | null,
): DoubleCoverTour | null {`,
    `export function buildDoubleCoverTour(
  graph: RoadGraph,
  selectedIds: Iterable<string>,
  requestedStartNode?: number | null,
  planStyle: PlanStyle = 'auto',
): DoubleCoverTour | null {`,
  );

  d = d.replace(
    `      const kind = top.via < 0 ? 'straight' : turnKind(graph, top.via, use.arc);
      const turnRank = kind === 'right' ? 0 : kind === 'straight' ? 1 : kind === 'left' ? 2 : 3;
      const end = graph.arcEnd(use.arc);
      const spurLeft = Math.max(0, remainingSelectedDegree(graph, end, rem) - 1);
      // Right turns until you can't; finish small sections (low spurLeft) next.
      const score =
        turnRank * 10000 +
        spurLeft * 100 +
        (use.connector ? 5 : 0) +
        graph.pieces[arcPiece(use.arc)].lengthM * 0.01;`,
    `      const kind = top.via < 0 ? 'straight' : turnKind(graph, top.via, use.arc);
      const turnRank = kind === 'right' ? 0 : kind === 'straight' ? 1 : kind === 'left' ? 2 : 3;
      const end = graph.arcEnd(use.arc);
      const spurLeft = Math.max(0, remainingSelectedDegree(graph, end, rem) - 1);
      const w = sidLocalWeights(planStyle);
      const score =
        turnRank * w.turn +
        spurLeft * w.spur +
        (use.connector ? w.connector : 0) +
        graph.pieces[arcPiece(use.arc)].lengthM * w.length;`,
  );

  // Update async bak signature + score calls
  d = d.replace(
    `export async function buildSingleCoverTourAsync(
  graph: RoadGraph,
  selectedIds: Iterable<string>,
  requestedStartNode?: number | null,
  onProgress?: TourBuildProgress,
): Promise<DoubleCoverTour | null> {`,
    `export async function buildSingleCoverTourAsync(
  graph: RoadGraph,
  selectedIds: Iterable<string>,
  requestedStartNode?: number | null,
  onProgress?: TourBuildProgress,
  planStyle: PlanStyle = 'auto',
): Promise<DoubleCoverTour | null> {`,
  );

  d = d.replace(
    /const score = scoreBakPlan\(graph, tour\);/g,
    'const score = scoreBakPlan(graph, tour, pieces, planStyle);',
  );

  d = d.replace(
    `export function buildSingleCoverTour(
  graph: RoadGraph,
  selectedIds: Iterable<string>,
  requestedStartNode?: number | null,
): DoubleCoverTour | null {`,
    `export function buildSingleCoverTour(
  graph: RoadGraph,
  selectedIds: Iterable<string>,
  requestedStartNode?: number | null,
  planStyle: PlanStyle = 'auto',
): DoubleCoverTour | null {`,
  );

  fs.writeFileSync('src/lib/doubleCoverTour.ts', d);
  console.log('doubleCoverTour ok');
}

console.log('core done');
