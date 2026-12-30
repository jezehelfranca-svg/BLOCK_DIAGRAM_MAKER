// AutoCAD R12 (AC1009) DXF exporter. Pure ES module: returns a string, never touches the DOM.
//
// Security: a DXF file is a flat list of `group code / value` line pairs, so any user text containing a line break
// could forge group codes (e.g. a tag of "A\r\n0\r\nENDSEC" would close the section early). Every user-supplied
// string therefore goes through `sanitizeDxfText` (which removes all control characters, line breaks included) and
// every number through a finite check, before it is written as a group value.

import {
  buildSheetScene, selectSheets, textLines, clip,
} from './sheetScene.js';

/** Remove every ASCII control character (incl. CR / LF) so text can never inject a raw group code. */
export function sanitizeDxfText(value) {
  return (value === undefined || value === null ? '' : String(value)).replace(/[\u0000-\u001F\u007F]/g, '');
}

const EOL = '\r\n';
const MAX_TEXT = 250; // R12 limits a group string to 255 characters
const RESERVED = /^(?:EOF|SECTION|ENDSEC|TABLE|ENDTAB|SEQEND|ENDBLK|BLOCK|VERTEX|POLYLINE)$/i;

/** Finite number as a DXF real. Non-finite input is written as 0 rather than `NaN` / `Infinity`. */
function real(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '0';
  return String(Math.round(n * 1e6) / 1e6);
}

/** Text value for a DXF string group: sanitised, ASCII-only (`\U+XXXX` for the rest), bounded, never a bare keyword. */
function str(value) {
  let s = sanitizeDxfText(value).replace(/[^ -~]/gu, (ch) => `\\U+${ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`);
  if (s.length > MAX_TEXT) s = s.slice(0, MAX_TEXT);
  if (RESERVED.test(s.trim())) s = `_${s}`;
  return s;
}

/** Layer names: AutoCAD forbids < > / \ " : ; ? * | = ` and anything non-printable. Upper-case, bounded. */
export function sanitizeLayerName(value, fallback = '0') {
  const s = sanitizeDxfText(value).toUpperCase().replace(/[^A-Z0-9$_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 31);
  return s || fallback;
}

export const BASE_LAYERS = Object.freeze([
  ['TC_TITLEBLOCK', 7],
  ['TC_ZONE', 4],
  ['TC_ZONE_TEXT', 4],
  ['TC_LINK', 5],
  ['TC_LINK_TEXT', 3],
  ['TC_OPC', 30],
  ['TC_ANNOTATION', 2],
  ['TC_SPLICE', 2],
  ['TC_LEGEND', 7],
]);
const ELEMENT_COLORS = [1, 2, 3, 5, 6, 30, 40, 51, 91, 140];

/** Per-element layer: the element's own `E-TC-*` layer when it has one, otherwise `E-TC-<SUBSYSTEM>`. */
/** Status label layer, coloured by design status: `TC_STATUS_PROPOSED`, ... */
export const statusLayerName = (design) => sanitizeLayerName(`TC_STATUS_${design.key}`, 'TC_STATUS');

export function elementLayerName(el) {
  const own = sanitizeLayerName(el.layer, '');
  if (own.startsWith('E-TC-')) return own;
  return sanitizeLayerName(`E-TC-${el.subsystem || 'GENERIC'}`, 'E-TC-GENERIC');
}

const LTYPES = [['CONTINUOUS', 'Solid line', []], ['DASHED', 'Dashed', [12, -6]], ['DOT', 'Dotted', [2, -6]], ['DASHDOT', 'Dash dot', [12, -4, 2, -4]]];
const LTYPE_OF = { dashed: 'DASHED', dotted: 'DOT', dashdot: 'DASHDOT' };

class DxfWriter {
  constructor() { this.lines = []; }

  g(code, value) { this.lines.push(String(code), String(value)); return this; }

  s(code, value) { return this.g(code, str(value)); }

  r(code, value) { return this.g(code, real(value)); }

  toString() { return `${this.lines.join(EOL)}${EOL}`; }
}

/**
 * Export one or more sheets as a single AutoCAD R12 (AC1009) DXF.
 * Sheets are laid out left to right in model space; y is flipped (DXF is y-up, the sheet is y-down).
 * @param {object} project  v2 project
 * @param {{ sheetIds?: string[] | null, tileSpacing?: number }} [options]
 */
export function exportProjectToDxf(project, { sheetIds = null, tileSpacing = 200, legend = true } = {}) {
  const gap = Number.isFinite(Number(tileSpacing)) ? Number(tileSpacing) : 200;
  const sheets = selectSheets(project, sheetIds);
  const scenes = sheets.map((sheet) => buildSheetScene(project, sheet.id, undefined, { legend }));

  // layers
  const layers = new Map(BASE_LAYERS);
  for (const scene of scenes) {
    for (const el of scene.elements) {
      const name = elementLayerName(el);
      if (!layers.has(name)) layers.set(name, ELEMENT_COLORS[layers.size % ELEMENT_COLORS.length]);
      if (el.design) {
        const statusLayer = statusLayerName(el.design);
        if (!layers.has(statusLayer)) layers.set(statusLayer, el.design.aci);
      }
    }
  }

  const w = new DxfWriter();

  // HEADER
  w.g(0, 'SECTION').g(2, 'HEADER');
  w.g(9, '$ACADVER').g(1, 'AC1009');
  w.g(9, '$INSBASE').g(10, '0.0').g(20, '0.0').g(30, '0.0');
  let maxX = 0;
  let minY = 0;
  let cursor = 0;
  const origins = scenes.map((scene) => {
    const o = cursor;
    cursor += scene.paper.w + gap;
    maxX = Math.max(maxX, o + scene.paper.w);
    minY = Math.min(minY, -scene.paper.h);
    return o;
  });
  w.g(9, '$EXTMIN').g(10, '0.0').r(20, minY).g(30, '0.0');
  w.g(9, '$EXTMAX').r(10, maxX).g(20, '0.0').g(30, '0.0');
  w.g(0, 'ENDSEC');

  // TABLES
  w.g(0, 'SECTION').g(2, 'TABLES');
  w.g(0, 'TABLE').g(2, 'LTYPE').g(70, LTYPES.length);
  for (const [name, description, pattern] of LTYPES) {
    w.g(0, 'LTYPE').g(2, name).g(70, 0).s(3, description).g(72, 65).g(73, pattern.length);
    w.r(40, pattern.reduce((sum, p) => sum + Math.abs(p), 0));
    for (const p of pattern) w.r(49, p);
  }
  w.g(0, 'ENDTAB');
  w.g(0, 'TABLE').g(2, 'LAYER').g(70, layers.size + 1);
  w.g(0, 'LAYER').g(2, '0').g(70, 0).g(62, 7).g(6, 'CONTINUOUS');
  for (const [name, color] of layers) w.g(0, 'LAYER').g(2, name).g(70, 0).g(62, color).g(6, 'CONTINUOUS');
  w.g(0, 'ENDTAB');
  w.g(0, 'TABLE').g(2, 'APPID').g(70, 1);
  w.g(0, 'APPID').g(2, 'HEC_TELECOM').g(70, 0);
  w.g(0, 'ENDTAB');
  w.g(0, 'ENDSEC');

  // ENTITIES
  w.g(0, 'SECTION').g(2, 'ENTITIES');

  const line = (layer, x1, y1, x2, y2, ltype) => {
    w.g(0, 'LINE').g(8, layer);
    if (ltype && ltype !== 'CONTINUOUS') w.g(6, ltype);
    w.r(10, x1).r(20, y1).g(30, '0.0').r(11, x2).r(21, y2).g(31, '0.0');
  };
  const poly = (layer, pts, closed, ltype) => {
    if (pts.length < 2) return;
    w.g(0, 'POLYLINE').g(8, layer);
    if (ltype && ltype !== 'CONTINUOUS') w.g(6, ltype);
    w.g(66, 1).g(70, closed ? 1 : 0);
    for (const p of pts) w.g(0, 'VERTEX').g(8, layer).r(10, p[0]).r(20, p[1]).g(30, '0.0');
    w.g(0, 'SEQEND').g(8, layer);
  };
  const label = (layer, x, y, height, value, { align = 'left' } = {}) => {
    const content = str(value);
    if (!content) return;
    w.g(0, 'TEXT').g(8, layer).r(10, x).r(20, y).g(30, '0.0').r(40, height).g(1, content);
    if (align === 'center') w.g(72, 1).r(11, x).r(21, y).g(31, '0.0');
    else if (align === 'right') w.g(72, 2).r(11, x).r(21, y).g(31, '0.0');
  };
  const rect = (layer, x, y, rw, rh, ltype) => poly(layer, [[x, y], [x + rw, y], [x + rw, y - rh], [x, y - rh]], true, ltype);

  scenes.forEach((scene, index) => {
    const ox = origins[index];
    const X = (x) => ox + Number(x);
    const Y = (y) => -Number(y);
    const sheetNo = scene.sheet.sheetNo || scene.sheet.id;
    const frame = scene.frame;

    if (frame) {
      rect('TC_TITLEBLOCK', X(frame.outer.x), Y(frame.outer.y), frame.outer.w, frame.outer.h);
      rect('TC_TITLEBLOCK', X(frame.border.x), Y(frame.border.y), frame.border.w, frame.border.h);
      rect('TC_TITLEBLOCK', X(frame.inner.x), Y(frame.inner.y), frame.inner.w, frame.inner.h);
      frame.cols.forEach((c, i) => {
        if (i > 0) {
          line('TC_TITLEBLOCK', X(c.edge), Y(frame.top), X(c.edge), Y(frame.top + frame.band));
          line('TC_TITLEBLOCK', X(c.edge), Y(frame.bottom - frame.band), X(c.edge), Y(frame.bottom));
        }
        label('TC_TITLEBLOCK', X(c.center), Y(frame.top + frame.band - 6), 10, c.label, { align: 'center' });
        label('TC_TITLEBLOCK', X(c.center), Y(frame.bottom - 6), 10, c.label, { align: 'center' });
      });
      frame.rows.forEach((r, i) => {
        if (i > 0) {
          line('TC_TITLEBLOCK', X(frame.left), Y(r.edge), X(frame.left + frame.band), Y(r.edge));
          line('TC_TITLEBLOCK', X(frame.right - frame.band), Y(r.edge), X(frame.right), Y(r.edge));
        }
        label('TC_TITLEBLOCK', X(frame.left + frame.band / 2), Y(r.center + 5), 10, r.label, { align: 'center' });
        label('TC_TITLEBLOCK', X(frame.right - frame.band / 2), Y(r.center + 5), 10, r.label, { align: 'center' });
      });
      const tb = frame.titleBlock;
      rect('TC_TITLEBLOCK', X(tb.x), Y(tb.y), tb.w, tb.h);
      for (const c of tb.cells) {
        rect('TC_TITLEBLOCK', X(c.x), Y(c.y), c.w, c.h);
        label('TC_TITLEBLOCK', X(c.x + 6), Y(c.y + 12), 7, c.label);
        label('TC_TITLEBLOCK', X(c.x + 8), Y(c.y + c.h - 9), Math.max(8, c.size * 0.8), c.value);
      }
    }

    for (const z of scene.zones) {
      rect('TC_ZONE', X(z.x), Y(z.y), z.w, z.h, LTYPE_OF[z.lineStyle]);
      label('TC_ZONE_TEXT', X(z.x + 9), Y(z.y + 19), 12, `${z.wbsCode ? `[${z.wbsCode}] ` : ''}${z.label || 'ZONE'}`);
      if (z.description && z.description !== z.label) label('TC_ZONE_TEXT', X(z.x + 9), Y(z.y + 33), 8, z.description);
    }

    for (const e of scene.edges) {
      const layer = e.opc ? 'TC_OPC' : 'TC_LINK';
      poly(layer, e.points.map((p) => [X(p.x), Y(p.y)]), false, e.opc ? 'DASHED' : LTYPE_OF[e.lineStyle]);
      if (!e.opc && (e.tag || e.spec || e.lengthLabel)) {
        const at = e.label ? { x: e.label.cx, y: e.label.cy } : e.mid;
        label('TC_LINK_TEXT', X(at.x), Y(at.y) + 4, 9, e.tag, { align: 'center' });
        const spec = [e.spec, e.lengthLabel].filter(Boolean).join(' | ');
        if (spec) label('TC_LINK_TEXT', X(at.x), Y(at.y) - 8, 7, clip(spec, 60), { align: 'center' });
      }
    }

    for (const el of scene.elements) {
      const layer = elementLayerName(el);
      rect(layer, X(el.x), Y(el.y), el.w, el.h);
      label(layer, X(el.x + 8), Y(el.y + 14), 7, el.subsystem);
      if (el.design) label(statusLayerName(el.design), X(el.x + el.w - 8), Y(el.y + 14), 7, el.design.label, { align: 'right' });
      label(layer, X(el.x + el.w / 2), Y(el.y + 72), 11, el.tag, { align: 'center' });
      if (el.description) label(layer, X(el.x + el.w / 2), Y(el.y + 85), 7, clip(el.description, 60), { align: 'center' });
      // Engineering metadata travels with a POINT at the device centre as HEC_TELECOM extended entity data.
      w.g(0, 'POINT').g(8, layer).r(10, X(el.x + el.w / 2)).r(20, Y(el.y + el.h / 2)).g(30, '0.0');
      w.g(1001, 'HEC_TELECOM');
      w.s(1000, `TAG=${el.tag}`).s(1000, `ID=${el.id}`).s(1000, `SHEET=${sheetNo}`);
      if (el.materialId) w.s(1000, `MATERIAL=${el.materialId}`);
      if (el.subsystem) w.s(1000, `SUBSYSTEM=${el.subsystem}`);
      if (el.description) w.s(1000, `DESC=${el.description}`);
      if (el.sourceRef) w.s(1000, `SOURCE=${el.sourceRef}`);
      if (el.design) w.s(1000, `STATUS=${el.design.key}`);
      w.g(1070, 1);
    }

    for (const sp of scene.splices) {
      rect('TC_SPLICE', X(sp.x - sp.size / 2), Y(sp.y - sp.size / 2), sp.size, sp.size);
      label('TC_SPLICE', X(sp.x + sp.size / 2 + 3), Y(sp.y) + 2, 6, sp.tag);
    }

    if (scene.legend) {
      const lg = scene.legend;
      rect('TC_LEGEND', X(lg.x), Y(lg.y), lg.w, lg.h);
      label('TC_LEGEND', X(lg.x + 8), Y(lg.y + 14), 7, 'LEGEND');
      lg.rows.forEach((row, i) => {
        const y = lg.y + 22 + i * 15;
        const layer = row.kind === 'splice' ? 'TC_SPLICE' : sanitizeLayerName(`TC_STATUS_${row.key}`, 'TC_STATUS');
        if (!layers.has(layer)) return;
        rect(layer, X(lg.x + 8), Y(y + 1), 16, 10);
        label(layer, X(lg.x + 32), Y(y + 10), 7, row.label);
      });
    }

    for (const o of scene.opcs) {
      const point = Math.min(16, o.w / 4);
      poly('TC_OPC', [[0, 0], [o.w - point, 0], [o.w, o.h / 2], [o.w - point, o.h], [0, o.h]].map(([px, py]) => [X(o.x + px), Y(o.y + py)]), true);
      label('TC_OPC', X(o.x + 10), Y(o.y + 17), 9, `${o.direction} ${o.connectionTag || o.connectionId}`);
      label('TC_OPC', X(o.x + 10), Y(o.y + 32), 7, o.service || o.medium);
      label('TC_OPC', X(o.x + 10), Y(o.y + 46), 7, o.remoteRef);
    }

    for (const n of scene.notes) {
      textLines(n.text).forEach((text, i) => label('TC_ANNOTATION', X(n.x), Y(n.y + n.fontSize * (1 + i * 1.25)), n.fontSize, text));
    }
  });

  w.g(0, 'ENDSEC');
  w.g(0, 'EOF');
  return w.toString();
}
