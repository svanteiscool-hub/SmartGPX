import type { RouteStop } from '../types';

const STORAGE_KEY = 'gpx-route-player-stop-packages';

export interface RouteStopPackage {
  packageId: string;
  /** GPX / route display name this package belongs to */
  routeName: string;
  stops: RouteStop[];
  visitedStopIds: string[];
  updatedAt: number;
}

function migratePackage(item: unknown): RouteStopPackage | null {
  if (!item || typeof item !== 'object') return null;
  const raw = item as Partial<RouteStopPackage> & { routeId?: string };
  if (!Array.isArray(raw.stops)) return null;
  return {
    packageId: raw.packageId ?? raw.routeId ?? crypto.randomUUID(),
    routeName: raw.routeName ?? 'Saved route',
    stops: raw.stops,
    visitedStopIds: raw.visitedStopIds ?? [],
    updatedAt: raw.updatedAt ?? Date.now(),
  };
}

function readPackageList(): RouteStopPackage[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed
        .map(migratePackage)
        .filter((item): item is RouteStopPackage => item !== null);
    }
    if (parsed && typeof parsed === 'object') {
      return Object.values(parsed as Record<string, unknown>)
        .map(migratePackage)
        .filter((item): item is RouteStopPackage => item !== null);
    }
    return [];
  } catch {
    return [];
  }
}

function writePackageList(packages: RouteStopPackage[]): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(packages));
}

export function normalizePackageRouteName(name: string): string {
  return name.trim().replace(/\.gpx$/i, '');
}

export function listStopPackages(): RouteStopPackage[] {
  return readPackageList().sort(
    (a, b) => b.updatedAt - a.updatedAt || a.routeName.localeCompare(b.routeName),
  );
}

export function findStopPackagesForRouteName(routeName: string): RouteStopPackage[] {
  const key = normalizePackageRouteName(routeName).toLowerCase();
  return listStopPackages().filter(
    (pkg) => normalizePackageRouteName(pkg.routeName).toLowerCase() === key,
  );
}

export function loadStopPackage(packageId: string): RouteStopPackage | null {
  return readPackageList().find((pkg) => pkg.packageId === packageId) ?? null;
}

export function saveStopPackage(pkg: RouteStopPackage): void {
  const packages = readPackageList();
  const index = packages.findIndex((item) => item.packageId === pkg.packageId);
  const next = { ...pkg, updatedAt: Date.now() };
  if (index >= 0) packages[index] = next;
  else packages.push(next);
  writePackageList(packages);
}

/** Keep stars in a named package independent of route UUID / deletion. */
export function saveStopPackageFromRoute(
  routeName: string,
  stops: RouteStop[],
  visitedStopIds: string[] = [],
  existingPackageId?: string,
): RouteStopPackage {
  const packages = readPackageList();
  const nameKey = normalizePackageRouteName(routeName).toLowerCase();
  let pkg =
    (existingPackageId
      ? packages.find((item) => item.packageId === existingPackageId)
      : null) ??
    packages.find(
      (item) =>
        normalizePackageRouteName(item.routeName).toLowerCase() === nameKey,
    );

  // Never create empty packages — they clutter Home and came from preset sync.
  if (stops.length === 0 && visitedStopIds.length === 0) {
    if (pkg && pkg.stops.length === 0) {
      deleteStopPackage(pkg.packageId);
    }
    return {
      packageId: pkg?.packageId ?? 'empty',
      routeName: normalizePackageRouteName(routeName),
      stops: [],
      visitedStopIds: [],
      updatedAt: Date.now(),
    };
  }

  if (!pkg) {
    pkg = {
      packageId: crypto.randomUUID(),
      routeName: normalizePackageRouteName(routeName),
      stops: [],
      visitedStopIds: [],
      updatedAt: Date.now(),
    };
  }

  pkg = {
    ...pkg,
    routeName: normalizePackageRouteName(routeName),
    stops: stops.map((stop) => ({ ...stop })),
    visitedStopIds: [...visitedStopIds],
    updatedAt: Date.now(),
  };
  saveStopPackage(pkg);
  return pkg;
}

/** Remove star packages with zero stops (left over from presets / bad sync). */
export function purgeEmptyStopPackages(): void {
  const packages = readPackageList().filter((pkg) => pkg.stops.length > 0);
  writePackageList(packages);
}

export function deleteStopPackage(packageId: string): void {
  writePackageList(readPackageList().filter((pkg) => pkg.packageId !== packageId));
}

export function applyStopPackageStops(
  stops: RouteStop[],
  packageId: string,
): RouteStop[] {
  const pkg = loadStopPackage(packageId);
  if (!pkg) return stops;
  return pkg.stops.map((stop) => ({ ...stop, id: crypto.randomUUID() }));
}

export function syncAllStopPackages(
  routes: Array<{ name: string; stops?: RouteStop[]; visitedStopIds?: string[] }>,
): void {
  for (const route of routes) {
    const stops = route.stops ?? [];
    if (stops.length === 0 && (route.visitedStopIds?.length ?? 0) === 0) continue;
    saveStopPackageFromRoute(route.name, stops, route.visitedStopIds ?? []);
  }
}

/** Restore stars from a named package when route data is missing them. */
export function mergeRouteStopPackage<T extends { name: string; stops?: RouteStop[]; visitedStopIds?: string[] }>(
  route: T,
): T {
  const routeStops = route.stops ?? [];
  if (routeStops.length > 0) {
    saveStopPackageFromRoute(route.name, routeStops, route.visitedStopIds ?? []);
    return route;
  }

  const pkg = findStopPackagesForRouteName(route.name)[0];
  if (!pkg || pkg.stops.length === 0) return route;

  return {
    ...route,
    stops: pkg.stops.map((stop) => ({ ...stop })),
    visitedStopIds:
      route.visitedStopIds && route.visitedStopIds.length > 0
        ? route.visitedStopIds
        : [...pkg.visitedStopIds],
  };
}
