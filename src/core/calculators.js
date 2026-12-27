// Engineering calculators: Cardinal rounding, BOQ roll-up, PAGA loop analysis, PoE budget analysis and the
// OPC cross-reference. Pure ES module: no DOM, no React. Nothing here mutates the project, and nothing stored
// is ever rounded: callers round once, at display / export time, through roundUpWhole / roundUpHundredth.

import { parsePagaCircuitIdentity } from './tags.js';
import { getDefaultPortsForElement } from './ports.js';
import { deriveCrossSheetOpcs } from './projection.js';
import { computeCableMtoMetrics } from './cableMeta.js';

// ---------------------------------------------------------------------------
// Cardinal rounding
// ---------------------------------------------------------------------------
export const CARDINAL_EPSILON = 1e-9;

/** Whole-unit round-up (counts, cable lengths, BOQ totals). `null` for anything that is not a finite number. */
export function roundUpWhole(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.ceil(value - CARDINAL_EPSILON) + 0; // + 0 turns -0 into 0
}

/** Hundredths round-up. ONLY for cableOdMm, fillPct, boreAreaMm2, containmentAreaMm2 and concreteVolumeM3. */
export function roundUpHundredth(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.ceil((value - CARDINAL_EPSILON) * 100) / 100 + 0;
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------
/** Finite number or null. `null` / '' / non-numeric are "unknown", never 0. */
function finiteOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'boolean') return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

const textOf = (v) => (v === undefined || v === null ? '' : String(v).trim());

const elementText = (el) => [el.deviceType, el.description, el.materialId, el.presetId, el.category, el.tag, el.metadata?.name]
  .filter(Boolean).join(' ').toLowerCase();

const canonicalSubsystem = (value) => {
  const code = textOf(value).toUpperCase();
  return code === 'PAGA' || code === 'PA' ? 'PAGA' : code;
};

/** IEEE 802.3 PSE output power per PoE class (open standard values), used only as an "assumed" inference. */
const POE_CLASS_W = Object.freeze({
  0: 15.4, 1: 4, 2: 7, 3: 15.4, 4: 30, 5: 45, 6: 60, 7: 75, 8: 90,
});

/**
 * Electrical load of an element with provenance:
 *  - `sourced`: an explicit powerW (element field or metadata).
 *  - `assumed`: inferred from `metadata.poeClass` or a "<n> W" token in the description.
 *  - `UNKNOWN`: nothing to go on (powerW is null; it is never defaulted to 0).
 */
export function resolveElementPower(el) {
  const explicit = finiteOrNull(el?.powerW) ?? finiteOrNull(el?.metadata?.powerW);
  if (explicit !== null && explicit >= 0) return { powerW: explicit, provenance: 'sourced' };
  const cls = finiteOrNull(el?.metadata?.poeClass);
  if (cls !== null && Number.isInteger(cls) && Object.hasOwn(POE_CLASS_W, cls)) return { powerW: POE_CLASS_W[cls], provenance: 'assumed' };
  const m = /(\d+(?:\.\d+)?)\s*W\b/i.exec(textOf(el?.description));
  if (m) return { powerW: Number(m[1]), provenance: 'assumed' };
  return { powerW: null, provenance: 'UNKNOWN' };
}

/** Combine per-item provenances: any UNKNOWN -> UNKNOWN, else any assumed -> assumed, else sourced. */
function combineProvenance(list) {
  if (!list.length) return 'UNKNOWN';
  if (list.includes('UNKNOWN')) return 'UNKNOWN';
  if (list.includes('assumed')) return 'assumed';
  return 'sourced';
}

// ---------------------------------------------------------------------------
// BOQ roll-up
// ---------------------------------------------------------------------------
/**
 * Bill of quantities.
 *  - Elements: every DB element counts once (no matter how many sheets draw it), grouped by
 *    `materialId || presetId || deviceType`. Full-precision quantities are summed, then rounded up once per line.
 *  - Cables: grouped by `cableType || medium || 'Unspecified Cable'`. A line has a length only when EVERY cable in
 *    the group has a finite calibrated `mtoLink.physicalLengthM`; otherwise `lengthM` is null and `status` is
 *    'UNKNOWN' (an unknown length is never coerced to 0).
 *  - `totalLengthM` is the sum of the rounded-up cable lines, or null when any line is UNKNOWN (`partialTotalM`
 *    then carries the sum of the known lines).
 * @returns {{ elements: object[], cables: object[], totalElementQuantity: number, totalLengthM: number|null,
 *   partialTotalM: number, unknownCableLines: number, unknownCableCount: number }}
 */
export function computeBoqSummary(project) {
  const db = project?.db || {};
  const elementGroups = new Map();
  for (const el of db.elements || []) {
    const key = textOf(el.materialId) || textOf(el.presetId) || textOf(el.deviceType) || 'Unclassified';
    let group = elementGroups.get(key);
    if (!group) {
      group = {
        key, materialId: textOf(el.materialId), presetId: textOf(el.presetId), deviceType: textOf(el.deviceType), description: '', subsystem: '', exactQuantity: 0, elementCount: 0, elementIds: [],
      };
      elementGroups.set(key, group);
    }
    const q = finiteOrNull(el.quantity);
    group.exactQuantity += q === null ? 1 : q; // schema default is 1; the normaliser never produces a non-finite quantity
    group.elementCount += 1;
    group.elementIds.push(el.id);
    if (!group.description) group.description = textOf(el.description);
    if (!group.subsystem) group.subsystem = textOf(el.subsystem);
  }
  const elements = [...elementGroups.values()].map(({ exactQuantity, ...rest }) => ({ ...rest, quantity: roundUpWhole(exactQuantity) }));
  const totalElementQuantity = elements.reduce((sum, line) => sum + line.quantity, 0);

  const cableGroups = new Map();
  for (const conn of db.connections || []) {
    const key = textOf(conn.cableType) || textOf(conn.medium) || 'Unspecified Cable';
    let group = cableGroups.get(key);
    if (!group) {
      group = {
        key, cableType: key, exactLengthM: 0, cableCount: 0, unknownCount: 0, connectionIds: [],
      };
      cableGroups.set(key, group);
    }
    const length = conn.mtoLink ? finiteOrNull(conn.mtoLink.physicalLengthM) : null;
    group.cableCount += 1;
    group.connectionIds.push(conn.id);
    if (length === null || length < 0) group.unknownCount += 1;
    else group.exactLengthM += length;
  }
  const cables = [...cableGroups.values()].map(({ exactLengthM, ...rest }) => {
    const known = rest.unknownCount === 0;
    return { ...rest, status: known ? 'KNOWN' : 'UNKNOWN', lengthM: known ? roundUpWhole(exactLengthM) : null };
  });
  const unknownLines = cables.filter((line) => line.lengthM === null);
  const partialTotalM = cables.reduce((sum, line) => sum + (line.lengthM ?? 0), 0);
  return {
    elements,
    cables,
    totalElementQuantity,
    totalLengthM: unknownLines.length ? null : partialTotalM,
    partialTotalM,
    unknownCableLines: unknownLines.length,
    unknownCableCount: cables.reduce((sum, line) => sum + line.unknownCount, 0),
  };
}

// ---------------------------------------------------------------------------
// Cable MTO roll-up
// ---------------------------------------------------------------------------
/**
 * Cable MTO roll-up, grouped by `cableType || medium || 'Unspecified Cable'`. Per-cable figures come from
 * computeCableMtoMetrics (full precision); sums stay at full precision and are rounded up ONCE per reported figure.
 *  - `baseLengthM` / `takeoffLengthM` (base length and slack + waste takeoff, both x run quantity) are numbers only
 *    when EVERY cable in the group has a known length; otherwise null. UNKNOWN is never coerced to 0.
 *  - `partialTakeoffM` is the round-up of the takeoff of the cables whose length is known (0 when none).
 *  - `status`: 'MTO' | 'ESTIMATED' (all cables from that source), 'UNKNOWN' (none known), else 'MIXED'.
 *  - `routeClass` is the shared `metadata.routeClass` of the group, 'Mixed' when the cables disagree.
 * @returns {{ groups: object[], totals: { totalCables: number, totalRuns: number, totalKnownBaseM: number,
 *   totalTakeoffM: number|null, partialTakeoffM: number, unknownCount: number } }}
 */
export function computeCableMtoRollup(project) {
  const groups = new Map();
  const total = {
    runs: 0, base: 0, takeoff: 0, cables: 0, unknown: 0,
  };
  for (const conn of project?.db?.connections || []) {
    const key = textOf(conn.cableType) || textOf(conn.medium) || 'Unspecified Cable';
    let g = groups.get(key);
    if (!g) {
      g = {
        key, cableType: '', medium: '', routeClasses: new Set(), cableCount: 0, runs: 0, mtoCount: 0, estimatedCount: 0, unknownCount: 0, base: 0, takeoff: 0,
      };
      groups.set(key, g);
    }
    const m = computeCableMtoMetrics(conn);
    g.cableCount += 1;
    g.runs += m.quantity;
    if (!g.cableType) g.cableType = textOf(conn.cableType);
    if (!g.medium) g.medium = textOf(conn.medium);
    const routeClass = textOf(conn.metadata?.routeClass);
    if (routeClass) g.routeClasses.add(routeClass);
    total.cables += 1;
    total.runs += m.quantity;
    if (m.lengthSource === 'MTO') g.mtoCount += 1;
    else if (m.lengthSource === 'ESTIMATED') g.estimatedCount += 1;
    else g.unknownCount += 1;
    if (m.totalTakeoffM === null) {
      total.unknown += 1;
    } else {
      g.base += m.baseLengthM * m.quantity;
      g.takeoff += m.totalTakeoffM;
      total.base += m.baseLengthM * m.quantity;
      total.takeoff += m.totalTakeoffM;
    }
  }
  const lines = [...groups.values()].map((g) => {
    const known = g.unknownCount === 0;
    let status = 'MIXED';
    if (g.unknownCount === g.cableCount) status = 'UNKNOWN';
    else if (g.mtoCount === g.cableCount) status = 'MTO';
    else if (g.estimatedCount === g.cableCount) status = 'ESTIMATED';
    return {
      key: g.key,
      cableType: g.cableType,
      medium: g.medium,
      routeClass: g.routeClasses.size > 1 ? 'Mixed' : [...g.routeClasses][0] || '',
      cableCount: g.cableCount,
      totalRuns: roundUpWhole(g.runs),
      mtoCount: g.mtoCount,
      estimatedCount: g.estimatedCount,
      unknownCount: g.unknownCount,
      baseLengthM: known ? roundUpWhole(g.base) : null,
      takeoffLengthM: known ? roundUpWhole(g.takeoff) : null,
      partialTakeoffM: roundUpWhole(g.takeoff),
      status,
    };
  });
  return {
    groups: lines,
    totals: {
      totalCables: total.cables,
      totalRuns: roundUpWhole(total.runs),
      totalKnownBaseM: roundUpWhole(total.base),
      totalTakeoffM: total.unknown === 0 ? roundUpWhole(total.takeoff) : null,
      partialTakeoffM: roundUpWhole(total.takeoff),
      unknownCount: total.unknown,
    },
  };
}

/** CSV cell: quotes when needed and neutralises spreadsheet formula starts (=, +, -, @). */
function csvCell(value) {
  let v = value === undefined || value === null ? '' : String(value);
  if (/^[\s﻿]*[=+\-@]/.test(v)) v = `'${v}`;
  return /[",\r\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v;
}

/** BOQ as CSV (equipment lines, cable lines, totals). UNKNOWN lengths are written as the literal UNKNOWN. */
export function boqToCsv(boq) {
  const header = ['Type', 'Item', 'Description', 'Subsystem', 'Quantity', 'Unit', 'Status'];
  const lines = [
    ...boq.elements.map((l) => ['Equipment', l.key, l.description, l.subsystem, l.quantity, 'ea', 'KNOWN']),
    ...boq.cables.map((l) => ['Cable', l.key, `${l.cableCount} cable(s)`, '', l.lengthM ?? 'UNKNOWN', 'm', l.status]),
    ['Total', 'Equipment', '', '', boq.totalElementQuantity, 'ea', 'KNOWN'],
    ['Total', 'Cable', '', '', boq.totalLengthM ?? 'UNKNOWN', 'm', boq.totalLengthM === null ? 'UNKNOWN' : 'KNOWN'],
  ];
  return [header, ...lines].map((row) => row.map(csvCell).join(',')).join('\r\n');
}

// ---------------------------------------------------------------------------
// PAGA Class-A loop analysis
// ---------------------------------------------------------------------------
const SPEAKER_RE = /spk|speaker|horn|loudspeaker|sounder/;
const PAGA_TEXT_RE = /\b(?:paga?|paging|public address)\b/i;

function isPagaConnection(conn, identity, from, to) {
  if (identity.network || identity.panelCircuit || identity.subcircuitId) return true;
  if (PAGA_TEXT_RE.test(`${conn.service || ''} ${conn.medium || ''} ${conn.tag || ''}`)) return true;
  return !!from && !!to && canonicalSubsystem(from.subsystem) === 'PAGA' && canonicalSubsystem(to.subsystem) === 'PAGA';
}

/**
 * Do `edges` ([a, b] pairs) form one continuous run: a single connected component in which every node is touched
 * by at least two cables (no dangling end)? That is what a Class-A loop looks like.
 */
function isContinuousLoop(edges) {
  if (!edges.length) return true;
  const degree = new Map();
  for (const [a, b] of edges) for (const n of [a, b]) degree.set(n, (degree.get(n) || 0) + 1);
  if ([...degree.values()].some((d) => d < 2)) return false;
  const parent = new Map();
  const find = (x) => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
  for (const [a, b] of edges) {
    for (const n of [a, b]) if (!parent.has(n)) parent.set(n, n);
    parent.set(find(a), find(b));
  }
  return new Set([...parent.keys()].map(find)).size === 1;
}

/**
 * PAGA loop analysis, grouped by panel circuit (falls back to the circuit key, then 'UNASSIGNED').
 * A Class-A circuit is a closed loop when it has outgoing cable(s), loop-return cable(s), a head-end that is
 * touched by both, and the whole loop is one continuous cable run. Mixed A/B networks are flagged.
 * Speaker load: powerW per speaker with provenance sourced / assumed / UNKNOWN; an UNKNOWN speaker never counts as 0.
 */
export function computePagaLoopAnalysis(project) {
  const db = project?.db || {};
  const byId = new Map((db.elements || []).map((e) => [e.id, e]));
  const groups = new Map();
  for (const conn of db.connections || []) {
    const from = byId.get(conn.fromElementId);
    const to = byId.get(conn.toElementId);
    const identity = parsePagaCircuitIdentity(conn);
    if (!isPagaConnection(conn, identity, from, to)) continue;
    const circuit = identity.panelCircuit || identity.circuitKey || 'UNASSIGNED';
    if (!groups.has(circuit)) groups.set(circuit, []);
    groups.get(circuit).push({
      conn, identity, from, to,
    });
  }

  const circuits = [];
  const warnings = [];
  for (const [circuit, members] of groups) {
    const feeders = members.filter((m) => m.identity.feeder);
    const loopCables = members.filter((m) => !m.identity.feeder);
    const outgoing = loopCables.filter((m) => !m.identity.loopReturn);
    const returns = loopCables.filter((m) => m.identity.loopReturn);
    const networks = [...new Set(members.map((m) => m.identity.network).filter(Boolean))].sort();
    const network = networks.length > 1 ? 'MIXED' : networks[0] || 'UNKNOWN';
    const connectionIds = members.map((m) => m.conn.id);
    const ends = (list) => new Set(list.flatMap((m) => [m.conn.fromElementId, m.conn.toElementId]));
    const outEnds = ends(outgoing);
    const sharedHeadEnds = [...ends(returns)].filter((id) => outEnds.has(id));

    let status;
    let openReason = null;
    if (!loopCables.length) status = 'feeder-only';
    else if (!outgoing.length) { status = 'open'; openReason = 'NO_OUTGOING'; } else if (!returns.length) { status = 'open'; openReason = 'NO_RETURN'; } else if (!sharedHeadEnds.length
      || !isContinuousLoop(loopCables.map((m) => [m.conn.fromElementId, m.conn.toElementId]))) { status = 'open'; openReason = 'DISCONTINUOUS'; } else status = 'closed';

    const speakerIds = new Set();
    const speakers = [];
    for (const m of members) {
      for (const el of [m.from, m.to]) {
        if (!el || speakerIds.has(el.id) || !SPEAKER_RE.test(elementText(el))) continue;
        speakerIds.add(el.id);
        speakers.push({ elementId: el.id, tag: el.tag, ...resolveElementPower(el) });
      }
    }
    const unknownSpeakers = speakers.filter((s) => s.powerW === null).length;
    const partialW = speakers.reduce((sum, s) => sum + (s.powerW ?? 0), 0);
    const elementIds = [...new Set(members.flatMap((m) => [m.conn.fromElementId, m.conn.toElementId]))];
    const subcircuits = [...new Set(members.map((m) => m.identity.subcircuitId).filter(Boolean))].sort();

    circuits.push({
      circuit,
      network,
      networks,
      status,
      openReason,
      connectionIds,
      elementIds,
      subcircuits,
      outgoingCount: outgoing.length,
      returnCount: returns.length,
      feederCount: feeders.length,
      speakers,
      speakerCount: speakers.length,
      unknownSpeakerCount: unknownSpeakers,
      totalW: speakers.length && unknownSpeakers === 0 ? partialW : null,
      partialW,
      wattageProvenance: speakers.length ? combineProvenance(speakers.map((s) => s.provenance)) : 'UNKNOWN',
    });

    if (status === 'open') {
      const why = {
        NO_RETURN: 'has outgoing cable(s) but no loop-return cable',
        NO_OUTGOING: 'has a loop-return cable but no outgoing cable',
        DISCONTINUOUS: 'outgoing and return cables do not form one continuous loop through a shared head-end',
      }[openReason];
      warnings.push({
        code: 'PAGA_OPEN_LOOP', circuit, message: `PAGA circuit ${circuit} is an open loop: ${why}.`, connectionIds, elementIds,
      });
    }
    if (networks.length > 1) {
      warnings.push({
        code: 'PAGA_NETWORK_MIX', circuit, message: `PAGA circuit ${circuit} mixes networks ${networks.join(' and ')}; Network A and B must stay segregated.`, connectionIds, elementIds,
      });
    }
  }
  const loopCircuits = circuits.filter((c) => c.status !== 'feeder-only');
  return {
    circuits,
    warnings,
    summary: {
      totalCircuits: circuits.length,
      closedLoops: loopCircuits.filter((c) => c.status === 'closed').length,
      openLoops: loopCircuits.filter((c) => c.status === 'open').length,
      networkACount: circuits.filter((c) => c.network === 'A').length,
      networkBCount: circuits.filter((c) => c.network === 'B').length,
    },
  };
}

// ---------------------------------------------------------------------------
// PoE budget analysis
// ---------------------------------------------------------------------------
const POE_SOURCE_TEXT_RE = /switch|panel|injector|midspan/;
const POE_DEVICE_TEXT_RE = /\bcam\b|camera|cctv|phone|voip|access point|\bap\b|wap|wi-?fi|reader|intercom/;
const NOT_A_DEVICE_RE = /switch|server|recorder|nvr/;
const DEFAULT_SWITCH_PORTS = 24;

function poeSourceInfo(el) {
  const text = elementText(el);
  const budget = finiteOrNull(el.metadata?.poeBudgetW);
  const hasPoePort = getDefaultPortsForElement(el).some((p) => p.family === 'POE' && p.direction !== 'in');
  const capable = POE_SOURCE_TEXT_RE.test(text) && (hasPoePort || budget !== null || /poe/.test(text));
  return { capable, budget };
}

function isPoweredDevice(el) {
  const text = elementText(el);
  if (NOT_A_DEVICE_RE.test(text)) return false;
  return getDefaultPortsForElement(el).some((p) => p.family === 'POE' && p.direction !== 'out') || POE_DEVICE_TEXT_RE.test(text);
}

function switchPortCount(el) {
  const declared = finiteOrNull(el.portCount);
  if (declared !== null && declared > 0) return { portCount: Math.floor(declared), provenance: 'sourced' };
  const m = /(\d+)\s*-?\s*port/.exec(elementText(el));
  if (m && Number(m[1]) > 0) return { portCount: Number(m[1]), provenance: 'assumed' };
  return { portCount: DEFAULT_SWITCH_PORTS, provenance: 'assumed' };
}

/**
 * PoE budget analysis for PoE-capable switches / panels and the powered field devices connected to them.
 * `connectedPorts` counts every connection on the switch except links to other PoE sources (uplinks / stacking);
 * a connection is one port. `budgetW` comes from `metadata.poeBudgetW` and is UNKNOWN when absent (never invented).
 * Over-budget is judged on the known draw; unknown device draws are flagged and never counted as 0 W.
 */
export function computePoeBudgetAnalysis(project) {
  const db = project?.db || {};
  const elements = db.elements || [];
  const byId = new Map(elements.map((e) => [e.id, e]));
  const infoById = new Map(elements.map((e) => [e.id, poeSourceInfo(e)]));
  const switches = [];
  const warnings = [];

  for (const sw of elements) {
    const info = infoById.get(sw.id);
    if (!info.capable) continue;
    const { portCount, provenance: portCountProvenance } = switchPortCount(sw);
    const devices = [];
    const seenDevices = new Set();
    let connectedPorts = 0;
    for (const conn of db.connections || []) {
      let otherId = null;
      if (conn.fromElementId === sw.id) otherId = conn.toElementId;
      else if (conn.toElementId === sw.id) otherId = conn.fromElementId;
      else continue;
      if (otherId === sw.id) continue;
      const other = byId.get(otherId);
      if (other && infoById.get(otherId)?.capable) continue; // uplink / stacking
      connectedPorts += 1;
      if (other && isPoweredDevice(other) && !seenDevices.has(other.id)) {
        seenDevices.add(other.id);
        devices.push({
          elementId: other.id, tag: other.tag, connectionId: conn.id, ...resolveElementPower(other),
        });
      }
    }
    const unknownPowerCount = devices.filter((d) => d.powerW === null).length;
    const totalW = devices.reduce((sum, d) => sum + (d.powerW ?? 0), 0);
    const budgetW = info.budget !== null && info.budget >= 0 ? info.budget : null;
    const portsExceeded = connectedPorts > portCount;
    let overBudget = null;
    if (budgetW !== null) {
      if (totalW - budgetW > CARDINAL_EPSILON) overBudget = true;
      else if (unknownPowerCount === 0) overBudget = false;
    }
    const entry = {
      elementId: sw.id,
      tag: sw.tag,
      portCount,
      portCountProvenance,
      connectedPorts,
      poeDeviceCount: devices.length,
      portsExceeded,
      budgetW,
      budgetProvenance: budgetW === null ? 'UNKNOWN' : 'sourced',
      totalW,
      unknownPowerCount,
      drawProvenance: devices.length ? combineProvenance(devices.map((d) => d.provenance)) : 'UNKNOWN',
      overBudget,
      devices,
    };
    switches.push(entry);

    const common = { elementId: sw.id, connectionIds: devices.map((d) => d.connectionId) };
    if (portsExceeded) {
      warnings.push({
        code: 'POE_PORT_EXCEEDED',
        provenance: portCountProvenance,
        message: `${sw.tag}: ${connectedPorts} connected port(s) exceed its ${portCount}-port capacity (${portCountProvenance}).`,
        ...common,
      });
    }
    if (overBudget === true) {
      warnings.push({
        code: 'POE_OVER_BUDGET',
        provenance: 'sourced',
        message: `${sw.tag}: PoE draw of ${totalW} W exceeds its ${budgetW} W budget${unknownPowerCount ? ` (${unknownPowerCount} device(s) with UNKNOWN draw not included)` : ''}.`,
        ...common,
      });
    }
    if (unknownPowerCount) {
      warnings.push({
        code: 'POE_UNKNOWN_POWER',
        provenance: 'UNKNOWN',
        message: `${sw.tag}: ${unknownPowerCount} powered device(s) have UNKNOWN power draw.`,
        ...common,
      });
    }
    if (budgetW === null) {
      warnings.push({
        code: 'POE_BUDGET_UNKNOWN',
        provenance: 'UNKNOWN',
        message: `${sw.tag}: PoE budget is UNKNOWN (set metadata.poeBudgetW); the budget cannot be checked.`,
        ...common,
      });
    }
  }
  return {
    switches,
    warnings,
    summary: {
      totalSwitches: switches.length,
      overBudget: switches.filter((s) => s.overBudget === true).length,
      portsExceeded: switches.filter((s) => s.portsExceeded).length,
      unknownPowerDevices: switches.reduce((sum, s) => sum + s.unknownPowerCount, 0),
      totalDevices: switches.reduce((sum, s) => sum + s.poeDeviceCount, 0),
    },
  };
}

// ---------------------------------------------------------------------------
// OPC cross-reference schedule
// ---------------------------------------------------------------------------
/**
 * One row per cross-sheet connection (derived from deriveCrossSheetOpcs; OPCs are never stored).
 * @returns {{ connectionId, connectionTag, service, medium, fromElementId, fromTag, fromSheetId, fromSheetNo, fromGrid,
 *   toElementId, toTag, toSheetId, toSheetNo, toGrid }[]}
 */
export function buildOpcCrossReference(project) {
  const derived = deriveCrossSheetOpcs(project);
  const tagOf = new Map((project.db.elements || []).map((e) => [e.id, e.tag]));
  const sheetNo = new Map(project.sheets.map((s) => [s.id, s.sheetNo]));
  const pairs = new Map();
  for (const list of Object.values(derived)) {
    for (const opc of list) {
      const pair = pairs.get(opc.connectionId) || {};
      pair[opc.direction] = opc;
      pairs.set(opc.connectionId, pair);
    }
  }
  const rows = [];
  for (const [connectionId, { OUT, IN }] of pairs) {
    if (!OUT || !IN) continue;
    rows.push({
      connectionId,
      connectionTag: OUT.connectionTag,
      service: OUT.service,
      medium: OUT.medium,
      fromElementId: OUT.localElementId,
      fromTag: tagOf.get(OUT.localElementId) ?? OUT.localElementId,
      fromSheetId: OUT.sheetId,
      fromSheetNo: sheetNo.get(OUT.sheetId) ?? OUT.sheetId,
      fromGrid: IN.remoteGridRef,
      toElementId: IN.localElementId,
      toTag: tagOf.get(IN.localElementId) ?? IN.localElementId,
      toSheetId: IN.sheetId,
      toSheetNo: sheetNo.get(IN.sheetId) ?? IN.sheetId,
      toGrid: OUT.remoteGridRef,
    });
  }
  return rows;
}
