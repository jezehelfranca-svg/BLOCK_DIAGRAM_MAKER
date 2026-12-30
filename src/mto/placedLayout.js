// Parsed MTO (a logical block diagram drawn on MTO pages) -> block-diagram-hybrid-v2 project that KEEPS the drawn
// positions. Pure ES module.
//
// `autoLayout.buildProjectFromMto` ignores MTO pixel coordinates and generates a layout. For a block diagram that was
// DRAWN in the MTO app (one page per sheet, blocks as point takeoffs, cables as path takeoffs, labels as text
// annotations) the drawing IS the layout, so this builder reads it back:
//   * page N                  -> sheet N (sheet no. from the blocks' `system`, title from the page's TITLE annotation)
//   * point takeoff           -> element placed at its WBS enclosure (card size), or centred on the point
//   * path takeoff `points`   -> the cable's bends (`edgeWaypoints`), end points are re-derived from the card edges
//   * splice-closure point    -> element with no card: it is drawn on its cable (see core/splice.js)
//   * text annotation         -> sheet note, except text the card or cable callout already prints
// Positions are scaled by `flowPerPixel` (MTO page pixels -> sheet flow units). The scale, page number and origin are
// written to `sheet._extra.mtoPlacement` so `buildPlacedMtoProject` can put the sheet back on the same pixels.

import { createEmptyProject, createEmptySheet, validateProjectStructure } from '../core/schema.js';
import { PAPER_SIZES, NODE_SIZE } from '../core/projection.js';
import { spliceTarget } from '../core/splice.js';
import { simplifyPolyline } from '../core/routing.js';
import { elementFromMto, connectionFromMto, customMaterialFromMto, isLibraryKey } from './mapping.js';

export const DEFAULT_FLOW_PER_PIXEL = 0.5;
/** Annotation `labelScale` 1 prints at this many MTO pixels; used both ways so a label keeps its size. */
export const LABEL_SCALE_PX = 28;

const MARGIN = 80;
const RIGHT_MARGIN = 46; // frame margin + band: cards may run right up to the inner frame
const TOP_RESERVE = 70;
const BOTTOM_RESERVE = 220; // title block
const PAPERS = ['A3', 'A2', 'A1', 'A0'];
const MIN_CARD = { w: 130, h: 82 };

const norm = (v) => String(v ?? '').trim().replace(/\s+/g, ' ').toUpperCase();
const isHex = (v) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v.trim());

function bboxOf(points) {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  return {
    minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys),
  };
}

/** Smallest paper (not smaller than `minimum`) that holds `extent` at scale `s`; shrinks the scale on A0 when needed. */
function fitPaper(extent, s, minimum) {
  const start = Math.max(0, PAPERS.indexOf(minimum));
  for (const key of PAPERS.slice(start)) {
    const paper = PAPERS_FLOW[key];
    if (extent.maxX * s + RIGHT_MARGIN <= paper.w && extent.maxY * s + 40 <= paper.h - BOTTOM_RESERVE) return { paperSize: key, scale: s };
  }
  const a0 = PAPERS_FLOW.A0;
  const scale = Math.min(s, (a0.w - RIGHT_MARGIN) / Math.max(1, extent.maxX), (a0.h - TOP_RESERVE - BOTTOM_RESERVE) / Math.max(1, extent.maxY));
  return { paperSize: 'A0', scale };
}
const PAPERS_FLOW = PAPER_SIZES;

function pageHeading(annotations, systems) {
  const title = annotations.find((a) => /-TITLE$/i.test(a.id)) || null;
  const head = title ? title.text.split('|')[0].trim() : '';
  const rev = title ? /\bREV\s*([A-Z0-9]+)\b/i.exec(title.text) : null;
  const system = [...systems.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || '';
  let sheetNo = system;
  let heading = head;
  if (head && system && norm(head).startsWith(norm(system))) heading = head.slice(system.length).trim();
  else if (head) {
    const m = /^(\S+)\s+(.*)$/.exec(head);
    if (m && !sheetNo) { sheetNo = m[1]; heading = m[2]; }
  }
  return { sheetNo, title: heading || head, revision: rev ? `Rev${rev[1]}` : '' };
}

/**
 * @param {object} parsedMto  `parsed` from parseMtoProject (a `{ parsed }` wrapper is accepted too)
 * @param {{ paperSize?: string, flowPerPixel?: number, meta?: object }} [options]
 *   paperSize: smallest sheet to use (default A1; a page that does not fit moves up to A0, then shrinks)
 *   flowPerPixel: sheet units per MTO page pixel (default 0.5)
 * @returns {{ project: object, warnings: string[] }}
 */
export function buildPlacedProjectFromMto(parsedMto, { paperSize = 'A1', flowPerPixel = DEFAULT_FLOW_PER_PIXEL, meta = {} } = {}) {
  const mto = parsedMto?.parsed ?? parsedMto;
  if (!mto || !Array.isArray(mto.elements) || !Array.isArray(mto.connections)) throw new TypeError('buildPlacedProjectFromMto: a parsed MTO (from parseMtoProject) is required.');
  const warnings = [];
  const warn = (m) => { if (!warnings.includes(m)) warnings.push(m); };
  const baseScale = Number.isFinite(Number(flowPerPixel)) && Number(flowPerPixel) > 0 ? Number(flowPerPixel) : DEFAULT_FLOW_PER_PIXEL;

  const project = createEmptyProject({
    project: mto.tagConvention?.project ?? '', title: 'SYSTEM BLOCK DIAGRAM', documentNo: '', ...meta,
  });
  const { db } = project;
  db.libraryRef = mto.libraryRef ? structuredClone(mto.libraryRef) : null;
  db.tagConvention = mto.tagConvention ? structuredClone(mto.tagConvention) : null;

  const usedKeys = new Set([...mto.elements.map((e) => e.materialKey), ...mto.connections.map((c) => c.materialKey)].filter(Boolean));
  for (const m of mto.materials) if (usedKeys.has(m.key) && !isLibraryKey(m.key)) db.customMaterials.push(customMaterialFromMto(m));
  const materialByKey = new Map(mto.materials.map((m) => [m.key, m]));

  // ---- elements ---------------------------------------------------------------------------------------------
  const placedEls = [];
  const unplaced = [];
  for (const me of mto.elements) {
    const el = elementFromMto(me, me.sourceId, { keepMtoMetadata: true });
    db.elements.push(el);
    (me.placement ? placedEls : unplaced).push({ me, el });
  }
  if (!placedEls.length) throw new Error('The MTO file has no placed point takeoffs (no x / y or points): there is no drawn layout to keep. Import it without placement to get a generated layout.');
  if (unplaced.length) warn(`${unplaced.length} point takeoff(s) have no position and were added to the register without a card.`);

  const pages = [...new Set(placedEls.map(({ me }) => me.placement.page))].sort((a, b) => a - b);
  const sheetOfPage = new Map();
  const elementPage = new Map();
  for (const { me, el } of placedEls) elementPage.set(el.id, me.placement.page);

  const polygonByNode = new Map();
  for (const z of mto.wbsZones) if (z.nodeId) polygonByNode.set(`${z.page ?? 1}|${z.nodeId}`, z);

  // Closures ride on their cable; everything else gets a card.
  const isClosure = (el) => !!spliceTarget(el);

  for (const page of pages) {
    const here = placedEls.filter(({ me }) => me.placement.page === page);
    const cards = here.filter(({ el }) => !isClosure(el));
    const paths = mto.connections.filter((c) => (c.page ?? 1) === page && c.drawnPoints);
    const notes = (mto.annotations || []).filter((a) => a.page === page);

    const extentPoints = [];
    const cardBox = new Map();
    for (const { me, el } of cards) {
      const poly = polygonByNode.get(`${page}|${me.tag}`);
      let box;
      if (poly) {
        const b = bboxOf(poly.points);
        box = { x: b.minX, y: b.minY, w: b.maxX - b.minX, h: b.maxY - b.minY };
      } else {
        box = { x: me.placement.x - NODE_SIZE.w / baseScale / 2, y: me.placement.y - NODE_SIZE.h / baseScale / 2, w: NODE_SIZE.w / baseScale, h: NODE_SIZE.h / baseScale };
      }
      cardBox.set(el.id, box);
      extentPoints.push({ x: box.x, y: box.y }, { x: box.x + box.w, y: box.y + box.h });
    }
    for (const c of paths) extentPoints.push(...c.drawnPoints);
    for (const a of notes) extentPoints.push({ x: a.x, y: a.y });
    const extent = extentPoints.length ? bboxOf(extentPoints) : { maxX: 1, maxY: 1 };
    const fit = fitPaper(extent, baseScale, paperSize);
    const s = fit.scale;

    const sheet = createEmptySheet(sheetOfPage.size);
    sheet.paperSize = fit.paperSize;
    const systems = new Map();
    for (const { me } of here) if (me.system) systems.set(me.system, (systems.get(me.system) || 0) + 1);
    const heading = pageHeading(notes, systems);
    sheet.id = heading.sheetNo || `P${page}`;
    sheet.sheetNo = heading.sheetNo || `P${page}`;
    sheet.title = heading.title || 'SYSTEM BLOCK DIAGRAM';
    if (heading.revision) sheet.revision = heading.revision;
    sheet._extra = { ...sheet._extra, mtoPlacement: { page, flowPerPixel: s, originX: 0, originY: 0 } };
    if (s < baseScale - 1e-9) warn(`Page ${page} is larger than an A0 sheet at scale ${baseScale}; it was drawn at ${Math.round(s * 1000) / 1000}.`);

    for (const { el } of cards) {
      const b = cardBox.get(el.id);
      // a card smaller than the editor minimum grows about its centre, so the block keeps its place
      const w = Math.max(MIN_CARD.w, b.w * s);
      const h = Math.max(MIN_CARD.h, b.h * s);
      sheet.elementLayouts[el.id] = {
        x: b.x * s - (w - b.w * s) / 2, y: b.y * s - (h - b.h * s) / 2, scale: 1, width: w, height: h, _extra: {},
      };
    }
    sheetOfPage.set(page, sheet);

    // cable bends
    const idsHere = new Set(cards.map(({ el }) => el.id));
    for (const c of paths) {
      if (!idsHere.has(c.fromSourceId) || !idsHere.has(c.toSourceId)) continue;
      const bends = simplifyPolyline(c.drawnPoints).slice(1, -1).map((p) => ({ x: p.x * s, y: p.y * s }));
      if (bends.length) sheet.edgeWaypoints[c.sourceId] = bends;
    }

    // notes: drop text that the cards and cable callouts already print
    const echoed = new Set();
    for (const { el } of cards) { echoed.add(norm(el.description)); echoed.add(norm(el.tag)); }
    for (const c of paths) { echoed.add(norm(c.tag)); echoed.add(norm(c.linkTag)); echoed.add(norm(c.cableTag)); echoed.add(norm(c.cableType)); }
    echoed.delete('');
    for (const a of notes) {
      if (/-TITLE$/i.test(a.id) || echoed.has(norm(a.text))) continue;
      const size = Math.max(5, Math.round((a.labelScale ?? 1) * LABEL_SCALE_PX * s * 10) / 10);
      sheet.notes.push({
        id: `NT-${a.id}`,
        kind: 'text',
        text: a.text,
        x: a.x * s,
        y: a.y * s,
        fontSize: size,
        fontWeight: '400',
        color: a.color || '#111827',
        _extra: { mtoAnnotationId: a.id, labelScale: a.labelScale },
      });
    }
  }
  project.sheets = pages.map((p) => sheetOfPage.get(p));
  const seenSheetIds = new Set();
  for (const sh of project.sheets) {
    let id = sh.id;
    for (let n = 2; seenSheetIds.has(id); n += 1) id = `${sh.id}-${n}`;
    seenSheetIds.add(id);
    sh.id = id;
  }

  // ---- cables -----------------------------------------------------------------------------------------------
  const elementIds = new Set(db.elements.map((e) => e.id));
  const usedConnIds = new Set();
  for (const mc of mto.connections) {
    if (!elementIds.has(mc.fromSourceId) || !elementIds.has(mc.toSourceId)) {
      warn(`Cable "${mc.tag || mc.sourceId}" references a device that was not imported and was skipped.`);
      continue;
    }
    const pa = elementPage.get(mc.fromSourceId);
    const pb = elementPage.get(mc.toSourceId);
    if (pa !== undefined && pb !== undefined && pa !== pb) warn(`Cable "${mc.tag || mc.sourceId}" joins blocks on different pages (${pa} and ${pb}); it is drawn as an off-page connector.`);
    let id = mc.sourceId;
    for (let n = 2; usedConnIds.has(id); n += 1) id = `${mc.sourceId}-${n}`;
    usedConnIds.add(id);
    const conn = connectionFromMto(mc, mc.fromSourceId, mc.toSourceId, id, { keepMtoMetadata: true });
    const color = materialByKey.get(mc.materialKey)?.color;
    if (isHex(color)) conn.lineColor = color.trim();
    db.connections.push(conn);
  }
  if (mto.unlinkedPaths?.length) warn(`${mto.unlinkedPaths.length} path takeoff(s) without both device links were not turned into connections.`);

  const result = validateProjectStructure(project);
  if (!result.valid) throw new Error(`MTO import produced an invalid project: ${result.errors.slice(0, 5).join(' | ')}`);
  return { project, warnings };
}
