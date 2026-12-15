import fs from 'fs';

const path = 'src/components/RouteEditor.tsx';
let s = fs.readFileSync(path, 'utf8');

s = s.replace(
  `import {
  buildDoubleCoverTour,
  buildSingleCoverTourAsync,
  nearestSelectedNode,
  type DoubleCoverTour,
} from '../lib/doubleCoverTour';`,
  `import {
  buildDoubleCoverTour,
  buildSingleCoverTourAsync,
  nearestSelectedNode,
  tourSignature,
  type DoubleCoverTour,
  type TourExploreOptions,
} from '../lib/doubleCoverTour';`,
);

if (!s.includes('exploreVersion')) {
  s = s.replace(
    "const [planStyle, setPlanStyle] = useState<PlanStyle>(initialDraft.planStyle ?? 'auto');",
    `const [planStyle, setPlanStyle] = useState<PlanStyle>(initialDraft.planStyle ?? 'auto');
  const [exploreVersion, setExploreVersion] = useState(0);
  const lastTourSigRef = useRef<string | null>(null);`,
  );
}

// Rewrite runBuild to accept explore options
const oldRun = `  const runBuild = useCallback(
    async (g: RoadGraph, sel: ReadonlySet<string>, start: number | null, fitMap: boolean) => {
      setPlanning(true);
      setPlanProgress(0);
      setIsPlaying(false);
      setNotice(plowMode === 'back' ? 'Planning bak-lastare route…' : 'Planning sid-lastare route…');
      // Let the planning notice paint before heavy work.
      await new Promise((r) => setTimeout(r, 30));

      try {
        const result =
          plowMode === 'back'
            ? await buildSingleCoverTourAsync(g, sel, start, (message, progress01) => {
                setNotice(message);
                setPlanProgress(progress01);
              }, planStyle)
            : await (async () => {
                setPlanProgress(0.35);
                await new Promise((r) => setTimeout(r, 20));
                setNotice('Building both-direction cover…');
                setPlanProgress(0.7);
                await new Promise((r) => setTimeout(r, 20));
                const tour = buildDoubleCoverTour(g, sel, start, planStyle);
                setPlanProgress(1);
                return tour;
              })();

        if (!result) {
          setNotice('Select at least one street first.');
          return;
        }
        if (start === null) setStartNode(result.startNode);
        setBuilt({ tour: result, graph: g });
        const problems: string[] = [];
        if (result.connectorPieceIds.length > 0) {
          problems.push('Dashed orange streets were added to connect separate groups.');
        }
        if (result.unreachablePieceIds.length > 0) {
          problems.push(
            \`\${result.unreachablePieceIds.length} street piece(s) could not be reached and were left out.\`,
          );
        }
        if (plowMode === 'back' && result.connectorPieceIds.length > 0) {
          problems.push('Back-loader mode may repeat some streets only where a connector is needed.');
        }
        setNotice(problems.length > 0 ? problems.join(' ') : null);
        if (fitMap) {
          const bounds = new maplibregl.LngLatBounds();
          for (const p of result.points) bounds.extend([p.lon, p.lat]);
          mapRef.current?.fitBounds(bounds, { padding: 60, duration: 500 });
        }
      } finally {
        setPlanning(false);
        setPlanProgress(0);
      }
    },
    [plowMode, planStyle],
  );`;

const newRun = `  const runBuild = useCallback(
    async (
      g: RoadGraph,
      sel: ReadonlySet<string>,
      start: number | null,
      fitMap: boolean,
      explore?: TourExploreOptions,
    ) => {
      setPlanning(true);
      setPlanProgress(0);
      setIsPlaying(false);
      setNotice(plowMode === 'back' ? 'Planning bak-lastare route…' : 'Planning sid-lastare route…');
      await new Promise((r) => setTimeout(r, 30));

      const exploreOpts: TourExploreOptions = {
        version: explore?.version ?? exploreVersion,
        avoidSignature: explore?.avoidSignature ?? undefined,
      };

      try {
        const result =
          plowMode === 'back'
            ? await buildSingleCoverTourAsync(
                g,
                sel,
                start,
                (message, progress01) => {
                  setNotice(message);
                  setPlanProgress(progress01);
                },
                planStyle,
                exploreOpts,
              )
            : await (async () => {
                setPlanProgress(0.25);
                await new Promise((r) => setTimeout(r, 20));
                setNotice(
                  exploreOpts.version > 0
                    ? \`Trying sid-lastare version \${exploreOpts.version + 1}…\`
                    : 'Exploring both-direction covers…',
                );
                setPlanProgress(0.6);
                await new Promise((r) => setTimeout(r, 20));
                const tour = buildDoubleCoverTour(g, sel, start, planStyle, exploreOpts);
                setPlanProgress(1);
                return tour;
              })();

        if (!result) {
          setNotice('Select at least one street first.');
          return;
        }
        if (start === null) setStartNode(result.startNode);
        setBuilt({ tour: result, graph: g });
        lastTourSigRef.current = tourSignature(result);
        const problems: string[] = [];
        if (result.connectorPieceIds.length > 0) {
          problems.push('Dashed orange streets were added to connect separate groups.');
        }
        if (result.unreachablePieceIds.length > 0) {
          problems.push(
            \`\${result.unreachablePieceIds.length} street piece(s) could not be reached and were left out.\`,
          );
        }
        if (plowMode === 'back' && result.connectorPieceIds.length > 0) {
          problems.push('Back-loader mode may repeat some streets only where a connector is needed.');
        }
        if (exploreOpts.version > 0) {
          problems.push(\`Version \${exploreOpts.version + 1} — try New version again for another approach.\`);
        }
        setNotice(problems.length > 0 ? problems.join(' ') : null);
        if (fitMap) {
          const bounds = new maplibregl.LngLatBounds();
          for (const p of result.points) bounds.extend([p.lon, p.lat]);
          mapRef.current?.fitBounds(bounds, { padding: 60, duration: 500 });
        }
      } finally {
        setPlanning(false);
        setPlanProgress(0);
      }
    },
    [plowMode, planStyle, exploreVersion],
  );`;

if (!s.includes(oldRun)) {
  console.error('runBuild block not found');
  process.exit(1);
}
s = s.replace(oldRun, newRun);

// Reset explore version when style/mode changes
s = s.replace(
  `onClick={() => {
                if (plowMode === 'side') return;
                setPlowMode('side');
                setBuilt(null);
                setNotice(null);
                setIsPlaying(false);
              }}`,
  `onClick={() => {
                if (plowMode === 'side') return;
                setPlowMode('side');
                setExploreVersion(0);
                lastTourSigRef.current = null;
                setBuilt(null);
                setNotice(null);
                setIsPlaying(false);
              }}`,
);
s = s.replace(
  `onClick={() => {
                if (plowMode === 'back') return;
                setPlowMode('back');
                setBuilt(null);
                setNotice(null);
                setIsPlaying(false);
              }}`,
  `onClick={() => {
                if (plowMode === 'back') return;
                setPlowMode('back');
                setExploreVersion(0);
                lastTourSigRef.current = null;
                setBuilt(null);
                setNotice(null);
                setIsPlaying(false);
              }}`,
);
s = s.replace(
  `onClick={() => {
                  if (planStyle === id) return;
                  setPlanStyle(id);
                  setBuilt(null);
                  setNotice(null);
                  setIsPlaying(false);
                }}`,
  `onClick={() => {
                  if (planStyle === id) return;
                  setPlanStyle(id);
                  setExploreVersion(0);
                  lastTourSigRef.current = null;
                  setBuilt(null);
                  setNotice(null);
                  setIsPlaying(false);
                }}`,
);

// handleBuild + handleNewVersion
s = s.replace(
  `  const handleBuild = useCallback(() => {
    if (!graph || planning) return;
    void runBuild(graph, selected, startNode, true);
  }, [graph, selected, startNode, runBuild, planning]);`,
  `  const handleBuild = useCallback(() => {
    if (!graph || planning) return;
    setExploreVersion(0);
    lastTourSigRef.current = null;
    void runBuild(graph, selected, startNode, true, { version: 0 });
  }, [graph, selected, startNode, runBuild, planning]);

  const handleNewVersion = useCallback(() => {
    if (!graph || planning || selected.size === 0) return;
    const next = exploreVersion + 1;
    setExploreVersion(next);
    void runBuild(graph, selected, startNode, true, {
      version: next,
      avoidSignature: lastTourSigRef.current ?? undefined,
    });
  }, [graph, selected, startNode, runBuild, planning, exploreVersion]);`,
);

// Buttons UI
s = s.replace(
  `        <button
          type="button"
          className="ui-button ui-button-filled"
          onClick={handleBuild}
          disabled={!graph || selected.size === 0 || planning}
        >
          {planning
            ? 'Planning…'
            : built
              ? 'Rebuild route'
              : plowMode === 'back'
                ? 'Build back-loader route'
                : 'Build side-loader route'}
        </button>`,
  `        <button
          type="button"
          className="ui-button ui-button-filled"
          onClick={handleBuild}
          disabled={!graph || selected.size === 0 || planning}
        >
          {planning
            ? 'Planning…'
            : built
              ? 'Rebuild route'
              : plowMode === 'back'
                ? 'Build back-loader route'
                : 'Build side-loader route'}
        </button>
        <button
          type="button"
          className="ui-button ui-button-tinted"
          onClick={handleNewVersion}
          disabled={!graph || selected.size === 0 || planning}
        >
          {planning ? 'Planning…' : exploreVersion > 0 ? \`New version (\${exploreVersion + 1})\` : 'New version'}
        </button>
        <p className="ui-footnote">
          New version forces a different approach (e.g. left-first instead of right-first) so you can compare and pick the best.
        </p>`,
);

fs.writeFileSync(path, s);
console.log('RouteEditor UI patched');
