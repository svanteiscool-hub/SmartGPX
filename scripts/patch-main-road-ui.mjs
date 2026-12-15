import fs from 'fs';

const path = 'src/components/RouteEditor.tsx';
let s = fs.readFileSync(path, 'utf8');

// Draft + types
s = s.replace(
  `interface EditorDraft {
  version?: number;
  name: string;
  plowMode?: PlowMode;
  planStyle?: PlanStyle;
  selected: string[];
  startNode: number | null;
  edits: EditorEdits;
}`,
  `interface EditorDraft {
  version?: number;
  name: string;
  plowMode?: PlowMode;
  planStyle?: PlanStyle;
  selected: string[];
  mainRoad: string[];
  startNode: number | null;
  edits: EditorEdits;
}`,
);

s = s.replace(
  `interface Snapshot {
  edits: EditorEdits;
  selected: string[];
  startNode: number | null;
}

type Tool = 'select' | 'pen' | 'eraser' | 'start';`,
  `interface Snapshot {
  edits: EditorEdits;
  selected: string[];
  mainRoad: string[];
  startNode: number | null;
}

type Tool = 'select' | 'pen' | 'eraser' | 'main' | 'start';`,
);

s = s.replace(
  `    planStyle: 'auto',
    selected: [],
    startNode: null,
    edits: EMPTY_EDITS,`,
  `    planStyle: 'auto',
    selected: [],
    mainRoad: [],
    startNode: null,
    edits: EMPTY_EDITS,`,
);

if (!s.includes('const [mainRoad, setMainRoad]')) {
  s = s.replace(
    `const [selected, setSelected] = useState<Set<string>>(() => new Set(initialDraft.selected));
  const [startNode, setStartNode] = useState<number | null>(initialDraft.startNode);`,
    `const [selected, setSelected] = useState<Set<string>>(() => new Set(initialDraft.selected));
  const [mainRoad, setMainRoad] = useState<Set<string>>(
    () => new Set(initialDraft.mainRoad ?? []),
  );
  const [startNode, setStartNode] = useState<number | null>(initialDraft.startNode);`,
  );
}

s = s.replace(
  'stateRef = useRef({ edits, graph, selected, startNode, baseWays, area, plowMode, planStyle });',
  'stateRef = useRef({ edits, graph, selected, mainRoad, startNode, baseWays, area, plowMode, planStyle });',
);
s = s.replace(
  'stateRef.current = { edits, graph, selected, startNode, baseWays, area, plowMode, planStyle };',
  'stateRef.current = { edits, graph, selected, mainRoad, startNode, baseWays, area, plowMode, planStyle };',
);

s = s.replace(
  /selected: \[\.\.\.selected\],\n(\s+)startNode,/,
  'selected: [...selected],\n$1mainRoad: [...mainRoad],\n$1startNode,',
);
s = s.replace(
  '[name, plowMode, planStyle, selected, startNode, edits, graph]',
  '[name, plowMode, planStyle, selected, mainRoad, startNode, edits, graph]',
);

// commit / undo
s = s.replace(
  `    (next: { edits?: EditorEdits; graph?: RoadGraph; selected?: Set<string>; startNode?: number | null }) => {
      const cur = stateRef.current;
      setUndoStack((stack) =>
        [...stack, { edits: cur.edits, selected: [...cur.selected], startNode: cur.startNode }].slice(-MAX_UNDO),
      );
      if (next.edits) setEdits(next.edits);
      if (next.graph) setGraph(next.graph);
      if (next.selected) setSelected(next.selected);
      if (next.startNode !== undefined) setStartNode(next.startNode);`,
  `    (next: {
      edits?: EditorEdits;
      graph?: RoadGraph;
      selected?: Set<string>;
      mainRoad?: Set<string>;
      startNode?: number | null;
    }) => {
      const cur = stateRef.current;
      setUndoStack((stack) =>
        [
          ...stack,
          {
            edits: cur.edits,
            selected: [...cur.selected],
            mainRoad: [...cur.mainRoad],
            startNode: cur.startNode,
          },
        ].slice(-MAX_UNDO),
      );
      if (next.edits) setEdits(next.edits);
      if (next.graph) setGraph(next.graph);
      if (next.selected) setSelected(next.selected);
      if (next.mainRoad) setMainRoad(next.mainRoad);
      if (next.startNode !== undefined) setStartNode(next.startNode);`,
);

// undo restore - find setSelected(new Set(last.selected))
s = s.replace(
  `      setSelected(new Set(last.selected));
      setStartNode(last.startNode);`,
  `      setSelected(new Set(last.selected));
      setMainRoad(new Set(last.mainRoad ?? []));
      setStartNode(last.startNode);`,
);

// exploreOpts include manualVeinIds
s = s.replace(
  `      const exploreOpts: TourExploreOptions = {
        version: explore?.version ?? exploreVersion,
        avoidSignature: explore?.avoidSignature ?? undefined,
      };`,
  `      const exploreOpts: TourExploreOptions = {
        version: explore?.version ?? exploreVersion,
        avoidSignature: explore?.avoidSignature ?? undefined,
        manualVeinIds:
          explore?.manualVeinIds ??
          (mainRoad.size > 0 ? [...mainRoad] : undefined),
      };`,
);
s = s.replace(
  '[plowMode, planStyle, exploreVersion],',
  '[plowMode, planStyle, exploreVersion, mainRoad],',
);

// Click handlers for main tool
s = s.replace(
  `      if (toolRef.current !== 'select') return;

      const piece = g.nearestPiece(lat, lng, clickToleranceM(lat));
      if (!piece) return;
      if (piece.oneway !== 0) {
        setNotice(\`\${piece.name ?? 'This street'} is one-way, so it can't be driven in both directions.\`);
        return;
      }
      setNotice(null);
      const next = new Set(sel);
      if (next.has(piece.id)) next.delete(piece.id);
      else next.add(piece.id);
      commit({ selected: next });
    };

    const onDoubleClick = (e: maplibregl.MapMouseEvent) => {
      const { graph: g, selected: sel } = stateRef.current;
      if (!g || toolRef.current !== 'select') return;
      const piece = g.nearestPiece(e.lngLat.lat, e.lngLat.lng, clickToleranceM(e.lngLat.lat));
      if (!piece || piece.oneway !== 0) return;
      const next = new Set(sel);
      for (const p of wholeStreet(g, piece)) next.add(p.id);
      commit({ selected: next });
    };`,
  `      if (toolRef.current === 'main') {
        const piece = g.nearestPiece(lat, lng, clickToleranceM(lat));
        if (!piece) return;
        if (piece.oneway !== 0) {
          setNotice(\`\${piece.name ?? 'This street'} is one-way, so it can't be driven in both directions.\`);
          return;
        }
        setNotice(null);
        const { mainRoad: main } = stateRef.current;
        const nextSel = new Set(sel);
        const nextMain = new Set(main);
        if (nextMain.has(piece.id)) {
          nextMain.delete(piece.id);
        } else {
          nextSel.add(piece.id);
          nextMain.add(piece.id);
        }
        commit({ selected: nextSel, mainRoad: nextMain });
        setBuilt(null);
        return;
      }

      if (toolRef.current !== 'select') return;

      const piece = g.nearestPiece(lat, lng, clickToleranceM(lat));
      if (!piece) return;
      if (piece.oneway !== 0) {
        setNotice(\`\${piece.name ?? 'This street'} is one-way, so it can't be driven in both directions.\`);
        return;
      }
      setNotice(null);
      const next = new Set(sel);
      const { mainRoad: main } = stateRef.current;
      const nextMain = new Set(main);
      if (next.has(piece.id)) {
        next.delete(piece.id);
        nextMain.delete(piece.id);
      } else {
        next.add(piece.id);
      }
      commit({ selected: next, mainRoad: nextMain });
    };

    const onDoubleClick = (e: maplibregl.MapMouseEvent) => {
      const { graph: g, selected: sel, mainRoad: main } = stateRef.current;
      if (!g) return;
      const piece = g.nearestPiece(e.lngLat.lat, e.lngLat.lng, clickToleranceM(e.lngLat.lat));
      if (!piece || piece.oneway !== 0) return;
      if (toolRef.current === 'main') {
        const nextSel = new Set(sel);
        const nextMain = new Set(main);
        for (const p of wholeStreet(g, piece)) {
          nextSel.add(p.id);
          nextMain.add(p.id);
        }
        commit({ selected: nextSel, mainRoad: nextMain });
        setBuilt(null);
        return;
      }
      if (toolRef.current !== 'select') return;
      const next = new Set(sel);
      for (const p of wholeStreet(g, piece)) next.add(p.id);
      commit({ selected: next });
    };`,
);

// Selected layer: exclude main roads; vein layer: manual or built
s = s.replace(
  `    const features = graph
      ? [...selected]
          .map((id) => graph.getPiece(id))
          .filter((p): p is StreetPiece => p !== undefined)
          .map((p) => lineFeature(p.points))
      : [];
    (map.getSource('selected') as maplibregl.GeoJSONSource).setData(collection(features));
  }, [selected, graph, edits.drawn, mapReady]);`,
  `    const features = graph
      ? [...selected]
          .filter((id) => !mainRoad.has(id))
          .map((id) => graph.getPiece(id))
          .filter((p): p is StreetPiece => p !== undefined)
          .map((p) => lineFeature(p.points))
      : [];
    (map.getSource('selected') as maplibregl.GeoJSONSource).setData(collection(features));
  }, [selected, mainRoad, graph, edits.drawn, mapReady]);`,
);

s = s.replace(
  `    // Pink main vein — spine the plow always returns to.
    const veinFeatures =
      built && built.tour.veinArcs?.length
        ? built.tour.veinArcs.map((arc) => lineFeature(built.graph.arcPoints(arc)))
        : [];
    (map.getSource('vein') as maplibregl.GeoJSONSource | undefined)?.setData(
      collection(veinFeatures),
    );

    // Dotted tour outline follows each road arc (never straight-line jumps).
    // Selected streets stay blue until the preview car drives them.
    const markFeatures = built
      ? built.tour.arcs.map((arc) => lineFeature(built.graph.arcPoints(arc)))
      : [];
    (map.getSource('marks') as maplibregl.GeoJSONSource).setData(collection(markFeatures));
  }, [built, mapReady]);`,
  `    // Pink main vein only (manual paint and/or built spine). No red tour outline.
    let veinFeatures: ReturnType<typeof lineFeature>[] = [];
    if (built?.tour.veinArcs?.length) {
      veinFeatures = built.tour.veinArcs.map((arc) => lineFeature(built.graph.arcPoints(arc)));
    } else if (graph && mainRoad.size > 0) {
      veinFeatures = [...mainRoad]
        .map((id) => graph.getPiece(id))
        .filter((p): p is StreetPiece => p !== undefined)
        .map((p) => lineFeature(p.points));
    }
    (map.getSource('vein') as maplibregl.GeoJSONSource | undefined)?.setData(
      collection(veinFeatures),
    );
    (map.getSource('marks') as maplibregl.GeoJSONSource).setData(collection([]));
  }, [built, graph, mainRoad, mapReady]);`,
);

// Clear all
s = s.replace(
  `    if (!window.confirm('Clear all selected and drawn streets?')) return;
    commit({
      edits: baseWays ? { ...EMPTY_EDITS } : edits,
      graph: baseWays ? buildEditedGraph(baseWays, EMPTY_EDITS) : graph,
      selected: new Set(),
      startNode: null,
    });`,
  `    if (!window.confirm('Clear all selected and drawn streets?')) return;
    commit({
      edits: baseWays ? { ...EMPTY_EDITS } : edits,
      graph: baseWays ? buildEditedGraph(baseWays, EMPTY_EDITS) : graph,
      selected: new Set(),
      mainRoad: new Set(),
      startNode: null,
    });`,
);

// Tools
s = s.replace(
  `  const toolHelp: Record<Tool, string> = {
    select: 'Click a street to select it. Double-click selects the whole street. Drag the green marker to move the start.',
    pen: 'Drag to draw a street that is missing from the map. Start or end it on a street.',
    eraser: 'Drag over the part of a selected street that should not be driven.',
    start: 'Click a selected street where the route should start. You can also drag the green marker at any time.',
  };

  const tools: Array<[Tool, string]> = [
    ['select', 'Select'],
    ['pen', 'Pen'],
    ['eraser', 'Eraser'],
  ];`,
  `  const toolHelp: Record<Tool, string> = {
    select: 'Click a street to select it. Double-click selects the whole street. Drag the green marker to move the start.',
    pen: 'Drag to draw a street that is missing from the map. Start or end it on a street.',
    eraser: 'Drag over the part of a selected street that should not be driven.',
    main: 'Mark the pink main vein the plow follows and returns to. Double-click marks a whole street. Leave empty to auto-pick.',
    start: 'Click a selected street where the route should start. You can also drag the green marker at any time.',
  };

  const tools: Array<[Tool, string]> = [
    ['select', 'Select'],
    ['main', 'Main road'],
    ['pen', 'Pen'],
    ['eraser', 'Eraser'],
  ];`,
);

// Selected count row - show main road count
s = s.replace(
  `{selected.size} piece{selected.size === 1 ? '' : 's'}
              {edits.drawn.length > 0 ? \` · \${edits.drawn.length} drawn\` : ''}`,
  `{selected.size} piece{selected.size === 1 ? '' : 's'}
              {mainRoad.size > 0 ? \` · \${mainRoad.size} main\` : ''}
              {edits.drawn.length > 0 ? \` · \${edits.drawn.length} drawn\` : ''}`,
);

fs.writeFileSync(path, s);
console.log('main road UI patched');
