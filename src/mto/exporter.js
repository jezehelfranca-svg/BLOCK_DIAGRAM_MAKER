// Exporters for the MTO bridge. Pure ES module: returns strings / plain objects, never touches the DOM.

import coreLibrary from '../data/mtoCoreLibrary.json' with { type: 'json' };
import contractMeta from '../data/mtoContractMeta.json' with { type: 'json' };

export const D24_HEADERS = Object.freeze([...contractMeta.d24CableScheduleHeaders]);
const EPS = contractMeta.cardinalRounding?.epsilon ?? 1e-9;

// Control-character-aware formula injection guard: leading whitespace / control chars / BOM may precede the trigger.
const FORMULA_START = /^[\s\u0000-\u001F﻿]*[=+\-@\t\r]/;
const NEEDS_QUOTES = /[",\r\n\u0000-\u001F]|^\s|\s$/;

/** RFC 4180 field with formula-injection neutralisation (`'` prefix, the spreadsheet "text" marker). */
export function csvField(value) {
  let v = value === undefined || value === null ? '' : String(value);
  if (FORMULA_START.test(v)) v = `'${v}`;
  return NEEDS_QUOTES.test(v) ? `"${v.replaceAll('"', '""')}"` : v;
}

/** Cardinal rounding: round UP once, at export, to hundredths. Stored values are never rounded. */
export const ceilHundredths = (v) => Math.ceil(v * 100 - EPS) / 100;

const odCell = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? String(ceilHundredths(v)) : '');

function routeCell(c) {
  const tags = c.mtoLink?.containmentTags;
  if (Array.isArray(tags) && tags.length) return tags.join(' > ');
  const meta = c.metadata?.routeTags;
  if (Array.isArray(meta) && meta.length) return meta.join(' > ');
  if (typeof meta === 'string' && meta.trim()) return meta.trim();
  return ''; // AutoRoute
}

/**
 * D-024 / D-025 Cable Schedule CSV. One row per connection, CRLF separated, no trailing newline.
 * Unknown OD is blank (never "0"); an empty Route means AutoRoute.
 */
export function exportD24CableScheduleCsv(project) {
  const { db } = project;
  const tagOf = new Map(db.elements.map((e) => [e.id, e.tag]));
  const rows = db.connections.map((c) => {
    const qty = Number(c.metadata?.quantity);
    return [
      c.tag || c.id,
      tagOf.get(c.fromElementId) ?? c.fromElementId,
      tagOf.get(c.toElementId) ?? c.toElementId,
      c.cableType,
      odCell(c.cableOdMm),
      routeCell(c),
      Number.isFinite(qty) && qty > 0 ? qty : 1,
    ].map(csvField).join(',');
  });
  return [D24_HEADERS.map(csvField).join(','), ...rows].join('\r\n');
}

const libraryByKey = new Map((coreLibrary.materials || []).map((m) => [m.key, m]));
const keyOfMaterialId = (id) => String(id ?? '').replace(/^(?:LIB|MTO):/, '');

// Cable engineering metadata carried through the seed. Only fields the user actually set are emitted, and the
// seed never carries a length: designLengthM is a designer estimate, not a measurement, so it stays out.
const CABLE_META_FIELDS = ['subsystem', 'routeClass', 'conductorSpec', 'armourType', 'fireRating', 'voltageRating', 'cadLayer', 'terminationFrom', 'terminationTo', 'wbsCode', 'remarks'];
const CABLE_META_NUMBERS = ['quantity', 'slackM', 'wastePct'];

function cableMetaOf(c) {
  const md = c.metadata && typeof c.metadata === 'object' ? c.metadata : {};
  const out = {};
  for (const k of CABLE_META_FIELDS) if (typeof md[k] === 'string' && md[k].trim()) out[k] = md[k];
  for (const k of CABLE_META_NUMBERS) if (typeof md[k] === 'number' && Number.isFinite(md[k])) out[k] = md[k];
  return out;
}

/**
 * Logical-only MTO seed: devices, cables and materials with NO coordinates and NO lengths. Importing it into
 * Ultimate MTO therefore starts uncalibrated; the drafter places and measures in the MTO app.
 */
export function buildMtoLogicalSeed(project) {
  const { db } = project;
  const tagOf = new Map(db.elements.map((e) => [e.id, e.tag]));
  const custom = new Map(db.customMaterials.map((m) => [m.libraryKey || keyOfMaterialId(m.id), m]));
  const keys = new Set();
  const keyOfElement = (e) => e.metadata?.materialKey || keyOfMaterialId(e.materialId || e.presetId);
  for (const e of db.elements) { const k = keyOfElement(e); if (k) keys.add(k); }
  for (const c of db.connections) if (c.metadata?.materialKey) keys.add(c.metadata.materialKey);

  const materials = [...keys].sort().map((key) => {
    const lib = libraryByKey.get(key)?.material;
    const cm = custom.get(key);
    const md = cm?.metadata || {};
    const out = {
      key,
      name: lib?.name || cm?.name || key,
      type: lib?.type || md.takeoffType || 'point',
      unit: lib?.unit || md.unit || '',
      color: lib?.color || md.color || '',
    };
    const slack = lib?.slack ?? md.slack;
    const waste = lib?.waste ?? md.waste;
    if (slack !== undefined) out.slack = slack;
    if (waste !== undefined) out.waste = waste;
    return out;
  });

  const zoneLabels = [...db.zones.map((z) => z.label), ...db.elements.map((e) => e.metadata?.zone)].map((z) => String(z ?? '').trim()).filter(Boolean);
  return {
    kind: 'block-diagram-mto-seed',
    calibrated: false,
    calibration: { pixelsPerUnit: 0, unit: 'px' },
    projectZones: [...new Set(zoneLabels)],
    materials,
    elements: db.elements.map((e) => ({
      id: e.id,
      tag: e.tag,
      materialKey: keyOfElement(e),
      description: e.description,
      subsystem: e.subsystem,
      zone: e.metadata?.zone ?? '',
      quantity: e.quantity,
      cableEntryElevation: e.mtoLink?.elevationLabel || '',
      elevationM: e.elevationM ?? null,
    })),
    cables: db.connections.map((c) => ({
      id: c.id,
      tag: c.tag || c.id,
      from: c.fromElementId,
      to: c.toElementId,
      fromTag: tagOf.get(c.fromElementId) ?? '',
      toTag: tagOf.get(c.toElementId) ?? '',
      materialKey: c.metadata?.materialKey ?? '',
      medium: c.medium ?? '',
      service: c.service ?? '',
      cableType: c.cableType,
      cableOdMm: c.cableOdMm ?? null,
      cores: c.cores ?? null,
      panelCircuit: c.panelCircuit,
      subcircuitId: c.subcircuitId,
      loopReturn: c.loopReturn === true,
      containmentTags: Array.isArray(c.mtoLink?.containmentTags) ? [...c.mtoLink.containmentTags] : [],
      ...cableMetaOf(c),
    })),
    tagConvention: db.tagConvention ? structuredClone(db.tagConvention) : null,
    libraryRef: db.libraryRef ? structuredClone(db.libraryRef) : null,
  };
}

export const exportMtoLogicalSeedJson = (project) => JSON.stringify(buildMtoLogicalSeed(project), null, 2);
