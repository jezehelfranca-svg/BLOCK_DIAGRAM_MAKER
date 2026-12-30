// Pure orthogonal (Manhattan) schematic routing + line-crossing jumpers. No DOM, no React.
//
// * Polylines are arrays of `{ x, y }` in flow coordinates, first point = source handle, last = target handle.
// * Positions are React Flow `Position` strings: 'left' | 'right' | 'top' | 'bottom'.
// * Crossing hops are attached to the edge that owns the HORIZONTAL segment of a crossing, so each crossing is
//   drawn exactly once (the vertical wire passes straight through underneath the hop).

const EPS = 1e-9;
const STUB = 20; // minimum straight run leaving / entering a handle
const DEFAULT_HOP_RADIUS = 6;
const DIRECTIONS = Object.freeze({
  left: { x: -1, y: 0 }, right: { x: 1, y: 0 }, top: { x: 0, y: -1 }, bottom: { x: 0, y: 1 },
});

const num = (v) => Number(v);
const finitePoint = (p) => !!p && Number.isFinite(num(p.x)) && Number.isFinite(num(p.y));
const pt = (p) => ({ x: num(p.x), y: num(p.y) });
const same = (a, b) => Math.abs(a.x - b.x) < EPS && Math.abs(a.y - b.y) < EPS;
const isHorizontal = (a, b) => Math.abs(a.y - b.y) < EPS && Math.abs(a.x - b.x) >= EPS;
const isVertical = (a, b) => Math.abs(a.x - b.x) < EPS && Math.abs(a.y - b.y) >= EPS;
const transpose = (p) => ({ x: p.y, y: p.x });

/** Axis ('h' | 'v') a handle on `position` leaves along. */
export const axisOfPosition = (position) => (position === 'top' || position === 'bottom' ? 'v' : 'h');

/**
 * Drop duplicate points and collinear middle points that continue in the same direction
 * (the first and last point are always kept).
 */
export function simplifyPolyline(points) {
  const deduped = [];
  for (const p of points) if (!deduped.length || !same(deduped[deduped.length - 1], p)) deduped.push(p);
  if (deduped.length < 3) return deduped;
  const out = [deduped[0]];
  for (let i = 1; i < deduped.length - 1; i += 1) {
    const a = out[out.length - 1];
    const b = deduped[i];
    const c = deduped[i + 1];
    const collinearX = Math.abs(a.x - b.x) < EPS && Math.abs(b.x - c.x) < EPS && (b.y - a.y) * (c.y - b.y) > 0;
    const collinearY = Math.abs(a.y - b.y) < EPS && Math.abs(b.y - c.y) < EPS && (b.x - a.x) * (c.x - b.x) > 0;
    if (!collinearX && !collinearY) out.push(b);
  }
  out.push(deduped[deduped.length - 1]);
  return out;
}

// H-to-H routing: both handles face along the x axis.
function routeHH(s, t, ds, dt, stub) {
  if (ds.x === dt.x) { // both handles on the same side: wrap around the outermost one
    const x = ds.x > 0 ? Math.max(s.x, t.x) + stub : Math.min(s.x, t.x) - stub;
    return [s, { x, y: s.y }, { x, y: t.y }, t];
  }
  if ((t.x - s.x) * ds.x > 0) { // facing each other, target ahead: classic Z
    const mx = (s.x + t.x) / 2;
    return [s, { x: mx, y: s.y }, { x: mx, y: t.y }, t];
  }
  // target is behind the source: leave, run vertically between the rows, come back in
  const s1 = { x: s.x + ds.x * stub, y: s.y };
  const t1 = { x: t.x + dt.x * stub, y: t.y };
  const my = Math.abs(s.y - t.y) < stub * 2 ? Math.max(s.y, t.y) + stub * 2 : (s.y + t.y) / 2;
  return [s, s1, { x: s1.x, y: my }, { x: t1.x, y: my }, t1, t];
}

// H-to-V routing: the source leaves horizontally, the target is entered vertically.
function routeHV(s, t, ds, dt, stub) {
  const cornerAhead = (t.x - s.x) * ds.x > 0;
  const rowFacesTarget = (s.y - t.y) * dt.y > 0;
  if (cornerAhead && rowFacesTarget) return [s, { x: t.x, y: s.y }, t]; // simple L
  const s1 = { x: s.x + ds.x * stub, y: s.y };
  const t1 = { x: t.x, y: t.y + dt.y * stub };
  return [s, s1, { x: s1.x, y: t1.y }, t1, t];
}

/**
 * Clean Manhattan route between two handles, returned as the full polyline `[source, ...bends, target]`.
 * Every segment is axis-aligned; handles are left / entered along their own side.
 * @param {{x:number,y:number}} sourcePt
 * @param {{x:number,y:number}} targetPt
 * @param {'left'|'right'|'top'|'bottom'} [sourcePos]
 * @param {'left'|'right'|'top'|'bottom'} [targetPos]
 */
export function buildOrthogonalWaypoints(sourcePt, targetPt, sourcePos = 'right', targetPos = 'left') {
  if (!finitePoint(sourcePt) || !finitePoint(targetPt)) return [sourcePt, targetPt].filter(finitePoint).map(pt);
  const s = pt(sourcePt);
  const t = pt(targetPt);
  const ds = DIRECTIONS[sourcePos] || DIRECTIONS.right;
  const dt = DIRECTIONS[targetPos] || DIRECTIONS.left;
  const sH = ds.x !== 0;
  const tH = dt.x !== 0;
  let points;
  if (sH && tH) points = routeHH(s, t, ds, dt, STUB);
  else if (!sH && !tH) points = routeHH(transpose(s), transpose(t), transpose(ds), transpose(dt), STUB).map(transpose);
  else if (sH) points = routeHV(s, t, ds, dt, STUB);
  else points = routeHV(t, s, dt, ds, STUB).reverse();
  return simplifyPolyline(points);
}

/**
 * Make an arbitrary list of points (e.g. user-dragged waypoints) strictly orthogonal by inserting an elbow
 * wherever two consecutive points differ in both x and y. The elbow continues the previous segment's axis.
 * @param {{x:number,y:number}[]} points
 * @param {'h'|'v'} [startAxis]  axis the first segment is expected to run along (the source handle's axis)
 */
export function orthogonalizePolyline(points, startAxis = 'h') {
  const clean = (points || []).filter(finitePoint).map(pt);
  if (clean.length < 2) return clean;
  const out = [clean[0]];
  let axis = startAxis;
  for (let i = 1; i < clean.length; i += 1) {
    const p = out[out.length - 1];
    const q = clean[i];
    if (same(p, q)) continue;
    if (Math.abs(p.x - q.x) < EPS) { axis = 'v'; out.push(q); } else if (Math.abs(p.y - q.y) < EPS) { axis = 'h'; out.push(q); } else {
      out.push(axis === 'h' ? { x: q.x, y: p.y } : { x: p.x, y: q.y }, q);
      axis = axis === 'h' ? 'v' : 'h';
    }
  }
  return simplifyPolyline(out);
}

/** Total length of a polyline. */
export function polylineLength(points) {
  let total = 0;
  for (let i = 0; i < points.length - 1; i += 1) total += Math.hypot(points[i + 1].x - points[i].x, points[i + 1].y - points[i].y);
  return total;
}

/** Point half-way along a polyline (by length); used to anchor the cable callout. */
export function polylineMidpoint(points) {
  if (!points?.length) return { x: 0, y: 0 };
  let remaining = polylineLength(points) / 2;
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i];
    const b = points[i + 1];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len >= remaining && len > 0) {
      const f = remaining / len;
      return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f };
    }
    remaining -= len;
  }
  return { ...points[points.length - 1] };
}

/**
 * Crossing point of two axis-aligned segments that cross perpendicularly, strictly inside both
 * (touching at an endpoint, T-junctions, collinear / parallel overlaps and diagonal segments return null).
 * @returns {{x:number,y:number}|null}
 */
export function segmentIntersection(a1, a2, b1, b2) {
  if (![a1, a2, b1, b2].every(finitePoint)) return null;
  let h;
  let v;
  if (isHorizontal(a1, a2) && isVertical(b1, b2)) { h = [a1, a2]; v = [b1, b2]; } else if (isVertical(a1, a2) && isHorizontal(b1, b2)) { h = [b1, b2]; v = [a1, a2]; } else return null;
  const x = num(v[0].x);
  const y = num(h[0].y);
  const insideH = x > Math.min(num(h[0].x), num(h[1].x)) + EPS && x < Math.max(num(h[0].x), num(h[1].x)) - EPS;
  const insideV = y > Math.min(num(v[0].y), num(v[1].y)) + EPS && y < Math.max(num(v[0].y), num(v[1].y)) - EPS;
  return insideH && insideV ? { x, y } : null;
}

const segmentsOf = (points) => {
  const out = [];
  for (let i = 0; i < points.length - 1; i += 1) out.push([points[i], points[i + 1]]);
  return out;
};

const boundsOf = (points) => points.reduce((b, p) => ({
  minX: Math.min(b.minX, p.x), maxX: Math.max(b.maxX, p.x), minY: Math.min(b.minY, p.y), maxY: Math.max(b.maxY, p.y),
}), {
  minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity,
});

const overlap = (a, b) => a.minX <= b.maxX && b.minX <= a.maxX && a.minY <= b.maxY && b.minY <= a.maxY;

/**
 * Find perpendicular crossings between edges that do not share a node and describe the hop to draw.
 * @param {{ id: string, points: {x:number,y:number}[], source?: string, target?: string }[]} edgePolylines
 * @param {{ maxEdgesForJumpers?: number, hopRadius?: number }} [options]
 * @returns {{ jumpers: Map<string, {x:number,y:number,orientation:'h'|'v',radius:number}[]>, throttled: boolean, crossings: number }}
 *   `throttled: true` (and no hops) when there are more than `maxEdgesForJumpers` edges, keeping huge sheets responsive.
 */
export function computeLineJumpers(edgePolylines, { maxEdgesForJumpers = 300, hopRadius = DEFAULT_HOP_RADIUS } = {}) {
  const list = Array.isArray(edgePolylines) ? edgePolylines : [];
  const jumpers = new Map();
  if (list.length > maxEdgesForJumpers) return { jumpers, throttled: true, crossings: 0 };

  const prepared = list.map((edge, index) => {
    const points = (edge.points || []).filter(finitePoint).map(pt);
    return {
      id: String(edge.id ?? index), source: edge.source, target: edge.target, segments: segmentsOf(points), bounds: boundsOf(points),
    };
  });
  const seen = new Set();
  let crossings = 0;
  for (let i = 0; i < prepared.length; i += 1) {
    for (let j = i + 1; j < prepared.length; j += 1) {
      const a = prepared[i];
      const b = prepared[j];
      if (!a.segments.length || !b.segments.length || !overlap(a.bounds, b.bounds)) continue;
      const connecting = [a.source, a.target].some((n) => n !== undefined && n !== null && n !== '' && (n === b.source || n === b.target));
      if (connecting) continue;
      for (const [a1, a2] of a.segments) {
        for (const [b1, b2] of b.segments) {
          const p = segmentIntersection(a1, a2, b1, b2);
          if (!p) continue;
          const owner = isHorizontal(a1, a2) ? a : b; // the horizontal wire hops over the vertical one
          const key = `${owner.id}|${p.x}|${p.y}`;
          if (seen.has(key)) continue;
          seen.add(key);
          if (!jumpers.has(owner.id)) jumpers.set(owner.id, []);
          jumpers.get(owner.id).push({
            x: p.x, y: p.y, orientation: 'h', radius: hopRadius,
          });
          crossings += 1;
        }
      }
    }
  }
  return { jumpers, throttled: false, crossings };
}

const fmt = (v) => String(Number(v.toFixed(3)));

/**
 * Convert a polyline plus crossing hops into an SVG path (`M … L … A r r 0 0 sweep …`).
 * Hops are semicircular arcs bulging up (horizontal wires) / right (vertical wires). Hops that would not fit on
 * their segment (too close to a corner) or that would overlap the previous hop are skipped.
 * @param {{x:number,y:number}[]} points
 * @param {{x:number,y:number,orientation?:'h'|'v',radius?:number}[]} [jumpers]
 */
export function polylineToSvgPathWithJumpers(points, jumpers = []) {
  const pts = (points || []).filter(finitePoint).map(pt);
  if (pts.length < 2) return '';
  let d = `M ${fmt(pts[0].x)} ${fmt(pts[0].y)}`;
  for (let i = 0; i < pts.length - 1; i += 1) {
    const a = pts[i];
    const b = pts[i + 1];
    const horizontal = isHorizontal(a, b);
    const vertical = isVertical(a, b);
    if (horizontal || vertical) {
      const axis = horizontal ? 'x' : 'y';
      const cross = horizontal ? 'y' : 'x';
      const dir = Math.sign(b[axis] - a[axis]);
      const lo = Math.min(a[axis], b[axis]);
      const hi = Math.max(a[axis], b[axis]);
      const onSegment = (jumpers || [])
        .filter((h) => finitePoint(h) && (h.orientation || 'h') === (horizontal ? 'h' : 'v') && Math.abs(num(h[cross]) - a[cross]) < 0.01 && num(h[axis]) > lo && num(h[axis]) < hi)
        .sort((p, q) => dir * (num(p[axis]) - num(q[axis])));
      let cursor = a[axis]; // furthest coordinate already drawn, along the travel direction
      for (const hop of onSegment) {
        const r = Number.isFinite(hop.radius) && hop.radius > 0 ? hop.radius : DEFAULT_HOP_RADIUS;
        const centre = num(hop[axis]);
        const before = centre - dir * r;
        const after = centre + dir * r;
        const fitsStart = dir * (before - cursor) >= 0;
        const fitsEnd = dir * (b[axis] - after) >= 0;
        if (!fitsStart || !fitsEnd) continue;
        const at = (v) => (horizontal ? `${fmt(v)} ${fmt(a.y)}` : `${fmt(a.x)} ${fmt(v)}`);
        d += ` L ${at(before)} A ${fmt(r)} ${fmt(r)} 0 0 ${dir > 0 ? 1 : 0} ${at(after)}`;
        cursor = after;
      }
    }
    d += ` L ${fmt(b.x)} ${fmt(b.y)}`;
  }
  return d;
}
