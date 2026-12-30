// Ultimate MTO -> parsed model. Pure ES module: no DOM, no React, no I/O.
//
// Contract highlights (see AGENTS.md "Ultimate MTO contract invariants"):
//  * Point takeoffs carry the tag in `metadata.tagName` (never `metadata.tag` alone).
//  * Calibration is { pixelsPerUnit, unit }. Anything that is not a positive pixelsPerUnit with a real unit is
//    UNCALIBRATED and every derived physical length is `null` - pixel counts are never reported as lengths.
//  * `routeAllowanceLength` is first-class and kept apart from `routeVerticalLength`; they are never summed here.
//  * `projectZones` are plain strings, `wbsZones` are polygons.

export const MAX_MTO_BYTES = 50 * 1024 * 1024;
export const UNCALIBRATED = null;
export const CALIBRATION_UNITS = Object.freeze(['m', 'mm', 'cm', 'ft', 'in']);
const UNIT_TO_M = Object.freeze({
  m: 1, mm: 0.001, cm: 0.01, ft: 0.3048, in: 0.0254,
});

export class MtoImportError extends Error {
  constructor(code, message) { super(message); this.name = 'MtoImportError'; this.code = code; }
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isBlank = (v) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
const text = (v) => (isBlank(v) ? '' : String(v).trim());
const firstText = (...values) => { for (const v of values) { const t = text(v); if (t) return t; } return ''; };
const finiteOrNull = (v) => {
  if (isBlank(v) || typeof v === 'boolean') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** `EL +4.000`, `+4.0`, `-1.5 m`, `4` -> number (metres); anything else -> null. */
export function parseElevationLabel(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const m = /^\s*(?:EL\.?\s*)?([+-]?\s*\d+(?:\.\d+)?)\s*(?:m)?\s*$/i.exec(String(value ?? ''));
  return m ? Number(m[1].replace(/\s+/g, '')) : null;
}

function utf8Length(str) {
  if (str.length > MAX_MTO_BYTES) return str.length; // already over the cap (UTF-8 is never shorter than UTF-16 length / 1)
  return new TextEncoder().encode(str).length;
}

function readCalibration(raw, warn) {
  const cal = isObj(raw) ? raw : {};
  const pixelsPerUnit = Number(cal.pixelsPerUnit);
  const unit = text(cal.unit).toLowerCase();
  const unitOk = Object.hasOwn(UNIT_TO_M, unit);
  const calibrated = Number.isFinite(pixelsPerUnit) && pixelsPerUnit > 0 && unitOk;
  if (!calibrated) {
    if (!isObj(raw)) warn('calibration is missing: project is UNCALIBRATED; physical lengths are null.');
    else if (Number.isFinite(pixelsPerUnit) && pixelsPerUnit > 0 && !unitOk) warn(`calibration unit "${unit || '(none)'}" is not one of ${CALIBRATION_UNITS.join(', ')}: project is UNCALIBRATED; physical lengths are null.`);
    else warn('calibration has no positive pixelsPerUnit (uncalibrated): physical lengths are null, never pixel counts.');
  }
  return {
    calibrated,
    calibration: { pixelsPerUnit: Number.isFinite(pixelsPerUnit) ? pixelsPerUnit : 0, unit: unit || 'px' },
    factorToM: calibrated ? UNIT_TO_M[unit] : null,
  };
}

function pointInPolygon(x, y, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i, i += 1) {
    const a = pts[i];
    const b = pts[j];
    if ((a.y > y) !== (b.y > y) && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function readPolygonPoints(list) {
  if (!Array.isArray(list)) return null;
  const pts = [];
  for (const p of list) {
    const x = Number(p?.x);
    const y = Number(p?.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    pts.push({ x, y });
  }
  return pts;
}

function readWbsZones(raw, warn) {
  const out = [];
  const used = new Set();
  (Array.isArray(raw) ? raw : []).forEach((z, i) => {
    if (typeof z === 'string') { warn(`wbsZones[${i}] is a string ("${z}"); wbsZones must be polygons. It was ignored.`); return; }
    const pts = readPolygonPoints(Array.isArray(z) ? z : z?.points);
    if (!pts || pts.length < 3) { warn(`wbsZones[${i}] is not a polygon with at least 3 finite points. It was ignored.`); return; }
    const src = Array.isArray(z) ? {} : z;
    let id = text(src.id) || `wbs-${i + 1}`;
    if (used.has(id)) { warn(`wbsZones: duplicate id "${id}" renamed.`); id = `${id}-${i + 1}`; }
    used.add(id);
    const page = finiteOrNull(src.page);
    const nodeId = firstText(src.metadata?.nodeId);
    out.push({
      id,
      name: firstText(src.name, src.label, id),
      wbsCode: firstText(src.wbsCode, src.code),
      cwaArea: firstText(src.cwaArea, src.cwa),
      points: pts,
      ...(page !== null ? { page } : {}),
      ...(nodeId ? { nodeId } : {}),
    });
  });
  return out;
}

function readProjectZones(raw, warn) {
  const out = [];
  (Array.isArray(raw) ? raw : []).forEach((z, i) => {
    if (typeof z === 'string') { if (z.trim()) out.push(z.trim()); return; }
    if (isObj(z)) {
      const name = firstText(z.name, z.label, z.id);
      warn(`projectZones[${i}] is an object; projectZones must be plain strings.${name ? ` Coerced to "${name}".` : ' It was ignored.'}`);
      if (name) out.push(name);
      return;
    }
    warn(`projectZones[${i}] is not a string and was ignored.`);
  });
  return [...new Set(out)];
}

function readMaterials(raw, warn) {
  const out = [];
  const seen = new Set();
  (Array.isArray(raw) ? raw : []).forEach((m, i) => {
    const key = isObj(m) ? firstText(m.key, m.id) : '';
    if (!key) { warn(`materials[${i}] has no key and was ignored.`); return; }
    if (seen.has(key)) { warn(`materials: duplicate key "${key}" ignored.`); return; }
    seen.add(key);
    out.push({ ...structuredClone(m), key });
  });
  return out;
}

function readLibraryRef(raw, warn) {
  if (raw === undefined || raw === null) return null;
  if (isObj(raw) && typeof raw.libraryId === 'string' && raw.libraryId && Number.isFinite(Number(raw.revision))) return { ...structuredClone(raw), revision: Number(raw.revision) };
  warn('libraryRef is malformed and was ignored.');
  return null;
}

function readRouteSegments(raw, warn) {
  const out = [];
  (Array.isArray(raw) ? raw : []).forEach((s, i) => {
    if (!isObj(s) || isBlank(s.id)) { warn(`routeSegments[${i}] has no id and was ignored.`); return; }
    out.push({
      id: String(s.id),
      containmentTag: firstText(s.metadata?.tagName, s.tagName, s.containmentTag, s.tag),
      containmentType: text(s.containmentType),
      routeClass: text(s.routeClass),
      points: Array.isArray(s.points) ? structuredClone(s.points) : [],
    });
  });
  return out;
}

/** First point of a takeoff: flat `x` / `y` when present, otherwise `points[0]` (the format the MTO app writes). */
function firstPoint(t) {
  const x = finiteOrNull(t.x);
  const y = finiteOrNull(t.y);
  if (x !== null && y !== null) return { x, y };
  const p = Array.isArray(t.points) ? t.points[0] : null;
  const px = finiteOrNull(p?.x);
  const py = finiteOrNull(p?.y);
  return px !== null && py !== null ? { x: px, y: py } : null;
}

/** Drawn polyline of a path takeoff, or null when it has fewer than two finite points. */
function readPathPoints(t) {
  if (!Array.isArray(t.points)) return null;
  const pts = [];
  for (const p of t.points) {
    const x = finiteOrNull(p?.x);
    const y = finiteOrNull(p?.y);
    if (x === null || y === null) return null;
    pts.push({ x, y });
  }
  return pts.length >= 2 ? pts : null;
}

/** Design status / kind of each block in a logical block diagram, keyed `<system>|<node id>`. */
function readLogicalNodes(raw) {
  const out = new Map();
  const systems = isObj(raw?.logicalBlockDiagrams?.systems) ? raw.logicalBlockDiagrams.systems : {};
  for (const [system, def] of Object.entries(systems)) {
    for (const node of Array.isArray(def?.nodes) ? def.nodes : []) {
      const id = text(node?.id);
      if (id) out.set(`${system}|${id}`, { status: text(node.status), kind: text(node.kind), label: text(node.label) });
    }
  }
  return out;
}

function readAnnotations(raw, warn) {
  const out = [];
  (Array.isArray(raw) ? raw : []).forEach((a, i) => {
    if (!isObj(a) || text(a.type).toLowerCase() !== 'text') return;
    const label = typeof a.text === 'string' ? a.text : '';
    const p = firstPoint(a);
    if (!label.trim() || !p) { if (label.trim()) warn(`annotations[${i}] has no finite position and was ignored.`); return; }
    const scale = finiteOrNull(a.labelScale);
    out.push({
      id: firstText(a.id) || `annotation-${i + 1}`,
      page: finiteOrNull(a.page) ?? 1,
      x: p.x,
      y: p.y,
      text: label,
      color: text(a.color),
      labelScale: scale !== null && scale > 0 ? scale : null,
    });
  });
  return out;
}

/**
 * Parse an Ultimate MTO project export.
 * @param {string|object} rawJsonOrObj  JSON text (size-capped at MAX_MTO_BYTES) or an already-parsed object
 * @param {{ sourceFileName?: string, sourceDrawingSha256?: string }} [options]
 * @returns {{ parsed: object, warnings: string[] }}
 * @throws {MtoImportError} when the payload is oversized, not JSON, or not an MTO project object.
 */
export function parseMtoProject(rawJsonOrObj, { sourceFileName = '', sourceDrawingSha256 = '' } = {}) {
  const warnings = [];
  const warn = (m) => { if (!warnings.includes(m)) warnings.push(m); };
  let raw = rawJsonOrObj;
  if (typeof raw === 'string') {
    if (utf8Length(raw) > MAX_MTO_BYTES) throw new MtoImportError('TOO_LARGE', `MTO file exceeds the ${MAX_MTO_BYTES / (1024 * 1024)} MB limit.`);
    try { raw = JSON.parse(raw); } catch (error) { throw new MtoImportError('BAD_JSON', `MTO file is not valid JSON: ${error.message}`); }
  }
  if (!isObj(raw)) throw new MtoImportError('BAD_STRUCTURE', 'MTO payload must be a JSON object.');
  if (!Array.isArray(raw.takeoffs)) throw new MtoImportError('BAD_STRUCTURE', 'MTO payload has no takeoffs[] array.');

  const { calibrated, calibration, factorToM } = readCalibration(raw.calibration, warn);
  const toM = (value) => {
    if (!calibrated) return UNCALIBRATED;
    const n = finiteOrNull(value);
    return n === null ? null : n * factorToM;
  };

  const materials = readMaterials(raw.materials, warn);
  const materialByKey = new Map(materials.map((m) => [m.key, m]));
  const projectZones = readProjectZones(raw.projectZones, warn);
  const wbsZones = readWbsZones(raw.wbsZones, warn);
  const routeSegments = readRouteSegments(raw.routeSegments, warn);
  const segmentById = new Map(routeSegments.map((s) => [s.id, s]));
  const libraryRef = readLibraryRef(raw.libraryRef, warn);
  const tagConvention = isObj(raw.tagConvention) ? structuredClone(raw.tagConvention) : null;
  const sha = text(sourceDrawingSha256);
  const logicalNodes = readLogicalNodes(raw);
  const annotations = readAnnotations(raw.annotations, warn);

  const link = (sourceId, extra) => ({
    sourceDrawingSha256: sha,
    sourceCollection: 'takeoffs',
    sourceId,
    physicalLengthM: null,
    routeAllowanceM: null,
    containmentTags: [],
    elevationLabel: '',
    odMm: null,
    ...extra,
  });

  const elements = [];
  const rawPaths = [];
  const seenIds = new Set();
  const skippedTypes = new Map();
  raw.takeoffs.forEach((t, index) => {
    if (!isObj(t)) { warn(`takeoffs[${index}] is not an object and was ignored.`); return; }
    let id = text(t.id);
    if (!id) { id = `takeoff-${index + 1}`; warn(`takeoffs[${index}] has no id; "${id}" was assigned for matching.`); }
    if (seenIds.has(id)) { warn(`takeoffs: duplicate id "${id}" ignored (first occurrence kept).`); return; }
    seenIds.add(id);
    const type = text(t.type).toLowerCase();
    const md = isObj(t.metadata) ? t.metadata : {};
    if (type === 'point') {
      const tag = text(md.tagName);
      if (!tag) warn(`Point takeoff "${id}" has no metadata.tagName${text(md.tag) ? ' (metadata.tag is not accepted as a tag)' : ''}; it will be identified by its id.`);
      const materialKey = firstText(t.materialKey, md.materialKey, t.materialId, md.materialId);
      const material = materialByKey.get(materialKey);
      const elevationRaw = t.cableEntryElevation ?? md.cableEntryElevation;
      const elevationM = parseElevationLabel(elevationRaw);
      const elevationLabel = typeof elevationRaw === 'number' ? '' : text(elevationRaw);
      if (!isBlank(elevationRaw) && elevationM === null) warn(`Point "${id}": cableEntryElevation "${elevationLabel}" is not numeric; elevationM left null.`);
      const at = firstPoint(t);
      const x = at ? at.x : null;
      const y = at ? at.y : null;
      const explicitZone = firstText(md.zone, t.zone);
      let zone = explicitZone;
      let wbsId = '';
      if (x !== null && y !== null) {
        const wbs = wbsZones.find((z) => pointInPolygon(x, y, z.points));
        if (wbs) { wbsId = wbs.id; if (!zone) zone = wbs.name; }
      }
      const quantity = finiteOrNull(t.quantity ?? md.quantity);
      const logical = logicalNodes.get(`${text(md.system)}|${tag}`) || null;
      elements.push({
        sourceId: id,
        id,
        tag,
        materialKey,
        materialId: firstText(t.materialId, md.materialId, materialKey),
        description: firstText(md.description, t.description, material?.name),
        subsystem: firstText(md.subsystem, t.subsystem, material?.subsystem, materialKey.includes('.') ? materialKey.split('.')[0] : ''),
        zone,
        wbsId,
        quantity: quantity !== null && quantity > 0 ? quantity : 1,
        elevationM,
        elevationLabel,
        mtoLink: link(id, { elevationLabel }),
        // Drawn placement and diagram facts. Only read by the placed importer and the placed exporter.
        placement: at ? { page: finiteOrNull(t.page) ?? 1, x: at.x, y: at.y } : null,
        designStatus: logical?.status || '',
        nodeKind: firstText(md.nodeKind, logical?.kind),
        system: text(md.system),
        wbs: text(md.wbs),
        cwa: text(md.cwa),
        spliceOnLink: text(md.spliceOnLink),
        atNode: text(md.atNode),
        mtoMetadata: structuredClone(md),
      });
    } else if (type === 'path') {
      rawPaths.push({ id, t, md });
    } else {
      skippedTypes.set(type || '(none)', (skippedTypes.get(type || '(none)') || 0) + 1);
    }
  });
  for (const [type, n] of skippedTypes) warn(`${n} takeoff(s) of type "${type}" are not devices or cables and were ignored.`);

  const tagBySource = new Map(elements.map((e) => [e.sourceId, e.tag || e.sourceId]));
  const connections = [];
  const unlinkedPaths = [];
  for (const { id, t, md } of rawPaths) {
    const fromSourceId = firstText(md.linkedFromId, t.linkedFromId);
    const toSourceId = firstText(md.linkedToId, t.linkedToId);
    const materialKey = firstText(t.materialKey, md.materialKey, t.materialId, md.materialId);
    const material = materialByKey.get(materialKey);
    const tag = text(md.tagName);
    const physicalLengthM = toM(t.physicalValue);
    const routeAllowanceM = toM(t.routeAllowanceLength);
    const routeVerticalM = toM(t.routeVerticalLength); // reported separately; never added to the others
    const od = finiteOrNull(t.cableOuterDiameterMm ?? md.cableOuterDiameterMm ?? t.cableOdMm ?? md.cableOdMm);
    const odMm = od !== null && od > 0 ? od : null;
    const idsRaw = t.routeSegmentIds ?? md.routeSegmentIds;
    const routeSegmentIds = Array.isArray(idsRaw) ? idsRaw.map(text).filter(Boolean) : [];
    const containmentTags = [];
    for (const sid of routeSegmentIds) {
      const seg = segmentById.get(sid);
      if (!seg) { warn(`Path "${id}" references unknown route segment "${sid}".`); continue; }
      if (!seg.containmentTag) { warn(`Route segment "${sid}" has no containment tag; it is omitted from the route of "${id}".`); continue; }
      containmentTags.push(seg.containmentTag);
    }
    const conn = {
      sourceId: id,
      id,
      tag,
      fromSourceId,
      toSourceId,
      fromTag: fromSourceId ? tagBySource.get(fromSourceId) ?? '' : '',
      toTag: toSourceId ? tagBySource.get(toSourceId) ?? '' : '',
      materialKey,
      cableType: firstText(t.cableType, md.cableType, material?.name),
      cableOdMm: odMm,
      physicalLengthM,
      routeAllowanceM,
      routeVerticalM,
      routeSegmentIds,
      containmentTags,
      panelCircuit: firstText(t.panelCircuit, md.panelCircuit),
      subcircuitId: firstText(t.subcircuitId, md.subcircuitId),
      loopReturn: t.loopReturn === true || md.loopReturn === true,
      manualRoute: t.manualRoute === true || md.manualRoute === true,
      page: finiteOrNull(t.page) ?? 1,
      drawnPoints: readPathPoints(t),
      linkTag: text(md.tagName),
      cableTag: text(md.cableTag),
      medium: text(md.cableType),
      service: text(md.linkMedium),
      mtoMetadata: structuredClone(md),
      mtoLink: link(id, {
        physicalLengthM, routeAllowanceM, containmentTags: [...containmentTags], odMm,
      }),
    };
    if (!tag) warn(`Path takeoff "${id}" has no metadata.tagName; it will be identified by its id.`);
    if (!fromSourceId || !toSourceId) {
      warn(`Path takeoff "${id}" is missing linkedFromId/linkedToId; it is kept in unlinkedPaths and is not a connection.`);
      unlinkedPaths.push(conn);
      continue;
    }
    if (!tagBySource.has(fromSourceId) || !tagBySource.has(toSourceId)) {
      warn(`Path takeoff "${id}" links to point(s) not found in takeoffs (${[fromSourceId, toSourceId].filter((s) => !tagBySource.has(s)).join(', ')}); it is kept in unlinkedPaths.`);
      unlinkedPaths.push(conn);
      continue;
    }
    connections.push(conn);
  }

  const parsed = {
    kind: 'ultimate-mto-parsed',
    source: { fileName: text(sourceFileName), sourceDrawingSha256: sha },
    calibrated,
    uncalibrated: !calibrated,
    calibration,
    libraryRef,
    tagConvention,
    projectZones,
    wbsZones,
    annotations,
    canvas: isObj(raw.canvasState) ? { width: finiteOrNull(raw.canvasState.width), height: finiteOrNull(raw.canvasState.height) } : null,
    materials,
    routeSegments,
    elements,
    connections,
    unlinkedPaths,
  };
  return { parsed, warnings };
}
