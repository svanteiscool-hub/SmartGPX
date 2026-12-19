import { inheritSelection } from './editorEdits';
import { arcPiece, type RoadGraph } from './roadGraph';

/** 1 = drive fromNode→toNode, -1 = drive toNode→fromNode. */
export type DriveDirection = 1 | -1;
export type OneDirectionMarks = Record<string, DriveDirection>;

export function parseOneDirectionMarks(raw: unknown): OneDirectionMarks {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const marks: OneDirectionMarks = {};
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (id && (value === 1 || value === -1)) marks[id] = value;
  }
  return marks;
}

export function cycleOneDirection(current: DriveDirection | undefined): DriveDirection | undefined {
  if (current === undefined) return 1;
  if (current === 1) return -1;
  return undefined;
}

export function remapOneDirectionMarks(
  oldGraph: RoadGraph,
  newGraph: RoadGraph,
  marks: OneDirectionMarks,
): OneDirectionMarks {
  const next: OneDirectionMarks = {};
  for (const [id, dir] of Object.entries(marks)) {
    for (const inherited of inheritSelection(oldGraph, newGraph, new Set([id]))) {
      next[inherited] = dir;
    }
  }
  return next;
}

/** Routing view of the street graph that refuses the forbidden direction. */
export function graphForOneDirection(graph: RoadGraph, marks: OneDirectionMarks): RoadGraph {
  if (Object.keys(marks).length === 0) return graph;
  const wrapped = Object.create(graph) as RoadGraph;
  wrapped.arcAllowed = (arc: number) => {
    if (!graph.arcAllowed(arc)) return false;
    const dir = marks[graph.pieces[arcPiece(arc)].id];
    if (!dir) return true;
    return dir === 1 ? (arc & 1) === 0 : (arc & 1) === 1;
  };
  return wrapped;
}
