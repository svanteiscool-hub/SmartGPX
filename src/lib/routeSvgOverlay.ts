import { Capacitor } from '@capacitor/core';
import type { ManualTurn, RoutePoint } from '../types';
import { simplifyForDisplay } from './mapRouteLayer';
import { ROUTE_COLORS } from './palette';
import { ROUTE_ACTIVE_STROKE_PX, ROUTE_FULL_STROKE_PX } from './routeStyle';
import {
  projectSimulationOutline,
  simulationLookAheadPaths,
  simulationPassPaths,
  SIMULATION_PASS_COLORS,
  type SimulationOutline,
} from './simulationOutline';
import { createTrackBounds, type TrackMap } from './trackMap';

/** Cap projected SVG vertices — Android WebView OOMs / blanks if we redraw thousands every frame. */
const SVG_MAX_POINTS = Capacitor.isNativePlatform() ? 280 : 2500;
const ROUTE_ACTIVE_GREEN = ROUTE_COLORS.active;
const ROUTE_TIP_BLUE = ROUTE_COLORS.tip;
const ACTIVE_TIP_FADE_RATIO = 0.3;

const TURN_DOT_COLORS: Record<ManualTurn['direction'], string> = {
  left: '#4C91F0',
  right: '#10F38D',
  'turn-around': '#FF8A3D',
};

function normalizePoint(p: RoutePoint): RoutePoint {
  const raw = p as RoutePoint & { lng?: number };
  return {
    lat: Number(p.lat),
    lon: Number(p.lon ?? raw.lng),
  };
}

/** Convert route points to an SVG path string using map projection */
export function pointsToSvgPath(map: TrackMap, points: RoutePoint[]): string {
  const buildPath = (pts: RoutePoint[]) => {
    const simplified = simplifyForDisplay(pts.map(normalizePoint), SVG_MAX_POINTS);
    const parts: string[] = [];
    let started = false;

    for (const point of simplified) {
      if (!Number.isFinite(point.lat) || !Number.isFinite(point.lon)) continue;

      const projected = map.project([point.lon, point.lat]);
      if (!Number.isFinite(projected.x) || !Number.isFinite(projected.y)) continue;

      parts.push(
        started
          ? `L ${projected.x.toFixed(1)} ${projected.y.toFixed(1)}`
          : `M ${projected.x.toFixed(1)} ${projected.y.toFixed(1)}`,
      );
      started = true;
    }

    return parts.join(' ');
  };

  const path = buildPath(points);
  if (path) return path;

  const swapped = points.map((p) => {
    const n = normalizePoint(p);
    return { lat: n.lon, lon: n.lat };
  });
  return buildPath(swapped);
}

export interface SvgRouteLayers {
  fullGroup: SVGGElement;
  traveledPath: SVGPathElement;
  activePath: SVGPathElement;
  activePathTip: SVGPathElement;
  tipGradient: SVGLinearGradientElement;
}

function createFullPathElement(): SVGPathElement {
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke-width', String(ROUTE_FULL_STROKE_PX));
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  path.setAttribute('opacity', '0.5');
  return path;
}

export function getSvgRouteLayers(svg: SVGSVGElement): SvgRouteLayers {
  let fullGroup = svg.querySelector('#route-svg-full-group') as SVGGElement | null;
  let traveledPath = svg.querySelector('#route-svg-traveled') as SVGPathElement | null;
  let activePath = svg.querySelector('#route-svg-active') as SVGPathElement | null;
  let activePathTip = svg.querySelector('#route-svg-active-tip') as SVGPathElement | null;
  let tipGradient = svg.querySelector('#route-active-tip-gradient') as SVGLinearGradientElement | null;

  if (!fullGroup || !traveledPath || !activePath || !activePathTip || !tipGradient) {
    svg.innerHTML = `
      <defs>
        <linearGradient id="route-active-tip-gradient" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stop-color="${ROUTE_ACTIVE_GREEN}" />
          <stop offset="100%" stop-color="${ROUTE_TIP_BLUE}" />
        </linearGradient>
      </defs>
      <g id="route-svg-full-group"></g>
      <path id="route-svg-traveled" fill="none" stroke="${ROUTE_COLORS.traveled}" stroke-width="${ROUTE_FULL_STROKE_PX}"
            stroke-linecap="round" stroke-linejoin="round" opacity="0.85" />
      <path id="route-svg-active" fill="none" stroke="${ROUTE_ACTIVE_GREEN}" stroke-width="${ROUTE_ACTIVE_STROKE_PX}"
            stroke-linecap="round" stroke-linejoin="round" />
      <path id="route-svg-active-tip" fill="none" stroke="url(#route-active-tip-gradient)" stroke-width="${ROUTE_ACTIVE_STROKE_PX}"
            stroke-linecap="round" stroke-linejoin="round" />
    `;
    fullGroup = svg.querySelector('#route-svg-full-group') as SVGGElement;
    traveledPath = svg.querySelector('#route-svg-traveled') as SVGPathElement;
    activePath = svg.querySelector('#route-svg-active') as SVGPathElement;
    activePathTip = svg.querySelector('#route-svg-active-tip') as SVGPathElement;
    tipGradient = svg.querySelector('#route-active-tip-gradient') as SVGLinearGradientElement;
  }

  return { fullGroup, traveledPath, activePath, activePathTip, tipGradient };
}

function applyActivePathTipFade(
  activePath: SVGPathElement,
  activePathTip: SVGPathElement,
  tipGradient: SVGLinearGradientElement,
) {
  const len = activePath.getTotalLength();
  if (!Number.isFinite(len) || len <= 0) {
    activePath.removeAttribute('stroke-dasharray');
    activePathTip.setAttribute('d', '');
    activePathTip.style.display = 'none';
    return;
  }

  const tipLen = len * ACTIVE_TIP_FADE_RATIO;
  const bodyLen = len - tipLen;

  activePath.setAttribute('stroke-dasharray', `${bodyLen} ${tipLen}`);
  activePath.removeAttribute('stroke-dashoffset');

  activePathTip.setAttribute(
    'stroke-dasharray',
    `${tipLen} ${bodyLen}`,
  );
  activePathTip.setAttribute('stroke-dashoffset', String(-bodyLen));

  const fadeStart = activePath.getPointAtLength(bodyLen);
  const fadeEnd = activePath.getPointAtLength(len);
  tipGradient.setAttribute('x1', String(fadeStart.x));
  tipGradient.setAttribute('y1', String(fadeStart.y));
  tipGradient.setAttribute('x2', String(fadeEnd.x));
  tipGradient.setAttribute('y2', String(fadeEnd.y));

  activePathTip.style.display = 'block';
}

export function resizeRouteSvg(map: TrackMap, svg: SVGSVGElement): void {
  const { clientWidth: w, clientHeight: h } = map.getContainer();
  svg.setAttribute('width', String(w));
  svg.setAttribute('height', String(h));
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
}

export interface SvgRouteUpdate {
  fullPoints: RoutePoint[];
  activePoints: RoutePoint[];
  showFullBackground: boolean;
  /** Draw each group separately — skips connector lines between pen strokes */
  fullPointGroups?: RoutePoint[][];
  /** Per-group stroke colors (parallel to fullPointGroups) */
  fullPointGroupColors?: string[];
  activePointGroups?: RoutePoint[][];
  /** Per-group stroke colors for active segments (parallel to activePointGroups) */
  activePointGroupColors?: string[];
  /** Portion already traveled (behind GPS) */
  traveledPoints?: RoutePoint[];
  traveledPointGroups?: RoutePoint[][];
  /** Direction markers drawn in the same SVG projection as the route (no zoom drift). */
  turnDots?: ManualTurn[];
  onTurnDotClick?: (turnId: string) => void;
}

function createActivePathElement(stroke: string, width = ROUTE_ACTIVE_STROKE_PX): SVGPathElement {
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', stroke);
  path.setAttribute('stroke-width', String(width));
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  return path;
}

function ensureActiveGroupPaths(
  svg: SVGSVGElement,
  count: number,
): SVGPathElement[] {
  let activeGroup = svg.querySelector('#route-svg-active-group') as SVGGElement | null;
  if (!activeGroup) {
    activeGroup = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    activeGroup.setAttribute('id', 'route-svg-active-group');
    const traveled = svg.querySelector('#route-svg-traveled');
    if (traveled?.nextSibling) {
      svg.insertBefore(activeGroup, traveled.nextSibling);
    } else {
      svg.appendChild(activeGroup);
    }
  }

  const existing = [...activeGroup.querySelectorAll('path')] as SVGPathElement[];
  while (existing.length < count) {
    activeGroup.appendChild(createActivePathElement(ROUTE_ACTIVE_GREEN));
    existing.push(activeGroup.lastElementChild as SVGPathElement);
  }
  while (existing.length > count) {
    activeGroup.removeChild(existing.pop()!);
  }
  return existing;
}

function ensureFullGroupPaths(
  fullGroup: SVGGElement,
  count: number,
): SVGPathElement[] {
  const existing = [...fullGroup.querySelectorAll('path')] as SVGPathElement[];
  while (existing.length < count) {
    fullGroup.appendChild(createFullPathElement());
    existing.push(fullGroup.lastElementChild as SVGPathElement);
  }
  while (existing.length > count) {
    fullGroup.removeChild(existing.pop()!);
  }
  return existing;
}

function drawFullBackground(
  map: TrackMap,
  fullGroup: SVGGElement,
  update: SvgRouteUpdate,
): boolean {
  const fullGroups =
    update.fullPointGroups ??
    (update.fullPoints.length >= 2 ? [update.fullPoints] : []);

  if (!update.showFullBackground || !fullGroups.some((group) => group.length >= 2)) {
    fullGroup.replaceChildren();
    fullGroup.style.display = 'none';
    return false;
  }

  const visibleGroups = fullGroups.filter((group) => group.length >= 2);
  const colors =
    update.fullPointGroupColors &&
    update.fullPointGroupColors.length === visibleGroups.length
      ? update.fullPointGroupColors
      : visibleGroups.map(() => ROUTE_COLORS.fullDim);

  // Sort so dull → blue → yellow (yellow on top). Keep one SVG path per
  // continuous run — joining into multipaths made double-pass look dashed.
  const indexed = visibleGroups.map((group, i) => ({
    group,
    color: colors[i],
    rank:
      colors[i] === ROUTE_COLORS.traveled
        ? 2
        : colors[i] === ROUTE_COLORS.tip
          ? 1
          : 0,
  }));
  indexed.sort((a, b) => a.rank - b.rank);

  const paths = ensureFullGroupPaths(fullGroup, indexed.length);
  let drawn = false;

  for (let i = 0; i < indexed.length; i++) {
    const { group, color, rank } = indexed[i];
    const d = pointsToSvgPath(map, group);
    paths[i].setAttribute('d', d);
    paths[i].setAttribute('stroke', color);
    paths[i].setAttribute('stroke-dasharray', 'none');
    paths[i].setAttribute(
      'stroke-width',
      String(rank === 2 ? ROUTE_FULL_STROKE_PX + 2 : ROUTE_FULL_STROKE_PX),
    );
    paths[i].setAttribute(
      'opacity',
      update.fullPointGroupColors ? '0.98' : '0.5',
    );
    paths[i].style.display = d ? 'block' : 'none';
    paths[i].style.filter = 'none';
    if (d) drawn = true;
  }

  fullGroup.style.display = drawn ? 'block' : 'none';
  return drawn;
}

function drawTraveledPath(
  map: TrackMap,
  traveledPath: SVGPathElement,
  update: SvgRouteUpdate,
): boolean {
  const traveledGroups =
    update.traveledPointGroups ??
    (update.traveledPoints && update.traveledPoints.length >= 2
      ? [update.traveledPoints]
      : []);

  if (!traveledGroups.some((group) => group.length >= 2)) {
    traveledPath.setAttribute('d', '');
    traveledPath.style.display = 'none';
    return false;
  }

  const d = traveledGroups
    .filter((group) => group.length >= 2)
    .map((group) => pointsToSvgPath(map, group))
    .filter(Boolean)
    .join(' ');

  traveledPath.setAttribute('d', d);
  traveledPath.style.display = d ? 'block' : 'none';
  return Boolean(d);
}

function drawTurnDots(
  map: TrackMap,
  svg: SVGSVGElement,
  turns: ManualTurn[] | undefined,
  onTurnDotClick?: (turnId: string) => void,
): void {
  let group = svg.querySelector('#route-svg-turn-dots') as SVGGElement | null;
  if (!group) {
    group = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    group.setAttribute('id', 'route-svg-turn-dots');
    svg.appendChild(group);
  }

  group.replaceChildren();
  if (!turns?.length) {
    group.style.display = 'none';
    return;
  }

  group.style.display = 'block';
  for (const turn of turns) {
    if (!Number.isFinite(turn.lat) || !Number.isFinite(turn.lon)) continue;
    const projected = map.project([turn.lon, turn.lat]);
    if (!Number.isFinite(projected.x) || !Number.isFinite(projected.y)) continue;

    const hit = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    hit.setAttribute('cx', projected.x.toFixed(1));
    hit.setAttribute('cy', projected.y.toFixed(1));
    hit.setAttribute('r', '14');
    hit.setAttribute('fill', 'transparent');
    hit.style.cursor = 'pointer';
    hit.style.pointerEvents = 'auto';
    hit.dataset.turnId = turn.id;

    const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    dot.setAttribute('cx', projected.x.toFixed(1));
    dot.setAttribute('cy', projected.y.toFixed(1));
    dot.setAttribute('r', '6');
    dot.setAttribute('fill', TURN_DOT_COLORS[turn.direction]);
    dot.setAttribute('stroke', '#ffffff');
    dot.setAttribute('stroke-width', '2');
    dot.style.pointerEvents = 'none';

    if (onTurnDotClick) {
      hit.addEventListener('click', (event) => {
        event.stopPropagation();
        event.preventDefault();
        onTurnDotClick(turn.id);
      });
      hit.addEventListener('mousedown', (event) => event.stopPropagation());
      hit.addEventListener('touchstart', (event) => event.stopPropagation(), {
        passive: true,
      });
    }

    group.appendChild(hit);
    group.appendChild(dot);
  }
}

interface SvgSimulationUpdate {
  simulationOutline: SimulationOutline;
  distance: number;
  lookAheadM: number;
}

interface SimulationSvg {
  paths: SVGPathElement[];
  casing: SVGPathElement;
  glow: SVGPathElement;
  guide: SVGPathElement;
  tip: SVGPathElement;
  tipGradient: SVGLinearGradientElement;
  outline?: SimulationOutline;
  camera?: string;
  projection?: ReturnType<typeof projectSimulationOutline>;
  distance?: number;
  lookAheadM?: number;
}

const simulationSvg = new WeakMap<SVGSVGElement, SimulationSvg>();

function drawSimulationSvg(map: TrackMap, svg: SVGSVGElement, update: SvgSimulationUpdate): number {
  let state = simulationSvg.get(svg);
  if (!state || !state.paths[0].isConnected) {
    // Initialize the ordinary layers before appending the simulation group.
    getSvgRouteLayers(svg);
    const group = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    group.id = 'route-svg-simulation';
    const casing = createActivePathElement('#101b2c', ROUTE_FULL_STROKE_PX + 2);
    casing.setAttribute('opacity', '0.55');
    group.appendChild(casing);
    const paths = SIMULATION_PASS_COLORS.map((color, pass) => {
      const path = createActivePathElement(color, ROUTE_FULL_STROKE_PX);
      path.dataset.pass = String(pass);
      group.appendChild(path);
      return path;
    });
    const glow = createActivePathElement(ROUTE_ACTIVE_GREEN, ROUTE_ACTIVE_STROKE_PX + 4);
    glow.setAttribute('opacity', '0.28');
    // Wider translucent stroke gives the guide a glow without an SVG blur filter.
    const guide = createActivePathElement(ROUTE_ACTIVE_GREEN);
    guide.id = 'route-svg-simulation-guide';
    const tip = createActivePathElement('url(#route-svg-simulation-tip-gradient)');
    const defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
    defs.innerHTML = `<linearGradient id="route-svg-simulation-tip-gradient" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="${ROUTE_ACTIVE_GREEN}" />
      <stop offset="100%" stop-color="${ROUTE_TIP_BLUE}" />
    </linearGradient>`;
    const tipGradient = defs.firstElementChild as SVGLinearGradientElement;
    group.append(defs, glow, guide, tip);
    svg.appendChild(group);
    state = { paths, casing, glow, guide, tip, tipGradient };
    simulationSvg.set(svg, state);
  }
  svg.classList.add('route-svg-show-simulation');

  const { clientWidth: width, clientHeight: height } = map.getContainer();
  const { lng, lat } = map.getCenter();
  const camera = `${lng}/${lat}/${map.getZoom()}/${map.getBearing()}/${map.getPitch()}/${width}/${height}`;
  if (!state.projection || state.camera !== camera || state.outline !== update.simulationOutline) {
    state.outline = update.simulationOutline;
    state.camera = camera;
    state.projection = projectSimulationOutline(state.outline, map, width, height);
    state.distance = undefined;
    resizeRouteSvg(map, svg);
    state.paths[0].setAttribute('d', state.projection.blue);
    state.casing.setAttribute('d', state.projection.blue);
  }

  const distanceChanged = state.distance !== update.distance;
  if (distanceChanged) {
    const [green, yellow] = simulationPassPaths(state.projection, update.distance);
    if (state.paths[1].getAttribute('d') !== green) state.paths[1].setAttribute('d', green);
    if (state.paths[2].getAttribute('d') !== yellow) state.paths[2].setAttribute('d', yellow);
    state.distance = update.distance;
  }
  if (distanceChanged || state.lookAheadM !== update.lookAheadM) {
    const ahead = simulationLookAheadPaths(state.projection, update.distance, update.lookAheadM);
    state.guide.setAttribute('d', ahead?.body ?? '');
    state.tip.setAttribute('d', ahead?.tip ?? '');
    state.glow.setAttribute('d', ahead ? `${ahead.body}${ahead.tip}` : '');
    if (ahead) {
      state.tipGradient.setAttribute('x1', ahead.tipStart.x.toFixed(1));
      state.tipGradient.setAttribute('y1', ahead.tipStart.y.toFixed(1));
      state.tipGradient.setAttribute('x2', ahead.tipEnd.x.toFixed(1));
      state.tipGradient.setAttribute('y2', ahead.tipEnd.y.toFixed(1));
    }
    state.lookAheadM = update.lookAheadM;
  }
  return state.projection.blue ? 1 : 0;
}

/** Draw route polylines onto the SVG overlay */
export function drawRouteSvg(
  map: TrackMap,
  svg: SVGSVGElement,
  update: SvgRouteUpdate | SvgSimulationUpdate,
): number {
  if ('simulationOutline' in update) return drawSimulationSvg(map, svg, update);
  svg.classList.remove('route-svg-show-simulation');
  resizeRouteSvg(map, svg);
  const { fullGroup, traveledPath, activePath, activePathTip, tipGradient } =
    getSvgRouteLayers(svg);

  let drawn = 0;

  if (drawFullBackground(map, fullGroup, update)) drawn++;
  if (drawTraveledPath(map, traveledPath, update)) drawn++;

  const activeGroupEl = svg.querySelector('#route-svg-active-group') as SVGGElement | null;

  if (update.activePoints.length >= 2) {
    const activeGroups =
      update.activePointGroups ??
      (update.activePoints.length >= 2 ? [update.activePoints] : []);
    const visibleActive = activeGroups.filter((group) => group.length >= 2);
    const usePerSegmentActive =
      update.activePointGroupColors &&
      update.activePointGroupColors.length === visibleActive.length &&
      visibleActive.length > 1;

    if (usePerSegmentActive && activeGroupEl) {
      activePath.setAttribute('d', '');
      activePathTip.setAttribute('d', '');
      activePath.style.display = 'none';
      activePathTip.style.display = 'none';

      const paths = ensureActiveGroupPaths(svg, visibleActive.length);
      let anyActive = false;
      for (let i = 0; i < visibleActive.length; i++) {
        const d = pointsToSvgPath(map, visibleActive[i]);
        paths[i].setAttribute('d', d);
        paths[i].setAttribute('stroke', update.activePointGroupColors![i]);
        paths[i].style.display = d ? 'block' : 'none';
        if (d) anyActive = true;
      }
      activeGroupEl.style.display = anyActive ? 'block' : 'none';
      if (anyActive) drawn++;
    } else {
      if (activeGroupEl) {
        activeGroupEl.replaceChildren();
        activeGroupEl.style.display = 'none';
      }
      const d = visibleActive
        .map((group) => pointsToSvgPath(map, group))
        .filter(Boolean)
        .join(' ');
      activePath.setAttribute('d', d);
      activePathTip.setAttribute('d', d);
      if (d) {
        applyActivePathTipFade(activePath, activePathTip, tipGradient);
        activePath.style.display = 'block';
        drawn++;
      } else {
        activePath.style.display = 'none';
        activePathTip.style.display = 'none';
      }
    }
  } else {
    if (activeGroupEl) {
      activeGroupEl.replaceChildren();
      activeGroupEl.style.display = 'none';
    }
    activePath.setAttribute('d', '');
    activePathTip.setAttribute('d', '');
    activePath.style.display = 'none';
    activePathTip.style.display = 'none';
  }

  drawTurnDots(map, svg, update.turnDots, update.onTurnDotClick);

  return drawn;
}

/**
 * Mount the route SVG inside the MapLibre container so layer order is:
 * tiles (0) → route lines (1) → HTML markers (2).
 */
export function attachRouteSvgOverlay(map: TrackMap): SVGSVGElement {
  const container = map.getContainer();
  let svg = container.querySelector('svg.route-svg-overlay') as SVGSVGElement | null;

  if (!svg) {
    svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('aria-hidden', 'true');
    svg.classList.add('route-svg-overlay');
    container.appendChild(svg);
  }

  return svg;
}

/** Fit map camera to route points */
export function fitMapToRoutePoints(
  map: TrackMap,
  points: RoutePoint[],
  includeGps?: { lon: number; lat: number } | null,
): void {
  const normalized = points.map(normalizePoint).filter(
    (p) => Number.isFinite(p.lat) && Number.isFinite(p.lon),
  );
  if (normalized.length === 0) return;

  const bounds = createTrackBounds([normalized[0].lon, normalized[0].lat]);

  for (const p of normalized) {
    bounds.extend([p.lon, p.lat]);
  }

  if (includeGps) {
    bounds.extend([includeGps.lon, includeGps.lat]);
  }

  map.fitBounds(bounds, {
    padding: { top: 100, bottom: 220, left: 40, right: 40 },
    maxZoom: 17,
    // An animated fit loads every in-between zoom and has crashed the BlueStacks renderer.
    duration: Capacitor.isNativePlatform() ? 0 : 900,
  });
}

/** Attach map event listeners to keep SVG route aligned during pan/zoom */
export function bindRouteSvgRedraw(
  map: TrackMap,
  svg: SVGSVGElement,
  getUpdate: () => SvgRouteUpdate | SvgSimulationUpdate,
): () => void {
  let rafId: number | null = null;
  let lastDrawMs = 0;
  // Simulation follows the camera often; keep SVG redraws rare on Android or the canvas goes blank.
  const minIntervalMs = Capacitor.isNativePlatform() ? 120 : 32;

  const redrawNow = () => {
    rafId = null;
    if (!map.isStyleLoaded()) return;
    lastDrawMs = performance.now();
    drawRouteSvg(map, svg, getUpdate());
  };

  const scheduleRedraw = () => {
    if (rafId !== null) return;
    const wait = Math.max(0, minIntervalMs - (performance.now() - lastDrawMs));
    if (wait === 0) {
      rafId = requestAnimationFrame(redrawNow);
      return;
    }
    rafId = window.setTimeout(() => {
      rafId = requestAnimationFrame(redrawNow);
    }, wait) as unknown as number;
  };

  map.on('move', scheduleRedraw);
  map.on('zoom', scheduleRedraw);
  map.on('rotate', scheduleRedraw);
  map.on('resize', scheduleRedraw);
  map.on('load', redrawNow);
  // Intentionally no `idle` — it retriggers constantly during simulation follow.

  return () => {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      window.clearTimeout(rafId);
      rafId = null;
    }
    map.off('move', scheduleRedraw);
    map.off('zoom', scheduleRedraw);
    map.off('rotate', scheduleRedraw);
    map.off('resize', scheduleRedraw);
    map.off('load', redrawNow);
  };
}
