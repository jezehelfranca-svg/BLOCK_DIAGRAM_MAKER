// Renderer-neutral sheet geometry shared by the SVG, PDF and DXF exporters. Pure ES module: no DOM, no React.
//
// The scene is built from the SAME projection the canvas renders (`projectSheetToFlow`) plus the SAME routing
// helpers (`buildOrthogonalWaypoints`, `orthogonalizePolyline`, `computeLineJumpers`), so an exported drawing
// matches what the drafter sees. Nothing here rounds stored values; callers round once, at the point of display.

import {
  projectSheetToFlow, paperOf, GRID_COLUMNS, GRID_ROWS, NODE_SIZE, OPC_SIZE, resolveSourceRefs,
} from '../core/projection.js';
import {
  buildOrthogonalWaypoints, orthogonalizePolyline, axisOfPosition, polylineMidpoint, polylineLength as polylineLengthOf, computeLineJumpers,
} from '../core/routing.js';
import { roundUpWhole } from '../core/calculators.js';
import { SOURCE_REFERENCES } from '../data/sourceReferences.js';
import { resolveElementStatus, STATUS_STYLES } from '../core/status.js';
import {
  spliceTarget, connectionMatches, elementMatches, pointAlong,
} from '../core/splice.js';
import { isLineOnly } from '../core/lineOnly.js';
import { calloutSize, placeEdgeLabels } from './labelPlacement.js';

/** ISO 216 sheet sizes in millimetres (paper sizes in flow units live in projection.PAPER_SIZES). */
export const PAPER_MM = Object.freeze({
  A3: Object.freeze({ w: 420, h: 297 }),
  A2: Object.freeze({ w: 594, h: 420 }),
  A1: Object.freeze({ w: 841, h: 594 }),
  A0: Object.freeze({ w: 1189, h: 841 }),
});

/** Same constants as ui/TitleBlockOverlay.jsx so print and screen agree. */
export const FRAME = Object.freeze({
  margin: 24, band: 22, tbW: 660, tbH: 210,
});

export const DEFAULT_FILE_STEM = 'Telecom_Block_Diagram';

/** Splice closure marker: a small square set on the cable, this far in from the device edge. */
export const SPLICE = Object.freeze({
  size: 10, inset: 22, pitch: 14, fill: '#facc15', stroke: '#a16207',
});

/** Steps smaller than this beside a line-only route are drawn flat. */
const JOG = 16;

// ---------------------------------------------------------------------------
// Small shared helpers
// ---------------------------------------------------------------------------
/** Finite number or the fallback. Strings are accepted when they parse; null / '' / NaN / Infinity are not. */
export function fin(value, fallback = 0) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : fallback;
  if (typeof value === 'string' && value.trim() !== '') { const n = Number(value); return Number.isFinite(n) ? n : fallback; }
  return fallback;
}

const textOf = (v) => (v === undefined || v === null ? '' : String(v));

/** Shorten with an ASCII ellipsis so every renderer (incl. PDF Helvetica) can draw it. */
export function clip(value, max) {
  const s = textOf(value);
  return s.length > max ? `${s.slice(0, Math.max(0, max - 3))}...` : s;
}

/** Split into at most `maxLines` lines on any line break. Always returns at least one (possibly empty) line. */
export function textLines(value, maxLines = 20) {
  const lines = textOf(value).split(/\r\n|\r|\n/);
  return lines.slice(0, maxLines);
}

/** Safe file-name stem: letters, digits, dot, dash, underscore only. */
export function fileSlug(value, fallback = DEFAULT_FILE_STEM) {
  const slug = textOf(value).trim().replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+|[._]+$/g, '').slice(0, 80);
  return slug || fallback;
}

// ---- colours ---------------------------------------------------------------------------------------------------
const NAMED = {
  black: '#000000', white: '#ffffff', red: '#ff0000', green: '#008000', blue: '#0000ff', yellow: '#ffff00', orange: '#ffa500', purple: '#800080', gray: '#808080', grey: '#808080', cyan: '#00ffff', magenta: '#ff00ff', teal: '#008080', navy: '#000080', brown: '#a52a2a', pink: '#ffc0cb',
};

/**
 * Parse `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa` or a small named-colour set. Anything else (url(), expressions,
 * quotes, ...) returns null, so a colour taken from project data can never inject markup.
 * @returns {{ r: number, g: number, b: number, a: number } | null}  channels 0..255, alpha 0..1
 */
export function parseColor(value) {
  let s = textOf(value).trim().toLowerCase();
  if (NAMED[s]) s = NAMED[s];
  const m = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(s);
  if (!m) return null;
  let hex = m[1];
  if (hex.length <= 4) hex = [...hex].map((c) => c + c).join('');
  return {
    r: parseInt(hex.slice(0, 2), 16),
    g: parseInt(hex.slice(2, 4), 16),
    b: parseInt(hex.slice(4, 6), 16),
    a: hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1,
  };
}

export const toHex = ({ r, g, b }) => `#${[r, g, b].map((c) => Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, '0')).join('')}`;
const luminance = ({ r, g, b }) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;

/** A validated `#rrggbb` colour (alpha dropped) or the fallback. */
export function safeColor(value, fallback = '#000000') {
  const c = parseColor(value);
  return c ? toHex(c) : fallback;
}

/**
 * Ink colour for TEXT / thin lines on white paper. The canvas is dark-themed, so stored note / zone colours are often
 * pale (#fde68a, #7dd3fc): those are unreadable on paper and are replaced by the fallback.
 */
export function inkColor(value, fallback = '#111827') {
  const c = parseColor(value);
  return c && luminance(c) < 0.62 ? toHex(c) : fallback;
}

// ---------------------------------------------------------------------------
// Handle anchors (mirror ui/nodes/TelecomNode.jsx LOOSE_HANDLES + portLayout)
// ---------------------------------------------------------------------------
const LOOSE = {
  n: ['top', 0.5], ne: ['top', 0.88], e: ['right', 0.5], se: ['right', 0.84], s: ['bottom', 0.5], sw: ['bottom', 0.12], w: ['left', 0.5], nw: ['left', 0.16],
};
const spread = (index, count) => (count === 1 ? 34 : 18 + ((index + 0.5) * 64) / count);

function portAnchors(ports) {
  const groups = { in: [], out: [], bidir: [] };
  for (const p of Array.isArray(ports) ? ports : []) groups[p.direction in groups ? p.direction : 'bidir'].push(p);
  const map = new Map();
  const place = (list, pos) => list.forEach((p, i) => map.set(p.id, [pos, spread(i, list.length) / 100]));
  place(groups.in, 'left');
  place(groups.out, 'right');
  place(groups.bidir, 'bottom');
  return map;
}

function anchorOn(box, pos, f) {
  switch (pos) {
    case 'top': return { x: box.x + box.w * f, y: box.y, pos };
    case 'bottom': return { x: box.x + box.w * f, y: box.y + box.h, pos };
    case 'left': return { x: box.x, y: box.y + box.h * f, pos };
    default: return { x: box.x + box.w, y: box.y + box.h * f, pos: 'right' };
  }
}

const centerOf = (box) => ({ x: box.x + box.w / 2, y: box.y + box.h / 2 });

/** Loose handle on `box` that faces `other` (same rule as projection.looseHandles, applied per end). */
function facing(box, other) {
  const a = centerOf(box);
  const b = centerOf(other);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? 'e' : 'w';
  return dy >= 0 ? 's' : 'n';
}

function resolveAnchor(node, handleId, otherBox) {
  const { box } = node;
  // A line-only route has no card: every cable meets at its centre.
  if (node.kind === 'junction') return anchorOn(box, LOOSE[facing(box, otherBox)][0], 0);
  if (node.kind === 'opc') return handleId === 'out' ? anchorOn(box, 'right', 0.5) : anchorOn(box, 'left', 0.5);
  const loose = LOOSE[handleId];
  if (loose) return anchorOn(box, loose[0], loose[1]);
  const port = node.portAnchors.get(handleId);
  if (port) return anchorOn(box, port[0], port[1]);
  const [pos, f] = LOOSE[facing(box, otherBox)];
  return anchorOn(box, pos, f);
}

// ---------------------------------------------------------------------------
// Scene
// ---------------------------------------------------------------------------
const noteBox = (n) => {
  const lines = textLines(n.text);
  const longest = Math.max(1, ...lines.map((l) => l.length));
  return { x: n.x, y: n.y, w: longest * n.fontSize * (n.bold ? 0.6 : 0.54), h: lines.length * n.fontSize * 1.25 + 2 };
};

/** Status legend rows for a sheet, in the fixed vocabulary order. */
function legendItems(elements, splices) {
  const used = new Set(elements.map((e) => e.design?.key).filter(Boolean));
  const rows = Object.keys(STATUS_STYLES).filter((k) => used.has(k)).map((k) => ({ kind: 'status', key: k, ...STATUS_STYLES[k] }));
  if (splices.length) rows.push({ kind: 'splice', key: 'SPLICE', label: 'SPLICE CLOSURE', fill: SPLICE.fill, stroke: SPLICE.stroke });
  return rows;
}

/**
 * Resolve one sheet into plain drawable data.
 * @param {object} project  v2 project
 * @param {string} sheetId
 * @param {Map<string, object>} [catalogMap]  catalogue `byId` (symbol artwork lookup)
 * @param {{ legend?: boolean }} [options]  legend: list the statuses and closures used on the sheet (default true)
 */
export function buildSheetScene(project, sheetId, catalogMap, { legend: withLegend = true } = {}) {
  const flow = projectSheetToFlow(project, sheetId, catalogMap);
  const { sheet } = flow;
  const meta = project.db.meta || {};
  const sheetIndex = Math.max(0, project.sheets.findIndex((s) => s.id === sheet.id));
  const sheetCount = project.sheets.length;
  const paper = paperOf(sheet.paperSize);
  const paperKey = PAPER_MM[sheet.paperSize] ? sheet.paperSize : 'A1';
  const connById = new Map(project.db.connections.map((c) => [c.id, c]));
  const sourceRefs = resolveSourceRefs(project, SOURCE_REFERENCES);

  const zones = [];
  const elements = [];
  const opcs = [];
  const notes = [];
  const junctions = [];
  const nodeIndex = new Map();

  for (const node of flow.nodes) {
    const d = node.data || {};
    const x = fin(node.position?.x);
    const y = fin(node.position?.y);
    if (node.type === 'zone') {
      zones.push({
        id: node.id,
        x,
        y,
        w: Math.max(0, fin(node.style?.width, 500)),
        h: Math.max(0, fin(node.style?.height, 300)),
        label: textOf(d.label),
        description: textOf(d.description),
        wbsCode: textOf(d.wbsCode),
        lineStyle: textOf(d.lineStyle) || 'dashed',
        lineWidth: Math.max(0.5, fin(d.lineWidth, 2)),
        lineColor: textOf(d.lineColor),
        fillColor: textOf(d.fillColor),
      });
    } else if (node.type === 'telecom') {
      const box = {
        x, y, w: Math.max(1, fin(node.width, NODE_SIZE.w)), h: Math.max(1, fin(node.height, NODE_SIZE.h)),
      };
      if (isLineOnly({ metadata: d.metadata })) {
        const tag = textOf(d.tag) || 'UNTAGGED';
        junctions.push({ id: node.id, tag, ...box });
        nodeIndex.set(node.id, { kind: 'junction', box: { x: x + box.w / 2, y: y + box.h / 2, w: 0, h: 0 }, portAnchors: new Map() });
        // The name sits at the foot of the space the card took, clear of the line through its middle.
        notes.push({
          id: `${node.id}:name`, kind: 'text', text: textOf(d.description) || tag, x, y: y + box.h - 14, fontSize: 9, bold: true, color: '#111827',
        });
        continue;
      }
      const element = {
        id: node.id,
        tag: textOf(d.tag) || 'UNTAGGED',
        description: textOf(d.description),
        subsystem: textOf(d.subsystem) || textOf(d.deviceType) || 'TELECOM',
        quantity: fin(d.quantity, 1),
        status: textOf(d.status),
        materialId: textOf(d.materialId),
        presetId: textOf(d.presetId),
        sourceRef: textOf(d.sourceRef),
        layer: textOf(d.metadata?.layer),
        color: textOf(d.symbol?.color || d.metadata?.color),
        symbol: d.symbol || null,
        mto: !!d.mtoLink,
        design: resolveElementStatus({ status: d.status, metadata: d.metadata }),
        ...box,
      };
      elements.push(element);
      nodeIndex.set(node.id, {
        kind: 'element', box, portAnchors: portAnchors(d.ports), element: d.elementId || node.id,
      });
    } else if (node.type === 'opc') {
      const box = {
        x, y, w: fin(node.width, OPC_SIZE.w), h: fin(node.height, OPC_SIZE.h),
      };
      opcs.push({
        key: node.id,
        direction: d.direction === 'IN' ? 'IN' : 'OUT',
        connectionId: textOf(d.connectionId),
        connectionTag: textOf(d.connectionTag),
        service: textOf(d.service),
        medium: textOf(d.medium),
        remoteSheetNo: textOf(d.remoteSheetNo),
        remoteGridRef: textOf(d.remoteGridRef),
        remoteElementTag: textOf(d.remoteElementTag),
        remoteRef: textOf(d.remoteRef),
        ...box,
      });
      nodeIndex.set(node.id, { kind: 'opc', box, portAnchors: new Map() });
    } else if (node.type === 'note') {
      notes.push({
        id: node.id,
        kind: textOf(d.kind) || 'text',
        text: textOf(d.text),
        x,
        y,
        fontSize: Math.max(4, fin(d.fontSize, 11)),
        bold: /^(bold|[6-9]\d\d)$/.test(textOf(d.fontWeight)),
        color: textOf(d.color),
      });
    }
  }

  // A line-only route slides onto the level of a neighbour facing it, so the cable runs straight in.
  for (const j of junctions) {
    const point = nodeIndex.get(j.id).box;
    // Cables ending here go first: that is the side a reader follows into the route.
    for (const edge of [...flow.edges.filter((e) => e.target === j.id), ...flow.edges.filter((e) => e.source === j.id)]) {
      const other = nodeIndex.get(edge.target === j.id ? edge.source : edge.target);
      if (!other || other.kind === 'junction') continue;
      const next = centerOf(other.box);
      if (Math.abs(next.x - point.x) >= Math.abs(next.y - point.y) && Math.abs(next.y - point.y) <= j.h / 2) { point.y = next.y; break; }
    }
  }

  // ---- edges: identical routing rules to SchematicEdge ------------------------------------------------------
  const routed = [];
  for (const edge of flow.edges) {
    const s = nodeIndex.get(edge.source);
    const t = nodeIndex.get(edge.target);
    if (!s || !t) continue;
    const from = resolveAnchor(s, edge.sourceHandle, t.box);
    const to = resolveAnchor(t, edge.targetHandle, s.box);
    let vertices = Array.isArray(edge.data?.vertices) ? edge.data.vertices : [];
    // Bends drawn for the old card edge would leave a small step beside a line-only route: level them.
    for (const end of [s, t]) {
      if (end.kind === 'junction') vertices = vertices.map((v) => (Math.abs(v.y - end.box.y) <= JOG ? { x: v.x, y: end.box.y } : v));
    }
    const a = { x: from.x, y: from.y };
    const b = { x: to.x, y: to.y };
    const points = vertices.length
      ? orthogonalizePolyline([a, ...vertices, b], axisOfPosition(from.pos))
      : buildOrthogonalWaypoints(a, b, from.pos, to.pos);
    if (points.length < 2) continue;
    routed.push({
      id: edge.id, source: edge.source, target: edge.target, points, edge, noArrow: t.kind === 'junction',
    });
  }
  const { jumpers } = computeLineJumpers(routed.map((r) => ({
    id: r.id, points: r.points, source: r.source, target: r.target,
  })));
  const edges = routed.map(({ id, source, target, points, edge, noArrow }) => {
    const data = edge.data || {};
    const conn = connById.get(data.connectionId);
    const length = conn?.mtoLink ? roundUpWhole(conn.mtoLink.physicalLengthM) : null; // whole metres, rounded up once, here
    return {
      id,
      connectionId: textOf(data.connectionId),
      source,
      target,
      points,
      jumpers: jumpers.get(id) || [],
      opc: !!data.opc,
      noArrow,
      tag: textOf(edge.label),
      spec: textOf(data.cableType || data.medium),
      lengthLabel: length === null ? '' : `${length} m`,
      lineStyle: textOf(data.lineStyle) || 'solid',
      lineColor: textOf(data.lineColor),
      lineWidth: Math.max(0.5, fin(data.lineWidth, 2.5)),
      mid: polylineMidpoint(points),
      label: null,
    };
  });

  // ---- splice closures: drawn on the cable they join (not as cards) -------------------------------------------
  const splices = [];
  const stacked = new Map();
  const drawnHere = new Set([...nodeIndex.keys()]);
  for (const el of project.db.elements) {
    if (drawnHere.has(el.id)) continue;
    const target = spliceTarget(el);
    if (!target) continue;
    const edge = edges.find((e) => !e.opc && connectionMatches(connById.get(e.connectionId), target.link));
    if (!edge) continue;
    const conn = connById.get(edge.connectionId);
    const fromEl = project.db.elements.find((x) => x.id === conn.fromElementId);
    const toEl = project.db.elements.find((x) => x.id === conn.toElementId);
    let end = 'mid';
    if (target.node) {
      if (elementMatches(fromEl, target.node)) end = 'from';
      else if (elementMatches(toEl, target.node)) end = 'to';
    }
    const slotKey = `${edge.id}|${end}`;
    const slot = stacked.get(slotKey) || 0;
    stacked.set(slotKey, slot + 1);
    const reach = SPLICE.inset + slot * SPLICE.pitch;
    const at = end === 'mid' ? pointAlong(edge.points, polylineLengthOf(edge.points) / 2 + slot * SPLICE.pitch) : pointAlong(edge.points, reach, end === 'to');
    splices.push({
      id: el.id, tag: textOf(el.tag), edgeId: edge.id, end, x: at.x, y: at.y, size: SPLICE.size,
    });
  }

  // ---- sheet frame + title block ----------------------------------------------------------------------------
  const showFrame = sheet.titleBlock?.showSheet !== false;
  const { margin, band, tbW, tbH } = FRAME;
  const left = margin;
  const top = margin;
  const right = paper.w - margin;
  const bottom = paper.h - margin;
  const colW = (right - left) / GRID_COLUMNS;
  const rowH = (bottom - top) / GRID_ROWS;
  const tbX = right - tbW;
  const tbY = bottom - tbH;
  const rh = tbH / 5;
  const sheetLabel = `${sheet.sheetNo || `SH-${String(sheetIndex + 1).padStart(2, '0')}`} of ${sheetCount}`;
  const refs = sourceRefs.length ? sourceRefs.join(' | ') : '-';
  const cell = (label, value, x, y, w, size, max) => ({
    label, value: clip(value, max), x, y, w, h: rh, size,
  });
  const frame = showFrame ? {
    outer: { x: 0, y: 0, w: paper.w, h: paper.h },
    border: { x: left, y: top, w: right - left, h: bottom - top },
    inner: {
      x: left + band, y: top + band, w: right - left - band * 2, h: bottom - top - band * 2,
    },
    band,
    cols: Array.from({ length: GRID_COLUMNS }, (_, i) => ({ label: String(i + 1), center: left + colW * (i + 0.5), edge: left + colW * i })),
    rows: Array.from({ length: GRID_ROWS }, (_, i) => ({ label: String.fromCharCode(65 + i), center: top + rowH * (i + 0.5), edge: top + rowH * i })),
    left,
    top,
    right,
    bottom,
    titleBlock: {
      x: tbX,
      y: tbY,
      w: tbW,
      h: tbH,
      cells: [
        cell('PROJECT', meta.project, tbX, tbY, tbW, 17, 52),
        cell('CLIENT', meta.client, tbX, tbY + rh, tbW / 2, 14, 26),
        cell('CONTRACTOR', meta.contractor, tbX + tbW / 2, tbY + rh, tbW / 2, 14, 26),
        cell('TITLE', sheet.title || meta.title, tbX, tbY + rh * 2, tbW, 16, 50),
        cell('DOCUMENT NO.', meta.documentNo, tbX, tbY + rh * 3, tbW * 0.5, 14, 32),
        cell('SHEET', sheetLabel, tbX + tbW * 0.5, tbY + rh * 3, tbW * 0.3, 14, 14),
        cell('REV', sheet.revision || meta.revision, tbX + tbW * 0.8, tbY + rh * 3, tbW * 0.2, 16, 6),
        cell('SOURCE REFERENCES', refs, tbX, tbY + rh * 4, tbW, 11, 96),
      ],
    },
  } : null;

  // ---- legend (statuses + closures actually used on this sheet) ---------------------------------------------
  const rows = withLegend ? legendItems(elements, splices) : [];
  let legend = null;
  if (rows.length) {
    const lw = Math.max(...rows.map((r) => r.label.length)) * 6.4 + 40;
    const lh = 22 + rows.length * 15;
    const lx = (frame ? frame.titleBlock.x : paper.w - margin) - 12 - lw;
    const ly = (frame ? frame.inner.y + frame.inner.h : paper.h - margin) - 8 - lh;
    legend = {
      x: lx, y: ly, w: lw, h: lh, rows,
    };
  }

  // ---- cable callouts: each on its own cable, clear of the other callouts, cards, notes, closures and frame ----
  const obstacles = [];
  for (const el of elements) obstacles.push({ x: el.x, y: el.y, w: el.w, h: el.h, weight: 3 });
  for (const o of opcs) obstacles.push({ x: o.x, y: o.y, w: o.w, h: o.h, weight: 3 });
  for (const n of notes) obstacles.push({ ...noteBox(n), weight: 1 });
  for (const z of zones) {
    obstacles.push({
      x: z.x + 9, y: z.y + 6, w: Math.min(z.w - 18, (z.label.length + z.wbsCode.length + 4) * 7.4), h: 16, weight: 1,
    });
  }
  for (const sp of splices) obstacles.push({ x: sp.x - sp.size / 2, y: sp.y - sp.size / 2, w: sp.size, h: sp.size, weight: 1 });
  if (frame) {
    const tb = frame.titleBlock;
    obstacles.push({ x: tb.x, y: tb.y, w: tb.w, h: tb.h, weight: 3 });
  }
  if (legend) obstacles.push({ ...legend, weight: 3 });
  const labelled = edges.filter((e) => !e.opc && (e.tag || e.spec || e.lengthLabel));
  const items = labelled.map((e) => {
    const size = calloutSize(clip(e.tag, 40), clip([e.spec, e.lengthLabel].filter(Boolean).join(' | '), 46));
    return { id: e.id, points: e.points, ...size };
  });
  const bounds = frame ? { ...frame.inner } : { x: 0, y: 0, w: paper.w, h: paper.h };
  const labels = placeEdgeLabels(items, obstacles, bounds);
  for (const e of labelled) e.label = labels.get(e.id) || null;

  return {
    sheet,
    sheetIndex,
    sheetCount,
    paper: { w: paper.w, h: paper.h },
    paperKey,
    mm: PAPER_MM[paperKey],
    meta,
    sourceRefs,
    frame,
    zones,
    elements,
    junctions,
    edges,
    splices,
    legend,
    opcs,
    notes,
  };
}

/** `<documentNo>_<sheetNo>` file stem for a sheet. */
export const sheetFileStem = (project, sheet) => `${fileSlug(project.db.meta?.documentNo)}_${fileSlug(sheet.sheetNo, fileSlug(sheet.id, 'sheet'))}`;

/** Sheets selected by `sheetIds` (null / undefined = all), in project order. */
export function selectSheets(project, sheetIds = null) {
  if (!Array.isArray(sheetIds)) return project.sheets;
  const wanted = new Set(sheetIds);
  return project.sheets.filter((s) => wanted.has(s.id));
}
