import type { EditorPlanArea, ManualDriveStep, PlowMode, RouteCoverageSegment, VeinMode } from '../types';
import type { LatLon } from './roadGraph';
import type { EditorEdits } from './editorEdits';

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export interface GpxExportOptions {
  plowMode?: PlowMode;
  veinMode?: VeinMode;
  coverageSegments?: RouteCoverageSegment[];
  /** Selected bin-collection street piece ids (stable `${wayId}:${node}`). */
  selectedIds?: string[];
  /** Link-only connector piece ids — not for bin pickup. */
  connectorIds?: string[];
  /** User-painted main-vein piece ids. */
  mainRoadIds?: string[];
  oneDirection?: Record<string, 1 | -1>;
  /** Ordered Area-pen rings. */
  planAreas?: EditorPlanArea[];
  manualSteps?: ManualDriveStep[];
  editorEdits?: EditorEdits;
  serviceArea?: 'nacka' | 'tyreso';
  streetGraphVersion?: number;
}

/** GPX track without timestamps (keeps the app's time filter off). */
export function routeToGpx(name: string, points: LatLon[], options?: GpxExportOptions): string {
  const safeName = escapeXml(name);
  const trkpts = points
    .map((p) => `      <trkpt lat="${p.lat.toFixed(7)}" lon="${p.lon.toFixed(7)}"></trkpt>`)
    .join('\n');

  const meta: Record<string, unknown> = {};
  if (options?.plowMode) meta.plowMode = options.plowMode;
  if (options?.veinMode) meta.veinMode = options.veinMode;
  if (options?.coverageSegments?.length) meta.coverage = options.coverageSegments;
  if (options?.selectedIds?.length) meta.selectedIds = options.selectedIds;
  if (options?.connectorIds?.length) meta.connectorIds = options.connectorIds;
  if (options?.mainRoadIds?.length) meta.mainRoadIds = options.mainRoadIds;
  if (options?.oneDirection && Object.keys(options.oneDirection).length > 0) meta.oneDirection = options.oneDirection;
  if (options?.planAreas?.length) meta.planAreas = options.planAreas;
  if (options?.manualSteps?.length) meta.manualSteps = options.manualSteps;
  if (options?.editorEdits) meta.editorEdits = options.editorEdits;
  if (options?.serviceArea) meta.serviceArea = options.serviceArea;
  if (options?.streetGraphVersion) meta.streetGraphVersion = options.streetGraphVersion;
  const metaJson = Object.keys(meta).length > 0 ? JSON.stringify(meta) : null;
  const extensions = metaJson
    ? `  <extensions>
    <smartgpx:meta xmlns:smartgpx="https://smartgpx.app/ns">${escapeXml(metaJson)}</smartgpx:meta>
  </extensions>
`
    : '';

  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Smart Route GPX editor" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata>
    <name>${safeName}</name>
  </metadata>
${extensions}  <trk>
    <name>${safeName}</name>
    <trkseg>
${trkpts}
    </trkseg>
  </trk>
</gpx>
`;
}

export function downloadGpx(name: string, points: LatLon[], options?: GpxExportOptions): void {
  const blob = new Blob([routeToGpx(name, points, options)], { type: 'application/gpx+xml' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${name.trim().replace(/[\\/:*?"<>|]+/g, '_') || 'route'}.gpx`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
