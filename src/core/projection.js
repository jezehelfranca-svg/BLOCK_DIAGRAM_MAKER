// Pure DB -> React Flow adapter for the multi-sheet canvas. No DOM, no React.
//
// * `project.db` is the engineering truth; `project.sheets[]` only say *where* things are drawn.
// * Off-Page Connectors (OPCs) are NEVER stored in `db`. They are derived from `db.connections` + the
//   sheets' `elementLayouts`; only an optional visual position `sheet.opcLayouts[opcKey]` is persisted.
// * The transaction helpers at the bottom operate on a draft handed out by `applyTransaction`.

import { isLineOnly } from './lineOnly.js';
import { getDefaultPortsForElement } from './ports.js';
import { generateTag, TagGenerationError } from './tags.js';

export const PAPER_SIZES = Object.freeze({
  A3: Object.freeze({ w: 1188, h: 840 }),
  A2: Object.freeze({ w: 1680, h: 1188 }),
  A1: Object.freeze({ w: 2376, h: 1680 }),
  A0: Object.freeze({ w: 3360, h: 2376 }),
});
export const GRID_COLUMNS = 8;
export const GRID_ROWS = 8;
export const NODE_SIZE = Object.freeze({ w: 180, h: 110 });
export const OPC_SIZE = Object.freeze({ w: 220, h: 56 });
export const SNAP = 20;

const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const clone = (v) => (v === undefined ? v : structuredClone(v));
const finite = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const text = (v) => (v === undefined || v === null ? '' : String(v));

export const paperOf = (paperSize) => PAPER_SIZES[paperSize] || PAPER_SIZES.A1;

/**
 * Grid reference of a point on a sheet: 8 columns (1..8, left to right) x 8 rows (A..H, top to bottom).
 * Returns row letter + column number, e.g. 'C4'. Points outside the sheet clamp to the nearest edge cell.
 */
export function computeGridRef(x, y, paperSize = 'A1') {
  const { w, h } = paperOf(paperSize);
  const col = Math.min(GRID_COLUMNS - 1, Math.max(0, Math.floor((finite(x) / w) * GRID_COLUMNS)));
  const row = Math.min(GRID_ROWS - 1, Math.max(0, Math.floor((finite(y) / h) * GRID_ROWS)));
  return `${String.fromCharCode(65 + row)}${col + 1}`;
}

// ---------------------------------------------------------------------------
// Placement lookups
// ---------------------------------------------------------------------------
/** elementId -> sheets (in sheet order) that carry a layout for it. */
function placementIndex(project) {
  const index = new Map();
  for (const sheet of project.sheets) {
    for (const id of Object.keys(sheet.elementLayouts || {})) {
      if (!index.has(id)) index.set(id, []);
      index.get(id).push(sheet);
    }
  }
  return index;
}

const layoutSize = (layout) => ({ w: layout?.width ?? NODE_SIZE.w, h: layout?.height ?? NODE_SIZE.h });
const layoutCenter = (layout) => {
  const { w, h } = layoutSize(layout);
  return { x: finite(layout?.x) + w / 2, y: finite(layout?.y) + h / 2 };
};

/**
 * Derive paired OUT / IN Off-Page Connector descriptors for every connection whose two ends are
 * placed on different sheets (and share no sheet). Result is keyed by sheet id; every sheet has an entry.
 * An element placed on several sheets is represented by the first sheet that carries it.
 * @returns {Record<string, object[]>}
 */
export function deriveCrossSheetOpcs(project) {
  const result = {};
  for (const sheet of project.sheets) result[sheet.id] = [];
  const placement = placementIndex(project);
  const elements = new Map(project.db.elements.map((e) => [e.id, e]));

  for (const conn of project.db.connections) {
    const fromSheets = placement.get(conn.fromElementId);
    const toSheets = placement.get(conn.toElementId);
    if (!fromSheets || !toSheets) continue;
    if (fromSheets.some((s) => toSheets.includes(s))) continue; // drawn as an ordinary edge on a shared sheet
    const sheetA = fromSheets[0];
    const sheetB = toSheets[0];
    const fromEl = elements.get(conn.fromElementId);
    const toEl = elements.get(conn.toElementId);
    const common = {
      connectionId: conn.id, connectionTag: conn.tag, service: conn.service, medium: conn.medium,
    };
    const gridOf = (sheet, id) => computeGridRef(layoutCenter(sheet.elementLayouts[id]).x, layoutCenter(sheet.elementLayouts[id]).y, sheet.paperSize);

    result[sheetA.id].push({
      opcKey: `OPC:${conn.id}:OUT`,
      direction: 'OUT',
      ...common,
      sheetId: sheetA.id,
      localElementId: conn.fromElementId,
      localPortId: conn.fromPortId,
      remoteSheetId: sheetB.id,
      remoteSheetNo: sheetB.sheetNo,
      remoteElementId: conn.toElementId,
      remoteElementTag: toEl?.tag ?? conn.toElementId,
      remoteGridRef: gridOf(sheetB, conn.toElementId),
    });
    result[sheetB.id].push({
      opcKey: `OPC:${conn.id}:IN`,
      direction: 'IN',
      ...common,
      sheetId: sheetB.id,
      localElementId: conn.toElementId,
      localPortId: conn.toPortId,
      remoteSheetId: sheetA.id,
      remoteSheetNo: sheetA.sheetNo,
      remoteElementId: conn.fromElementId,
      remoteElementTag: fromEl?.tag ?? conn.fromElementId,
      remoteGridRef: gridOf(sheetA, conn.fromElementId),
    });
  }
  return result;
}

// ---------------------------------------------------------------------------
// Projection
// ---------------------------------------------------------------------------
const nonEmpty = (v) => !(v === undefined || v === null || v === '');

function symbolFor(element, catalogMap) {
  if (!catalogMap?.get) return null;
  const entry = catalogMap.get(element.presetId) || catalogMap.get(element.materialId);
  if (!entry || !entry.svg) return null;
  return { svg: entry.svg, viewBox: entry.viewBox || '0 0 64 64', color: entry.color || entry.metadata?.color || '' };
}

/** Pick loose engineering handles on both ends from the relative position of the two centres. */
function looseHandles(fromLayout, toLayout) {
  const a = layoutCenter(fromLayout);
  const b = layoutCenter(toLayout);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? ['e', 'w'] : ['w', 'e'];
  return dy >= 0 ? ['s', 'n'] : ['n', 's'];
}

const EDGE_DEFAULTS = (c) => ({
  type: 'editable',
  markerEnd: { type: 'arrowclosed', width: 16, height: 16, color: c.lineColor },
  style: { stroke: c.lineColor, strokeWidth: c.lineWidth },
});

function edgeData(c, vertices) {
  return {
    connectionId: c.id,
    medium: c.medium,
    service: c.service,
    status: c.status,
    sourceRef: c.sourceRef,
    lineStyle: c.lineStyle,
    lineColor: c.lineColor,
    lineWidth: c.lineWidth,
    cableType: c.cableType,
    vertices,
  };
}

/** Default (un-persisted) OPC position: just outside the local element, stacked per element and direction. */
function defaultOpcPosition(descriptor, layout, slot) {
  const { w } = layoutSize(layout);
  const y = finite(layout?.y) + 8 + slot * (OPC_SIZE.h + 12);
  const x = descriptor.direction === 'OUT' ? finite(layout?.x) + w + 80 : finite(layout?.x) - 80 - OPC_SIZE.w;
  return { x, y };
}

/**
 * Project one sheet into React Flow nodes/edges.
 * @param {object} project  v2 project
 * @param {string} sheetId
 * @param {Map<string, object>} [catalogMap]  catalogue `byId` (symbol artwork is looked up by presetId / materialId)
 * @returns {{ sheet: object, nodes: object[], edges: object[], derivedOpcs: object[] }}
 */
export function projectSheetToFlow(project, sheetId, catalogMap) {
  const sheet = project.sheets.find((s) => s.id === sheetId);
  if (!sheet) throw new RangeError(`Unknown sheet "${sheetId}".`);
  const { db } = project;
  const nodes = [];
  const edges = [];

  for (const zone of db.zones) {
    const layout = sheet.zoneLayouts[zone.id];
    if (!layout) continue;
    nodes.push({
      id: zone.id,
      type: 'zone',
      position: { x: layout.x, y: layout.y },
      style: { width: layout.w, height: layout.h },
      zIndex: -10,
      data: {
        zoneId: zone.id,
        label: zone.label,
        description: zone.description,
        wbsCode: zone.wbsCode,
        cwaArea: zone.cwaArea,
        lineStyle: zone.lineStyle,
        lineWidth: zone.lineWidth,
        lineColor: zone.lineColor,
        fillColor: zone.fillColor,
      },
    });
  }

  const placedHere = new Set();
  for (const el of db.elements) {
    const layout = sheet.elementLayouts[el.id];
    if (!layout) continue;
    placedHere.add(el.id);
    nodes.push({
      id: el.id,
      type: 'telecom',
      position: { x: layout.x, y: layout.y },
      width: layout.width ?? NODE_SIZE.w,
      height: layout.height ?? NODE_SIZE.h,
      data: {
        elementId: el.id,
        tag: el.tag,
        description: el.description,
        quantity: el.quantity,
        subsystem: el.subsystem,
        status: el.status,
        deviceType: el.deviceType,
        presetId: el.presetId,
        materialId: el.materialId,
        scale: layout.scale ?? 1,
        sourceRef: el.sourceRef,
        mtoLink: el.mtoLink ? clone(el.mtoLink) : null,
        metadata: clone(el.metadata),
        ports: getDefaultPortsForElement(el),
        symbol: symbolFor(el, catalogMap),
      },
    });
  }

  for (const note of sheet.notes) {
    nodes.push({
      id: note.id,
      type: 'note',
      position: { x: note.x, y: note.y },
      data: {
        noteId: note.id, kind: note.kind, text: note.text, fontSize: note.fontSize, fontWeight: note.fontWeight, color: note.color,
      },
    });
  }

  // Ordinary connections: both ends are on this sheet. No arrowhead where a cable runs into a line-only route.
  const lineOnly = new Set(db.elements.filter(isLineOnly).map((e) => e.id));
  for (const c of db.connections) {
    if (!placedHere.has(c.fromElementId) || !placedHere.has(c.toElementId)) continue;
    const [fromSide, toSide] = looseHandles(sheet.elementLayouts[c.fromElementId], sheet.elementLayouts[c.toElementId]);
    edges.push({
      id: c.id,
      source: c.fromElementId,
      target: c.toElementId,
      sourceHandle: c.fromPortId ?? fromSide,
      targetHandle: c.toPortId ?? toSide,
      label: c.tag,
      ...EDGE_DEFAULTS(c),
      ...(lineOnly.has(c.toElementId) ? { markerEnd: undefined } : {}),
      data: edgeData(c, clone(sheet.edgeWaypoints[c.id] || [])),
    });
  }

  // Derived OPCs + half-edges.
  const derivedOpcs = deriveCrossSheetOpcs(project)[sheet.id] || [];
  const connById = new Map(db.connections.map((c) => [c.id, c]));
  const slots = new Map();
  for (const opc of derivedOpcs) {
    const layout = sheet.elementLayouts[opc.localElementId];
    const slotKey = `${opc.localElementId}|${opc.direction}`;
    const slot = slots.get(slotKey) || 0;
    slots.set(slotKey, slot + 1);
    const stored = sheet.opcLayouts[opc.opcKey];
    const position = stored && Number.isFinite(stored.x) && Number.isFinite(stored.y) ? { x: stored.x, y: stored.y } : defaultOpcPosition(opc, layout, slot);
    opc.position = position;
    nodes.push({
      id: opc.opcKey,
      type: 'opc',
      position,
      width: OPC_SIZE.w,
      height: OPC_SIZE.h,
      deletable: false,
      data: { ...opc, remoteRef: `${opc.direction === 'OUT' ? '→' : '←'} ${opc.remoteSheetNo} [${opc.remoteGridRef}]` },
    });
    const conn = connById.get(opc.connectionId);
    const opcLayout = { x: position.x, y: position.y, width: OPC_SIZE.w, height: OPC_SIZE.h };
    if (opc.direction === 'OUT') {
      const [fromSide] = looseHandles(layout, opcLayout);
      edges.push({
        id: `EDGE:${opc.opcKey}`,
        source: opc.localElementId,
        target: opc.opcKey,
        sourceHandle: opc.localPortId ?? fromSide,
        targetHandle: 'in',
        ...EDGE_DEFAULTS(conn),
        deletable: false,
        data: { ...edgeData(conn, []), opc: true },
      });
    } else {
      const [, toSide] = looseHandles(opcLayout, layout);
      edges.push({
        id: `EDGE:${opc.opcKey}`,
        source: opc.opcKey,
        target: opc.localElementId,
        sourceHandle: 'out',
        targetHandle: opc.localPortId ?? toSide,
        ...EDGE_DEFAULTS(conn),
        deletable: false,
        data: { ...edgeData(conn, []), opc: true },
      });
    }
  }

  return {
    sheet, nodes, edges, derivedOpcs,
  };
}

/** Source-reference document numbers / titles shown in the title block. */
export function resolveSourceRefs(project, references = []) {
  const byId = new Map(references.map((r) => [r.id, r]));
  return (project.db.sourceRefs || []).map((id) => byId.get(id)?.documentNo || String(id));
}

// ---------------------------------------------------------------------------
// Id helpers
// ---------------------------------------------------------------------------
export function uniqueId(used, base) {
  if (!used.has(base)) { used.add(base); return base; }
  let n = 2;
  while (used.has(`${base}-${n}`)) n += 1;
  const id = `${base}-${n}`;
  used.add(id);
  return id;
}

export function nextSequentialId(used, prefix, digits = 3) {
  let max = 0;
  const re = new RegExp(`^${prefix}-(\\d+)$`);
  for (const id of used) { const m = re.exec(id); if (m) max = Math.max(max, Number(m[1])); }
  const id = `${prefix}-${String(max + 1).padStart(digits, '0')}`;
  used.add(id);
  return id;
}

export const snap = (v, step = SNAP) => Math.round(finite(v) / step) * step;

// ---------------------------------------------------------------------------
// Transaction helpers (mutate the draft passed by applyTransaction)
// ---------------------------------------------------------------------------
const sheetOf = (draft, sheetId) => {
  const sheet = draft.sheets.find((s) => s.id === sheetId);
  if (!sheet) throw new RangeError(`Unknown sheet "${sheetId}".`);
  return sheet;
};

/** Next free device tag `<PREFIX>-NNN`; honours db.tagConvention when it can generate one that is unused. */
function nextDeviceTag(draft, entry) {
  const taken = new Set(draft.db.elements.map((e) => e.tag));
  const prefix = String(entry?.tagPrefix || entry?.subsystem || 'DEV').toUpperCase().replace(/[^A-Z0-9]+/g, '') || 'DEV';
  if (draft.db.tagConvention) {
    try {
      const counters = { perTag: {}, running: {} };
      for (let i = 0; i < 1000; i += 1) {
        const tag = generateTag(draft.db.tagConvention, 'device', { project: draft.db.meta.project, system: entry?.subsystem, type: entry?.typeCode }, counters);
        if (!taken.has(tag)) return tag;
      }
    } catch (error) { if (!(error instanceof TagGenerationError)) throw error; }
  }
  return nextSequentialId(taken, prefix);
}

/** Build a fully-shaped element (matching schema.normalizeElement output) from a catalogue entry. */
export function buildElementFromCatalogEntry(draft, entry, { sourceRef = '' } = {}) {
  const used = new Set(draft.db.elements.map((e) => e.id));
  const id = nextSequentialId(used, 'EL');
  const meta = entry.metadata || {};
  return {
    id,
    tag: nextDeviceTag(draft, entry),
    materialId: text(meta.materialId || entry.materialId || entry.libraryKey),
    presetId: text(entry.id),
    deviceType: entry.source === 'library' ? 'MTO Material' : 'Material',
    description: text(entry.description || entry.name),
    quantity: 1,
    status: 'Active',
    subsystem: text(entry.subsystem),
    category: text(entry.category),
    layer: text(entry.layer),
    elevationM: null,
    powerW: null,
    portCount: null,
    ports: [],
    sourceRef: text(sourceRef),
    mtoLink: null,
    metadata: { ...clone(meta), sourceRef: text(sourceRef) },
    _extra: {},
  };
}

/** Create a DB element from a catalogue entry and place it on `sheetId`. Returns the element. */
export function placeNewElement(draft, sheetId, entry, x, y, options) {
  const sheet = sheetOf(draft, sheetId);
  const element = buildElementFromCatalogEntry(draft, entry, options);
  draft.db.elements.push(element);
  sheet.elementLayouts[element.id] = { x: snap(x), y: snap(y), scale: 1, _extra: {} };
  return element;
}

/** Place an existing (unplaced) element on a sheet. */
export function placeExistingElement(draft, sheetId, elementId, x, y) {
  const sheet = sheetOf(draft, sheetId);
  if (!draft.db.elements.some((e) => e.id === elementId)) throw new RangeError(`Unknown element "${elementId}".`);
  sheet.elementLayouts[elementId] = { x: snap(x), y: snap(y), scale: 1, _extra: {} };
}

/** Remove placements only; the DB records stay (they become "unplaced"). */
export function unplaceElements(draft, sheetId, elementIds) {
  const sheet = sheetOf(draft, sheetId);
  for (const id of elementIds) delete sheet.elementLayouts[id];
}

/** Hard delete: elements, every connection touching them, and all layouts / waypoints that reference them. */
export function deleteElements(draft, elementIds) {
  const gone = new Set(elementIds);
  const droppedConnections = new Set(draft.db.connections.filter((c) => gone.has(c.fromElementId) || gone.has(c.toElementId)).map((c) => c.id));
  draft.db.elements = draft.db.elements.filter((e) => !gone.has(e.id));
  draft.db.connections = draft.db.connections.filter((c) => !droppedConnections.has(c.id));
  for (const sheet of draft.sheets) {
    for (const id of gone) delete sheet.elementLayouts[id];
    for (const id of droppedConnections) delete sheet.edgeWaypoints[id];
    for (const key of Object.keys(sheet.opcLayouts)) if ([...droppedConnections].some((id) => key.startsWith(`OPC:${id}:`))) delete sheet.opcLayouts[key];
  }
}

export function deleteConnections(draft, connectionIds) {
  const gone = new Set(connectionIds);
  draft.db.connections = draft.db.connections.filter((c) => !gone.has(c.id));
  for (const sheet of draft.sheets) {
    for (const id of gone) delete sheet.edgeWaypoints[id];
    for (const key of Object.keys(sheet.opcLayouts)) if ([...gone].some((id) => key.startsWith(`OPC:${id}:`))) delete sheet.opcLayouts[key];
  }
}

export function unplaceZones(draft, sheetId, zoneIds) {
  const sheet = sheetOf(draft, sheetId);
  for (const id of zoneIds) delete sheet.zoneLayouts[id];
}

export function deleteZones(draft, zoneIds) {
  const gone = new Set(zoneIds);
  draft.db.zones = draft.db.zones.filter((z) => !gone.has(z.id));
  for (const sheet of draft.sheets) for (const id of gone) delete sheet.zoneLayouts[id];
}

export function addZone(draft, sheetId, { x, y, w, h }) {
  const sheet = sheetOf(draft, sheetId);
  const used = new Set(draft.db.zones.map((z) => z.id));
  const id = nextSequentialId(used, 'ZN');
  draft.db.zones.push({
    id, label: 'NEW ZONE', description: '', wbsCode: '', cwaArea: '', lineStyle: 'dashed', lineWidth: 2, lineColor: '#38bdf8', fillColor: '#0ea5e90b', _extra: {},
  });
  sheet.zoneLayouts[id] = {
    x: snap(x), y: snap(y), w: Math.max(240, snap(w)), h: Math.max(160, snap(h)), _extra: {},
  };
  return id;
}

const NOTE_TEXT = { text: 'Diagram Note', loop: 'LOOP-1', quantity: 'x2' };
export function addNote(draft, sheetId, kind, x, y) {
  const sheet = sheetOf(draft, sheetId);
  const used = new Set(sheet.notes.map((n) => n.id));
  const id = nextSequentialId(used, `NT-${sheet.id}`);
  sheet.notes.push({
    id,
    kind,
    text: NOTE_TEXT[kind] || 'Note',
    x: snap(x),
    y: snap(y),
    fontSize: kind === 'text' ? 15 : 12,
    fontWeight: kind === 'text' ? '400' : '700',
    color: kind === 'text' ? '#fde68a' : '#e2e8f0',
    _extra: {},
  });
  return id;
}

/**
 * Create a DB connection. The tag comes from the cable convention when possible, otherwise `CBL-NNN`.
 * Returns the connection.
 */
export function createConnection(draft, {
  fromElementId, toElementId, fromPortId = null, toPortId = null, sourceRef = '',
}) {
  const from = draft.db.elements.find((e) => e.id === fromElementId);
  const to = draft.db.elements.find((e) => e.id === toElementId);
  if (!from || !to) throw new RangeError('Both connection ends must be existing elements.');
  const used = new Set(draft.db.connections.map((c) => c.id));
  const id = nextSequentialId(used, 'CN');
  const takenTags = new Set(draft.db.connections.map((c) => c.tag));
  let tag = '';
  try {
    const counters = { perTag: {}, running: {} };
    for (let i = 0; i < 1000 && (!tag || takenTags.has(tag)); i += 1) {
      tag = generateTag(draft.db.tagConvention, 'cable', { project: draft.db.meta.project, system: from.subsystem || to.subsystem, from: from.tag, to: to.tag }, counters);
    }
    if (takenTags.has(tag)) tag = '';
  } catch (error) { if (!(error instanceof TagGenerationError)) throw error; tag = ''; }
  if (!tag) tag = nextSequentialId(new Set([...takenTags]), 'CBL');
  const connection = {
    id,
    tag,
    fromElementId,
    toElementId,
    fromPortId: fromPortId || null,
    toPortId: toPortId || null,
    medium: '',
    service: '',
    cableType: '',
    cableOdMm: null,
    cores: null,
    status: 'Connected',
    sourceRef: text(sourceRef),
    panelCircuit: '',
    subcircuitId: '',
    loopReturn: false,
    mtoLink: null,
    lineStyle: 'solid',
    lineColor: '#2563eb',
    lineWidth: 2.5,
    metadata: {},
    _extra: {},
  };
  draft.db.connections.push(connection);
  return connection;
}

/** Two bends giving an orthogonal route between the two ends on a sheet; [] when either end is unplaced. */
export function straightRoute(project, sheetId, connectionId) {
  const sheet = project.sheets.find((s) => s.id === sheetId);
  const c = project.db.connections.find((x) => x.id === connectionId);
  const a = sheet?.elementLayouts[c?.fromElementId];
  const b = sheet?.elementLayouts[c?.toElementId];
  if (!a || !b) return [];
  const ca = layoutCenter(a);
  const cb = layoutCenter(b);
  const mx = snap((ca.x + cb.x) / 2);
  return Math.abs(ca.y - cb.y) < 2 ? [{ x: mx, y: ca.y }] : [{ x: mx, y: ca.y }, { x: mx, y: cb.y }];
}

// ---------------------------------------------------------------------------
// Sheets
// ---------------------------------------------------------------------------
export function addSheet(draft) {
  const used = new Set(draft.sheets.map((s) => s.id));
  let n = draft.sheets.length + 1;
  while (used.has(`SH-${String(n).padStart(2, '0')}`)) n += 1;
  const no = `SH-${String(n).padStart(2, '0')}`;
  const first = draft.sheets[0];
  draft.sheets.push({
    id: no,
    sheetNo: no,
    title: 'SYSTEM BLOCK DIAGRAM',
    paperSize: first?.paperSize || 'A1',
    revision: first?.revision || 'A',
    titleBlock: {},
    elementLayouts: {},
    zoneLayouts: {},
    edgeWaypoints: {},
    opcLayouts: {},
    notes: [],
    _extra: {},
  });
  return no;
}

/**
 * Remove a sheet VIEW only. Elements, connections and zones stay in `db` (elements simply become unplaced
 * unless another sheet carries them). The last remaining sheet cannot be deleted.
 */
export function deleteSheet(draft, sheetId) {
  if (draft.sheets.length <= 1) throw new Error('A project needs at least one sheet.');
  const before = draft.sheets.length;
  draft.sheets = draft.sheets.filter((s) => s.id !== sheetId);
  if (draft.sheets.length === before) throw new RangeError(`Unknown sheet "${sheetId}".`);
}

/**
 * Duplicate a sheet together with its content: placed elements, zones and intra-sheet connections are cloned
 * as NEW db records (tags get a "-COPY" suffix) so no element ends up drawn on two sheets. Returns the new sheet id.
 */
export function duplicateSheet(draft, sheetId) {
  const source = sheetOf(draft, sheetId);
  const newSheetId = addSheet(draft);
  const target = draft.sheets.find((s) => s.id === newSheetId);
  target.title = `${source.title} (COPY)`;
  target.paperSize = source.paperSize;
  target.revision = source.revision;
  target.titleBlock = clone(source.titleBlock);

  const elementIds = new Set(draft.db.elements.map((e) => e.id));
  const idMap = new Map();
  for (const el of [...draft.db.elements]) {
    if (!own(source.elementLayouts, el.id)) continue;
    const copy = clone(el);
    copy.id = uniqueId(elementIds, `${el.id}-C`);
    copy.tag = `${el.tag}-COPY`;
    idMap.set(el.id, copy.id);
    draft.db.elements.push(copy);
    target.elementLayouts[copy.id] = clone(source.elementLayouts[el.id]);
  }
  const zoneIds = new Set(draft.db.zones.map((z) => z.id));
  for (const zone of [...draft.db.zones]) {
    if (!own(source.zoneLayouts, zone.id)) continue;
    const copy = clone(zone);
    copy.id = uniqueId(zoneIds, `${zone.id}-C`);
    draft.db.zones.push(copy);
    target.zoneLayouts[copy.id] = clone(source.zoneLayouts[zone.id]);
  }
  const connectionIds = new Set(draft.db.connections.map((c) => c.id));
  for (const conn of [...draft.db.connections]) {
    if (!idMap.has(conn.fromElementId) || !idMap.has(conn.toElementId)) continue;
    const copy = clone(conn);
    copy.id = uniqueId(connectionIds, `${conn.id}-C`);
    copy.tag = conn.tag ? `${conn.tag}-COPY` : conn.tag;
    copy.fromElementId = idMap.get(conn.fromElementId);
    copy.toElementId = idMap.get(conn.toElementId);
    draft.db.connections.push(copy);
    if (source.edgeWaypoints[conn.id]) target.edgeWaypoints[copy.id] = clone(source.edgeWaypoints[conn.id]);
  }
  target.notes = source.notes.map((n, i) => ({ ...clone(n), id: `NT-${newSheetId}-${String(i + 1).padStart(3, '0')}` }));
  return newSheetId;
}
