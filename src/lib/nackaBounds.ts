/** Shared bbox type for Overpass road tiles. */
export interface AreaBounds {
  minLat: number;
  minLon: number;
  maxLat: number;
  maxLon: number;
}

export type ServiceAreaId = 'nacka' | 'tyreso';

/** Nacka kommun road tile. */
export const NACKA_TILE: AreaBounds = {
  minLat: 59.231492,
  minLon: 18.1054016,
  maxLat: 59.3690005,
  maxLon: 18.388902,
};

/**
 * Tyresö kommun road tile (south/southeast of Nacka).
 * Slightly padded so coastal streets and the Nacka border are covered.
 */
export const TYRESO_TILE: AreaBounds = {
  minLat: 59.1584259,
  minLon: 18.174453,
  maxLat: 59.2635359,
  maxLon: 18.4683878,
};

export const SERVICE_AREA_LABELS: Record<ServiceAreaId, string> = {
  nacka: 'Nacka',
  tyreso: 'Tyreso', // English spelling (no ö)
};

export const SERVICE_AREA_TILE_BY_ID: Record<ServiceAreaId, AreaBounds> = {
  nacka: NACKA_TILE,
  tyreso: TYRESO_TILE,
};

function splitBounds(bounds: AreaBounds, rows: number, cols: number): AreaBounds[] {
  const latStep = (bounds.maxLat - bounds.minLat) / rows;
  const lonStep = (bounds.maxLon - bounds.minLon) / cols;
  const tiles: AreaBounds[] = [];
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      tiles.push({
        minLat: bounds.minLat + row * latStep,
        minLon: bounds.minLon + col * lonStep,
        maxLat: row === rows - 1 ? bounds.maxLat : bounds.minLat + (row + 1) * latStep,
        maxLon: col === cols - 1 ? bounds.maxLon : bounds.minLon + (col + 1) * lonStep,
      });
    }
  }
  return tiles;
}

export const AREA_FETCH_TILES_BY_ID: Record<ServiceAreaId, readonly AreaBounds[]> = {
  nacka: splitBounds(NACKA_TILE, 3, 3),
  tyreso: splitBounds(TYRESO_TILE, 3, 3),
};

/** Combined Nacka + Tyresö coverage for map maxBounds and inside checks. */
export const SERVICE_AREA_BOUNDS: AreaBounds = {
  minLat: Math.min(NACKA_TILE.minLat, TYRESO_TILE.minLat),
  minLon: Math.min(NACKA_TILE.minLon, TYRESO_TILE.minLon),
  maxLat: Math.max(NACKA_TILE.maxLat, TYRESO_TILE.maxLat),
  maxLon: Math.max(NACKA_TILE.maxLon, TYRESO_TILE.maxLon),
};

/** @deprecated Use SERVICE_AREA_BOUNDS — kept for older imports. */
export const NACKA_KOMMUN_BOUNDS = SERVICE_AREA_BOUNDS;

/** MapLibre maxBounds: [[west, south], [east, north]] */
export const SERVICE_AREA_MAX_BOUNDS: [[number, number], [number, number]] = [
  [SERVICE_AREA_BOUNDS.minLon, SERVICE_AREA_BOUNDS.minLat],
  [SERVICE_AREA_BOUNDS.maxLon, SERVICE_AREA_BOUNDS.maxLat],
];

/** @deprecated Use SERVICE_AREA_MAX_BOUNDS */
export const NACKA_KOMMUN_MAX_BOUNDS = SERVICE_AREA_MAX_BOUNDS;

/** Overpass tiles loaded once for the editor (two municipalities). */
export const SERVICE_AREA_TILES: readonly AreaBounds[] = [
  ...AREA_FETCH_TILES_BY_ID.nacka,
  ...AREA_FETCH_TILES_BY_ID.tyreso,
];

/** @deprecated Use SERVICE_AREA_TILES */
export const NACKA_KOMMUN_TILES = SERVICE_AREA_TILES;

export function isInsideServiceArea(lat: number, lon: number): boolean {
  return (
    lat >= SERVICE_AREA_BOUNDS.minLat &&
    lat <= SERVICE_AREA_BOUNDS.maxLat &&
    lon >= SERVICE_AREA_BOUNDS.minLon &&
    lon <= SERVICE_AREA_BOUNDS.maxLon
  );
}

export function areaMaxBounds(areaId: ServiceAreaId): [[number, number], [number, number]] {
  const bounds = SERVICE_AREA_TILE_BY_ID[areaId];
  return [
    [bounds.minLon, bounds.minLat],
    [bounds.maxLon, bounds.maxLat],
  ];
}

export function areaDefaultCenter(areaId: ServiceAreaId): [number, number] {
  const bounds = SERVICE_AREA_TILE_BY_ID[areaId];
  return [(bounds.minLon + bounds.maxLon) / 2, (bounds.minLat + bounds.maxLat) / 2];
}

/** @deprecated Use isInsideServiceArea */
export function isInsideNackaKommun(lat: number, lon: number): boolean {
  return isInsideServiceArea(lat, lon);
}
