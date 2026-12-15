import fs from 'fs';

const path = 'src/lib/doubleCoverTour.ts';
let s = fs.readFileSync(path, 'utf8');

// --- Add exports after TourBuildProgress ---
if (!s.includes('TourExploreOptions')) {
  s = s.replace(
    'export type TourBuildProgress = (message: string, progress01: number) => void;',
    `export type TourBuildProgress = (message: string, progress01: number) => void;

/** Bump \`version\` (New version) to force a different approach to the same streets. */
export interface TourExploreOptions {
  version: number;
  /** Prefer a tour different from this arc signature when possible. */
  avoidSignature?: string;
}

export function tourSignature(tour: DoubleCoverTour): string {
  return tour.arcs.join(',');
}`,
  );
}

// Expand constants
s = s.replace(
  `const MIN_VEIN_CANDIDATES = 50;
const UTURN_SOFT_PENALTY_M = 90;

type TurnKind = 'right' | 'straight' | 'left' | 'uturn';`,
  `const MIN_VEIN_CANDIDATES = 40;
const UTURN_SOFT_PENALTY_M = 90;
const RANDOM_APPROACHES = 12;

type TurnKind = 'right' | 'straight' | 'left' | 'uturn';
type HandBias = 'right' | 'left';
type PickMode = 'spur' | 'contact' | 'random' | 'short';

type Rng = () => number;

function mulberry32(seed: number): Rng {
  let t = seed >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleInPlace<T>(arr: T[], rng: Rng): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

function turnRankFor(kind: TurnKind, hand: HandBias): number {
  if (hand === 'right') {
    return kind === 'right' ? 0 : kind === 'straight' ? 1 : kind === 'left' ? 2 : 3;
  }
  return kind === 'left' ? 0 : kind === 'straight' ? 1 : kind === 'right' ? 2 : 3;
}`,
);

// Replace pickSpurFirst with richer pickers + later bak builders rewrite marker
const pickStart = s.indexOf('/** Prefer finishing a small pocket (low degree ahead), then ordinary turns. */');
const finalizeStart = s.indexOf('function finalizeTour(');
if (pickStart < 0 || finalizeStart < 0) {
  console.error('markers missing', pickStart, finalizeStart);
  process.exit(1);
}

const newPickers = `/** Prefer finishing a small pocket (low degree ahead), then ordinary turns. */
function pickSpurFirst(
  graph: RoadGraph,
  viaArc: number,
  candidates: number[],
  remaining: ReadonlySet<number>,
  hand: HandBias = 'right',
): number {
  let best = candidates[0];
  let bestScore = Infinity;
  for (const arc of candidates) {
    const piece = graph.pieces[arcPiece(arc)];
    const end = graph.arcEnd(arc);
    const spurLeft = Math.max(0, remainingSelectedDegree(graph, end, remaining) - 1);
    const kind = viaArc < 0 ? 'straight' : turnKind(graph, viaArc, arc);
    const score = spurLeft * 1000 + turnRankFor(kind, hand) * 40 + piece.lengthM * 0.02;
    if (score < bestScore) {
      bestScore = score;
      best = arc;
    }
  }
  return best;
}

/** Dive into any new contacting road first (Simple): prefer branches that open more streets. */
function pickContactFirst(
  graph: RoadGraph,
  viaArc: number,
  candidates: number[],
  remaining: ReadonlySet<number>,
  hand: HandBias,
  rng?: Rng,
): number {
  let best = candidates[0];
  let bestScore = Infinity;
  for (const arc of candidates) {
    const end = graph.arcEnd(arc);
    // Prefer roads that still have more unfinished streets beyond them (stay in the area).
    const ahead = remainingSelectedDegree(graph, end, remaining);
    const kind = viaArc < 0 ? 'straight' : turnKind(graph, viaArc, arc);
    const jitter = rng ? rng() * 3 : 0;
    const score = -ahead * 5000 + turnRankFor(kind, hand) * 20 + jitter;
    if (score < bestScore) {
      bestScore = score;
      best = arc;
    }
  }
  return best;
}

function pickExit(
  graph: RoadGraph,
  viaArc: number,
  candidates: number[],
  remaining: ReadonlySet<number>,
  hand: HandBias,
  mode: PickMode,
  rng?: Rng,
): number {
  if (candidates.length === 1) return candidates[0];
  if (mode === 'random' && rng) {
    const ranked = [...candidates].sort((a, b) => {
      const ka = viaArc < 0 ? 'straight' : turnKind(graph, viaArc, a);
      const kb = viaArc < 0 ? 'straight' : turnKind(graph, viaArc, b);
      return turnRankFor(ka, hand) - turnRankFor(kb, hand);
    });
    // Prefer preferred-hand exits, then shuffle within that band.
    const topRank = turnRankFor(
      viaArc < 0 ? 'straight' : turnKind(graph, viaArc, ranked[0]),
      hand,
    );
    const band = ranked.filter((arc) => {
      const k = viaArc < 0 ? 'straight' : turnKind(graph, viaArc, arc);
      return turnRankFor(k, hand) === topRank;
    });
    return shuffleInPlace([...band], rng)[0];
  }
  if (mode === 'short') {
    let best = candidates[0];
    let bestScore = Infinity;
    for (const arc of candidates) {
      const kind = viaArc < 0 ? 'straight' : turnKind(graph, viaArc, arc);
      const score =
        graph.pieces[arcPiece(arc)].lengthM + turnRankFor(kind, hand) * 8 + (rng ? rng() : 0);
      if (score < bestScore) {
        bestScore = score;
        best = arc;
      }
    }
    return best;
  }
  if (mode === 'contact') return pickContactFirst(graph, viaArc, candidates, remaining, hand, rng);
  return pickSpurFirst(graph, viaArc, candidates, remaining, hand);
}

function preferHandPool(
  graph: RoadGraph,
  viaArc: number,
  local: number[],
  hand: HandBias,
): number[] {
  if (viaArc < 0 || local.length <= 1) return local;
  const preferred = local.filter((arc) => turnKind(graph, viaArc, arc) === hand);
  return preferred.length > 0 ? preferred : local;
}

`;

s = s.slice(0, pickStart) + newPickers + s.slice(finalizeStart);

fs.writeFileSync(path, s);
console.log('pickers patched, length', s.length);
