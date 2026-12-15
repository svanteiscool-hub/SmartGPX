import { buildCumulativeDistances } from '../src/lib/geoUtils.ts';
import { detectTurns } from '../src/lib/turnDetection.ts';

// Import scenario builders by exec test file logic
import { spawnSync } from 'node:child_process';

// Just run detectTurns with inline roundabout + check gradual curve ahead
const result = spawnSync('npx', ['tsx', 'scripts/test-turn-scenarios.mts'], { cwd: process.cwd(), encoding: 'utf8' });
console.log(result.stdout);
