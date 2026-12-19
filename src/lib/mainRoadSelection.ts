/** Blue pickup ids after pink Main Road has overridden the same pieces. */
export function pickupWithoutMain(
  selected: Iterable<string>,
  mainRoad: Iterable<string>,
): Set<string> {
  const main = mainRoad instanceof Set ? mainRoad : new Set(mainRoad);
  return new Set([...selected].filter((id) => !main.has(id)));
}

/** Streets the planner must drive: blue pickups plus the pink main road. */
export function streetsForBuild(
  selected: Iterable<string>,
  mainRoad: Iterable<string>,
): string[] {
  return [...new Set([...selected, ...mainRoad])];
}

/**
 * Paint or unpaint main-road pieces. Painting removes them from the blue
 * selection so Main Road fully overrides a previous click-to-select.
 * Unpainting restores the pieces as ordinary selected streets.
 */
export function applyMainRoadPaint(
  selected: ReadonlySet<string>,
  mainRoad: ReadonlySet<string>,
  ids: Iterable<string>,
  paint: boolean,
): { selected: Set<string>; mainRoad: Set<string> } {
  const nextSel = new Set(selected);
  const nextMain = new Set(mainRoad);
  for (const id of ids) {
    if (paint) {
      nextSel.delete(id);
      nextMain.add(id);
    } else {
      nextMain.delete(id);
      nextSel.add(id);
    }
  }
  return { selected: nextSel, mainRoad: nextMain };
}

/**
 * Leave Manual Main Road. Painted pieces become ordinary blue pickups again,
 * including a stretch that was painted without a prior click-to-select.
 * Auto then chooses its own main road on top of that restored selection.
 */
export function restoreManualMainRoad(
  selected: Iterable<string>,
  mainRoad: Iterable<string>,
): { selected: Set<string>; mainRoad: Set<string> } {
  return { selected: new Set([...selected, ...mainRoad]), mainRoad: new Set() };
}
