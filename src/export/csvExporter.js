// Hardened CSV exporters. Pure ES module: returns strings, never touches the DOM.
//
// * RFC 4180 quoting, CRLF row separators, no trailing newline (same convention as the D-024 exporter).
// * Formula-injection neutralisation that still fires after leading whitespace / control characters / BOM.
// * Cardinal rounding: stored values are full precision; each exported number is rounded UP once, here.
//   Unknown values are the literal `UNKNOWN`, never 0.

import { exportD24CableScheduleCsv, ceilHundredths } from '../mto/exporter.js';
import {
  roundUpWhole, computeBoqSummary, buildOpcCrossReference,
} from '../core/calculators.js';
import { computeGridRef } from '../core/projection.js';

export { exportD24CableScheduleCsv };

export const UNKNOWN = 'UNKNOWN';

// A cell is dangerous when, ignoring leading whitespace / C0 controls / BOM, it starts with = + - @ (or TAB / CR).
const FORMULA_START = /^[\s\u0000-\u001F﻿]*[=+\-@\t\r]/;
const NEEDS_QUOTES = /[",\r\n\u0000-\u001F]|^\s|\s$/;

/**
 * One CSV field: formula starts get a leading `'` (the spreadsheet "text" marker), then RFC 4180 quoting.
 * Finite numbers are plain digits and are written as-is.
 */
export function sanitizeCsvCell(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  let v = value === undefined || value === null ? '' : String(value);
  if (FORMULA_START.test(v)) v = `'${v}`;
  return NEEDS_QUOTES.test(v) ? `"${v.replaceAll('"', '""')}"` : v;
}

const toCsv = (header, rows) => [header, ...rows].map((row) => row.map(sanitizeCsvCell).join(',')).join('\r\n');

const tagIndex = (project) => new Map(project.db.elements.map((e) => [e.id, e.tag]));

/** Sheets (in order) that draw each element: elementId -> [{ sheet, layout }]. */
function placements(project) {
  const map = new Map();
  for (const sheet of project.sheets) {
    for (const [id, layout] of Object.entries(sheet.elementLayouts || {})) {
      if (!map.has(id)) map.set(id, []);
      map.get(id).push({ sheet, layout });
    }
  }
  return map;
}

const gridOf = ({ sheet, layout }) => computeGridRef(
  (Number(layout.x) || 0) + (Number(layout.width) || 180) / 2,
  (Number(layout.y) || 0) + (Number(layout.height) || 110) / 2,
  sheet.paperSize,
);

// ---------------------------------------------------------------------------
// Equipment Register
// ---------------------------------------------------------------------------
export const EQUIPMENT_HEADERS = Object.freeze(['Tag', 'Description', 'Device Type', 'Subsystem', 'Category', 'Material ID', 'Qty', 'Status', 'CAD Layer', 'Sheet', 'Grid Ref', 'Source Reference']);

/** Equipment Register rows (cells are raw values; `exportEquipmentCsv` sanitises them). Quantity is rounded up once, here. */
export function buildEquipmentRows(project) {
  const where = placements(project);
  return project.db.elements.map((e) => {
    const placed = where.get(e.id) || [];
    const qty = roundUpWhole(typeof e.quantity === 'number' ? e.quantity : Number(e.quantity));
    return [
      e.tag || e.id,
      e.description,
      e.deviceType,
      e.subsystem,
      e.category,
      e.materialId || e.presetId,
      qty === null ? UNKNOWN : qty,
      e.status,
      e.layer,
      placed.length ? placed.map((p) => p.sheet.sheetNo).join(' / ') : 'UNPLACED',
      placed.length ? placed.map(gridOf).join(' / ') : '',
      e.sourceRef,
    ];
  });
}

/** Equipment Register CSV: one row per DB element. */
export const exportEquipmentCsv = (project) => toCsv([...EQUIPMENT_HEADERS], buildEquipmentRows(project));

// ---------------------------------------------------------------------------
// Cable & Circuit Schedule
// ---------------------------------------------------------------------------
export const CABLE_HEADERS = Object.freeze(['Cable No.', 'From', 'To', 'From Port', 'To Port', 'Medium', 'Service', 'Cable Type', 'OD (mm)', 'Cores', 'Panel Circuit', 'Subcircuit', 'Loop Return', 'Status', 'MTO Length (m)']);

const FINITE = (v) => typeof v === 'number' && Number.isFinite(v);

/** Cable & Circuit rows. `MTO Length (m)` is a whole number rounded up once, or the literal UNKNOWN. */
export function buildCableRows(project) {
  const tags = tagIndex(project);
  return project.db.connections.map((c) => {
    const length = c.mtoLink && FINITE(c.mtoLink.physicalLengthM) && c.mtoLink.physicalLengthM >= 0 ? roundUpWhole(c.mtoLink.physicalLengthM) : null;
    return [
      c.tag || c.id,
      tags.get(c.fromElementId) ?? c.fromElementId,
      tags.get(c.toElementId) ?? c.toElementId,
      c.fromPortId ?? '',
      c.toPortId ?? '',
      c.medium,
      c.service,
      c.cableType,
      FINITE(c.cableOdMm) && c.cableOdMm > 0 ? ceilHundredths(c.cableOdMm) : '',
      FINITE(c.cores) ? roundUpWhole(c.cores) : '',
      c.panelCircuit,
      c.subcircuitId,
      c.loopReturn ? 'Yes' : 'No',
      c.status,
      length === null ? UNKNOWN : length,
    ];
  });
}

/** Cable & Circuit Schedule CSV: one row per connection. */
export const exportCableScheduleCsv = (project) => toCsv([...CABLE_HEADERS], buildCableRows(project));

// ---------------------------------------------------------------------------
// OPC cross-reference
// ---------------------------------------------------------------------------
export const OPC_HEADERS = Object.freeze(['Cable No.', 'Service', 'Medium', 'From', 'From Sheet', 'From Grid', 'To', 'To Sheet', 'To Grid']);

/** Derived Off-Page Connector cross-reference: one row per cable that crosses sheets. */
export function exportOpcScheduleCsv(project) {
  const rows = buildOpcCrossReference(project).map((r) => [
    r.connectionTag || r.connectionId, r.service, r.medium, r.fromTag, r.fromSheetNo, r.fromGrid, r.toTag, r.toSheetNo, r.toGrid,
  ]);
  return toCsv([...OPC_HEADERS], rows);
}

// ---------------------------------------------------------------------------
// BOQ roll-up
// ---------------------------------------------------------------------------
export const BOQ_HEADERS = Object.freeze(['Type', 'Item', 'Description', 'Subsystem', 'Quantity', 'Unit', 'Status']);

/** BOQ roll-up: counts and lengths summed at full precision, rounded up once per line. UNKNOWN lengths stay UNKNOWN. */
export function exportBoqCsv(project) {
  const boq = computeBoqSummary(project);
  const rows = [
    ...boq.elements.map((l) => ['Equipment', l.key, l.description, l.subsystem, l.quantity ?? UNKNOWN, 'ea', l.quantity === null ? UNKNOWN : 'KNOWN']),
    ...boq.cables.map((l) => ['Cable', l.key, `${l.cableCount} cable(s)`, '', l.lengthM ?? UNKNOWN, 'm', l.status]),
    ['Total', 'Equipment', '', '', boq.totalElementQuantity, 'ea', 'KNOWN'],
    ['Total', 'Cable', '', '', boq.totalLengthM ?? UNKNOWN, 'm', boq.totalLengthM === null ? UNKNOWN : 'KNOWN'],
  ];
  return toCsv([...BOQ_HEADERS], rows);
}
