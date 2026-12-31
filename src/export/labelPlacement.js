// Cable-callout placement for the exported sheets. Pure ES module: no DOM, no React.
//
// Every callout used to sit on the geometric midpoint of its cable, so two cables that share a corridor or a
// midpoint printed their tags on top of each other. Here each callout is put on its OWN cable, at the clearest spot
// found along the route (midpoint first, then other points of the longest runs, then just beside the run), measured
// against the callouts already placed and against the cards, notes, closures and frame that must stay readable.
// The result is deterministic: the same sheet always produces the same layout.

import { polylineLength, polylineMidpoint } from '../core/routing.js';

const PAD = 2; // minimum clear gap between two callouts
const FRACTIONS = [0.5, 0.35, 0.65, 0.22, 0.78, 0.12, 0.88];
const SIDE_GAP = 4;

/** Callout box size from its two text lines. Same estimate for SVG, PDF and DXF so the three agree. */
export function calloutSize(tag, spec) {
  const w = Math.max(tag.length * 6.6, spec.length * 5.2) + 10;
  const h = (tag ? 13 : 0) + (spec ? 11 : 0) + 4;
  return { w, h };
}

const overlapArea = (a, b, pad = 0) => {
  const ox = Math.min(a.x + a.w + pad, b.x + b.w) - Math.max(a.x - pad, b.x);
  const oy = Math.min(a.y + a.h + pad, b.y + b.h) - Math.max(a.y - pad, b.y);
  return ox > 0 && oy > 0 ? ox * oy : 0;
};

const boxAt = (cx, cy, w, h) => ({ x: cx - w / 2, y: cy - h / 2, w, h });

const hasVertexInside = (points, box) => points.slice(1, -1).some((p) => p.x > box.x && p.x < box.x + box.w && p.y > box.y && p.y < box.y + box.h);

/** Candidate centres along one polyline: [{ cx, cy, rank }] in order of preference. */
function candidatesFor(points, w, h) {
  const mid = polylineMidpoint(points);
  const out = [{ cx: mid.x, cy: mid.y, rank: 0 }];
  const runs = [];
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i];
    const b = points[i + 1];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len > 1e-6) runs.push({ a, b, len, horizontal: Math.abs(b.y - a.y) < Math.abs(b.x - a.x) });
  }
  runs.sort((p, q) => q.len - p.len);
  let rank = 1;
  for (const run of runs) {
    for (const f of FRACTIONS) {
      // keep the box centre far enough from both ends of the run that it does not sit on a corner or an arrowhead
      const half = (run.horizontal ? w : h) / 2 + 6;
      if (run.len < half * 2 && f !== 0.5) continue;
      const t = Math.min(1 - half / run.len, Math.max(half / run.len, f));
      out.push({ cx: run.a.x + (run.b.x - run.a.x) * t, cy: run.a.y + (run.b.y - run.a.y) * t, rank, run });
      rank += 1;
    }
  }
  // beside the longest runs, then stacked further out: the box touches the line instead of covering it, which is the
  // only room left when several cables share one short run between two cards
  for (const run of runs.slice(0, 5)) {
    const m = { x: (run.a.x + run.b.x) / 2, y: (run.a.y + run.b.y) / 2 };
    const size = run.horizontal ? h : w;
    for (const off of [size / 2 + SIDE_GAP, size + PAD + 1, size * 1.5 + SIDE_GAP + PAD, size * 2 + 2 * PAD]) {
      for (const s of [-1, 1]) {
        out.push({
          cx: run.horizontal ? m.x : m.x + s * off, cy: run.horizontal ? m.y + s * off : m.y, rank: rank + 100, side: true,
        });
        rank += 1;
      }
    }
  }
  return out;
}

/**
 * @param {{ id: string, points: {x:number,y:number}[], w: number, h: number }[]} items  callouts to place
 * @param {{ x:number, y:number, w:number, h:number, weight?: number }[]} obstacles  keep-clear boxes (weight 1 = a label, 3 = a card)
 * @param {{ x:number, y:number, w:number, h:number }} [bounds]  boxes may not leave this rectangle
 * @returns {Map<string, { x:number, y:number, w:number, h:number, cx:number, cy:number, moved:boolean, clear:boolean }>}
 */
export function placeEdgeLabels(items, obstacles = [], bounds = null) {
  const placed = [];
  const result = new Map();
  // short cables first: they have the fewest places to go
  const order = [...items].sort((a, b) => polylineLength(a.points) - polylineLength(b.points) || String(a.id).localeCompare(String(b.id)));
  for (const item of order) {
    const { w, h, points } = item;
    const mid = polylineMidpoint(points);
    let best = null;
    for (const c of candidatesFor(points, w, h)) {
      const box = boxAt(c.cx, c.cy, w, h);
      let score = c.rank * 0.01;
      if (c.side) score += 0.5;
      if (hasVertexInside(points, box)) score += 4;
      if (bounds) {
        const ox = Math.max(0, bounds.x - box.x, box.x + box.w - (bounds.x + bounds.w));
        const oy = Math.max(0, bounds.y - box.y, box.y + box.h - (bounds.y + bounds.h));
        score += (ox + oy) * 20;
      }
      for (const p of placed) score += overlapArea(box, p, PAD) * 4;
      for (const o of obstacles) {
        const area = overlapArea(box, o);
        if (area) score += area * (o.weight ?? 1) * 2;
      }
      if (!best || score < best.score - 1e-9) best = { score, box, cx: c.cx, cy: c.cy };
      if (score < 0.4) break; // first candidate in preference order with nothing in the way
    }
    placed.push(best.box);
    result.set(item.id, {
      ...best.box, cx: best.cx, cy: best.cy, moved: Math.hypot(best.cx - mid.x, best.cy - mid.y) > 0.5, clear: best.score < 0.4,
    });
  }
  return result;
}
