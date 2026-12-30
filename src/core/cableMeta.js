// Cable MTO metadata engine. Pure ES module: no DOM, no React, no rounding. Everything here is full precision;
// callers round once, at display / export time (see calculators.js roundUpWhole / roundUpHundredth).
//
// Provenance rule: a cable length is `MTO` (calibrated physicalLengthM, which per the Ultimate MTO contract already
// includes routeAllowanceLength), `ESTIMATED` (a designer-entered metadata.designLengthM) or `UNKNOWN`. UNKNOWN is
// never coerced to 0, and no vendor OD or length is ever invented.

import coreLibrary from '../data/mtoCoreLibrary.json' with { type: 'json' };
import presetSymbols from '../generated/presetSymbols.json' with { type: 'json' };

// ---------------------------------------------------------------------------
// Canonical picklists
// ---------------------------------------------------------------------------
export const ROUTE_CLASSES = Object.freeze(['Telecom', 'ELV', 'Fiber', 'Power', 'Shared']);
export const ARMOUR_TYPES = Object.freeze(['Unarmoured', 'SWA (Steel Wire Armoured)', 'GSWB (Braided)', 'CST (Corrugated Steel Tape)', 'Non-Metallic']);
export const FIRE_RATINGS = Object.freeze(['IEC 60331 Fire Resistant', 'IEC 60332-3 Flame Retardant', 'LSZH', 'PVC', 'Plenum']);
export const VOLTAGE_RATINGS = Object.freeze(['Optical', 'ELV (<50V)', '24VDC', '100V Line', '230VAC', '400VAC']);
export const TERMINATION_TYPES = Object.freeze(
  (coreLibrary.picklists?.terminationPointTypes || []).filter((t) => t.status !== 'retired').map((t) => t.code),
);
export const CABLE_MEDIUMS = Object.freeze(['Fiber Optic', 'Copper UTP/STP', 'Speaker Cable', 'Intercom Cable', 'Power Cable', 'Instrumentation', 'Coax', 'Hybrid']);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
/** Finite number or null. `null` / '' / booleans / non-numeric are "unknown", never 0. */
function finiteOrNull(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

const textOf = (v) => (v === undefined || v === null ? '' : String(v).trim());
const isEmptyValue = (v) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '') || (typeof v === 'number' && !Number.isFinite(v));
const keyOfMaterialId = (id) => String(id ?? '').replace(/^(?:LIB|MTO):/, '');

const CONTAINMENT_RE = /\b(?:tray|ladder|conduit|raceway|duct|trench|trunking|basket)\b/i;

function inferMedium(text) {
  if (/fib(?:er|re)|optic|\bOS[12]\b|\bOM[1-5]\b/i.test(text)) return 'Fiber Optic';
  if (/coax/i.test(text)) return 'Coax';
  if (/intercom|\bhss\b|handset/i.test(text)) return 'Intercom Cable';
  if (/speaker|\bpaga?\b|paging|public address/i.test(text)) return 'Speaker Cable';
  if (/\butp\b|\bstp\b|\bftp\b|cat\s?[56][ae]?\b|ethernet|patch\s*cord|data/i.test(text)) return 'Copper UTP/STP';
  if (/power/i.test(text)) return 'Power Cable';
  if (/sensor|instrument|pids/i.test(text)) return 'Instrumentation';
  return 'Hybrid';
}

const ROUTE_CLASS_BY_MEDIUM = {
  'Fiber Optic': 'Fiber', 'Copper UTP/STP': 'Telecom', Coax: 'Telecom', 'Speaker Cable': 'ELV', 'Intercom Cable': 'ELV', Instrumentation: 'ELV', 'Power Cable': 'Power', Hybrid: 'Shared',
};

const VOLTAGE_BY_MEDIUM = {
  'Fiber Optic': 'Optical', 'Copper UTP/STP': 'ELV (<50V)', Coax: 'ELV (<50V)', 'Speaker Cable': '100V Line', 'Intercom Cable': 'ELV (<50V)', Instrumentation: 'ELV (<50V)',
};

/** "2C x 2.5 mm2" / "2P-12AWG" style conductor spec found in a material name, or ''. Cores only for "<n>C" specs. */
function inferConductorSpec(name) {
  const mm = /(\d+)\s*C\s*x\s*(\d+(?:\.\d+)?)\s*mm2?/i.exec(name);
  if (mm) return { conductorSpec: `${mm[1]}C x ${mm[2]} mm2`, cores: Number(mm[1]) };
  const awg = /(\d+)\s*P\s*-?\s*(\d+)\s*AWG/i.exec(name);
  if (awg) return { conductorSpec: `${awg[1]}P-${awg[2]}AWG`, cores: null };
  return { conductorSpec: '', cores: null };
}

function entryFrom({
  key, name, subsystem = '', medium, routeClass, layer = '', color = '', slackM = 0, wastePct = 0, conductorSpec, cores, fireRating = '', armourType = '', voltageRating,
}) {
  const inferred = inferConductorSpec(name);
  const med = medium || inferMedium(name);
  return {
    key,
    name,
    cableType: name,
    subsystem,
    medium: med,
    routeClass: routeClass || ROUTE_CLASS_BY_MEDIUM[med] || 'Telecom',
    layer,
    color,
    slackM,
    wastePct,
    conductorSpec: conductorSpec ?? inferred.conductorSpec,
    fireRating,
    armourType,
    voltageRating: voltageRating ?? VOLTAGE_BY_MEDIUM[med] ?? '',
    cores: cores === undefined ? inferred.cores : cores,
  };
}

/**
 * Open-standard cable templates (ISO/IEC 11801, IEC 60331 / 60332-3, IEC 60502 families). They name a cable
 * *class* only: no vendor part numbers and NO outer diameters. OD stays unknown until the user enters a datasheet value.
 * slack / waste are planning allowances that mirror the vendored library's comparable entries.
 */
const STANDARD_TEMPLATES = Object.freeze([
  {
    key: 'STD.CBL.FIBER-SM-OS2', name: 'Single-mode Fiber Optic Cable (OS2, ISO/IEC 11801)', subsystem: 'OSP', medium: 'Fiber Optic', layer: 'E-TC-CABL-FOC', color: '#ec4899', slackM: 5, wastePct: 10, fireRating: 'LSZH', armourType: 'Non-Metallic',
  },
  {
    key: 'STD.CBL.FIBER-MM-OM3', name: 'Multimode Fiber Optic Cable (OM3/OM4, ISO/IEC 11801)', subsystem: 'SCS', medium: 'Fiber Optic', layer: 'E-TC-CABL-FOC', color: '#e879f9', slackM: 3, wastePct: 10, fireRating: 'LSZH', armourType: 'Non-Metallic',
  },
  {
    key: 'STD.CBL.UTP-CAT6', name: 'Cat 6 U/UTP 4-pair Cable (ISO/IEC 11801 Class E)', subsystem: 'SCS', medium: 'Copper UTP/STP', layer: 'E-TC-CABL-ISP', color: '#3b82f6', slackM: 3, wastePct: 10, fireRating: 'LSZH', armourType: 'Unarmoured',
  },
  {
    key: 'STD.CBL.STP-CAT6A', name: 'Cat 6A F/UTP 4-pair Cable (ISO/IEC 11801 Class EA)', subsystem: 'SCS', medium: 'Copper UTP/STP', layer: 'E-TC-CABL-ISP', color: '#2563eb', slackM: 3, wastePct: 10, fireRating: 'LSZH', armourType: 'Unarmoured',
  },
  {
    key: 'STD.CBL.COAX-75', name: '75-ohm Coaxial Cable', subsystem: 'RDO', medium: 'Coax', layer: 'E-TC-CABL-COAX', color: '#06b6d4', slackM: 1, wastePct: 5, fireRating: 'LSZH', armourType: 'Unarmoured',
  },
  {
    key: 'STD.CBL.COAX-50', name: '50-ohm Coaxial Cable', subsystem: 'RDO', medium: 'Coax', layer: 'E-TC-CABL-COAX', color: '#0ea5e9', slackM: 1, wastePct: 5, fireRating: 'LSZH', armourType: 'Unarmoured',
  },
  {
    key: 'STD.CBL.SPEAKER-FR', name: 'Fire Resistant Speaker Cable (IEC 60331)', subsystem: 'PAGA', medium: 'Speaker Cable', layer: 'E-PA-CABL-SPKR', color: '#f59e0b', slackM: 1, wastePct: 5, fireRating: 'IEC 60331 Fire Resistant', armourType: 'Unarmoured',
  },
  {
    key: 'STD.CBL.INTERCOM-SCR', name: 'Overall-screened Intercom / Handset Cable', subsystem: 'PAGA', medium: 'Intercom Cable', layer: 'E-TC-CABL-HSS', color: '#06b6d4', slackM: 1, wastePct: 5, fireRating: 'IEC 60332-3 Flame Retardant', armourType: 'Unarmoured',
  },
  {
    key: 'STD.CBL.INSTR-PAIR', name: 'Overall-screened Instrumentation Pair Cable', subsystem: 'MIS', medium: 'Instrumentation', layer: 'E-TC-CABL-INST', color: '#84cc16', slackM: 2, wastePct: 5, fireRating: 'IEC 60332-3 Flame Retardant', armourType: 'Unarmoured',
  },
  {
    key: 'STD.CBL.POWER-LSZH-SWA', name: 'LSZH Armoured Power Cable (IEC 60502)', subsystem: 'MIS', medium: 'Power Cable', layer: 'E-TC-CABL-PWR', color: '#ef4444', slackM: 2, wastePct: 5, fireRating: 'LSZH', armourType: 'SWA (Steel Wire Armoured)',
  },
]);

const isCablePreset = (p) => p?.metadata?.takeoffType === 'path'
  && /\b(?:cables?|patch\s*cord)\b/i.test(p.name || '')
  && !CONTAINMENT_RE.test(p.name || '')
  && !/closure|array/i.test(p.name || '');

/**
 * Cable material catalogue: vendored library path materials (containment excluded), cable preset symbols, the
 * project's custom path / cable materials and the open-standard templates. De-duplicated by `key` (first wins).
 * @param {object[]} [customMaterials]  `project.db.customMaterials`
 * @returns {{ key, name, cableType, subsystem, medium, routeClass, layer, color, slackM, wastePct, conductorSpec,
 *   fireRating, armourType, voltageRating, cores }[]}
 */
export function getCableCatalog(customMaterials = []) {
  const out = new Map();
  const add = (entry) => { if (entry.key && !out.has(entry.key)) out.set(entry.key, entry); };

  for (const m of coreLibrary.materials || []) {
    const mat = m.material || {};
    if (mat.type !== 'path' || m.status === 'retired') continue;
    if (/containment/i.test(mat.category || '') || CONTAINMENT_RE.test(mat.name || '')) continue;
    add(entryFrom({
      key: m.key,
      name: mat.name || m.key,
      subsystem: m.classification?.subsystem || mat.tagPrefix || '',
      layer: mat.layer || '',
      color: mat.color || '',
      slackM: finiteOrNull(mat.slack) ?? 0,
      wastePct: finiteOrNull(mat.waste) ?? 0,
    }));
  }

  for (const p of presetSymbols) {
    if (!isCablePreset(p)) continue;
    const md = p.metadata || {};
    add(entryFrom({
      key: p.id,
      name: p.name,
      subsystem: textOf(md.subsystem),
      layer: textOf(md.layer),
      color: textOf(md.color),
      slackM: finiteOrNull(md.slack) ?? 0,
      wastePct: finiteOrNull(md.waste) ?? 0,
    }));
  }

  for (const cm of Array.isArray(customMaterials) ? customMaterials : []) {
    if (!cm || typeof cm !== 'object') continue;
    const md = cm.metadata && typeof cm.metadata === 'object' ? cm.metadata : {};
    const type = textOf(cm.type || md.takeoffType);
    const name = textOf(cm.name || md.name);
    if (type !== 'path' && !/\bcable\b/i.test(name)) continue;
    if (/containment/i.test(textOf(cm.category || md.category)) || CONTAINMENT_RE.test(name)) continue;
    add(entryFrom({
      key: textOf(cm.libraryKey) || keyOfMaterialId(cm.id),
      name: name || keyOfMaterialId(cm.id),
      subsystem: textOf(cm.subsystem || md.subsystem),
      layer: textOf(cm.layer || md.layer),
      color: textOf(cm.color || md.color),
      slackM: finiteOrNull(cm.slack ?? md.slack) ?? 0,
      wastePct: finiteOrNull(cm.waste ?? md.waste) ?? 0,
    }));
  }

  for (const t of STANDARD_TEMPLATES) add(entryFrom(t));
  return [...out.values()];
}

/**
 * Apply a catalogue cable material to a connection (in place; `conn` is returned for chaining).
 * Writes `conn.medium / cableType / cores / lineColor` and `conn.metadata.{materialKey, subsystem, routeClass,
 * conductorSpec, armourType, fireRating, voltageRating, cadLayer, slackM, wastePct}`. A material value that is empty
 * is never written; an existing non-empty user value (0 included) is kept unless `overwrite === true`.
 */
export function applyCableMaterialToConnection(conn, cableMat, { overwrite = false } = {}) {
  if (!conn || typeof conn !== 'object' || !cableMat || typeof cableMat !== 'object') return conn;
  if (!conn.metadata || typeof conn.metadata !== 'object' || Array.isArray(conn.metadata)) conn.metadata = {};
  const put = (target, field, value) => {
    if (isEmptyValue(value)) return;
    if (overwrite || isEmptyValue(target[field])) target[field] = value;
  };
  put(conn.metadata, 'materialKey', cableMat.key);
  put(conn, 'medium', cableMat.medium);
  put(conn, 'cableType', cableMat.cableType);
  put(conn, 'cores', cableMat.cores);
  put(conn, 'lineColor', cableMat.color);
  put(conn.metadata, 'subsystem', cableMat.subsystem);
  put(conn.metadata, 'routeClass', cableMat.routeClass);
  put(conn.metadata, 'conductorSpec', cableMat.conductorSpec);
  put(conn.metadata, 'armourType', cableMat.armourType);
  put(conn.metadata, 'fireRating', cableMat.fireRating);
  put(conn.metadata, 'voltageRating', cableMat.voltageRating);
  put(conn.metadata, 'cadLayer', cableMat.layer);
  put(conn.metadata, 'slackM', cableMat.slackM);
  put(conn.metadata, 'wastePct', cableMat.wastePct);
  return conn;
}

// ---------------------------------------------------------------------------
// Metrics
// ---------------------------------------------------------------------------
/** Circular cross-section (mm2) of a cable with outer diameter `odMm`; null when the OD is unknown / not positive. */
export function computeCableAreaMm2(odMm) {
  const od = finiteOrNull(odMm);
  return od !== null && od > 0 ? Math.PI * (od / 2) ** 2 : null;
}

/** Route text: MTO containment tags first, then the metadata route tags (array or free text). */
function routeTextOf(conn) {
  const tags = conn?.mtoLink?.containmentTags;
  const fromMto = Array.isArray(tags) ? tags.join(' > ') : '';
  if (fromMto) return fromMto;
  const meta = conn?.metadata?.routeTags;
  return Array.isArray(meta) ? meta.join(' > ') : String(meta || '').trim();
}

/**
 * Full-precision Cable MTO metrics for one connection.
 * takeoffPerRunM = sagLengthM * (1 + wastePct / 100) + slackM; totalTakeoffM = takeoffPerRunM * quantity.
 * @returns {{ quantity: number, odMm: number|null, areaMm2: number|null, slackM: number, wastePct: number,
 *   lengthSource: 'MTO'|'ESTIMATED'|'UNKNOWN', baseLengthM: number|null, allowanceM: number|null,
 *   sagLengthM: number|null, takeoffPerRunM: number|null, totalTakeoffM: number|null, routeText: string }}
 */
export function computeCableMtoMetrics(conn) {
  const meta = conn?.metadata && typeof conn.metadata === 'object' ? conn.metadata : {};
  const rawQty = finiteOrNull(meta.quantity);
  const quantity = rawQty !== null && rawQty > 0 ? rawQty : 1;
  const od = finiteOrNull(conn?.cableOdMm);
  const odMm = od !== null && od > 0 ? od : null;
  const slack = finiteOrNull(meta.slackM);
  const waste = finiteOrNull(meta.wastePct);
  const slackM = slack !== null && slack >= 0 ? slack : 0;
  const wastePct = waste !== null && waste >= 0 ? waste : 0;

  const mtoLength = conn?.mtoLink ? finiteOrNull(conn.mtoLink.physicalLengthM) : null;
  const designLength = finiteOrNull(meta.designLengthM);
  let lengthSource;
  let baseLengthM;
  let allowanceM;
  let sagLengthM;
  if (mtoLength !== null && mtoLength >= 0) {
    lengthSource = 'MTO';
    baseLengthM = mtoLength;
    allowanceM = finiteOrNull(conn.mtoLink.routeAllowanceM) ?? 0;
    sagLengthM = baseLengthM; // physicalValue already includes routeAllowanceLength
  } else if (designLength !== null && designLength >= 0) {
    lengthSource = 'ESTIMATED';
    baseLengthM = designLength;
    allowanceM = finiteOrNull(meta.allowanceLengthM) ?? 0;
    sagLengthM = baseLengthM + allowanceM;
  } else {
    lengthSource = 'UNKNOWN';
    baseLengthM = null;
    allowanceM = finiteOrNull(meta.allowanceLengthM);
    sagLengthM = null;
  }
  const takeoffPerRunM = sagLengthM !== null ? sagLengthM * (1 + wastePct / 100) + slackM : null;
  return {
    quantity,
    odMm,
    areaMm2: computeCableAreaMm2(odMm),
    slackM,
    wastePct,
    lengthSource,
    baseLengthM,
    allowanceM,
    sagLengthM,
    takeoffPerRunM,
    totalTakeoffM: takeoffPerRunM !== null ? takeoffPerRunM * quantity : null,
    routeText: routeTextOf(conn),
  };
}
