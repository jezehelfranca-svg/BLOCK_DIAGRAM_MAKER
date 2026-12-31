// A route corridor is a path, not equipment: it is drawn as the line itself, with its name, and no symbol or card.
// Pure ES module: no DOM, no React. The element stays in the database, the registers and the MTO export.
//
// `metadata.drawAs` = 'line' | 'card' decides. Without it, a ROUTE_CORRIDOR that one run passes through (two cables
// at most) is a line; a corridor with more cables is a hub and keeps its card.

/** @returns {Set<string>} ids of the elements drawn as a line */
export function lineOnlyIds(db) {
  const cables = new Map();
  for (const c of db?.connections || []) {
    for (const id of [c.fromElementId, c.toElementId]) cables.set(id, (cables.get(id) || 0) + 1);
  }
  const out = new Set();
  for (const el of db?.elements || []) {
    const drawAs = el.metadata?.drawAs;
    const passThrough = (el.metadata?.nodeKind || el.nodeKind) === 'ROUTE_CORRIDOR' && (cables.get(el.id) || 0) <= 2;
    if (drawAs === 'line' || (drawAs !== 'card' && passThrough)) out.add(el.id);
  }
  return out;
}
