import fs from 'fs';

let s = fs.readFileSync('src/components/RouteEditor.tsx', 'utf8');

if (!s.includes('PlanStyle')) {
  s = s.replace(
    "import type { PlowMode, SavedRoute } from '../types';",
    "import type { PlanStyle, PlowMode, SavedRoute } from '../types';\nimport { DEFAULT_DRIVING_SPEED_MPS } from '../lib/routeMatching';",
  );
}

if (!s.includes('formatIrlDriveTime')) {
  s = s.replace(
    "const TOUR_OUTLINE_COLOR = '#FF4060';",
    `const TOUR_OUTLINE_COLOR = '#FF4060';

function formatIrlDriveTime(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  if (h > 0) return \`\${h}:\${String(m).padStart(2, '0')}:\${String(sec).padStart(2, '0')}\`;
  return \`\${m}:\${String(sec).padStart(2, '0')}\`;
}`,
  );
}

s = s.replace(
  'plowMode?: PlowMode;\n  selected: string[];',
  'plowMode?: PlowMode;\n  planStyle?: PlanStyle;\n  selected: string[];',
);
s = s.replace(
  "plowMode: 'side',\n    selected: [],",
  "plowMode: 'side',\n    planStyle: 'auto',\n    selected: [],",
);

if (!s.includes('const [planStyle, setPlanStyle]')) {
  s = s.replace(
    "const [plowMode, setPlowMode] = useState<PlowMode>(initialDraft.plowMode ?? 'side');",
    "const [plowMode, setPlowMode] = useState<PlowMode>(initialDraft.plowMode ?? 'side');\n  const [planStyle, setPlanStyle] = useState<PlanStyle>(initialDraft.planStyle ?? 'auto');",
  );
}

s = s.replace(
  'stateRef = useRef({ edits, graph, selected, startNode, baseWays, area, plowMode });',
  'stateRef = useRef({ edits, graph, selected, startNode, baseWays, area, plowMode, planStyle });',
);
s = s.replace(
  'stateRef.current = { edits, graph, selected, startNode, baseWays, area, plowMode };',
  'stateRef.current = { edits, graph, selected, startNode, baseWays, area, plowMode, planStyle };',
);

// draft persist object — look for plowMode in the save effect payload
if (!s.includes('planStyle,\n      selected:')) {
  s = s.replace(
    /plowMode,\n(\s+)selected:/,
    'plowMode,\n$1planStyle,\n$1selected:',
  );
}
s = s.replace(
  '[name, plowMode, selected, startNode, edits, graph]',
  '[name, plowMode, planStyle, selected, startNode, edits, graph]',
);

s = s.replace(
  `await buildSingleCoverTourAsync(g, sel, start, (message, progress01) => {
                setNotice(message);
                setPlanProgress(progress01);
              })`,
  `await buildSingleCoverTourAsync(g, sel, start, (message, progress01) => {
                setNotice(message);
                setPlanProgress(progress01);
              }, planStyle)`,
);
s = s.replace(
  'const tour = buildDoubleCoverTour(g, sel, start);',
  'const tour = buildDoubleCoverTour(g, sel, start, planStyle);',
);
s = s.replace('[plowMode],\n  );', '[plowMode, planStyle],\n  );');

// Fix Sid / Bak classNames + footnotes + add plan style section
const brokenPlow = `        <section className="ui-section">
          <h2 className="ui-section-header">Plow mode</h2>
          <div className="ui-segmented" aria-label="Plow mode">
            <button
              type="button"
              className={plowMode === 'side'
              ? 'Sid-lastare: keep taking right turns when possible, and finish small sections before expanding.'
              : 'Bak-lastare: finish the right side of the main road first, keep as many one-pass (green) roads as possible, then move area by area.'}
              onClick={() => {
                if (plowMode === 'side') return;
                setPlowMode('side');
                setBuilt(null);
                setNotice(null);
                setIsPlaying(false);
              }}
            >
              Sid-lastare
            </button>
            <button
              type="button"
              className={plowMode === 'back' ? 'active' : ''}
              onClick={() => {
                if (plowMode === 'back') return;
                setPlowMode('back');
                setBuilt(null);
                setNotice(null);
                setIsPlaying(false);
              }}
            >
              Bak-lastare
            </button>
          </div>
          <p className="ui-footnote">
            {plowMode === 'side'
              ? 'Sid-lastare covers each selected two-way street both ways, preferring right/left turns over U-turns.'
              : 'Bak-lastare: finish small side streets first, keep the drive short, and only U-turn at dead ends when that is shorter than a detour.'}
          </p>
        </section>`;

const fixedPlow = `        <section className="ui-section">
          <h2 className="ui-section-header">Plow mode</h2>
          <div className="ui-segmented" aria-label="Plow mode">
            <button
              type="button"
              className={plowMode === 'side' ? 'active' : ''}
              onClick={() => {
                if (plowMode === 'side') return;
                setPlowMode('side');
                setBuilt(null);
                setNotice(null);
                setIsPlaying(false);
              }}
            >
              Sid-lastare
            </button>
            <button
              type="button"
              className={plowMode === 'back' ? 'active' : ''}
              onClick={() => {
                if (plowMode === 'back') return;
                setPlowMode('back');
                setBuilt(null);
                setNotice(null);
                setIsPlaying(false);
              }}
            >
              Bak-lastare
            </button>
          </div>
          <p className="ui-footnote">
            {plowMode === 'side'
              ? 'Sid-lastare covers each selected two-way street both ways.'
              : 'Bak-lastare covers each selected street once (back-loader).'}
          </p>
        </section>

        <section className="ui-section">
          <h2 className="ui-section-header">Plan style</h2>
          <div className="ui-segmented" aria-label="Plan style">
            {(
              [
                ['simple', 'Simple'],
                ['fast', 'Fast'],
                ['auto', 'Auto'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                className={planStyle === id ? 'active' : ''}
                onClick={() => {
                  if (planStyle === id) return;
                  setPlanStyle(id);
                  setBuilt(null);
                  setNotice(null);
                  setIsPlaying(false);
                }}
              >
                {label}
              </button>
            ))}
          </div>
          <p className="ui-footnote">
            {planStyle === 'simple'
              ? 'Simple: easiest to follow — finish one area, as few turns as possible. Time and road repeats do not matter.'
              : planStyle === 'fast'
                ? 'Fast: shortest drive time for the selected plow mode. Other trade-offs come second.'
                : 'Auto: finish map sections, maximize one-pass roads, keep U-turns low, and stay reasonably short.'}
          </p>
        </section>`;

if (!s.includes(brokenPlow)) {
  if (s.includes('Plan style')) {
    console.log('plow section already patched');
  } else {
    console.error('broken plow block not found — trying looser match');
    process.exit(1);
  }
} else {
  s = s.replace(brokenPlow, fixedPlow);
  console.log('plow + plan style UI ok');
}

// Timer in preview stats
const oldStats = `            <div className="ui-stats">
              <div>
                <span className="ui-stat-value">{(tour.lengthM / 1000).toFixed(1)}</span>
                <span className="ui-stat-label">km</span>
              </div>
              <div>
                <span className="ui-stat-value">{tour.uTurns}</span>
                <span className="ui-stat-label">U-turns</span>
              </div>
            </div>`;

const newStats = `            <div className="ui-stats">
              <div>
                <span className="ui-stat-value">{(tour.lengthM / 1000).toFixed(1)}</span>
                <span className="ui-stat-label">km</span>
              </div>
              <div>
                <span className="ui-stat-value">{tour.uTurns}</span>
                <span className="ui-stat-label">U-turns</span>
              </div>
              <div>
                <span className="ui-stat-value">
                  {formatIrlDriveTime(simAlongRouteM / DEFAULT_DRIVING_SPEED_MPS)}
                  <span className="ui-stat-split"> / </span>
                  {formatIrlDriveTime(tour.lengthM / DEFAULT_DRIVING_SPEED_MPS)}
                </span>
                <span className="ui-stat-label">IRL drive</span>
              </div>
            </div>`;

if (s.includes(oldStats) && !s.includes('IRL drive')) {
  s = s.replace(oldStats, newStats);
  console.log('timer stats ok');
} else if (s.includes('IRL drive')) {
  console.log('timer already present');
} else {
  console.error('stats block not found');
  process.exit(1);
}

// Scrub label: also show elapsed IRL next to percent
s = s.replace(
  `Preview {previewTotalM > 0 ? \`\${Math.round((simAlongRouteM / previewTotalM) * 100)}%\` : '0%'}`,
  `Preview {previewTotalM > 0 ? \`\${Math.round((simAlongRouteM / previewTotalM) * 100)}%\` : '0%'} · IRL {formatIrlDriveTime(simAlongRouteM / DEFAULT_DRIVING_SPEED_MPS)} / {formatIrlDriveTime(previewTotalM / DEFAULT_DRIVING_SPEED_MPS)}`,
);

fs.writeFileSync('src/components/RouteEditor.tsx', s);
console.log('RouteEditor done');
