// Zero-dependency vector PDF 1.4 emitter. Pure ES module: no DOM, no CDN, no external font files.
//
// Every sheet becomes one page of native vector operators (re / m / l / c / S / f / B / BT Tj ET) in the built-in
// Helvetica and Helvetica-Bold Type 1 fonts. The file is plain ASCII (plus a binary-marker comment), content
// streams are uncompressed, and the xref table is computed from real byte offsets.
//
// Security: user text only ever reaches the file through `sanitizePdfText` + `pdfLiteral`, which transliterate or
// replace non-ASCII, drop control characters and escape `\`, `(` and `)`, so text can never close a string or
// inject PDF operators.

import {
  buildSheetScene, selectSheets, clip, textLines, parseColor, safeColor, inkColor, SPLICE,
} from './sheetScene.js';
import { polylineToSvgPathWithJumpers } from '../core/routing.js';
import { calloutSize } from './labelPlacement.js';
import { buildEquipmentRows, buildCableRows, CABLE_COLUMN } from './csvExporter.js';

export const PDF_SCHEDULE_ROWS_PER_PAGE = 28;
const A4_LANDSCAPE = { w: 842, h: 595 };
const PT_PER_MM = 72 / 25.4;

// ---------------------------------------------------------------------------
// Text safety + Helvetica metrics (Adobe AFM advance widths, 1/1000 em, code points 32..126)
// ---------------------------------------------------------------------------
const W_REGULAR = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
const W_BOLD = [278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584];

const TRANSLIT = {
  '→': '->', '←': '<-', '↔': '<->', '·': '|', '•': '*', '–': '-', '—': '-', '−': '-', '…': '...', '°': ' deg', '±': '+/-', '×': 'x', 'µ': 'u', 'Ω': 'ohm', '‘': "'", '’': "'", '“': '"', '”': '"', '€': 'EUR', '©': '(c)', '®': '(R)', '™': '(TM)', 'ß': 'ss', 'Æ': 'AE', 'æ': 'ae', 'Ø': 'O', 'ø': 'o', 'Đ': 'D', 'đ': 'd', 'Ł': 'L', 'ł': 'l',
};

/** Printable ASCII only: transliterate common symbols, fold accents, drop controls, replace the rest with `?`. */
export function sanitizePdfText(value) {
  const raw = value === undefined || value === null ? '' : String(value);
  return raw
    .replace(/[^\u0000-\u007F]/gu, (ch) => TRANSLIT[ch] ?? ch)
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .replace(/[^ -~]/gu, '?');
}

/** PDF literal string `( ... )` with `\`, `(` and `)` escaped. The input is sanitised first. */
export function pdfLiteral(value) {
  return `(${sanitizePdfText(value).replace(/[\\()]/g, (c) => `\\${c}`)})`;
}

/** Width of `value` in points at `size` (Helvetica / Helvetica-Bold). */
export function textWidth(value, size, bold = false) {
  const table = bold ? W_BOLD : W_REGULAR;
  let units = 0;
  for (const ch of sanitizePdfText(value)) units += table[ch.charCodeAt(0) - 32] ?? 556;
  return (units * size) / 1000;
}

/** Trim `value` with an ASCII ellipsis until it fits `width` points. */
function fitText(value, width, size, bold) {
  let s = sanitizePdfText(value);
  if (textWidth(s, size, bold) <= width) return s;
  while (s.length > 1 && textWidth(`${s}...`, size, bold) > width) s = s.slice(0, -1);
  return `${s.trimEnd()}...`;
}

// ---------------------------------------------------------------------------
// Content stream canvas (top-left origin, y down: the page transform flips PDF's y axis once)
// ---------------------------------------------------------------------------
const f = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return '0';
  return String(Math.round(n * 100) / 100);
};
const rgbOps = (hex) => {
  const c = parseColor(hex) || { r: 0, g: 0, b: 0 };
  return `${f(c.r / 255)} ${f(c.g / 255)} ${f(c.b / 255)}`;
};
const mix = (hex, alpha) => { // blend onto white paper: avoids needing an ExtGState for fill transparency
  const c = parseColor(hex);
  if (!c) return '#ffffff';
  const a = Math.max(0, Math.min(1, alpha));
  const ch = (v) => Math.round(255 * (1 - a) + v * a).toString(16).padStart(2, '0');
  return `#${ch(c.r)}${ch(c.g)}${ch(c.b)}`;
};
const DASH = { dashed: [8, 5], dotted: [1.5, 4], dashdot: [12, 4, 2, 4] };

class Page {
  constructor(width, height, scale = 1) {
    this.width = width;
    this.height = height;
    this.ops = [`${f(scale)} 0 0 ${f(-scale)} 0 ${f(height)} cm`, '1 j 1 J'];
  }

  style({ stroke, fill, lw = 1, dash } = {}) {
    this.ops.push(`${f(Math.max(0.05, lw))} w`, dash ? `[${dash.map(f).join(' ')}] 0 d` : '[] 0 d');
    if (stroke) this.ops.push(`${rgbOps(stroke)} RG`);
    if (fill) this.ops.push(`${rgbOps(fill)} rg`);
  }

  paint({ stroke, fill }, closed = false) {
    const close = closed ? 'h ' : '';
    if (stroke && fill) this.ops.push(`${close}B`);
    else if (stroke) this.ops.push(`${close}S`);
    else if (fill) this.ops.push(`${close}f`);
    else this.ops.push('n');
  }

  rect(x, y, w, h, o = {}) {
    this.ops.push('q');
    this.style(o);
    this.ops.push(`${f(x)} ${f(y)} ${f(w)} ${f(h)} re`);
    this.paint(o);
    this.ops.push('Q');
  }

  line(x1, y1, x2, y2, o = {}) {
    this.ops.push('q');
    this.style({ ...o, fill: undefined });
    this.ops.push(`${f(x1)} ${f(y1)} m ${f(x2)} ${f(y2)} l S`, 'Q');
  }

  poly(points, closed, o = {}) {
    if (points.length < 2) return;
    this.ops.push('q');
    this.style(o);
    this.ops.push(points.map((p, i) => `${f(p.x)} ${f(p.y)} ${i === 0 ? 'm' : 'l'}`).join(' '));
    this.paint(o, closed);
    this.ops.push('Q');
  }

  /** Cable path from the shared SVG path builder (M / L / A): hops become Bezier semicircles bulging up. */
  path(d, o = {}) {
    const tokens = d.match(/[MLA]|-?\d+(?:\.\d+)?(?:e-?\d+)?/g) || [];
    const ops = [];
    let i = 0;
    let cx = 0;
    let cy = 0;
    while (i < tokens.length) {
      const cmd = tokens[i]; i += 1;
      if (cmd === 'M' || cmd === 'L') {
        cx = Number(tokens[i]); cy = Number(tokens[i + 1]); i += 2;
        ops.push(`${f(cx)} ${f(cy)} ${cmd === 'M' ? 'm' : 'l'}`);
      } else if (cmd === 'A') {
        const r = Number(tokens[i]);
        const ex = Number(tokens[i + 5]);
        const ey = Number(tokens[i + 6]);
        i += 7;
        const lift = (4 / 3) * (Number.isFinite(r) ? r : 6);
        ops.push(`${f(cx)} ${f(cy - lift)} ${f(ex)} ${f(ey - lift)} ${f(ex)} ${f(ey)} c`);
        cx = ex; cy = ey;
      } else break;
    }
    if (!ops.length) return;
    this.ops.push('q');
    this.style({ ...o, fill: undefined });
    this.ops.push(ops.join(' '), 'S', 'Q');
  }

  text(x, y, value, {
    size = 10, bold = false, color = '#000000', anchor = 'start',
  } = {}) {
    const s = sanitizePdfText(value);
    if (!s) return;
    const w = textWidth(s, size, bold);
    const px = anchor === 'middle' ? x - w / 2 : anchor === 'end' ? x - w : x;
    this.ops.push(`BT /${bold ? 'F2' : 'F1'} ${f(size)} Tf ${rgbOps(color)} rg 1 0 0 -1 ${f(px)} ${f(y)} Tm ${pdfLiteral(s)} Tj ET`);
  }

  content() { return this.ops.join('\n'); }
}

// ---------------------------------------------------------------------------
// Sheet pages
// ---------------------------------------------------------------------------
function drawSheet(page, scene, mono) {
  const ink = mono ? '#000000' : '#1e3a5f';
  const muted = mono ? '#000000' : '#475569';
  const textInk = mono ? '#000000' : '#0f172a';
  const { frame } = scene;

  if (frame) {
    page.rect(frame.outer.x, frame.outer.y, frame.outer.w, frame.outer.h, { stroke: ink, lw: 2 });
    page.rect(frame.border.x, frame.border.y, frame.border.w, frame.border.h, { stroke: ink, lw: 2.5 });
    page.rect(frame.inner.x, frame.inner.y, frame.inner.w, frame.inner.h, { stroke: ink, lw: 1.2 });
    frame.cols.forEach((c, i) => {
      if (i > 0) {
        page.line(c.edge, frame.top, c.edge, frame.top + frame.band, { stroke: ink, lw: 1.2 });
        page.line(c.edge, frame.bottom - frame.band, c.edge, frame.bottom, { stroke: ink, lw: 1.2 });
      }
      page.text(c.center, frame.top + frame.band - 6, c.label, { size: 13, color: muted, anchor: 'middle' });
      page.text(c.center, frame.bottom - 6, c.label, { size: 13, color: muted, anchor: 'middle' });
    });
    frame.rows.forEach((r, i) => {
      if (i > 0) {
        page.line(frame.left, r.edge, frame.left + frame.band, r.edge, { stroke: ink, lw: 1.2 });
        page.line(frame.right - frame.band, r.edge, frame.right, r.edge, { stroke: ink, lw: 1.2 });
      }
      page.text(frame.left + frame.band / 2, r.center + 5, r.label, { size: 13, color: muted, anchor: 'middle' });
      page.text(frame.right - frame.band / 2, r.center + 5, r.label, { size: 13, color: muted, anchor: 'middle' });
    });
    const tb = frame.titleBlock;
    page.rect(tb.x, tb.y, tb.w, tb.h, { stroke: ink, fill: '#ffffff', lw: 2 });
    for (const c of tb.cells) {
      page.rect(c.x, c.y, c.w, c.h, { stroke: ink, lw: 1.2 });
      page.text(c.x + 6, c.y + 12, c.label, { size: 9, color: muted });
      page.text(c.x + 8, c.y + c.h - 9, fitText(c.value, c.w - 14, c.size, true), { size: c.size, bold: true, color: textInk });
    }
  }

  for (const z of scene.zones) {
    const stroke = mono ? '#000000' : safeColor(z.lineColor, '#0369a1');
    const fillC = parseColor(z.fillColor);
    page.rect(z.x, z.y, z.w, z.h, {
      stroke,
      fill: !mono && fillC ? mix(z.fillColor, fillC.a) : undefined,
      lw: mono ? Math.min(z.lineWidth, 2) : z.lineWidth,
      dash: DASH[z.lineStyle] ?? (z.lineStyle === 'solid' ? undefined : DASH.dashed),
    });
    const labelInk = mono ? '#000000' : inkColor(z.lineColor, '#0369a1');
    page.text(z.x + 9, z.y + 19, fitText(`${z.wbsCode ? `[${z.wbsCode}] ` : ''}${z.label || 'ZONE'}`, Math.max(20, z.w - 18), 12, true), { size: 12, bold: true, color: labelInk });
    if (z.description && z.description !== z.label) page.text(z.x + 9, z.y + 33, fitText(z.description, Math.max(20, z.w - 18), 9, false), { size: 9, color: labelInk });
  }

  for (const e of scene.edges) {
    const color = mono ? '#000000' : safeColor(e.lineColor, '#2563eb');
    const lw = mono ? Math.min(e.lineWidth, 2) : e.lineWidth;
    page.path(polylineToSvgPathWithJumpers(e.points, e.jumpers), { stroke: color, lw, dash: DASH[e.lineStyle] ?? (e.opc ? [6, 4] : undefined) });
    const n = e.points.length;
    const b = e.points[n - 1];
    let a = e.points[n - 2];
    for (let i = n - 2; i >= 0 && Math.hypot(b.x - a.x, b.y - a.y) < 1e-6; i -= 1) a = e.points[i];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len > 1e-6) {
      const ux = (b.x - a.x) / len;
      const uy = (b.y - a.y) / len;
      const bx = b.x - ux * 11;
      const by = b.y - uy * 11;
      page.poly([b, { x: bx - uy * 4.5, y: by + ux * 4.5 }, { x: bx + uy * 4.5, y: by - ux * 4.5 }], true, { fill: color, stroke: color, lw: 0.5 });
    }
  }

  for (const el of scene.elements) {
    const color = mono ? '#000000' : safeColor(el.color, '#3b82f6');
    const design = el.design || null;
    const tinted = !mono && design;
    page.rect(el.x, el.y, el.w, el.h, { stroke: tinted ? design.stroke : color, fill: tinted ? design.fill : '#ffffff', lw: 2 });
    const statusText = design ? design.label : '';
    const statusW = statusText ? textWidth(statusText, 8, true) + 8 : 0;
    page.text(el.x + 8, el.y + 14, fitText(el.subsystem, el.w - 24 - Math.max(26, statusW), 8, false), { size: 8, color: muted });
    if (statusText) page.text(el.x + el.w - 8, el.y + 14, statusText, { size: 8, bold: true, color: mono ? textInk : design.ink, anchor: 'end' });
    if (el.quantity > 1) page.text(el.x + el.w - 8, statusText ? el.y + 30 : el.y + 14, `x${Math.ceil(el.quantity - 1e-9)}`, { size: 9, bold: true, color: textInk, anchor: 'end' });
    page.rect(el.x + el.w / 2 - 19, el.y + 25, 38, 28, { stroke: color, lw: 2 });
    page.text(el.x + el.w / 2, el.y + 72, fitText(el.tag, el.w - 12, 11, true), { size: 11, bold: true, color: textInk, anchor: 'middle' });
    if (el.description) page.text(el.x + el.w / 2, el.y + 85, fitText(el.description, el.w - 12, 8, false), { size: 8, color: muted, anchor: 'middle' });
  }

  for (const sp of scene.splices) {
    page.rect(sp.x - sp.size / 2, sp.y - sp.size / 2, sp.size, sp.size, { stroke: mono ? '#000000' : SPLICE.stroke, fill: mono ? '#ffffff' : SPLICE.fill, lw: 1.5 });
  }

  for (const o of scene.opcs) {
    const point = Math.min(16, o.w / 4);
    const color = mono ? '#000000' : '#d97706';
    page.poly([[0, 0], [o.w - point, 0], [o.w, o.h / 2], [o.w - point, o.h], [0, o.h]].map(([px, py]) => ({ x: o.x + px, y: o.y + py })), true, { stroke: color, fill: '#ffffff', lw: 2 });
    page.text(o.x + 10, o.y + 17, fitText(`${o.direction}  ${o.connectionTag || o.connectionId}`, o.w - 30, 11, true), { size: 11, bold: true, color: textInk });
    page.text(o.x + 10, o.y + 32, fitText(o.service || o.medium, o.w - 30, 9, false), { size: 9, color: muted });
    page.text(o.x + 10, o.y + 46, fitText(o.remoteRef, o.w - 30, 9, false), { size: 9, color: textInk });
  }

  for (const e of scene.edges) {
    if (e.opc || !(e.tag || e.spec || e.lengthLabel)) continue;
    const tag = clip(e.tag, 40);
    const spec = clip([e.spec, e.lengthLabel].filter(Boolean).join(' | '), 46);
    const box = e.label || { ...calloutSize(tag, spec), cx: e.mid.x, cy: e.mid.y };
    const w = box.w;
    const h = box.h;
    page.rect(box.cx - w / 2, box.cy - h / 2, w, h, { stroke: mono ? '#000000' : '#94a3b8', fill: '#ffffff', lw: 0.6 });
    let cy = box.cy - h / 2 + 2;
    if (tag) { cy += 10; page.text(box.cx, cy, tag, { size: 11, bold: true, color: textInk, anchor: 'middle' }); cy += 1; }
    if (spec) { cy += 10; page.text(box.cx, cy, spec, { size: 9, color: muted, anchor: 'middle' }); }
  }

  if (scene.legend) {
    const lg = scene.legend;
    page.rect(lg.x, lg.y, lg.w, lg.h, { stroke: ink, fill: '#ffffff', lw: 1 });
    page.text(lg.x + 8, lg.y + 14, 'LEGEND', { size: 9, bold: true, color: muted });
    lg.rows.forEach((row, i) => {
      const y = lg.y + 22 + i * 15;
      page.rect(lg.x + 8, y + 1, 16, 10, { stroke: mono ? '#000000' : row.stroke, fill: mono ? '#ffffff' : row.fill, lw: 1.5 });
      page.text(lg.x + 32, y + 10, row.label, { size: 9, color: textInk });
    });
  }

  for (const n of scene.notes) {
    const color = mono ? '#000000' : inkColor(n.color, '#111827');
    textLines(n.text).forEach((line, i) => page.text(n.x, n.y + n.fontSize * (1 + i * 1.25), line, { size: n.fontSize, bold: n.bold, color }));
  }
}

// ---------------------------------------------------------------------------
// Schedule pages
// ---------------------------------------------------------------------------
const EQUIPMENT_COLS = [
  { name: 'Tag', width: 110, get: (r) => r[0] },
  { name: 'Description', width: 230, get: (r) => r[1] },
  { name: 'Subsystem', width: 70, get: (r) => r[3] },
  { name: 'Material ID', width: 130, get: (r) => r[5] },
  { name: 'Qty', width: 36, get: (r) => r[6] },
  { name: 'Status', width: 60, get: (r) => r[7] },
  { name: 'Sheet', width: 60, get: (r) => r[9] },
  { name: 'Grid', width: 62, get: (r) => r[10] },
];
const CABLE_COLS = [
  { name: 'Cable No.', width: 115, get: (r) => r[CABLE_COLUMN['Cable No.']] },
  { name: 'From', width: 135, get: (r) => r[CABLE_COLUMN.From] },
  { name: 'To', width: 135, get: (r) => r[CABLE_COLUMN.To] },
  { name: 'Cable Type', width: 140, get: (r) => r[CABLE_COLUMN['Cable Type']] },
  { name: 'OD (mm)', width: 54, get: (r) => r[CABLE_COLUMN['OD (mm)']] },
  { name: 'Medium / Service', width: 150, get: (r) => [r[CABLE_COLUMN.Medium], r[CABLE_COLUMN.Service]].filter(Boolean).join(' / ') },
  { name: 'Takeoff (m)', width: 70, get: (r) => r[CABLE_COLUMN['MTO Takeoff (m)']] },
];

function schedulePages(title, projectLine, columns, rows, pageCount) {
  const pages = [];
  const left = 36;
  const rowH = 16;
  const top = 78;
  const total = columns.reduce((sum, c) => sum + c.width, 0);
  const k = (A4_LANDSCAPE.w - left * 2) / total; // stretch the columns to the printable width
  for (let p = 0; p < pageCount; p += 1) {
    const page = new Page(A4_LANDSCAPE.w, A4_LANDSCAPE.h);
    page.text(left, 40, title, { size: 15, bold: true });
    page.text(left, 56, `${projectLine}  -  page ${p + 1} of ${pageCount}`, { size: 9, color: '#475569' });
    page.rect(left, top - 12, total * k, rowH + 2, { stroke: '#000000', fill: '#e5e7eb', lw: 0.8 });
    let x = left;
    for (const col of columns) { page.text(x + 3, top, fitText(col.name, col.width * k - 6, 8.5, true), { size: 8.5, bold: true }); x += col.width * k; }
    const slice = rows.slice(p * PDF_SCHEDULE_ROWS_PER_PAGE, (p + 1) * PDF_SCHEDULE_ROWS_PER_PAGE);
    if (!slice.length) page.text(left + 3, top + rowH, '(no entries)', { size: 9, color: '#475569' });
    slice.forEach((row, r) => {
      const y = top + (r + 1) * rowH;
      page.line(left, y + 4, left + total * k, y + 4, { stroke: '#9ca3af', lw: 0.4 });
      let cx = left;
      for (const col of columns) {
        page.text(cx + 3, y, fitText(String(col.get(row) ?? ''), col.width * k - 6, 8, false), { size: 8 });
        cx += col.width * k;
      }
    });
    pages.push(page);
  }
  return pages;
}

const pageCountFor = (rows) => Math.max(1, Math.ceil(rows / PDF_SCHEDULE_ROWS_PER_PAGE));

// ---------------------------------------------------------------------------
// File assembly
// ---------------------------------------------------------------------------
const latin1Bytes = (s) => {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i += 1) out[i] = s.charCodeAt(i) & 0xff;
  return out;
};

/**
 * Render selected sheets (and optionally the Equipment Register / Cable Schedule) as one PDF 1.4 document.
 * @param {object} project  v2 project
 * @param {Map<string, object>} [catalogMap]  catalogue `byId` (kept for API symmetry with the SVG exporter)
 * @param {{ sheetIds?: string[] | null, monochrome?: boolean, includeSchedules?: boolean, legend?: boolean }} [options]
 * @returns {Uint8Array}
 */
export function exportProjectToPdf(project, catalogMap, {
  sheetIds = null, monochrome = true, includeSchedules = true, legend = true,
} = {}) {
  const pages = [];
  for (const sheet of selectSheets(project, sheetIds)) {
    const scene = buildSheetScene(project, sheet.id, catalogMap, { legend });
    const pw = scene.mm.w * PT_PER_MM;
    const ph = scene.mm.h * PT_PER_MM;
    const page = new Page(pw, ph, pw / scene.paper.w);
    drawSheet(page, scene, monochrome !== false);
    pages.push(page);
  }

  const meta = project.db.meta || {};
  const projectLine = [meta.project, meta.documentNo].filter(Boolean).join('  -  ') || 'Telecom Block Diagram';
  if (includeSchedules) {
    const equipment = buildEquipmentRows(project);
    const cables = buildCableRows(project);
    pages.push(...schedulePages('EQUIPMENT REGISTER', projectLine, EQUIPMENT_COLS, equipment, pageCountFor(equipment.length)));
    pages.push(...schedulePages('CABLE & CIRCUIT SCHEDULE', projectLine, CABLE_COLS, cables, pageCountFor(cables.length)));
  }
  if (!pages.length) {
    const blank = new Page(A4_LANDSCAPE.w, A4_LANDSCAPE.h);
    blank.text(36, 60, 'No sheets selected for export.', { size: 14, bold: true });
    pages.push(blank);
  }

  // object table: 1 Catalog, 2 Pages, 3 Helvetica, 4 Helvetica-Bold, 5 Info, then (page, content) pairs
  const firstPage = 6;
  const objects = [];
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${firstPage + i * 2} 0 R`).join(' ')}] >>`;
  objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  objects[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
  objects[5] = `<< /Title ${pdfLiteral(`${projectLine} - Block Diagram`)} /Producer ${pdfLiteral('HEC Telecom Block Diagram Studio')} >>`;
  pages.forEach((page, i) => {
    const pageId = firstPage + i * 2;
    const body = page.content();
    objects[pageId] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${f(page.width)} ${f(page.height)}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${pageId + 1} 0 R >>`;
    objects[pageId + 1] = `<< /Length ${body.length} >>\nstream\n${body}\nendstream`;
  });

  let out = '%PDF-1.4\n%âãÏÓ\n';
  const offsets = [];
  for (let id = 1; id < objects.length; id += 1) {
    offsets[id] = out.length;
    out += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xrefAt = out.length;
  out += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id += 1) out += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xrefAt}\n%%EOF`;
  return latin1Bytes(out);
}
