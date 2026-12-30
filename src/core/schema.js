// Canonical hybrid project model: `db` (engineering truth) is separate from `sheets[]` (presentation).
// Pure ES module. Unknown fields are never dropped: they are kept in `_extra` and restored on export.

export const SCHEMA_VERSION = 'block-diagram-hybrid-v2';
export const SCHEMA_V1 = 'block-diagram-react-flow-v1';

/** Upper bounds enforced by validateProjectStructure (bounded complexity). */
export const LIMITS = Object.freeze({
  maxElements: 5000,
  maxConnections: 10000,
  maxZones: 500,
  maxSheets: 100,
  maxCustomMaterials: 1000,
  maxWaypointsPerEdge: 200,
  maxNotesPerSheet: 2000,
  maxPortsPerElement: 256,
  maxSvgChars: 128 * 1024,
});

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const clone = (v) => (v === undefined ? v : structuredClone(v));
const str = (v, d = '') => (v === undefined || v === null ? d : String(v));
const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const isEmpty = (v) => v === undefined || v === null || v === '';
const KEY_GUARD = new Set(['__proto__', 'constructor', 'prototype']);

/** Unknown keys of `obj` (plus any existing `_extra`) -> new `_extra` object. */
function extraOf(obj, known) {
  const extra = isObj(obj._extra) ? clone(obj._extra) : {};
  for (const key of Object.keys(obj)) if (key !== '_extra' && !known.has(key) && !KEY_GUARD.has(key)) extra[key] = clone(obj[key]);
  return extra;
}
const pick = (obj, keys) => { const out = {}; for (const k of keys) if (own(obj, k)) out[k] = clone(obj[k]); return out; };
const compact = (obj) => { for (const k of Object.keys(obj)) if (obj[k] === undefined) delete obj[k]; return obj; };

function makeCtx() {
  const warnings = [];
  return {
    warnings,
    warn: (m) => { if (!warnings.includes(m)) warnings.push(m); },
  };
}
function numberOr(ctx, value, fallback, label) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (Number.isFinite(n)) return n;
  ctx.warn(`${label}: non-finite value ${JSON.stringify(value)} replaced with ${fallback}.`);
  return fallback;
}
function uniqueId(base, used, ctx, label) {
  let id = base;
  if (used.has(id)) {
    let n = 2;
    while (used.has(`${base}-${n}`)) n += 1;
    id = `${base}-${n}`;
    ctx.warn(`${label}: duplicate id "${base}" renamed to "${id}".`);
  }
  used.add(id);
  return id;
}

// ---------------------------------------------------------------------------
// Constructors
// ---------------------------------------------------------------------------
const META_DEFAULTS = {
  project: '', documentNo: '', revision: '', title: '', client: '', contractor: '',
};

export function createEmptySheet(index = 0) {
  const no = `SH-${String(index + 1).padStart(2, '0')}`;
  return {
    id: no, sheetNo: no, title: 'SYSTEM BLOCK DIAGRAM', paperSize: 'A1', revision: 'A', titleBlock: {}, elementLayouts: {}, zoneLayouts: {}, edgeWaypoints: {}, opcLayouts: {}, notes: [], _extra: {},
  };
}

export function createEmptyProject(meta = {}) {
  const { customMaterials, ...rest } = isObj(meta) ? meta : {};
  return {
    schemaVersion: SCHEMA_VERSION,
    db: {
      revision: 1,
      meta: { ...META_DEFAULTS, ...clone(rest) },
      elements: [],
      connections: [],
      zones: [],
      customMaterials: Array.isArray(customMaterials) ? clone(customMaterials) : [],
      libraryRef: null,
      tagConvention: null,
      sourceRefs: [],
      _extra: {},
    },
    sheets: [createEmptySheet(0)],
    _extra: {},
  };
}

// ---------------------------------------------------------------------------
// Normalisers (every migration path funnels through these)
// ---------------------------------------------------------------------------
const ELEMENT_KEYS = new Set(['id', 'tag', 'materialId', 'presetId', 'deviceType', 'description', 'quantity', 'status', 'subsystem', 'category', 'layer', 'elevationM', 'powerW', 'portCount', 'ports', 'sourceRef', 'mtoLink', 'metadata']);
const CONNECTION_KEYS = new Set(['id', 'tag', 'fromElementId', 'toElementId', 'fromPortId', 'toPortId', 'medium', 'service', 'cableType', 'cableOdMm', 'cores', 'status', 'sourceRef', 'panelCircuit', 'subcircuitId', 'loopReturn', 'mtoLink', 'lineStyle', 'lineColor', 'lineWidth', 'metadata']);
const ZONE_KEYS = new Set(['id', 'label', 'description', 'wbsCode', 'cwaArea', 'lineStyle', 'lineWidth', 'lineColor', 'fillColor']);

const optNumber = (ctx, v, label) => (isEmpty(v) ? null : numberOr(ctx, v, null, label));

function normalizeElement(raw, index, used, ctx) {
  const src = isObj(raw) ? raw : {};
  const id = uniqueId(str(src.id) || `EL-${String(index + 1).padStart(3, '0')}`, used, ctx, 'element');
  const metadata = isObj(src.metadata) ? clone(src.metadata) : {};
  const either = (key) => (isEmpty(src[key]) ? metadata[key] : src[key]);
  return {
    id,
    tag: str(src.tag, id),
    materialId: str(either('materialId')),
    presetId: isEmpty(src.presetId) ? '' : String(src.presetId),
    deviceType: str(src.deviceType, 'Preset Symbol'),
    description: str(src.description),
    quantity: numberOr(ctx, src.quantity, 1, `element ${id} quantity`),
    status: str(src.status, 'Active'),
    subsystem: str(either('subsystem')),
    category: str(either('category')),
    layer: str(either('layer')),
    elevationM: optNumber(ctx, either('elevationM'), `element ${id} elevationM`),
    powerW: optNumber(ctx, either('powerW'), `element ${id} powerW`),
    portCount: optNumber(ctx, either('portCount'), `element ${id} portCount`),
    ports: Array.isArray(src.ports) ? clone(src.ports) : [],
    sourceRef: str(isEmpty(src.sourceRef) ? metadata.sourceRef : src.sourceRef),
    mtoLink: isObj(src.mtoLink) ? clone(src.mtoLink) : null,
    metadata,
    _extra: extraOf(src, ELEMENT_KEYS),
  };
}

const portOrNull = (v) => (isEmpty(v) || v === 'auto' ? null : String(v));

function normalizeConnection(raw, index, used, ctx) {
  const src = isObj(raw) ? raw : {};
  const id = uniqueId(str(src.id) || `CN-${String(index + 1).padStart(3, '0')}`, used, ctx, 'connection');
  return {
    id,
    tag: str(src.tag),
    fromElementId: str(src.fromElementId),
    toElementId: str(src.toElementId),
    fromPortId: portOrNull(src.fromPortId),
    toPortId: portOrNull(src.toPortId),
    medium: str(src.medium),
    service: str(src.service),
    cableType: str(src.cableType),
    cableOdMm: optNumber(ctx, src.cableOdMm, `connection ${id} cableOdMm`),
    cores: optNumber(ctx, src.cores, `connection ${id} cores`),
    status: str(src.status, 'Connected'),
    sourceRef: str(src.sourceRef),
    panelCircuit: str(src.panelCircuit),
    subcircuitId: str(src.subcircuitId),
    loopReturn: src.loopReturn === true,
    mtoLink: isObj(src.mtoLink) ? clone(src.mtoLink) : null,
    lineStyle: str(src.lineStyle, 'solid'),
    lineColor: str(src.lineColor, '#2563eb'),
    lineWidth: numberOr(ctx, src.lineWidth, 2.5, `connection ${id} lineWidth`),
    metadata: isObj(src.metadata) ? clone(src.metadata) : {},
    _extra: extraOf(src, CONNECTION_KEYS),
  };
}

function normalizeZone(raw, index, used, ctx) {
  const src = isObj(raw) ? raw : {};
  const id = uniqueId(str(src.id) || `ZN-${String(index + 1).padStart(3, '0')}`, used, ctx, 'zone');
  return {
    id,
    label: str(src.label, 'ZONE'),
    description: str(src.description),
    wbsCode: str(src.wbsCode),
    cwaArea: str(src.cwaArea),
    lineStyle: str(src.lineStyle, 'dashed'),
    lineWidth: numberOr(ctx, src.lineWidth, 2, `zone ${id} lineWidth`),
    lineColor: str(src.lineColor, '#0369a1'),
    fillColor: str(src.fillColor, '#ecfeff10'),
    _extra: extraOf(src, ZONE_KEYS),
  };
}

const LAYOUT_KEYS = new Set(['x', 'y', 'scale', 'width', 'height']);
const ZONE_LAYOUT_KEYS = new Set(['x', 'y', 'w', 'h', 'radius']);
const NOTE_KEYS = new Set(['id', 'kind', 'text', 'x', 'y', 'fontSize', 'fontWeight', 'color']);

function normalizeElementLayout(raw, label, ctx) {
  const src = isObj(raw) ? raw : {};
  return compact({
    x: numberOr(ctx, src.x, 0, `${label}.x`),
    y: numberOr(ctx, src.y, 0, `${label}.y`),
    scale: numberOr(ctx, src.scale, 1, `${label}.scale`),
    width: isEmpty(src.width) ? undefined : numberOr(ctx, src.width, 0, `${label}.width`),
    height: isEmpty(src.height) ? undefined : numberOr(ctx, src.height, 0, `${label}.height`),
    _extra: extraOf(src, LAYOUT_KEYS),
  });
}
function normalizeZoneLayout(raw, label, ctx) {
  const src = isObj(raw) ? raw : {};
  return compact({
    x: numberOr(ctx, src.x, 0, `${label}.x`),
    y: numberOr(ctx, src.y, 0, `${label}.y`),
    w: numberOr(ctx, src.w, 500, `${label}.w`),
    h: numberOr(ctx, src.h, 300, `${label}.h`),
    radius: isEmpty(src.radius) ? undefined : numberOr(ctx, src.radius, 4, `${label}.radius`),
    _extra: extraOf(src, ZONE_LAYOUT_KEYS),
  });
}
function normalizeNote(raw, index, ctx) {
  const src = isObj(raw) ? raw : {};
  return {
    id: str(src.id) || `NT-${String(index + 1).padStart(3, '0')}`,
    kind: str(src.kind, 'text').toLowerCase(),
    text: str(src.text),
    x: numberOr(ctx, src.x, 0, `note ${src.id}.x`),
    y: numberOr(ctx, src.y, 0, `note ${src.id}.y`),
    fontSize: numberOr(ctx, src.fontSize, 11, `note ${src.id}.fontSize`),
    fontWeight: str(src.fontWeight, '700'),
    color: str(src.color, '#111827'),
    _extra: extraOf(src, NOTE_KEYS),
  };
}
function normalizeVertices(raw, label, ctx) {
  if (!Array.isArray(raw)) return [];
  return raw.map((p, i) => ({ x: numberOr(ctx, p?.x, 0, `${label}[${i}].x`), y: numberOr(ctx, p?.y, 0, `${label}[${i}].y`) }));
}
function mapOf(raw, fn) {
  const out = {};
  if (isObj(raw)) for (const key of Object.keys(raw)) if (!KEY_GUARD.has(key)) out[key] = fn(raw[key], key);
  return out;
}

const SHEET_KEYS = new Set(['id', 'sheetNo', 'title', 'paperSize', 'revision', 'titleBlock', 'elementLayouts', 'zoneLayouts', 'edgeWaypoints', 'opcLayouts', 'notes']);

function normalizeSheet(raw, index, used, ctx) {
  const src = isObj(raw) ? raw : {};
  const base = createEmptySheet(index);
  const id = uniqueId(str(src.id) || base.id, used, ctx, 'sheet');
  return {
    id,
    sheetNo: str(src.sheetNo, id),
    title: str(src.title, base.title),
    paperSize: str(src.paperSize, base.paperSize),
    revision: str(src.revision, base.revision),
    titleBlock: isObj(src.titleBlock) ? clone(src.titleBlock) : {},
    elementLayouts: mapOf(src.elementLayouts, (v, k) => normalizeElementLayout(v, `sheet ${id} layout ${k}`, ctx)),
    zoneLayouts: mapOf(src.zoneLayouts, (v, k) => normalizeZoneLayout(v, `sheet ${id} zone ${k}`, ctx)),
    edgeWaypoints: mapOf(src.edgeWaypoints, (v, k) => normalizeVertices(v, `sheet ${id} waypoints ${k}`, ctx)),
    opcLayouts: mapOf(src.opcLayouts, (v) => (isObj(v) ? clone(v) : {})),
    notes: (Array.isArray(src.notes) ? src.notes : []).map((n, i) => normalizeNote(n, i, ctx)),
    _extra: extraOf(src, SHEET_KEYS),
  };
}

const customMaterialFromSymbol = (symbol) => ({
  ...clone(symbol),
  id: symbol.id,
  name: symbol.name || 'Custom Material',
  viewBox: symbol.viewBox || '0 0 100 100',
  svg: symbol.svg || '',
  metadata: {
    name: symbol.name || 'Custom Material', materialId: symbol.id, description: symbol.name || 'Custom Material', subsystem: 'CUSTOM', category: 'Custom', unit: 'pcs', layer: 'E-TC-CUSTOM', color: '#3b82f6',
  },
});

function normalizeMaterials(list, ctx) {
  const seen = new Set();
  const out = [];
  for (const m of Array.isArray(list) ? list : []) {
    if (!isObj(m) || isEmpty(m.id)) { ctx.warn('customMaterials: entry without an id was dropped.'); continue; }
    if (seen.has(String(m.id))) { ctx.warn(`customMaterials: duplicate id "${m.id}" dropped.`); continue; }
    seen.add(String(m.id));
    out.push(clone(m));
  }
  return out;
}

const DB_KEYS = new Set(['revision', 'meta', 'elements', 'connections', 'zones', 'customMaterials', 'libraryRef', 'tagConvention', 'sourceRefs']);
const TOP_KEYS = new Set(['schemaVersion', 'db', 'sheets']);

function buildProject(rawProject, ctx) {
  const rawDb = isObj(rawProject.db) ? rawProject.db : {};
  const meta = isObj(rawDb.meta) ? clone(rawDb.meta) : {};
  const metaMaterials = meta.customMaterials;
  delete meta.customMaterials;

  const elementIds = new Set();
  const connectionIds = new Set();
  const zoneIds = new Set();
  const elements = (Array.isArray(rawDb.elements) ? rawDb.elements : []).map((e, i) => normalizeElement(e, i, elementIds, ctx));
  const connections = (Array.isArray(rawDb.connections) ? rawDb.connections : []).map((c, i) => normalizeConnection(c, i, connectionIds, ctx));
  const zones = (Array.isArray(rawDb.zones) ? rawDb.zones : []).map((z, i) => normalizeZone(z, i, zoneIds, ctx));

  let libraryRef = null;
  if (rawDb.libraryRef !== undefined && rawDb.libraryRef !== null) {
    if (isObj(rawDb.libraryRef) && typeof rawDb.libraryRef.libraryId === 'string' && Number.isFinite(Number(rawDb.libraryRef.revision))) libraryRef = { ...clone(rawDb.libraryRef), revision: Number(rawDb.libraryRef.revision) };
    else ctx.warn('libraryRef is malformed and was reset to null.');
  }
  const rawSheets = Array.isArray(rawProject.sheets) && rawProject.sheets.length ? rawProject.sheets : [{}];
  const sheetIds = new Set();
  const revision = Number.isInteger(rawDb.revision) && rawDb.revision >= 1 ? rawDb.revision : 1;

  return {
    schemaVersion: SCHEMA_VERSION,
    db: {
      revision,
      meta: { ...META_DEFAULTS, ...meta },
      elements,
      connections,
      zones,
      customMaterials: normalizeMaterials(rawDb.customMaterials ?? metaMaterials, ctx),
      libraryRef,
      tagConvention: isObj(rawDb.tagConvention) ? clone(rawDb.tagConvention) : null,
      sourceRefs: Array.isArray(rawDb.sourceRefs) ? clone(rawDb.sourceRefs) : [],
      _extra: extraOf(rawDb, DB_KEYS),
    },
    sheets: rawSheets.map((s, i) => normalizeSheet(s, i, sheetIds, ctx)),
    _extra: extraOf(rawProject, TOP_KEYS),
  };
}

// ---------------------------------------------------------------------------
// Source-format adapters -> v2-shaped raw
// ---------------------------------------------------------------------------
const FLOW_NODE_KEYS = new Set(['id', 'type', 'position', 'data', 'width', 'height', 'style']);
const FLOW_TELECOM_DATA = new Set(['tag', 'presetId', 'deviceType', 'description', 'quantity', 'scale', 'status', 'metadata', 'sourceRef', 'materialId', 'subsystem', 'category', 'layer', 'elevationM', 'powerW', 'portCount', 'ports', 'mtoLink']);
const FLOW_ZONE_DATA = new Set(['label', 'description', 'wbsCode', 'cwaArea', 'lineStyle', 'lineWidth', 'lineColor', 'fillColor']);
const FLOW_NOTE_DATA = new Set(['kind', 'text', 'fontSize', 'fontWeight', 'color']);
const FLOW_EDGE_KEYS = new Set(['id', 'source', 'target', 'sourceHandle', 'targetHandle', 'label', 'data']);
const FLOW_EDGE_DATA = new Set([...CONNECTION_KEYS, 'label', 'vertices']);
const FLOW_EDGE_TOP_OWNED = new Set(['id', 'source', 'target', 'sourceHandle', 'targetHandle', 'label', 'data', 'type']);

function flowToRaw({ meta, nodes, edges }, ctx) {
  const sheet = {
    elementLayouts: {}, zoneLayouts: {}, edgeWaypoints: {}, notes: [],
  };
  const elements = [];
  const zones = [];
  const unknownNodes = [];
  for (const node of nodes) {
    if (!isObj(node)) continue;
    const data = isObj(node.data) ? node.data : {};
    const nodeExtra = {};
    for (const key of Object.keys(node)) {
      const owned = FLOW_NODE_KEYS.has(key) && !(key === 'style' && node.type !== 'zone');
      if (!owned && !KEY_GUARD.has(key)) nodeExtra[key] = clone(node[key]);
    }
    const x = node.position?.x;
    const y = node.position?.y;
    if (node.type === 'telecom') {
      elements.push({ ...pick(data, ELEMENT_KEYS), id: node.id, _extra: extraOf(data, FLOW_TELECOM_DATA) });
      sheet.elementLayouts[node.id] = {
        x, y, scale: data.scale, width: node.width, height: node.height, _extra: nodeExtra,
      };
    } else if (node.type === 'zone') {
      zones.push({ ...pick(data, ZONE_KEYS), id: node.id, _extra: extraOf(data, FLOW_ZONE_DATA) });
      const style = isObj(node.style) ? node.style : {};
      const { width, height, ...styleRest } = style;
      sheet.zoneLayouts[node.id] = {
        x, y, w: width ?? node.width, h: height ?? node.height, _extra: Object.keys(styleRest).length ? { ...nodeExtra, style: clone(styleRest) } : nodeExtra,
      };
    } else if (node.type === 'note') {
      sheet.notes.push({
        ...pick(data, NOTE_KEYS), id: node.id, x, y, _extra: extraOf(data, FLOW_NOTE_DATA),
      });
    } else {
      ctx.warn(`Unsupported node type "${node.type}" (id ${node.id}) preserved in sheet _extra.unknownNodes.`);
      unknownNodes.push(clone(node));
    }
  }
  if (unknownNodes.length) sheet._extra = { unknownNodes };
  const connections = [];
  for (const edge of edges) {
    if (!isObj(edge)) continue;
    const data = isObj(edge.data) ? edge.data : {};
    const rfEdge = {};
    for (const key of Object.keys(edge)) if (!FLOW_EDGE_TOP_OWNED.has(key) && !KEY_GUARD.has(key)) rfEdge[key] = clone(edge[key]);
    const extra = extraOf(data, FLOW_EDGE_DATA);
    if (Object.keys(rfEdge).length) extra.rfEdge = rfEdge;
    connections.push({
      ...pick(data, CONNECTION_KEYS),
      id: edge.id,
      tag: edge.label ?? data.label ?? data.tag ?? '',
      fromElementId: edge.source,
      toElementId: edge.target,
      fromPortId: edge.sourceHandle,
      toPortId: edge.targetHandle,
      lineColor: data.lineColor ?? edge.style?.stroke,
      lineWidth: data.lineWidth ?? edge.style?.strokeWidth,
      _extra: extra,
    });
    sheet.edgeWaypoints[edge.id] = data.vertices;
  }
  return {
    db: {
      meta: isObj(meta) ? meta : {}, elements, connections, zones,
    },
    sheets: [sheet],
  };
}

const LEGACY_NODE_KEYS = new Set(['id', 'presetId', 'symbolId', 'type', 'tag', 'x', 'y', 'quantity', 'scale', 'description', 'status', 'metadata']);
const LEGACY_LINK_KEYS = new Set(['id', 'from', 'to', 'label', 'vertices', 'lineColor', 'lineStyle', 'lineWidth', 'medium', 'service', 'status', 'fromPort', 'toPort', 'sourceRef', 'cableType', 'cableOdMm', 'cores', 'panelCircuit', 'subcircuitId', 'loopReturn']);
const LEGACY_ZONE_KEYS = new Set(['id', 'label', 'description', 'x', 'y', 'w', 'h', 'lineStyle', 'lineWidth', 'lineColor', 'fillColor', 'radius', 'wbsCode', 'cwaArea']);
const LEGACY_TOP_DERIVED = new Set(['meta', 'nodes', 'links', 'notes', 'zones', 'customSymbols', 'reactFlow']);

function legacyToRaw(raw) {
  const sheet = {
    elementLayouts: {}, zoneLayouts: {}, edgeWaypoints: {}, notes: [],
  };
  const elements = (raw.nodes || []).map((n) => {
    sheet.elementLayouts[n.id] = { x: n.x, y: n.y, scale: n.scale };
    return {
      id: n.id, tag: n.tag, presetId: n.presetId || n.symbolId, deviceType: n.type, quantity: n.quantity, description: n.description, status: n.status, metadata: n.metadata, _extra: extraOf(n, LEGACY_NODE_KEYS),
    };
  });
  const connections = (raw.links || []).map((l) => {
    sheet.edgeWaypoints[l.id] = l.vertices;
    return {
      ...pick(l, CONNECTION_KEYS), tag: l.label ?? '', fromElementId: l.from, toElementId: l.to, fromPortId: l.fromPort, toPortId: l.toPort, _extra: extraOf(l, LEGACY_LINK_KEYS),
    };
  });
  const zones = (raw.zones || []).map((z) => {
    sheet.zoneLayouts[z.id] = { x: z.x, y: z.y, w: z.w, h: z.h, radius: z.radius };
    return { ...pick(z, ZONE_KEYS), _extra: extraOf(z, LEGACY_ZONE_KEYS) };
  });
  sheet.notes = (raw.notes || []).map((n) => ({ ...pick(n, NOTE_KEYS), _extra: extraOf(n, NOTE_KEYS) }));
  const meta = isObj(raw.meta) ? clone(raw.meta) : {};
  const customMaterials = Array.isArray(meta.customMaterials)
    ? meta.customMaterials
    : (raw.customSymbols || []).filter((s) => isObj(s) && !isEmpty(s.id)).map(customMaterialFromSymbol);
  return {
    db: {
      meta, elements, connections, zones, customMaterials,
    },
    sheets: [sheet],
  };
}

const topLevelExtra = (raw) => {
  const extra = {};
  for (const key of Object.keys(raw)) if (!LEGACY_TOP_DERIVED.has(key) && key !== 'schemaVersion' && !KEY_GUARD.has(key)) extra[key] = clone(raw[key]);
  return extra;
};

/**
 * Migrate any supported document into the canonical v2 project.
 * Supports: block-diagram-hybrid-v2, block-diagram-react-flow-v1 (and V19 files that embed a
 * `reactFlow` snapshot), and legacy V19 (`nodes` / `links` / `zones` / `notes`).
 * @returns {{ project: object, warnings: string[] }}
 */
export function migrateToV2(raw) {
  if (!isObj(raw)) throw new Error('Unsupported block diagram project format.');
  const ctx = makeCtx();
  let rawProject;
  let source;
  if (raw.schemaVersion === SCHEMA_VERSION && isObj(raw.db)) {
    source = 'v2';
    rawProject = raw;
  } else if (typeof raw.schemaVersion === 'string' && raw.schemaVersion.startsWith('block-diagram-hybrid-')) {
    throw new Error(`Unsupported schema version "${raw.schemaVersion}"; this build reads ${SCHEMA_VERSION}.`);
  } else if (isObj(raw.reactFlow) && Array.isArray(raw.reactFlow.nodes) && Array.isArray(raw.reactFlow.edges)) {
    source = 'v1-embedded';
    rawProject = flowToRaw({ meta: raw.reactFlow.meta || raw.meta, nodes: raw.reactFlow.nodes, edges: raw.reactFlow.edges }, ctx);
    rawProject._extra = topLevelExtra(raw);
  } else if (raw.schemaVersion === SCHEMA_V1 && Array.isArray(raw.nodes) && Array.isArray(raw.edges)) {
    source = 'v1';
    rawProject = flowToRaw(raw, ctx);
    rawProject._extra = topLevelExtra(raw);
  } else if (Array.isArray(raw.nodes) && Array.isArray(raw.links)) {
    source = 'legacy-v19';
    rawProject = legacyToRaw(raw);
    rawProject._extra = topLevelExtra(raw);
  } else {
    throw new Error('Unsupported block diagram project format.');
  }
  const project = buildProject(rawProject, ctx);
  if (source !== 'v2') ctx.warn(`Migrated from ${source} to ${SCHEMA_VERSION}.`);
  return { project, warnings: ctx.warnings };
}

// ---------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------
const nonEmpty = (v) => !(v === undefined || v === null || v === '');
const capitalise = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/** metadata as the legacy / react-flow formats expect it: v2 first-class fields mirrored in when missing. */
function legacyMetadata(el) {
  const metadata = { ...clone(el.metadata) };
  const mirror = { materialId: el.materialId, subsystem: el.subsystem, category: el.category, layer: el.layer, elevationM: el.elevationM, powerW: el.powerW, portCount: el.portCount, sourceRef: el.sourceRef };
  for (const [key, value] of Object.entries(mirror)) if (nonEmpty(value) && !own(metadata, key)) metadata[key] = value;
  return metadata;
}

/**
 * Downgrade to a legacy V19 payload using sheet #1. Never silent: every dropped v2-only
 * feature produces a `LOSSY_DOWNGRADE[...]` warning.
 * @returns {{ payload: object, warnings: string[] }}
 */
export function exportToLegacyV19(project) {
  const warnings = [];
  const lossy = (code, message) => warnings.push(`LOSSY_DOWNGRADE[${code}]: ${message}`);
  const { db } = project;
  const sheet = project.sheets[0] || createEmptySheet(0);

  if (project.sheets.length > 1) {
    const extraSheets = project.sheets.slice(1);
    const extraPlacements = extraSheets.reduce((n, s) => n + Object.keys(s.elementLayouts).length + Object.keys(s.zoneLayouts).length, 0);
    lossy('sheets', `V19 supports one sheet; only "${sheet.id}" is exported and ${extraSheets.length} other sheet(s) (${extraSheets.map((s) => s.id).join(', ')}) with ${extraPlacements} layout entries are dropped.`);
  }
  const placedElements = db.elements.filter((e) => own(sheet.elementLayouts, e.id));
  if (placedElements.length < db.elements.length) lossy('unplaced-elements', `${db.elements.length - placedElements.length} element(s) have no layout on "${sheet.id}" and are not exported.`);
  const placedIds = new Set(placedElements.map((e) => e.id));
  const links = db.connections.filter((c) => placedIds.has(c.fromElementId) && placedIds.has(c.toElementId));
  if (links.length < db.connections.length) lossy('unplaced-connections', `${db.connections.length - links.length} connection(s) do not connect two elements placed on "${sheet.id}" and are not exported.`);
  const withPorts = db.elements.filter((e) => e.ports.length).length;
  if (withPorts) lossy('ports', `${withPorts} element(s) carry typed ports; V19 has no port model.`);
  const withMto = db.elements.filter((e) => e.mtoLink).length + db.connections.filter((c) => c.mtoLink).length;
  if (withMto) lossy('mtoLink', `${withMto} MTO link(s) are not representable in V19.`);
  if (db.tagConvention) lossy('tagConvention', 'The tag convention is not stored in V19.');
  if (db.libraryRef) lossy('libraryRef', `Library reference ${db.libraryRef.libraryId}@${db.libraryRef.revision} is not stored in V19; the no-downgrade guard is lost.`);
  const extraNotes = project.sheets.slice(1).reduce((n, s) => n + s.notes.length, 0);
  if (extraNotes) lossy('notes', `${extraNotes} note(s) on other sheets are dropped.`);

  const nodes = placedElements.map((el) => {
    const layout = sheet.elementLayouts[el.id];
    const isCustom = el.presetId.startsWith('CUSTOM-');
    return compact({
      ...clone(el._extra),
      id: el.id,
      presetId: !isCustom && el.presetId ? el.presetId : undefined,
      symbolId: isCustom ? el.presetId : undefined,
      type: el.deviceType,
      tag: el.tag,
      x: layout.x,
      y: layout.y,
      quantity: el.quantity,
      scale: layout.scale,
      description: el.description,
      status: el.status,
      metadata: legacyMetadata(el),
    });
  });
  const linkOut = links.map((c) => compact({
    ...clone(c._extra),
    id: c.id,
    from: c.fromElementId,
    to: c.toElementId,
    label: c.tag,
    vertices: clone(sheet.edgeWaypoints[c.id] || []),
    lineColor: c.lineColor,
    lineStyle: c.lineStyle,
    lineWidth: c.lineWidth,
    medium: c.medium,
    service: c.service,
    status: c.status,
    fromPort: c.fromPortId ?? 'auto',
    toPort: c.toPortId ?? 'auto',
    sourceRef: c.sourceRef,
    cableType: nonEmpty(c.cableType) ? c.cableType : undefined,
    cableOdMm: c.cableOdMm ?? undefined,
    cores: c.cores ?? undefined,
    panelCircuit: nonEmpty(c.panelCircuit) ? c.panelCircuit : undefined,
    subcircuitId: nonEmpty(c.subcircuitId) ? c.subcircuitId : undefined,
    loopReturn: c.loopReturn ? true : undefined,
  }));
  const zones = db.zones.filter((z) => own(sheet.zoneLayouts, z.id)).map((z) => {
    const layout = sheet.zoneLayouts[z.id];
    return compact({
      ...clone(z._extra),
      id: z.id,
      label: z.label,
      description: z.description,
      x: layout.x,
      y: layout.y,
      w: layout.w,
      h: layout.h,
      lineStyle: z.lineStyle,
      lineWidth: z.lineWidth,
      lineColor: z.lineColor,
      fillColor: z.fillColor,
      radius: layout.radius,
      wbsCode: nonEmpty(z.wbsCode) ? z.wbsCode : undefined,
      cwaArea: nonEmpty(z.cwaArea) ? z.cwaArea : undefined,
    });
  });
  const notes = sheet.notes.map((n) => ({
    ...clone(n._extra), id: n.id, kind: capitalise(n.kind), text: n.text, x: n.x, y: n.y, fontSize: n.fontSize, fontWeight: n.fontWeight, color: n.color,
  }));
  const customSymbols = db.customMaterials.map((m) => {
    const { metadata, ...symbol } = clone(m);
    return symbol;
  });
  const payload = {
    ...clone(project._extra),
    meta: clone(db.meta),
    nodes,
    links: linkOut,
    notes,
    zones,
    customSymbols,
  };
  if (!own(payload, 'grid')) payload.grid = true;
  if (!own(payload, 'snap')) payload.snap = true;
  return { payload, warnings };
}

/** Project a sheet back into react-flow nodes/edges (what src/App.jsx renders). */
export function projectToReactFlow(project, sheetIndex = 0) {
  const { db } = project;
  const sheet = project.sheets[sheetIndex] || project.sheets[0];
  const nodes = [];
  for (const z of db.zones) {
    const layout = sheet.zoneLayouts[z.id];
    if (!layout) continue;
    const { style: extraStyle, ...layoutExtra } = layout._extra || {};
    nodes.push({
      ...clone(layoutExtra),
      id: z.id,
      type: 'zone',
      position: { x: layout.x, y: layout.y },
      style: { ...clone(extraStyle || {}), width: layout.w, height: layout.h },
      data: compact({
        ...clone(z._extra), label: z.label, description: z.description, lineStyle: z.lineStyle, lineWidth: z.lineWidth, lineColor: z.lineColor, fillColor: z.fillColor, wbsCode: nonEmpty(z.wbsCode) ? z.wbsCode : undefined, cwaArea: nonEmpty(z.cwaArea) ? z.cwaArea : undefined,
      }),
      zIndex: layoutExtra.zIndex ?? -10,
    });
  }
  for (const el of db.elements) {
    const layout = sheet.elementLayouts[el.id];
    if (!layout) continue;
    nodes.push(compact({
      ...clone(layout._extra),
      id: el.id,
      type: 'telecom',
      position: { x: layout.x, y: layout.y },
      width: layout.width,
      height: layout.height,
      data: compact({
        ...clone(el._extra),
        tag: el.tag,
        presetId: el.presetId || null,
        deviceType: el.deviceType,
        quantity: el.quantity,
        scale: layout.scale,
        description: el.description,
        status: el.status,
        metadata: legacyMetadata(el),
        sourceRef: el.sourceRef,
        ports: el.ports.length ? clone(el.ports) : undefined,
        mtoLink: el.mtoLink ? clone(el.mtoLink) : undefined,
      }),
    }));
  }
  for (const n of sheet.notes) {
    nodes.push({
      id: n.id,
      type: 'note',
      position: { x: n.x, y: n.y },
      data: {
        ...clone(n._extra), kind: n.kind, text: n.text, fontSize: n.fontSize, fontWeight: n.fontWeight, color: n.color,
      },
    });
  }
  const placed = new Set(db.elements.filter((e) => sheet.elementLayouts[e.id]).map((e) => e.id));
  const edges = db.connections.filter((c) => placed.has(c.fromElementId) && placed.has(c.toElementId)).map((c) => {
    const { rfEdge, ...dataExtra } = c._extra || {};
    return compact({
      ...clone(rfEdge || {}),
      id: c.id,
      source: c.fromElementId,
      target: c.toElementId,
      sourceHandle: c.fromPortId ?? undefined,
      targetHandle: c.toPortId ?? undefined,
      type: 'editable',
      label: c.tag,
      style: { ...clone(rfEdge?.style || {}), stroke: c.lineColor, strokeWidth: c.lineWidth },
      data: compact({
        ...clone(dataExtra),
        medium: c.medium,
        service: c.service,
        status: c.status,
        sourceRef: c.sourceRef,
        vertices: clone(sheet.edgeWaypoints[c.id] || []),
        lineStyle: c.lineStyle,
        lineColor: c.lineColor,
        lineWidth: c.lineWidth,
        cableType: nonEmpty(c.cableType) ? c.cableType : undefined,
        cableOdMm: c.cableOdMm ?? undefined,
        cores: c.cores ?? undefined,
        panelCircuit: nonEmpty(c.panelCircuit) ? c.panelCircuit : undefined,
        subcircuitId: nonEmpty(c.subcircuitId) ? c.subcircuitId : undefined,
        loopReturn: c.loopReturn ? true : undefined,
        mtoLink: c.mtoLink ? clone(c.mtoLink) : undefined,
      }),
    });
  });
  return { meta: { ...clone(db.meta), customMaterials: clone(db.customMaterials) }, nodes, edges };
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------
/**
 * Structural validation: required arrays, finite coordinates, referential integrity, bounded complexity.
 * @returns {{ valid: boolean, errors: string[], warnings: string[] }}
 */
export function validateProjectStructure(project) {
  const errors = [];
  const warnings = [];
  if (!isObj(project)) return { valid: false, errors: ['Project is not an object.'], warnings };
  if (project.schemaVersion !== SCHEMA_VERSION) errors.push(`schemaVersion must be "${SCHEMA_VERSION}".`);
  const { db } = project;
  if (!isObj(db)) return { valid: false, errors: [...errors, 'db is missing.'], warnings };
  if (!Number.isInteger(db.revision) || db.revision < 1) errors.push('db.revision must be an integer >= 1.');
  if (!isObj(db.meta)) errors.push('db.meta must be an object.');
  const arrays = [['elements', LIMITS.maxElements], ['connections', LIMITS.maxConnections], ['zones', LIMITS.maxZones], ['customMaterials', LIMITS.maxCustomMaterials], ['sourceRefs', Infinity]];
  for (const [key, max] of arrays) {
    if (!Array.isArray(db[key])) errors.push(`db.${key} must be an array.`);
    else if (db[key].length > max) errors.push(`db.${key} has ${db[key].length} entries; the limit is ${max}.`);
  }
  if (!Array.isArray(project.sheets) || project.sheets.length === 0) errors.push('sheets must be a non-empty array.');
  else if (project.sheets.length > LIMITS.maxSheets) errors.push(`sheets has ${project.sheets.length} entries; the limit is ${LIMITS.maxSheets}.`);
  const arr = (v) => (Array.isArray(v) ? v : []);

  const checkIds = (list, label) => {
    const seen = new Set();
    list.forEach((item, i) => {
      if (!isObj(item) || typeof item.id !== 'string' || !item.id) errors.push(`${label}[${i}] has no string id.`);
      else if (seen.has(item.id)) errors.push(`${label} id "${item.id}" is duplicated.`);
      else seen.add(item.id);
    });
    return seen;
  };
  const elementIds = checkIds(arr(db.elements), 'element');
  const connectionIds = checkIds(arr(db.connections), 'connection');
  const zoneIds = checkIds(arr(db.zones), 'zone');
  checkIds(arr(db.customMaterials), 'customMaterial');
  for (const el of arr(db.elements)) {
    if (isObj(el) && Array.isArray(el.ports) && el.ports.length > LIMITS.maxPortsPerElement) errors.push(`element "${el.id}" has ${el.ports.length} ports; the limit is ${LIMITS.maxPortsPerElement}.`);
  }
  for (const c of arr(db.connections)) {
    if (!isObj(c)) continue;
    if (!elementIds.has(c.fromElementId)) errors.push(`connection "${c.id}" references missing element "${c.fromElementId}" (from).`);
    if (!elementIds.has(c.toElementId)) errors.push(`connection "${c.id}" references missing element "${c.toElementId}" (to).`);
  }
  for (const m of arr(db.customMaterials)) {
    if (isObj(m) && typeof m.svg === 'string' && m.svg.length > LIMITS.maxSvgChars) errors.push(`customMaterial "${m.id}" svg exceeds ${LIMITS.maxSvgChars} characters.`);
  }

  const finite = (v) => typeof v === 'number' && Number.isFinite(v);
  const sheetIds = new Set();
  arr(project.sheets).forEach((sheet, i) => {
    const label = `sheet[${i}]`;
    if (!isObj(sheet)) { errors.push(`${label} is not an object.`); return; }
    if (typeof sheet.id !== 'string' || !sheet.id) errors.push(`${label} has no id.`);
    else if (sheetIds.has(sheet.id)) errors.push(`sheet id "${sheet.id}" is duplicated.`);
    else sheetIds.add(sheet.id);
    for (const key of ['elementLayouts', 'zoneLayouts', 'edgeWaypoints', 'opcLayouts']) if (!isObj(sheet[key])) errors.push(`${label}.${key} must be an object.`);
    if (!Array.isArray(sheet.notes)) errors.push(`${label}.notes must be an array.`);
    else if (sheet.notes.length > LIMITS.maxNotesPerSheet) errors.push(`${label}.notes has ${sheet.notes.length} entries; the limit is ${LIMITS.maxNotesPerSheet}.`);
    else sheet.notes.forEach((n) => { if (!finite(n?.x) || !finite(n?.y)) errors.push(`${label} note "${n?.id}" has non-finite coordinates.`); });
    if (isObj(sheet.elementLayouts)) {
      for (const [id, l] of Object.entries(sheet.elementLayouts)) {
        if (!finite(l?.x) || !finite(l?.y)) errors.push(`${label} element layout "${id}" has non-finite coordinates.`);
        if (!elementIds.has(id)) warnings.push(`${label} has a layout for unknown element "${id}".`);
      }
    }
    if (isObj(sheet.zoneLayouts)) {
      for (const [id, l] of Object.entries(sheet.zoneLayouts)) {
        if (!finite(l?.x) || !finite(l?.y) || !finite(l?.w) || !finite(l?.h)) errors.push(`${label} zone layout "${id}" has non-finite geometry.`);
        if (!zoneIds.has(id)) warnings.push(`${label} has a layout for unknown zone "${id}".`);
      }
    }
    if (isObj(sheet.edgeWaypoints)) {
      for (const [id, pts] of Object.entries(sheet.edgeWaypoints)) {
        if (!Array.isArray(pts)) errors.push(`${label} waypoints for "${id}" must be an array.`);
        else if (pts.length > LIMITS.maxWaypointsPerEdge) errors.push(`${label} waypoints for "${id}" exceed ${LIMITS.maxWaypointsPerEdge}.`);
        else if (pts.some((p) => !finite(p?.x) || !finite(p?.y))) errors.push(`${label} waypoints for "${id}" contain non-finite coordinates.`);
        if (!connectionIds.has(id)) warnings.push(`${label} has waypoints for unknown connection "${id}".`);
      }
    }
  });
  return { valid: errors.length === 0, errors, warnings };
}
