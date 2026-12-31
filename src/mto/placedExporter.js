// Placed MTO export: the drawn block diagram as an Ultimate MTO project file (one MTO page per sheet). Pure ES module.
//
// `buildMtoLogicalSeed` is logical only (no coordinates, no lengths) and starts uncalibrated. This is the other
// export: every card becomes a point takeoff at its place on the sheet, every cable a path takeoff along the route the
// sheet draws, every splice closure a point on its cable, every note a text annotation, so the MTO app opens the same
// picture the issued sheets show.
//
// Coordinates: MTO page pixel = sheet flow unit / flowPerPixel + origin. The factor comes from
// `sheet._extra.mtoPlacement` (written by the placed importer) and defaults to DEFAULT_FLOW_PER_PIXEL.
// Nothing here measures anything: schematic blocks and cables keep `excludeFromMto` and no physical length. Pixel
// coordinates are drawing positions, not lengths, so they are written to three decimals and never summed.
//
// With `baseMaster` (an existing MTO project) the file is updated in place: its drawing, calibration, sizing and
// estimator snapshots, revision history, materials and symbols are kept; takeoffs, annotations and zones are rebuilt
// from the diagram.

import { buildSheetScene } from '../export/sheetScene.js';
import { sanitizeSymbolArtwork } from '../export/svgExporter.js';
import { DEFAULT_FLOW_PER_PIXEL, LABEL_SCALE_PX } from './placedLayout.js';
import { spliceTarget } from '../core/splice.js';

export const PLACED_MTO_VERSION = '2.4';

const clone = (v) => (v === undefined ? v : structuredClone(v));
const r3 = (v) => Math.round(v * 1000) / 1000;
const text = (v) => (v === undefined || v === null ? '' : String(v));
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const slug = (v) => text(v).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'x';
const compact = (obj) => Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined && v !== null && v !== ''));
const idPrefix = (sheet) => text(sheet.sheetNo || sheet.id).replace(/[^A-Za-z0-9]+/g, '');

function placementOf(sheet, index) {
  const p = sheet._extra?.mtoPlacement;
  const k = Number(p?.flowPerPixel);
  return {
    page: Number.isFinite(Number(p?.page)) && Number(p.page) > 0 ? Number(p.page) : index + 1,
    k: Number.isFinite(k) && k > 0 ? k : DEFAULT_FLOW_PER_PIXEL,
    ox: Number.isFinite(Number(p?.originX)) ? Number(p.originX) : 0,
    oy: Number.isFinite(Number(p?.originY)) ? Number(p.originY) : 0,
  };
}

function schematicMaterial(medium, color) {
  const key = slug(medium || 'data');
  return {
    T: 1,
    boqDescription: `Schematic link between blocks, no measured length (${medium || 'DATA'})`,
    boqItem: 'SCHEMATIC',
    boqQty: 0,
    boqUnit: 'm',
    category: 'Cables',
    color: /^#[0-9a-f]{6}$/i.test(color || '') ? color : '#2563EB',
    discipline: 'TELECOM',
    equipment: `Schematic link - ${medium || 'DATA'}`,
    id: `mat-schematic-link-${key}`,
    isAerial: false,
    layer: 'E-TC-CABL-SCHEMATIC',
    name: `[SCHEMATIC] ${medium || 'DATA'} link (diagram only, not a quantity)`,
    slack: 0,
    subsystem: 'OSP',
    symbol: 'circle',
    type: 'path',
    unit: 'm',
    w: 0,
    waste: 0,
  };
}

function pointMaterial(id, element, entry) {
  return {
    T: 1,
    boqDescription: text(entry?.description || element?.description),
    boqItem: text(entry?.boq || entry?.metadata?.boqItem),
    boqQty: 0,
    boqUnit: 'pcs',
    category: text(entry?.category || entry?.metadata?.category) || 'Equipment',
    color: /^#[0-9a-f]{6}$/i.test(entry?.color || '') ? entry.color : '#3B82F6',
    discipline: 'TELECOM',
    equipment: text(entry?.name || element?.description),
    id,
    isAerial: false,
    layer: text(entry?.metadata?.layer || element?.layer) || 'E-TC-BLOCK',
    name: text(entry?.name || element?.description || id),
    slack: 0,
    subsystem: text(entry?.subsystem || element?.subsystem),
    type: 'point',
    unit: 'pcs',
    w: 0,
    waste: 0,
  };
}

function toBase64(str) {
  let bin = '';
  for (const b of new TextEncoder().encode(str)) bin += String.fromCharCode(b);
  return btoa(bin);
}

function symbolRecord(id, entry) {
  const art = sanitizeSymbolArtwork({ svg: entry?.svg, viewBox: entry?.viewBox });
  if (!art) return null;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${art.viewBox}" width="64" height="64" fill="none" stroke="${/^#[0-9a-f]{6}$/i.test(entry.color || '') ? entry.color : 'currentColor'}" stroke-width="2.5">${art.svg}</svg>`;
  return { key: `custom_${slug(id)}`, name: text(entry.name || id), dataUrl: `data:image/svg+xml;base64,${toBase64(svg)}` };
}

/**
 * @param {object} project  v2 project
 * @param {{ baseMaster?: object | null, catalogMap?: Map<string, object>, savedAt?: string, labels?: boolean }} [options]
 *   baseMaster: an existing MTO project to update in place (see the file header)
 *   catalogMap: catalogue `byId`; used for material records and symbol artwork of materials the base does not have
 *   labels: also write the block labels, cable tags and page titles as text annotations (default true)
 * @returns {{ master: object, warnings: string[], stats: object }}
 */
export function buildPlacedMtoProject(project, {
  baseMaster = null, catalogMap = null, savedAt = new Date().toISOString(), labels = true,
} = {}) {
  const warnings = [];
  const warn = (m) => { if (!warnings.includes(m)) warnings.push(m); };
  const base = isObj(baseMaster) ? baseMaster : null;
  const { db } = project;
  const elById = new Map(db.elements.map((e) => [e.id, e]));
  const takeoffs = [];
  const annotations = [];
  const wbsZones = [];
  const zonesSeen = new Set();
  const usedIds = new Set();
  const uniqueId = (id) => {
    let out = id;
    for (let n = 2; usedIds.has(out); n += 1) out = `${id}@${n}`;
    usedIds.add(out);
    return out;
  };
  const materialsNeeded = new Map(); // id -> { kind, element, entry, color, medium }
  const pageExtent = { w: 0, h: 0 };
  const written = new Set();
  let closuresPlaced = 0;

  project.sheets.forEach((sheet, index) => {
    const pl = placementOf(sheet, index);
    const px = (x) => r3(Number(x) / pl.k + pl.ox);
    const py = (y) => r3(Number(y) / pl.k + pl.oy);
    const pt = (p) => ({ x: px(p.x), y: py(p.y) });
    const scene = buildSheetScene(project, sheet.id, catalogMap || undefined, { legend: false });
    const prefix = idPrefix(sheet);
    const sheetZone = text(`${sheet.sheetNo || sheet.id} ${sheet.title || ''}`).trim();
    pageExtent.w = Math.max(pageExtent.w, scene.paper.w / pl.k);
    pageExtent.h = Math.max(pageExtent.h, scene.paper.h / pl.k);

    const cardId = new Map(); // element id -> takeoff id on this sheet
    // Line-only routes have no card on the sheet but keep their takeoff, so cables stay linked in the MTO file.
    for (const el of [...scene.elements, ...scene.junctions]) {
      const dbEl = elById.get(el.id);
      if (!dbEl) continue;
      const md0 = isObj(dbEl.metadata?.mtoMetadata) ? dbEl.metadata.mtoMetadata : {};
      const m = dbEl.metadata || {};
      const id = uniqueId(text(m.mtoSourceId) || dbEl.id);
      cardId.set(dbEl.id, id);
      const materialId = text(m.materialKey || dbEl.materialId || dbEl.presetId);
      const schematic = m.schematicOnly === true || md0.quantityBasis === 'SCHEMATIC_SYMBOL_ONLY';
      const zone = text(m.zone || md0.zone) || sheetZone;
      zonesSeen.add(zone);
      const wbsZoneId = text(md0.wbsZoneId) || `${id}-WBS`;
      const metadata = {
        ...md0,
        ...compact({
        tagName: dbEl.tag,
        system: text(m.system || m.tel || md0.system) || sheet.sheetNo,
        subsystem: dbEl.subsystem || md0.subsystem,
        description: dbEl.description || md0.description,
        wbs: text(m.wbs) || md0.wbs,
        cwa: text(m.cwa) || md0.cwa,
        status: dbEl.status || md0.status,
        cableEntryElevation: text(m.cableEntryElevation) || md0.cableEntryElevation || 'EL +0.000',
        elevation: Number.isFinite(dbEl.elevationM) ? dbEl.elevationM : md0.elevation ?? 0,
        quantityBasis: md0.quantityBasis || (schematic ? 'SCHEMATIC_SYMBOL_ONLY' : undefined),
        excludeFromMto: md0.excludeFromMto ?? (schematic ? true : undefined),
        wbsZoneId,
        nodeKind: text(m.nodeKind) || md0.nodeKind,
        }),
      };
      takeoffs.push({
        id,
        type: 'point',
        materialId,
        page: pl.page,
        points: [{ x: r3(px(el.x + el.w / 2)), y: r3(py(el.y + el.h / 2)), z: 0 }],
        zone,
        angle: 0,
        metadata,
        physicalValue: null,
      });
      if (!materialsNeeded.has(materialId)) materialsNeeded.set(materialId, { kind: 'point', element: dbEl, entry: catalogMap?.get(dbEl.presetId) || catalogMap?.get(dbEl.materialId) });
      const left = px(el.x);
      const top = py(el.y);
      const right = px(el.x + el.w);
      const bottom = py(el.y + el.h);
      const wbs = text(metadata.wbs);
      wbsZones.push({
        id: wbsZoneId,
        type: 'polygon',
        page: pl.page,
        points: [{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }],
        name: `WBS ${wbs || 'TBC'}`,
        wbs: wbs || 'TBC',
        cwa: text(metadata.cwa) || 'TBC',
        boundaryType: 'wbs-zone',
        metadata: {
          purpose: 'LOGICAL_BLOCK_ENCLOSURE', physicalBoundaryVerified: false, nodeId: dbEl.tag, wbsText: wbs || 'TBC',
        },
      });
      if (labels && dbEl.description) {
        annotations.push({
          id: `${prefix}-LBL-${dbEl.tag}`,
          type: 'text',
          page: pl.page,
          points: [{ x: r3(left + 20), y: r3(top + (bottom - top) * 0.45) }],
          text: dbEl.description,
          color: '#1F2937',
          labelScale: 0.8,
        });
      }
    }

    const connById = new Map(db.connections.map((c) => [c.id, c]));
    for (const e of scene.edges) {
      if (e.opc) continue;
      const c = connById.get(e.connectionId);
      const from = c && cardId.get(c.fromElementId);
      const to = c && cardId.get(c.toElementId);
      if (!c || !from || !to) continue;
      const md0 = isObj(c.metadata?.mtoMetadata) ? c.metadata.mtoMetadata : {};
      const m = c.metadata || {};
      const id = uniqueId(text(m.mtoSourceId) || c.id);
      const fromEl = elById.get(c.fromElementId);
      const toEl = elById.get(c.toElementId);
      const materialId = text(m.materialKey) || schematicMaterial(c.medium || md0.cableType, c.lineColor).id;
      if (!materialsNeeded.has(materialId)) materialsNeeded.set(materialId, { kind: 'link', medium: c.medium || md0.cableType, color: c.lineColor });
      written.add(c.id);
      takeoffs.push({
        id,
        type: 'path',
        materialId,
        page: pl.page,
        points: e.points.map(pt),
        zone: sheetZone,
        metadata: {
          ...md0,
          ...compact({
          tagName: text(m.linkTag) || c.tag,
          system: sheet.sheetNo,
          subsystem: md0.subsystem || fromEl?.subsystem,
          description: md0.description || `${c.medium || 'DATA'} link ${fromEl?.tag} to ${toEl?.tag}`,
          status: md0.status,
          linkedFromId: from,
          linkedToId: to,
          cableType: c.medium || md0.cableType,
          linkMedium: c.service || md0.linkMedium,
          linkKind: text(m.linkKind) || md0.linkKind,
          cableTag: c.tag,
          scheduleStatus: text(m.scheduleStatus) || md0.scheduleStatus,
          scheduledOn: text(m.scheduledOn) || md0.scheduledOn,
          cableOwner: text(m.cableOwner) || md0.cableOwner,
          lengthStatus: text(m.lengthStatus) || md0.lengthStatus,
          fiberCoreCount: Number.isFinite(c.cores) && c.cores > 0 ? c.cores : md0.fiberCoreCount,
          excludeFromMto: m.excludeFromMto ?? md0.excludeFromMto,
          }),
        },
        physicalValue: null,
      });
      if (labels && c.tag) {
        const at = e.label ? { x: e.label.cx - e.label.w / 2 + 4, y: e.label.cy } : e.mid;
        annotations.push({
          id: `${prefix}-TAG-${text(m.linkTag) || c.id}`,
          type: 'text',
          page: pl.page,
          points: [pt(at)],
          text: c.tag,
          color: /^#[0-9a-f]{6}$/i.test(c.lineColor || '') ? c.lineColor : '#2563EB',
          labelScale: 0.6,
        });
      }
    }

    for (const sp of scene.splices) {
      const dbEl = elById.get(sp.id);
      if (!dbEl) continue;
      const md0 = isObj(dbEl.metadata?.mtoMetadata) ? dbEl.metadata.mtoMetadata : {};
      const t = spliceTarget(dbEl);
      const id = uniqueId(text(dbEl.metadata?.mtoSourceId) || dbEl.id);
      const materialId = text(dbEl.metadata?.materialKey || dbEl.materialId || dbEl.presetId);
      zonesSeen.add(sheetZone);
      takeoffs.push({
        id,
        type: 'point',
        materialId,
        page: pl.page,
        points: [{ x: px(sp.x), y: py(sp.y), z: 0 }],
        zone: sheetZone,
        angle: 0,
        metadata: {
          ...md0,
          ...compact({
          tagName: dbEl.tag,
          system: sheet.sheetNo,
          subsystem: dbEl.subsystem || md0.subsystem,
          description: dbEl.description || md0.description,
          status: dbEl.status || md0.status,
          cableEntryElevation: md0.cableEntryElevation || 'EL +0.000',
          elevation: md0.elevation ?? 0,
          quantityBasis: md0.quantityBasis || 'SCHEMATIC_SYMBOL_ONLY',
          excludeFromMto: md0.excludeFromMto ?? true,
          spliceOnLink: t?.link,
          atNode: t?.node,
          }),
        },
        physicalValue: null,
      });
      if (!materialsNeeded.has(materialId)) materialsNeeded.set(materialId, { kind: 'point', element: dbEl, entry: catalogMap?.get(dbEl.presetId) || catalogMap?.get(dbEl.materialId) });
      closuresPlaced += 1;
    }

    for (const z of scene.zones) {
      const left = px(z.x);
      const top = py(z.y);
      const right = px(z.x + z.w);
      const bottom = py(z.y + z.h);
      wbsZones.push({
        id: `${prefix}-ZONE-${z.id}`,
        type: 'polygon',
        page: pl.page,
        points: [{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }],
        name: z.label || 'ZONE',
        wbs: z.wbsCode || 'TBC',
        cwa: z.cwaArea || 'TBC',
        boundaryType: 'wbs-zone',
        metadata: { purpose: 'DIAGRAM_ZONE', physicalBoundaryVerified: false, wbsText: z.wbsCode || 'TBC' },
      });
    }

    if (labels) {
      annotations.push({
        id: `${prefix}-TITLE`,
        type: 'text',
        page: pl.page,
        points: [{ x: 180, y: 170 }],
        text: [`${sheet.sheetNo || sheet.id} ${sheet.title || ''}`.trim(), 'SYSTEM BLOCK DIAGRAM', sheet.revision ? `REV ${String(sheet.revision).replace(/^rev\s*/i, '')}` : '', 'PRELIMINARY'].filter(Boolean).join(' | '),
        color: '#173B70',
        labelScale: 1.5,
      });
    }
    for (const n of sheet.notes) {
      const stored = n._extra && 'labelScale' in n._extra ? n._extra.labelScale : undefined; // null = the file had none
      const scale = Number(stored);
      const labelScale = stored === null ? undefined : Number.isFinite(scale) && scale > 0 ? scale : r3((Number(n.fontSize) || 11) / pl.k / LABEL_SCALE_PX);
      annotations.push({
        id: text(n._extra?.mtoAnnotationId) || `${prefix}-${n.id}`,
        type: 'text',
        page: pl.page,
        points: [pt({ x: n.x, y: n.y })],
        text: n.text,
        color: n.color || '#111827',
        ...(labelScale === undefined ? {} : { labelScale }),
      });
    }
  });

  // ---- materials + symbols --------------------------------------------------------------------------------------
  const materials = base && Array.isArray(base.materials) ? clone(base.materials) : [];
  const haveMaterial = new Set(materials.map((m) => m.id));
  const customSvgSymbols = base && Array.isArray(base.customSvgSymbols) ? clone(base.customSvgSymbols) : [];
  const haveSymbol = new Set(customSvgSymbols.map((s) => s.key));
  for (const [id, need] of materialsNeeded) {
    if (haveMaterial.has(id)) continue;
    haveMaterial.add(id);
    if (need.kind === 'link') { materials.push({ ...schematicMaterial(need.medium, need.color), id }); continue; }
    const record = pointMaterial(id, need.element, need.entry);
    const sym = need.entry?.svg ? symbolRecord(id, need.entry) : null;
    if (sym) {
      record.symbol = sym.key;
      if (!haveSymbol.has(sym.key)) { haveSymbol.add(sym.key); customSvgSymbols.push(sym); }
    }
    materials.push(record);
  }

  const zoneNames = [...zonesSeen].filter(Boolean);
  const projectZones = base && Array.isArray(base.projectZones) && base.projectZones.length
    ? [...new Set([...base.projectZones.filter((z) => typeof z === 'string'), ...zoneNames])]
    : ['Default', ...zoneNames];

  const master = {
    ...(base ? clone(base) : {
      documentRef: null,
      calibration: {
        pixelsPerUnit: 0, realLength: null, unit: 'px', tempStart: null, tempEnd: null, ratio: null, basePoint: null,
      },
      routeSegments: [],
      routeNodes: [],
      currentZoom: 0.2,
      globalSymbolScale: 1,
      globalLabelScale: 1,
      cableLineWidthPx: 1.5,
      containmentLineWidthPx: 3,
      coverageVisible: true,
      hiddenMaterialIds: [],
      selectedTakeoffId: null,
      selectedTakeoffIds: [],
      drawingSource: null,
    }),
    version: base?.version ?? PLACED_MTO_VERSION,
    savedAt,
    materials,
    takeoffs,
    annotations,
    wbsZones,
    projectZones,
    activeZone: base?.activeZone && projectZones.includes(base.activeZone) ? base.activeZone : projectZones[0],
    pageNum: 1,
    customSvgSymbols,
    canvasState: base?.canvasState ?? { width: Math.ceil(pageExtent.w), height: Math.ceil(pageExtent.h), originalPageWidth: Math.ceil(pageExtent.w) },
    libraryRef: clone(db.libraryRef) ?? base?.libraryRef ?? null,
    tagConvention: clone(db.tagConvention) ?? base?.tagConvention ?? null,
    blockDiagramSource: {
      tool: 'block-diagram-maker', schema: project.schemaVersion ?? 'block-diagram-hybrid-v2', exportedAt: savedAt, placed: true,
    },
  };
  if (!master.libraryRef) delete master.libraryRef;
  if (!master.tagConvention) delete master.tagConvention;

  if (base && Array.isArray(base.spatialContract?.coordinateFrames) && base.spatialContract.coordinateFrames.length !== project.sheets.length) {
    warn(`The base file has ${base.spatialContract.coordinateFrames.length} page frame(s) but the diagram has ${project.sheets.length} sheet(s); check the page registration in the MTO app.`);
  }
  const orphans = db.connections.filter((c) => !written.has(c.id) && elById.has(c.fromElementId) && elById.has(c.toElementId));
  if (orphans.length) {
    warn(`${orphans.length} cable(s) were not written: an MTO path lives on one page, and these join blocks that are not both drawn on one sheet (${orphans.slice(0, 5).map((c) => c.tag || c.id).join(', ')}${orphans.length > 5 ? ', ...' : ''}).`);
  }
  const unplacedClosures = db.elements.filter((e) => spliceTarget(e)).length - closuresPlaced;
  if (unplacedClosures > 0) warn(`${unplacedClosures} splice closure(s) are not on a drawn cable and were not written as takeoffs.`);
  if (!base) warn('No base MTO file was given: calibration is "uncalibrated" and there is no drawing background. Open the result in the MTO app and register it, or pass the existing master as the base.');

  return {
    master,
    warnings,
    stats: {
      sheets: project.sheets.length,
      points: takeoffs.filter((t) => t.type === 'point').length,
      paths: takeoffs.filter((t) => t.type === 'path').length,
      annotations: annotations.length,
      wbsZones: wbsZones.length,
      materials: materials.length,
    },
  };
}

export const exportPlacedMtoJson = (project, options) => {
  const { master, warnings, stats } = buildPlacedMtoProject(project, options);
  return { json: JSON.stringify(master, null, 2), warnings, stats };
};
