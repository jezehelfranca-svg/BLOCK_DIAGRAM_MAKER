// A route corridor is a path, not equipment: it is drawn as the line itself, with its name, and no symbol or card.
// Pure ES module: no DOM, no React. The element stays in the database, the registers and the MTO export.
//
// `metadata.drawAs` = 'line' | 'card' decides; without it, elements whose nodeKind is ROUTE_CORRIDOR are lines.

export function isLineOnly(element) {
  const md = element?.metadata && typeof element.metadata === 'object' ? element.metadata : {};
  if (md.drawAs === 'line') return true;
  if (md.drawAs === 'card') return false;
  return (md.nodeKind || element?.nodeKind) === 'ROUTE_CORRIDOR';
}
