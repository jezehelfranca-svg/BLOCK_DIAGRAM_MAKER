// Rule-based consistency checker over the hybrid project model. Pure ES module: no DOM, no React.
// Every finding carries jump metadata (`elementId` / `connectionId` / `sheetId`) so the UI can select it.

import { checkPortCompatibility, getDefaultPortsForElement, getPortUtilization } from './ports.js';
import { computePagaLoopAnalysis, computePoeBudgetAnalysis } from './calculators.js';
import { spliceTarget, connectionMatches } from './splice.js';

const textOf = (v) => (v === undefined || v === null ? '' : String(v).trim());
const isFiniteNumber = (v) => typeof v === 'number' && Number.isFinite(v);

/** First sheet (in sheet order) that places `elementId`, or undefined when it is unplaced. */
export function elementSheetId(project, elementId) {
  return project.sheets.find((s) => Object.hasOwn(s.elementLayouts || {}, elementId))?.id;
}

/** Sheet a connection is best viewed on: a sheet carrying both ends, else the sheet of either end, else undefined. */
export function connectionSheetId(project, connection) {
  const both = project.sheets.find((s) => Object.hasOwn(s.elementLayouts || {}, connection.fromElementId) && Object.hasOwn(s.elementLayouts || {}, connection.toElementId));
  return both?.id ?? elementSheetId(project, connection.fromElementId) ?? elementSheetId(project, connection.toElementId);
}

/** Does `element` sit inside a zone rectangle (any sheet) that has a WBS code or label? */
function zoneAssigned(project, elementId) {
  for (const sheet of project.sheets) {
    const at = sheet.elementLayouts?.[elementId];
    if (!at) continue;
    for (const zone of project.db.zones || []) {
      const z = sheet.zoneLayouts?.[zone.id];
      if (!z) continue;
      if (at.x >= z.x && at.y >= z.y && at.x <= z.x + z.w && at.y <= z.y + z.h) return true;
    }
  }
  return false;
}

/**
 * Run every consistency rule.
 * @returns {{ findings: { id: string, severity: 'error'|'warning'|'info', code: string, message: string,
 *   elementId?: string, connectionId?: string, sheetId?: string }[],
 *   counts: { errors: number, warnings: number, info: number },
 *   paga: object, poe: object }}  `paga` / `poe` are the analyses the PAGA / PoE rules were derived from.
 */
export function validateProject(project) {
  const db = project?.db || { elements: [], connections: [] };
  const sheets = project?.sheets || [];
  const view = { ...project, sheets };
  const elements = db.elements || [];
  const connections = db.connections || [];
  const elementById = new Map(elements.map((e) => [e.id, e]));
  const findings = [];
  const usedIds = new Set();

  const add = (severity, code, message, target = {}) => {
    const base = `${code}:${target.connectionId || target.elementId || ''}`;
    let id = base;
    for (let n = 2; usedIds.has(id); n += 1) id = `${base}#${n}`;
    usedIds.add(id);
    const finding = { id, severity, code, message };
    for (const key of ['elementId', 'connectionId', 'sheetId']) if (target[key]) finding[key] = target[key];
    findings.push(finding);
  };
  const forElement = (el) => ({ elementId: el.id, sheetId: elementSheetId(view, el.id) });
  const forConnection = (c) => ({ connectionId: c.id, sheetId: connectionSheetId(view, c) });

  // DUPLICATE_TAG: case-insensitive, per kind (elements vs connections).
  const duplicates = (items, label, target) => {
    const byTag = new Map();
    for (const item of items) {
      const tag = textOf(item.tag).toLowerCase();
      if (!tag) continue;
      if (!byTag.has(tag)) byTag.set(tag, []);
      byTag.get(tag).push(item);
    }
    for (const group of byTag.values()) {
      if (group.length < 2) continue;
      for (const item of group) add('error', 'DUPLICATE_TAG', `Duplicate ${label} tag "${item.tag}" is used by ${group.length} ${label}s (${group.map((g) => g.id).join(', ')}).`, target(item));
    }
  };
  duplicates(elements, 'element', forElement);
  duplicates(connections, 'connection', forConnection);

  // BROKEN_CONNECTION
  const connectedElementIds = new Set();
  for (const c of connections) {
    connectedElementIds.add(c.fromElementId);
    connectedElementIds.add(c.toElementId);
    const missing = [['from', c.fromElementId], ['to', c.toElementId]].filter(([, id]) => !elementById.has(id));
    if (missing.length) {
      add('error', 'BROKEN_CONNECTION', `Connection ${c.tag || c.id} references missing ${missing.map(([end, id]) => `${end} element "${id}"`).join(' and ')}.`, forConnection(c));
    }
  }

  const placed = new Set(sheets.flatMap((s) => Object.keys(s.elementLayouts || {})));
  // A splice closure is drawn on its cable, so it has no card, no connection of its own and no zone to belong to.
  const ridesOnCable = (el) => { const t = spliceTarget(el); return !!t && connections.some((c) => connectionMatches(c, t.link)); };
  for (const el of elements) {
    if (ridesOnCable(el)) continue;
    if (!connectedElementIds.has(el.id)) add('warning', 'ORPHAN_ELEMENT', `Element ${el.tag} has no connections.`, forElement(el));
    if (!placed.has(el.id)) add('info', 'UNPLACED_ELEMENT', `Element ${el.tag} is not placed on any sheet.`, forElement(el));
  }

  // PORT_MISMATCH / PORT_OVERSUBSCRIBED
  for (const c of connections) {
    const from = elementById.get(c.fromElementId);
    const to = elementById.get(c.toElementId);
    if (!from || !to || !c.fromPortId || !c.toPortId) continue;
    const fromPort = getDefaultPortsForElement(from).find((p) => p.id === c.fromPortId);
    const toPort = getDefaultPortsForElement(to).find((p) => p.id === c.toPortId);
    if (!fromPort || !toPort) {
      add('warning', 'PORT_MISMATCH', `Connection ${c.tag || c.id} uses unknown port ${!fromPort ? `"${c.fromPortId}" on ${from.tag}` : `"${c.toPortId}" on ${to.tag}`}.`, forConnection(c));
      continue;
    }
    const verdict = checkPortCompatibility(fromPort, toPort);
    if (!verdict.compatible) add('warning', 'PORT_MISMATCH', `Connection ${c.tag || c.id}: ${verdict.reason}`, forConnection(c));
  }
  for (const el of elements) {
    const usage = getPortUtilization(el, connections);
    if (!usage.overSubscribed) continue;
    const overPorts = Object.entries(usage.byPort).filter(([, p]) => p.over).map(([id, p]) => `${id} ${p.used}/${p.capacity}`);
    add(overPorts.length ? 'error' : 'warning', 'PORT_OVERSUBSCRIBED', overPorts.length
      ? `Element ${el.tag} has over-subscribed port(s): ${overPorts.join(', ')}.`
      : `Element ${el.tag} uses ${usage.used} of ${usage.total} total port capacity.`, forElement(el));
  }

  // OPC_INTEGRITY: cross-sheet links whose far end is unplaced or missing, and stale stored OPC positions.
  for (const c of connections) {
    const fromEl = elementById.get(c.fromElementId);
    const toEl = elementById.get(c.toElementId);
    const fromPlaced = placed.has(c.fromElementId);
    const toPlaced = placed.has(c.toElementId);
    if (fromPlaced === toPlaced) continue;
    const [localId, remoteId, remoteEl] = fromPlaced ? [c.fromElementId, c.toElementId, toEl] : [c.toElementId, c.fromElementId, fromEl];
    if (!remoteEl) add('warning', 'OPC_INTEGRITY', `Connection ${c.tag || c.id} leaves its sheet toward missing element "${remoteId}"; the off-page connector has no target.`, { ...forConnection(c), elementId: localId });
    else add('info', 'OPC_INTEGRITY', `Connection ${c.tag || c.id} leaves its sheet toward ${remoteEl.tag}, which is not placed on any sheet; no off-page connector can be drawn.`, { ...forConnection(c), elementId: localId });
  }
  const connectionIds = new Set(connections.map((c) => c.id));
  for (const sheet of sheets) {
    for (const key of Object.keys(sheet.opcLayouts || {})) {
      const m = /^OPC:(.+):(IN|OUT)$/.exec(key);
      if (!m || !connectionIds.has(m[1])) add('info', 'OPC_INTEGRITY', `Sheet ${sheet.sheetNo} stores a position for unknown off-page connector "${key}".`, { sheetId: sheet.id });
    }
  }

  // PAGA / PoE rules from the calculators.
  const paga = computePagaLoopAnalysis(view);
  for (const w of paga.warnings) {
    add('warning', w.code, w.message, { connectionId: w.connectionIds[0], elementId: w.connectionIds[0] ? undefined : w.elementIds[0], sheetId: sheetForWarning(view, w) });
  }
  const poe = computePoeBudgetAnalysis(view);
  for (const w of poe.warnings) {
    if (w.code !== 'POE_OVER_BUDGET' && w.code !== 'POE_PORT_EXCEEDED') continue;
    const severity = w.code === 'POE_OVER_BUDGET' || w.provenance === 'sourced' ? 'error' : 'warning';
    add(severity, w.code, w.message, { elementId: w.elementId, sheetId: elementSheetId(view, w.elementId) });
  }

  // MISSING_SOURCE_REF
  if ((db.sourceRefs || []).length > 0) {
    for (const el of elements) if (!textOf(el.sourceRef)) add('warning', 'MISSING_SOURCE_REF', `Element ${el.tag} has no source reference.`, forElement(el));
    for (const c of connections) if (!textOf(c.sourceRef)) add('warning', 'MISSING_SOURCE_REF', `Connection ${c.tag || c.id} has no source reference.`, forConnection(c));
  }

  // MTO_UNCALIBRATED / UNKNOWN_CABLE_OD (only cables that are linked to an MTO takeoff)
  for (const c of connections) {
    if (!c.mtoLink) continue;
    if (!isFiniteNumber(c.mtoLink.physicalLengthM)) add('warning', 'MTO_UNCALIBRATED', `Cable ${c.tag || c.id} is MTO-linked but has no calibrated length (UNKNOWN, not 0).`, forConnection(c));
    const od = isFiniteNumber(c.cableOdMm) && c.cableOdMm > 0 ? c.cableOdMm : c.mtoLink.odMm;
    if (!(isFiniteNumber(od) && od > 0)) add('info', 'UNKNOWN_CABLE_OD', `Cable ${c.tag || c.id} is MTO-linked but its outer diameter (mm) is UNKNOWN.`, forConnection(c));
  }

  // MISSING_WBS_ZONE
  for (const el of elements) {
    if (ridesOnCable(el)) continue;
    if (!textOf(el.metadata?.wbs) && !zoneAssigned(view, el.id)) add('info', 'MISSING_WBS_ZONE', `Element ${el.tag} has no WBS and is not inside any zone.`, forElement(el));
  }

  const counts = { errors: 0, warnings: 0, info: 0 };
  for (const f of findings) counts[{ error: 'errors', warning: 'warnings', info: 'info' }[f.severity]] += 1;
  return {
    findings, counts, paga, poe,
  };
}

function sheetForWarning(project, warning) {
  const conn = project.db.connections.find((c) => c.id === warning.connectionIds[0]);
  return conn ? connectionSheetId(project, conn) : elementSheetId(project, warning.elementIds[0]);
}
