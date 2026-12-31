// Splice closures are drawn ON the cable they join, not as cards. Pure ES module: no DOM, no React.
//
// A closure element names its cable and the end it sits at:
//   metadata.spliceOnLink = "OSP-LINK-001"   (the cable's link tag, tag, or id)
//   metadata.atNode       = "OSP-EXT-001"    (the device tag or id at the end that carries the closure)
// Registers written before those fields were kept still say it in words ("Splice closure on OSP-LINK-001 at
// OSP-EXT-001"), so the description is parsed as a fallback.

import { polylineLength } from './routing.js';

const WORDS = /splice\s+closure\s+on\s+(\S+)\s+at\s+(\S+)/i;
const clean = (v) => (typeof v === 'string' ? v.trim().replace(/[.,;]+$/, '') : '');

/** @returns {{ link: string, node: string } | null} */
export function spliceTarget(element) {
  const md = element?.metadata && typeof element.metadata === 'object' ? element.metadata : {};
  const link = clean(md.spliceOnLink);
  if (link) return { link, node: clean(md.atNode) };
  const m = WORDS.exec(String(element?.description ?? ''));
  return m ? { link: clean(m[1]), node: clean(m[2]) } : null;
}

/** Does `ref` name this connection? Matches id, tag, `metadata.linkTag` or an id that ends in `-<ref>`. */
export function connectionMatches(connection, ref) {
  if (!ref || !connection) return false;
  const ids = [connection.id, connection.tag, connection.metadata?.linkTag];
  return ids.some((v) => v === ref) || (typeof connection.id === 'string' && connection.id.endsWith(`-${ref}`));
}

/** Does `ref` name this element? Matches id, tag or an id that ends in `-<ref>`. */
export function elementMatches(element, ref) {
  if (!ref || !element) return false;
  return element.tag === ref || element.id === ref || (typeof element.id === 'string' && element.id.endsWith(`-${ref}`));
}

/** Point `distance` along the polyline from its start (or its end when `fromEnd`), plus the local direction. */
export function pointAlong(points, distance, fromEnd = false) {
  const pts = fromEnd ? [...points].reverse() : points;
  const total = polylineLength(pts);
  let remaining = Math.max(0, Math.min(distance, total));
  for (let i = 0; i < pts.length - 1; i += 1) {
    const a = pts[i];
    const b = pts[i + 1];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len > 1e-9 && remaining <= len) {
      const t = remaining / len;
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, dx: (b.x - a.x) / len, dy: (b.y - a.y) / len };
    }
    remaining -= len;
  }
  const last = pts[pts.length - 1];
  return { x: last.x, y: last.y, dx: 1, dy: 0 };
}
