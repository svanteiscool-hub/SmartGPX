import { angleDifference } from './geoUtils';
import { arcPiece, arcReverse, type RoadGraph } from './roadGraph';

interface Edge {
  arc: number;
  from: number;
  to: number;
  length: number;
}

interface Step {
  edge: number;
  end: number;
  forward: boolean;
}

export function turnRank(graph: RoadGraph, heading: number, arc: number, via?: number): number {
  if (via !== undefined && arc === arcReverse(via)) return 3;
  const delta = angleDifference(heading, graph.arcStartBearing(arc));
  if (Math.abs(delta) > 150) return 3;
  if (delta >= 25) return 0;
  return delta > -25 ? 1 : 2;
}

/** Separate each contact with the vein into a terminal leaf. The entry is the
 * only leaf where this circuit starts/ends; other contacts force a U-turn. */
export function collectPocket(
  graph: RoadGraph,
  root: number,
  allowed: ReadonlySet<number>,
  boundary: ReadonlySet<number>,
  entry?: number,
): Edge[] {
  const edges: Edge[] = [];
  const seen = new Set<number>();
  const vertices = new Map([[root, 0]]);
  let nextVertex = 1;
  const pending = [root];
  const add = (arc: number, from: number) => {
    const piece = arcPiece(arc);
    if (seen.has(piece) || !allowed.has(piece) || !graph.arcAllowed(arc)) return;
    seen.add(piece);
    const end = graph.arcEnd(arc);
    let to = vertices.get(end);
    if (boundary.has(end)) {
      to = nextVertex++;
    } else if (to === undefined) {
      to = nextVertex++;
      vertices.set(end, to);
      pending.push(end);
    }
    edges.push({ arc, from, to, length: graph.pieces[piece].lengthM });
  };
  for (let i = 0; i < pending.length; i++) {
    const node = pending[i];
    for (const arc of i === 0 && entry !== undefined ? [entry] : graph.outgoingArcs(node)) {
      add(arc, vertices.get(node)!);
    }
  }
  return edges;
}

export function planPocketCircuit(
  graph: RoadGraph,
  edges: Edge[],
  mode: 'side' | 'back',
  heading: number,
): number[] {
  if (edges.length === 0) return [];
  const reverseOk = edges.map((edge) => graph.arcAllowed(arcReverse(edge.arc)));
  const outgoing: Step[][] = [];
  const add = (from: number, step: Step) => (outgoing[from] ??= []).push(step);
  edges.forEach(({ from, to }, edge) => {
    add(from, { edge, end: to, forward: true });
    if (reverseOk[edge]) add(to, { edge, end: from, forward: false });
  });
  const backCopies = edges.map(() => 1);
  const sideCopies = edges.map((_, edge) => reverseOk[edge] ? [1, 1] : [1, 0]);

  if (mode === 'back') {
    // Pair odd junctions via short paths so the result can be driven as a loop.
    // For a tree each road necessarily needs a return; an even-degree loop
    // needs no extra passes. Nearest pairing is a heuristic on larger grids.
    const vertices = new Set(edges.flatMap((edge) => [edge.from, edge.to]));
    const undirectedTree = reverseOk.every(Boolean) && edges.length === vertices.size - 1;
    if (undirectedTree) {
      backCopies.fill(2);
    }
    const odd = new Set<number>();
    for (const vertex of vertices) {
      if ((outgoing[vertex]?.length ?? 0) % 2 !== 0 && !undirectedTree) odd.add(vertex);
    }
    while (odd.size > 0) {
      const start = odd.values().next().value!;
      odd.delete(start);
      const distance = new Map([[start, 0]]);
      const prev = new Map<number, { from: number; edge: number }>();
      const settled = new Set<number>();
      for (;;) {
        let vertex = -1;
        let best = Infinity;
        for (const [candidate, cost] of distance) {
          if (!settled.has(candidate) && cost < best) {
            vertex = candidate;
            best = cost;
          }
        }
        if (vertex < 0) throw new Error('Pocket is disconnected');
        if (odd.delete(vertex)) {
          while (vertex !== start) {
            const step = prev.get(vertex)!;
            backCopies[step.edge]++;
            vertex = step.from;
          }
          break;
        }
        settled.add(vertex);
        for (const step of outgoing[vertex] ?? []) {
          const cost = best + Math.max(0.01, edges[step.edge].length);
          if (cost < (distance.get(step.end) ?? Infinity)) {
            distance.set(step.end, cost);
            prev.set(step.end, { from: vertex, edge: step.edge });
          }
        }
      }
    }
    // Two extra copies of the same road cancel without changing parity or
    // connectivity; the original road always stays in the circuit.
    for (let i = 0; i < backCopies.length; i++) {
      backCopies[i] = 1 + ((backCopies[i] - 1) % 2);
    }
    for (let i = 0; i < reverseOk.length; i++) {
      if (!reverseOk[i]) backCopies[i] = 1;
    }
  }

  const counts = (step: Step) => mode === 'side' ? sideCopies[step.edge] : backCopies;
  const slot = (step: Step) => mode === 'side' ? Number(!step.forward) : step.edge;
  const arcOf = (step: Step) => step.forward ? edges[step.edge].arc : arcReverse(edges[step.edge].arc);
  let remaining = mode === 'side'
    ? sideCopies.reduce((sum, copies) => sum + copies[0] + copies[1], 0)
    : backCopies.reduce((a, b) => a + b, 0);
  // After taking an arc, the remaining degrees already allow an Euler trail
  // back to the root. Connectivity is the only additional condition needed.
  const connected = (start: number) => {
    const seen = new Set([start]);
    const pending = [start];
    for (let i = 0; i < pending.length; i++) {
      for (const step of outgoing[pending[i]] ?? []) {
        const left = mode === 'side'
          ? sideCopies[step.edge][0] + sideCopies[step.edge][1]
          : backCopies[step.edge];
        if (left > 0 && !seen.has(step.end)) {
          seen.add(step.end);
          pending.push(step.end);
        }
      }
    }
    return edges.every(({ from }, i) => seen.has(from) ||
      (mode === 'side' ? sideCopies[i][0] + sideCopies[i][1] === 0 : backCopies[i] === 0));
  };
  const result: number[] = [];
  let vertex = 0;
  while (remaining > 0) {
    const via = result.at(-1);
    const bearing = via === undefined ? heading : graph.arcEndBearing(via);
    const candidates = (outgoing[vertex] ?? [])
      .filter((step) => counts(step)[slot(step)] > 0 && graph.arcAllowed(arcOf(step)))
      .map((step) => ({ step, arc: arcOf(step), rank: turnRank(graph, bearing, arcOf(step), via) }))
      .sort((a, b) => a.rank - b.rank ||
        edges[a.step.edge].length - edges[b.step.edge].length || a.arc - b.arc);
    const chosen = candidates.find(({ step }) => {
      const copies = counts(step);
      const index = slot(step);
      copies[index]--;
      if (candidates.length === 1 || connected(step.end)) return true;
      copies[index]++;
      return false;
    });
    if (!chosen) throw new Error('Pocket has no closed traversal');
    result.push(chosen.arc);
    vertex = chosen.step.end;
    remaining--;
  }
  return result;
}

/** Cover a pocket that cannot close because some roads are one-direction. */
export function planOpenPocketWalk(
  graph: RoadGraph,
  edges: Edge[],
  mode: 'side' | 'back',
  heading: number,
): number[] {
  if (edges.length === 0) return [];
  const reverseOk = edges.map((edge) => graph.arcAllowed(arcReverse(edge.arc)));
  const remaining = edges.map((_, edge) => mode === 'side' ? (reverseOk[edge] ? 2 : 1) : (reverseOk[edge] ? 2 : 1));
  const outgoing: Array<Array<{ edge: number; reverse: boolean; end: number }>> = [];
  const add = (from: number, step: { edge: number; reverse: boolean; end: number }) =>
    (outgoing[from] ??= []).push(step);
  edges.forEach(({ from, to }, edge) => {
    add(from, { edge, reverse: false, end: to });
    if (reverseOk[edge]) add(to, { edge, reverse: true, end: from });
  });
  const arcOf = (step: { edge: number; reverse: boolean }) =>
    step.reverse ? arcReverse(edges[step.edge].arc) : edges[step.edge].arc;
  const result: number[] = [];
  let vertex = 0;
  let guard = 0;
  const left = () => remaining.reduce((sum, count) => sum + count, 0);
  while (left() > 0 && guard++ < edges.length * 8 + 8) {
    const via = result.at(-1);
    const bearing = via === undefined ? heading : graph.arcEndBearing(via);
    const local = (outgoing[vertex] ?? [])
      .filter((step) => remaining[step.edge] > 0 && graph.arcAllowed(arcOf(step)))
      .sort((a, b) => turnRank(graph, bearing, arcOf(a), via) - turnRank(graph, bearing, arcOf(b), via)
        || edges[a.edge].length - edges[b.edge].length);
    if (local[0]) {
      remaining[local[0].edge]--;
      result.push(arcOf(local[0]));
      vertex = local[0].end;
      continue;
    }
    const prev = new Map<number, { from: number; step: { edge: number; reverse: boolean; end: number } }>();
    const queue = [vertex];
    const seen = new Set([vertex]);
    let goal: number | undefined;
    for (let i = 0; i < queue.length && goal === undefined; i++) {
      for (const step of outgoing[queue[i]] ?? []) {
        if (!graph.arcAllowed(arcOf(step)) || seen.has(step.end)) continue;
        seen.add(step.end);
        prev.set(step.end, { from: queue[i], step });
        queue.push(step.end);
        if ((outgoing[step.end] ?? []).some((next) => remaining[next.edge] > 0 && graph.arcAllowed(arcOf(next)))) {
          goal = step.end;
          break;
        }
      }
    }
    if (goal === undefined) break;
    const path: Array<{ edge: number; reverse: boolean; end: number }> = [];
    for (let cur = goal; cur !== vertex; ) {
      const hop = prev.get(cur)!;
      path.push(hop.step);
      cur = hop.from;
    }
    path.reverse();
    for (const step of path) {
      if (remaining[step.edge] > 0) remaining[step.edge]--;
      result.push(arcOf(step));
      vertex = step.end;
    }
  }
  return result;
}
