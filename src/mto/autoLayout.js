// Deterministic parsed-MTO -> block-diagram-hybrid-v2 project. Pure ES module.
//
// Layout: devices are grouped by zone (WBS / project zone), each zone becomes a non-overlapping container,
// and inside it tier 0 -> tier 1 -> tier 2 flow left to right. Zones are shelf-packed onto sheets; a sheet
// is closed when it reaches `maxDevicesPerSheet` or runs out of room. Cross-sheet links are NOT stored:
// Off-Page Connectors are derived from db.connections by core/projection.deriveCrossSheetOpcs.
// MTO pixel coordinates are never read: diagram positions are generated here, MTO x/y/z is not fabricated.

import { createEmptyProject, createEmptySheet, validateProjectStructure } from '../core/schema.js';
import { paperOf, deriveCrossSheetOpcs, NODE_SIZE } from '../core/projection.js';
import {
  classifyTier, elementFromMto, connectionFromMto, customMaterialFromMto, isLibraryKey,
} from './mapping.js';
import { buildPlacedProjectFromMto } from './placedLayout.js';

const MARGIN = 80;
const BOTTOM_RESERVE = 220; // title block
const TOP_RESERVE = 70;
const PAD = 30;
const HEADER = 44;
const GAP_X = 40;
const GAP_Y = 30;
const ZONE_GAP = 40;
const MIN_ZONE_W = 260;
const PITCH_X = NODE_SIZE.w + GAP_X;
const PITCH_Y = NODE_SIZE.h + GAP_Y;
const UNASSIGNED = 'UNASSIGNED';

const naturalCompare = (a, b) => String(a).localeCompare(String(b), 'en', { numeric: true, sensitivity: 'base' });

/** Dimensions of a zone container holding devices with the given per-tier counts. */
function zoneDims(tierCounts, maxRows) {
  const most = Math.max(1, ...tierCounts);
  const rows = Math.min(maxRows, most);
  const cols = tierCounts.reduce((n, c) => n + (c ? Math.ceil(c / rows) : 0), 0) || 1;
  return {
    rows,
    w: Math.max(MIN_ZONE_W, 2 * PAD + cols * PITCH_X - GAP_X),
    h: HEADER + 2 * PAD + rows * PITCH_Y - GAP_Y,
  };
}

const tierCountsOf = (devices) => { const c = [0, 0, 0]; for (const d of devices) c[d.tier] += 1; return c; };

/**
 * Build a hybrid-v2 project from a parsed MTO.
 * @param {object} parsedMto  `parsed` from parseMtoProject (a `{ parsed }` wrapper is accepted too)
 * @param {{ maxDevicesPerSheet?: number, paperSize?: string, placement?: 'auto' | 'mto', flowPerPixel?: number, meta?: object }} [options]
 *   placement 'auto' (default): generate the layout; MTO coordinates are never read.
 *   placement 'mto': keep the drawn layout of an MTO that holds a block diagram (one page per sheet); see placedLayout.js.
 * @returns {{ project: object, warnings: string[] }}
 */
export function buildProjectFromMto(parsedMto, {
  maxDevicesPerSheet = 40, paperSize = 'A1', placement = 'auto', flowPerPixel, meta,
} = {}) {
  const mto = parsedMto?.parsed ?? parsedMto;
  if (!mto || !Array.isArray(mto.elements) || !Array.isArray(mto.connections)) throw new TypeError('buildProjectFromMto: a parsed MTO (from parseMtoProject) is required.');
  if (placement === 'mto') return buildPlacedProjectFromMto(mto, { paperSize, flowPerPixel, meta });
  const warnings = [];
  const warn = (m) => { if (!warnings.includes(m)) warnings.push(m); };
  const maxPerSheet = Math.max(1, Math.floor(Number(maxDevicesPerSheet)) || 40);
  const paper = paperOf(paperSize);
  const usable = {
    x0: MARGIN, y0: TOP_RESERVE, x1: paper.w - MARGIN, y1: paper.h - BOTTOM_RESERVE,
  };
  const usableW = usable.x1 - usable.x0;
  const usableH = usable.y1 - usable.y0;
  const maxRows = Math.max(1, Math.floor((usableH - HEADER - 2 * PAD + GAP_Y) / PITCH_Y));
  if (mto.uncalibrated) warn('MTO is UNCALIBRATED: no physical lengths were imported (all MTO lengths are null).');

  const project = createEmptyProject({
    project: mto.tagConvention?.project ?? '',
    title: 'SYSTEM BLOCK DIAGRAM',
    documentNo: '',
  });
  const { db } = project;
  db.libraryRef = mto.libraryRef ? structuredClone(mto.libraryRef) : null;
  db.tagConvention = mto.tagConvention ? structuredClone(mto.tagConvention) : null;

  // materials unknown to the bundled library become custom materials (no invented artwork)
  const usedKeys = new Set([...mto.elements.map((e) => e.materialKey), ...mto.connections.map((c) => c.materialKey)].filter(Boolean));
  for (const m of mto.materials) if (usedKeys.has(m.key) && !isLibraryKey(m.key)) db.customMaterials.push(customMaterialFromMto(m));

  // ---- devices -> db + tiers ---------------------------------------------------------------------------
  const devices = mto.elements.map((me) => {
    const el = elementFromMto(me);
    db.elements.push(el);
    return { el, tier: classifyTier({ materialKey: me.materialKey, description: me.description }), zone: me.zone || UNASSIGNED };
  });
  const wbsByName = new Map(mto.wbsZones.map((z) => [z.name, z]));
  const wbsById = new Map(mto.wbsZones.map((z) => [z.id, z]));

  const byZone = new Map();
  for (const d of devices) {
    if (!byZone.has(d.zone)) byZone.set(d.zone, []);
    byZone.get(d.zone).push(d);
  }
  const zoneNames = [...byZone.keys()].sort((a, b) => (a === UNASSIGNED) - (b === UNASSIGNED) || naturalCompare(a, b));
  for (const name of zoneNames) {
    byZone.get(name).sort((a, b) => a.tier - b.tier || naturalCompare(a.el.tag, b.el.tag) || naturalCompare(a.el.id, b.el.id));
  }

  // ---- pagination: shelf-pack zone chunks onto sheets --------------------------------------------------
  const sheets = [];
  const newSheet = () => {
    const sheet = createEmptySheet(sheets.length);
    sheet.paperSize = ['A3', 'A2', 'A1', 'A0'].includes(paperSize) ? paperSize : 'A1';
    sheet.title = 'SYSTEM BLOCK DIAGRAM';
    sheet._state = { count: 0, shelfX: usable.x0, shelfY: usable.y0, shelfH: 0 };
    sheets.push(sheet);
    return sheet;
  };
  const fits = (sheet, w, h, k) => {
    const s = sheet._state;
    if (s.count + k > maxPerSheet) return false;
    let { shelfX, shelfY, shelfH } = s;
    if (s.count > 0 && shelfX + w > usable.x1) { shelfY += shelfH + ZONE_GAP; shelfX = usable.x0; }
    return shelfY + h <= usable.y1 && shelfX + w <= usable.x1 + 0.0001;
  };
  const claim = (sheet, w, h, k) => {
    const s = sheet._state;
    if (s.count > 0 && s.shelfX + w > usable.x1) { s.shelfY += s.shelfH + ZONE_GAP; s.shelfX = usable.x0; s.shelfH = 0; }
    const at = { x: s.shelfX, y: s.shelfY };
    s.shelfX += w + ZONE_GAP;
    s.shelfH = Math.max(s.shelfH, h);
    s.count += k;
    return at;
  };

  let sheet = newSheet();
  let zoneSeq = 0;
  for (const name of zoneNames) {
    const list = byZone.get(name);
    const oversize = list.length > maxPerSheet;
    if (oversize && sheet._state.count > 0) sheet = newSheet();
    let offset = 0;
    let part = 0;
    while (offset < list.length) {
      // largest chunk that respects the per-sheet cap and the physical size of an empty sheet
      let k = Math.min(list.length - offset, maxPerSheet);
      while (k > 1) {
        const dims = zoneDims(tierCountsOf(list.slice(offset, offset + k)), maxRows);
        if (dims.w <= usableW && dims.h <= usableH) break;
        k -= 1;
      }
      const chunk = list.slice(offset, offset + k);
      const dims = zoneDims(tierCountsOf(chunk), maxRows);
      if (!fits(sheet, dims.w, dims.h, k)) {
        if (sheet._state.count > 0) sheet = newSheet();
        else warn(`Zone "${name}" does not fit on a ${paperSize} sheet with the requested limits; it is placed anyway.`);
      }
      const at = claim(sheet, dims.w, dims.h, k);

      zoneSeq += 1;
      const wbs = wbsByName.get(name) || wbsById.get(name);
      const zoneId = `ZN-${String(zoneSeq).padStart(3, '0')}`;
      part += 1;
      db.zones.push({
        id: zoneId,
        label: part > 1 ? `${name} (cont. ${part})` : name,
        description: '',
        wbsCode: wbs?.wbsCode || '',
        cwaArea: wbs?.cwaArea || '',
        lineStyle: 'dashed',
        lineWidth: 2,
        lineColor: '#0369a1',
        fillColor: '#ecfeff10',
        _extra: {},
      });
      sheet.zoneLayouts[zoneId] = {
        x: at.x, y: at.y, w: dims.w, h: dims.h, _extra: {},
      };

      // tier columns left -> right inside the container; rows top -> bottom
      let colCursor = 0;
      for (let tier = 0; tier < 3; tier += 1) {
        const members = chunk.filter((d) => d.tier === tier);
        members.forEach((d, i) => {
          const col = colCursor + Math.floor(i / dims.rows);
          const row = i % dims.rows;
          sheet.elementLayouts[d.el.id] = {
            x: at.x + PAD + col * PITCH_X, y: at.y + HEADER + PAD + row * PITCH_Y, scale: 1, _extra: {},
          };
        });
        if (members.length) colCursor += Math.ceil(members.length / dims.rows);
      }
      offset += k;
    }
  }
  for (const s of sheets) delete s._state;
  project.sheets = sheets;
  if (sheets.length > 1) sheets.forEach((s, i) => { s.title = `SYSTEM BLOCK DIAGRAM (${i + 1}/${sheets.length})`; });

  // ---- connections -------------------------------------------------------------------------------------
  const elementIds = new Set(db.elements.map((e) => e.id));
  const usedConnIds = new Set();
  for (const mc of mto.connections) {
    if (!elementIds.has(mc.fromSourceId) || !elementIds.has(mc.toSourceId)) {
      warn(`Cable "${mc.tag || mc.sourceId}" references a device that was not imported and was skipped.`);
      continue;
    }
    let id = mc.sourceId;
    for (let n = 2; usedConnIds.has(id); n += 1) id = `${mc.sourceId}-${n}`;
    usedConnIds.add(id);
    db.connections.push(connectionFromMto(mc, mc.fromSourceId, mc.toSourceId, id));
  }
  if (mto.unlinkedPaths?.length) warn(`${mto.unlinkedPaths.length} path takeoff(s) without both device links were not turned into connections.`);
  if (mto.projectZones?.length) {
    const labels = new Set(db.zones.map((z) => z.label));
    const empty = mto.projectZones.filter((z) => !labels.has(z));
    if (empty.length) warn(`${empty.length} project zone(s) have no devices and were not drawn: ${empty.slice(0, 5).join(', ')}${empty.length > 5 ? '…' : ''}.`);
  }

  const result = validateProjectStructure(project);
  if (!result.valid) throw new Error(`MTO import produced an invalid project: ${result.errors.slice(0, 5).join(' | ')}`);
  const opcs = deriveCrossSheetOpcs(project);
  const crossing = new Set(Object.values(opcs).flat().map((o) => o.connectionId)).size;
  if (sheets.length > 1) warn(`${db.elements.length} device(s) were split across ${sheets.length} sheets; ${crossing} cable(s) cross sheets and get derived off-page connectors.`);
  return { project, warnings };
}
