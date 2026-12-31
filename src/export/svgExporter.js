// Standalone SVG sheet exporter. Pure ES module: returns strings, never touches the DOM.
//
// Security: every symbol artwork string is re-sanitised through the strict allow-list sanitizer AT THIS BOUNDARY
// (the catalogue / project may hold anything), every text and attribute value is XML-escaped, every colour is
// validated, and every number is finite-checked before it is written.

import { sanitizeSvgMarkup, SVG_NS } from '../core/svgSanitizer.js';
import { polylineToSvgPathWithJumpers } from '../core/routing.js';
import {
  buildSheetScene, selectSheets, sheetFileStem, clip, textLines, safeColor, inkColor, parseColor, SPLICE,
} from './sheetScene.js';
import { calloutSize } from './labelPlacement.js';

const FONT = 'Helvetica, Arial, sans-serif';
const DASH = { dashed: '8 5', dotted: '2 5', dashdot: '12 4 2 4' };

// ---------------------------------------------------------------------------
// XML helpers
// ---------------------------------------------------------------------------
// XML 1.0 forbids most control characters, lone surrogates and U+FFFE / U+FFFF, even as escaped references.
const XML_ILLEGAL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** Escape text / attribute content. Never throws; non-strings are stringified. */
export function xmlEscape(value) {
  return (value === undefined || value === null ? '' : String(value))
    .replace(XML_ILLEGAL, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** Finite number -> compact decimal; anything else -> 0. */
const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? String(Math.round(n * 1000) / 1000) : '0';
};

const attrs = (obj) => Object.entries(obj)
  .filter(([, v]) => v !== undefined && v !== null && v !== false)
  .map(([k, v]) => ` ${k}="${typeof v === 'number' ? num(v) : xmlEscape(v)}"`)
  .join('');

function text(x, y, value, {
  size = 11, bold = false, fill, anchor, spacing,
} = {}) {
  return `<text${attrs({
    x, y, 'font-size': size, 'font-weight': bold ? '700' : undefined, fill, 'text-anchor': anchor, 'letter-spacing': spacing,
  })}>${xmlEscape(value)}</text>`;
}

/** Multi-line text block; `lineHeight` defaults to 1.25 em. */
function textBlock(x, y, value, opts = {}) {
  const lh = (opts.size ?? 11) * 1.25;
  return textLines(value).map((line, i) => text(x, y + i * lh, line, opts)).join('');
}

// ---------------------------------------------------------------------------
// Symbol artwork: sanitised again at the export boundary
// ---------------------------------------------------------------------------
/** @returns {{ svg: string, viewBox: string } | null}  null when the artwork is missing or fails sanitisation */
export function sanitizeSymbolArtwork(symbol) {
  if (!symbol || typeof symbol.svg !== 'string' || !symbol.svg) return null;
  try {
    const viewBox = String(symbol.viewBox || '0 0 64 64').replace(/[^0-9eE+.,\s-]/g, '');
    const clean = sanitizeSvgMarkup(`<svg xmlns="${SVG_NS}" viewBox="${viewBox}">${symbol.svg}</svg>`, { strict: false });
    return clean.svg ? { svg: clean.svg, viewBox: clean.viewBox } : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Theme
// ---------------------------------------------------------------------------
function themeFor(monochrome) {
  return monochrome
    ? {
      mono: true, paper: '#ffffff', ink: '#000000', muted: '#000000', frame: '#000000', text: '#000000', box: '#000000',
    }
    : {
      mono: false, paper: '#ffffff', ink: '#1e3a5f', muted: '#475569', frame: '#1e3a5f', text: '#0f172a', box: '#3b82f6',
    };
}

// ---------------------------------------------------------------------------
// Parts
// ---------------------------------------------------------------------------
function renderFrame(scene, t) {
  const { frame } = scene;
  if (!frame) return '';
  const out = ['<g id="sheet-frame">'];
  out.push(`<rect${attrs({
    x: 0, y: 0, width: frame.outer.w, height: frame.outer.h, fill: 'none', stroke: t.frame, 'stroke-width': 2,
  })}/>`);
  out.push(`<rect${attrs({
    x: frame.border.x, y: frame.border.y, width: frame.border.w, height: frame.border.h, fill: 'none', stroke: t.frame, 'stroke-width': 2.5,
  })}/>`);
  out.push(`<rect${attrs({
    x: frame.inner.x, y: frame.inner.y, width: frame.inner.w, height: frame.inner.h, fill: 'none', stroke: t.frame, 'stroke-width': 1.2,
  })}/>`);
  const line = (x1, y1, x2, y2) => `<line${attrs({
    x1, y1, x2, y2, stroke: t.frame, 'stroke-width': 1.2,
  })}/>`;
  frame.cols.forEach((c, i) => {
    if (i > 0) out.push(line(c.edge, frame.top, c.edge, frame.top + frame.band), line(c.edge, frame.bottom - frame.band, c.edge, frame.bottom));
    out.push(text(c.center, frame.top + frame.band - 6, c.label, { size: 13, fill: t.muted, anchor: 'middle' }));
    out.push(text(c.center, frame.bottom - 6, c.label, { size: 13, fill: t.muted, anchor: 'middle' }));
  });
  frame.rows.forEach((r, i) => {
    if (i > 0) out.push(line(frame.left, r.edge, frame.left + frame.band, r.edge), line(frame.right - frame.band, r.edge, frame.right, r.edge));
    out.push(text(frame.left + frame.band / 2, r.center + 5, r.label, { size: 13, fill: t.muted, anchor: 'middle' }));
    out.push(text(frame.right - frame.band / 2, r.center + 5, r.label, { size: 13, fill: t.muted, anchor: 'middle' }));
  });
  const tb = frame.titleBlock;
  out.push('<g id="title-block">');
  out.push(`<rect${attrs({
    x: tb.x, y: tb.y, width: tb.w, height: tb.h, fill: t.paper, stroke: t.frame, 'stroke-width': 2,
  })}/>`);
  for (const c of tb.cells) {
    out.push(`<rect${attrs({
      x: c.x, y: c.y, width: c.w, height: c.h, fill: 'none', stroke: t.frame, 'stroke-width': 1.2,
    })}/>`);
    out.push(text(c.x + 6, c.y + 12, c.label, { size: 9, fill: t.muted, spacing: 0.6 }));
    out.push(text(c.x + 8, c.y + c.h - 9, c.value, { size: c.size, bold: true, fill: t.text }));
  }
  out.push('</g></g>');
  return out.join('');
}

function renderZone(z, t) {
  const stroke = t.mono ? '#000000' : safeColor(z.lineColor, '#0369a1');
  const fillC = parseColor(z.fillColor);
  const dash = DASH[z.lineStyle] ?? (z.lineStyle === 'solid' ? undefined : DASH.dashed);
  const out = [`<g class="zone" id="${xmlEscape(`zone-${z.id}`)}">`];
  out.push(`<rect${attrs({
    x: z.x,
    y: z.y,
    width: z.w,
    height: z.h,
    rx: 6,
    fill: t.mono || !fillC ? 'none' : safeColor(z.fillColor, '#ffffff'),
    'fill-opacity': t.mono || !fillC ? undefined : Math.round(fillC.a * 1000) / 1000,
    stroke,
    'stroke-width': t.mono ? Math.min(z.lineWidth, 2) : z.lineWidth,
    'stroke-dasharray': dash,
  })}/>`);
  const label = `${z.wbsCode ? `[${z.wbsCode}] ` : ''}${z.label || 'ZONE'}`;
  const labelInk = t.mono ? '#000000' : inkColor(z.lineColor, '#0369a1');
  out.push(text(z.x + 9, z.y + 19, clip(label, Math.max(8, Math.floor(z.w / 7))), { size: 12, bold: true, fill: labelInk }));
  if (z.description && z.description !== z.label) out.push(text(z.x + 9, z.y + 33, clip(z.description, Math.max(8, Math.floor(z.w / 5.5))), { size: 9, fill: labelInk }));
  out.push('</g>');
  return out.join('');
}

function arrowHead(points, color) {
  const n = points.length;
  const b = points[n - 1];
  let a = points[n - 2];
  for (let i = n - 2; i >= 0 && Math.hypot(b.x - a.x, b.y - a.y) < 1e-6; i -= 1) a = points[i];
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  if (!(len > 1e-6)) return '';
  const ux = (b.x - a.x) / len;
  const uy = (b.y - a.y) / len;
  const L = 11;
  const W = 4.5;
  const bx = b.x - ux * L;
  const by = b.y - uy * L;
  const pts = [[b.x, b.y], [bx - uy * W, by + ux * W], [bx + uy * W, by - ux * W]].map(([x, y]) => `${num(x)},${num(y)}`).join(' ');
  return `<polygon points="${pts}" fill="${color}" stroke="none"/>`;
}

function renderEdge(e, t) {
  const color = t.mono ? '#000000' : safeColor(e.lineColor, '#2563eb');
  const width = t.mono ? Math.min(e.lineWidth, 2) : e.lineWidth;
  const dash = DASH[e.lineStyle] ?? (e.opc ? '6 4' : undefined);
  const d = polylineToSvgPathWithJumpers(e.points, e.jumpers);
  if (!d) return '';
  const out = [`<g class="edge" id="${xmlEscape(`edge-${e.id}`)}">`];
  out.push(`<path${attrs({
    d, fill: 'none', stroke: color, 'stroke-width': width, 'stroke-linejoin': 'round', 'stroke-dasharray': dash,
  })}/>`);
  if (!e.noArrow) out.push(arrowHead(e.points, color));
  out.push('</g>');
  return out.join('');
}

function renderEdgeCallout(e, t) {
  if (e.opc || !(e.tag || e.spec || e.lengthLabel)) return '';
  const spec = [e.spec, e.lengthLabel].filter(Boolean).join(' | ');
  const tag = clip(e.tag, 40);
  const specText = clip(spec, 46);
  const box = e.label || (() => {
    const size = calloutSize(tag, specText);
    return { ...size, cx: e.mid.x, cy: e.mid.y };
  })();
  const w = box.w;
  const h = box.h;
  const x = box.cx - w / 2;
  const y = box.cy - h / 2;
  const out = [`<g class="edge-callout"${e.label?.moved ? ' data-moved="1"' : ''}>`];
  out.push(`<rect${attrs({
    x, y, width: w, height: h, rx: 3, fill: '#ffffff', 'fill-opacity': 0.92, stroke: t.mono ? '#000000' : '#94a3b8', 'stroke-width': 0.6,
  })}/>`);
  let cy = y + 2;
  if (tag) { cy += 10; out.push(text(box.cx, cy, tag, { size: 11, bold: true, fill: t.text, anchor: 'middle' })); cy += 1; }
  if (specText) { cy += 10; out.push(text(box.cx, cy, specText, { size: 9, fill: t.muted, anchor: 'middle' })); }
  out.push('</g>');
  return out.join('');
}

function renderElement(el, t) {
  const color = t.mono ? '#000000' : safeColor(el.color, t.box);
  const design = el.design || null;
  const tinted = !t.mono && design;
  const out = [`<g class="element" id="${xmlEscape(`el-${el.id}`)}"${design ? ` data-status="${xmlEscape(design.key)}"` : ''}>`];
  out.push(`<rect${attrs({
    x: el.x, y: el.y, width: el.w, height: el.h, rx: 7, fill: tinted ? design.fill : '#ffffff', stroke: tinted ? design.stroke : color, 'stroke-width': 2,
  })}/>`);
  const statusText = design ? design.label : '';
  const subsystemRoom = el.w - 24 - (statusText ? statusText.length * 5.4 + 8 : 26);
  out.push(text(el.x + 8, el.y + 14, clip(el.subsystem, Math.max(6, Math.floor(subsystemRoom / 5))), { size: 8, fill: t.muted, spacing: 0.4 }));
  if (statusText) out.push(text(el.x + el.w - 8, el.y + 14, statusText, { size: 8, bold: true, fill: t.mono ? t.text : design.ink, anchor: 'end' }));
  if (el.quantity > 1) {
    out.push(text(el.x + el.w - 8, statusText ? el.y + 30 : el.y + 14, `x${Math.ceil(el.quantity - 1e-9)}`, { size: 9, bold: true, fill: t.text, anchor: 'end' }));
  }
  const art = sanitizeSymbolArtwork(el.symbol);
  const sx = el.x + (el.w - 54) / 2;
  const sy = el.y + 19;
  if (art) {
    out.push(`<svg${attrs({
      x: sx, y: sy, width: 54, height: 40, viewBox: art.viewBox, overflow: 'hidden', fill: 'none', stroke: color, 'stroke-width': 1,
    })}>${art.svg}</svg>`);
  } else {
    out.push(`<rect${attrs({
      x: sx + 8, y: sy + 6, width: 38, height: 28, fill: 'none', stroke: color, 'stroke-width': 2,
    })}/>`);
  }
  const tagSize = 11;
  out.push(text(el.x + el.w / 2, el.y + 72, clip(el.tag, Math.max(6, Math.floor(el.w / 6.4))), { size: tagSize, bold: true, fill: t.text, anchor: 'middle' }));
  if (el.description) out.push(text(el.x + el.w / 2, el.y + 85, clip(el.description, Math.max(6, Math.floor(el.w / 4.6))), { size: 8, fill: t.muted, anchor: 'middle' }));
  out.push('</g>');
  return out.join('');
}

/** Splice closures: small squares set on their cable. */
function renderSplice(sp, t) {
  const half = sp.size / 2;
  return `<g class="splice-closure" id="${xmlEscape(`sc-${sp.id}`)}"><title>${xmlEscape(sp.tag)}</title><rect${attrs({
    x: sp.x - half, y: sp.y - half, width: sp.size, height: sp.size, fill: t.mono ? '#ffffff' : SPLICE.fill, stroke: t.mono ? '#000000' : SPLICE.stroke, 'stroke-width': 1.5,
  })}/></g>`;
}

function renderLegend(legend, t) {
  if (!legend) return '';
  const out = ['<g id="legend">'];
  out.push(`<rect${attrs({
    x: legend.x, y: legend.y, width: legend.w, height: legend.h, rx: 4, fill: '#ffffff', stroke: t.frame, 'stroke-width': 1,
  })}/>`);
  out.push(text(legend.x + 8, legend.y + 14, 'LEGEND', { size: 9, bold: true, fill: t.muted, spacing: 0.6 }));
  legend.rows.forEach((row, i) => {
    const y = legend.y + 22 + i * 15;
    const mono = t.mono;
    out.push(`<rect${attrs({
      x: legend.x + 8, y: y + 1, width: 16, height: 10, rx: row.kind === 'splice' ? 0 : 3, fill: mono ? '#ffffff' : row.fill, stroke: mono ? '#000000' : row.stroke, 'stroke-width': 1.5,
    })}/>`);
    out.push(text(legend.x + 32, y + 10, row.label, { size: 9, fill: t.text }));
  });
  out.push('</g>');
  return out.join('');
}

function renderOpc(o, t) {
  const W = o.w;
  const H = o.h;
  const point = Math.min(16, W / 4);
  const pts = [[0, 0], [W - point, 0], [W, H / 2], [W - point, H], [0, H]].map(([px, py]) => `${num(o.x + px)},${num(o.y + py)}`).join(' ');
  const color = t.mono ? '#000000' : '#d97706';
  const out = [`<g class="opc" id="${xmlEscape(`opc-${o.key}`)}">`];
  out.push(`<polygon points="${pts}" fill="#ffffff" stroke="${color}" stroke-width="2" stroke-linejoin="round"/>`);
  out.push(text(o.x + 10, o.y + 17, `${o.direction}  ${clip(o.connectionTag || o.connectionId, 22)}`, { size: 11, bold: true, fill: t.text }));
  out.push(text(o.x + 10, o.y + 32, clip(o.service || o.medium, 34), { size: 9, fill: t.muted }));
  out.push(text(o.x + 10, o.y + 46, clip(o.remoteRef, 34), { size: 9, fill: t.text }));
  out.push('</g>');
  return out.join('');
}

function renderNote(n, t) {
  const fill = t.mono ? '#000000' : inkColor(n.color, '#111827');
  return `<g class="note" id="${xmlEscape(`note-${n.id}`)}">${textBlock(n.x, n.y + n.fontSize, n.text, { size: n.fontSize, bold: n.bold, fill })}</g>`;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------
/**
 * Render one sheet as a standalone SVG document string.
 * @param {object} project  v2 project
 * @param {string} sheetId
 * @param {Map<string, object>} [catalogMap]  catalogue `byId`
 * @param {{ monochrome?: boolean, legend?: boolean }} [options]  monochrome: CAD black-on-white print theme; otherwise a colour schematic. legend: status / closure key on the sheet (default true)
 */
export function exportSheetToSvg(project, sheetId, catalogMap, { monochrome = false, legend = true } = {}) {
  const scene = buildSheetScene(project, sheetId, catalogMap, { legend });
  const t = themeFor(monochrome);
  const { paper, mm } = scene;
  const title = `${scene.meta.documentNo || ''} ${scene.sheet.sheetNo || ''} ${scene.sheet.title || ''}`.trim();
  const body = [
    `<rect x="0" y="0" width="${num(paper.w)}" height="${num(paper.h)}" fill="${t.paper}"/>`,
    renderFrame(scene, t),
    `<g id="zones">${scene.zones.map((z) => renderZone(z, t)).join('')}</g>`,
    `<g id="cables">${scene.edges.map((e) => renderEdge(e, t)).join('')}</g>`,
    `<g id="devices">${scene.elements.map((el) => renderElement(el, t)).join('')}</g>`,
    `<g id="splice-closures">${scene.splices.map((sp) => renderSplice(sp, t)).join('')}</g>`,
    `<g id="off-page-connectors">${scene.opcs.map((o) => renderOpc(o, t)).join('')}</g>`,
    `<g id="cable-callouts">${scene.edges.map((e) => renderEdgeCallout(e, t)).join('')}</g>`,
    `<g id="notes">${scene.notes.map((n) => renderNote(n, t)).join('')}</g>`,
    renderLegend(scene.legend, t),
  ].join('\n');
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="${SVG_NS}" width="${num(mm.w)}mm" height="${num(mm.h)}mm" viewBox="0 0 ${num(paper.w)} ${num(paper.h)}" font-family="${FONT}">`,
    `<title>${xmlEscape(title || 'Block diagram sheet')}</title>`,
    body,
    '</svg>',
  ].join('\n');
}

/**
 * Render every selected sheet.
 * @param {{ monochrome?: boolean, sheetIds?: string[] | null }} [options]
 * @returns {{ sheetId: string, sheetNo: string, filename: string, svg: string }[]}
 */
export function exportAllSheetsToSvg(project, catalogMap, options = {}) {
  return selectSheets(project, options.sheetIds).map((sheet) => ({
    sheetId: sheet.id,
    sheetNo: sheet.sheetNo,
    filename: `${sheetFileStem(project, sheet)}.svg`,
    svg: exportSheetToSvg(project, sheet.id, catalogMap, { monochrome: options.monochrome === true, legend: options.legend !== false }),
  }));
}

