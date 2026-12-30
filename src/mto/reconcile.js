// Compare / reconcile a diagram project against a parsed Ultimate MTO. Pure ES module.
//
// compareProjectWithMto never mutates anything. applyReconcileDecisions performs every selected merge inside ONE
// applyTransaction (= one undo step) and only touches `project.db` (plus, when asked, the layout of newly
// added MTO-only devices on one sheet). It never copies or invents MTO XY/Z coordinates or route allowances:
// lengths travel only inside `mtoLink`, exactly as parsed.

import { applyTransaction, RevisionConflictError } from '../core/store.js';
import { NODE_SIZE, paperOf, snap } from '../core/projection.js';
import {
  elementFromMto, connectionFromMto, customMaterialFromMto, isLibraryKey, mergeLibraryRef,
} from './mapping.js';

export const STATUS = Object.freeze({
  MATCHED: 'MATCHED',
  DIAGRAM_ONLY: 'DIAGRAM_ONLY',
  MTO_ONLY: 'MTO_ONLY',
  TAG_CONFLICT: 'TAG_CONFLICT',
  ATTR_DRIFT: 'ATTR_DRIFT',
});
export const ACTIONS = Object.freeze(['acceptMto', 'linkMatch', 'addMtoOnly', 'keepDiagram']);
export const DEVICE_FIELDS = Object.freeze(['tag', 'description', 'subsystem', 'zone']);
export const CONNECTION_FIELDS = Object.freeze(['tag', 'cableType', 'cableOdMm', 'fromTag', 'toTag', 'panelCircuit', 'mtoLengthM']);
const EPS = 1e-9;

const blank = (v) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
const norm = (v) => String(v ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
const normTag = (v) => String(v ?? '').trim().toLowerCase();

const sameDrawing = (link, sha) => !sha || !link?.sourceDrawingSha256 || link.sourceDrawingSha256 === sha;
const linkSourceId = (item, sha) => {
  const link = item.mtoLink;
  if (!link || blank(link.sourceId) || (link.sourceCollection && link.sourceCollection !== 'takeoffs') || !sameDrawing(link, sha)) return '';
  return String(link.sourceId);
};

/** A field differs only when the MTO actually states a value; a blank / null MTO value never overrides the diagram. */
function fieldDiff(field, diagram, mto, numeric) {
  if (blank(mto)) return null;
  if (numeric) {
    if (typeof mto !== 'number' || !Number.isFinite(mto)) return null;
    if (typeof diagram === 'number' && Math.abs(diagram - mto) <= EPS) return null;
    return { field, diagram: typeof diagram === 'number' ? diagram : null, mto };
  }
  if (norm(diagram) === norm(mto)) return null;
  return { field, diagram: blank(diagram) ? '' : String(diagram), mto: String(mto) };
}

/** Pair diagram items with MTO items: by sourceId first, then by normalised tag. Pure; returns pairs + leftovers. */
function matchItems(diagramItems, mtoItems, sha) {
  const pairs = [];
  const conflicts = [];
  const usedD = new Set();
  const usedM = new Set();
  const bySource = new Map();
  for (const d of diagramItems) {
    const sid = linkSourceId(d, sha);
    if (sid) { if (!bySource.has(sid)) bySource.set(sid, []); bySource.get(sid).push(d); }
  }
  const holders = new Map(); // normalised tag -> every diagram item carrying it
  for (const d of diagramItems) {
    const t = normTag(d.tag);
    if (t) { if (!holders.has(t)) holders.set(t, []); holders.get(t).push(d); }
  }

  for (const m of mtoItems) {
    const d = (bySource.get(m.sourceId) || []).find((x) => !usedD.has(x.id));
    if (!d) continue;
    usedD.add(d.id); usedM.add(m.sourceId);
    const t = normTag(m.tag);
    const others = t && t !== normTag(d.tag) ? (holders.get(t) || []).filter((x) => x.id !== d.id) : [];
    if (others.length) conflicts.push({ m, d, by: 'sourceId', conflictWith: others.map((x) => x.id) });
    else pairs.push({ m, d, by: 'sourceId' });
  }
  for (const m of mtoItems) {
    if (usedM.has(m.sourceId)) continue;
    const t = normTag(m.tag);
    if (!t) continue;
    const all = holders.get(t) || [];
    if (!all.length) continue;
    const free = all.filter((x) => !usedD.has(x.id));
    if (free.length === 1) {
      const [d] = free;
      const owner = linkSourceId(d, sha);
      if (owner && owner !== m.sourceId) {
        usedM.add(m.sourceId); usedD.add(d.id);
        conflicts.push({ m, d, by: 'tag', conflictWith: [d.id] });
      } else {
        usedM.add(m.sourceId); usedD.add(d.id);
        pairs.push({ m, d, by: 'tag' });
      }
    } else {
      // ambiguous (several free holders) or the tag is already taken by an item matched to another MTO record
      usedM.add(m.sourceId);
      conflicts.push({
        m, d: null, by: 'tag', conflictWith: all.map((x) => x.id),
      });
    }
  }
  return {
    pairs, conflicts, usedD, usedM,
  };
}

function makeRow(kind, status, extra) {
  const base = {
    kind, status, matchedBy: '', diagramId: '', diagramTag: '', mtoSourceId: '', mtoTag: '', diffs: [], conflictWith: [], needsLink: false, actions: ['keepDiagram'], defaultAction: 'keepDiagram', mto: null,
  };
  const row = { ...base, ...extra };
  row.key = `${kind === 'device' ? 'dev' : 'con'}|${row.diagramId}|${row.mtoSourceId}`;
  return row;
}

function actionsFor(status, needsLink) {
  switch (status) {
    case STATUS.MTO_ONLY: return ['addMtoOnly', 'keepDiagram'];
    case STATUS.ATTR_DRIFT: return needsLink ? ['acceptMto', 'linkMatch', 'keepDiagram'] : ['acceptMto', 'keepDiagram'];
    case STATUS.MATCHED: return needsLink ? ['linkMatch', 'keepDiagram'] : ['keepDiagram'];
    default: return ['keepDiagram'];
  }
}

function classify(kind, pair, diffs, conflict) {
  const { m, d, by } = pair;
  const needsLink = !!d && !linkSourceId(d, '');
  const status = conflict ? STATUS.TAG_CONFLICT : diffs.length ? STATUS.ATTR_DRIFT : STATUS.MATCHED;
  const actions = actionsFor(status, needsLink);
  return makeRow(kind, status, {
    matchedBy: by,
    diagramId: d?.id ?? '',
    diagramTag: d?.tag ?? '',
    mtoSourceId: m.sourceId,
    mtoTag: m.tag || '',
    diffs,
    conflictWith: conflict ? pair.conflictWith : [],
    needsLink,
    actions,
    defaultAction: actions[0],
    mto: m,
  });
}

const countBy = (rows) => {
  const out = Object.fromEntries(Object.keys(STATUS).map((k) => [k, 0]));
  for (const r of rows) out[r.status] += 1;
  return out;
};

/**
 * Diff the diagram's devices and connections against a parsed MTO.
 * @param {object} project  hybrid-v2 project
 * @param {object} parsedMto  `parsed` from parseMtoProject (a `{ parsed }` wrapper is accepted too)
 * @returns {{ summary: object, devices: object[], connections: object[], warnings: string[], projectRevision: number, mto: object }}
 */
export function compareProjectWithMto(project, parsedMto) {
  const mto = parsedMto?.parsed ?? parsedMto;
  if (!mto || !Array.isArray(mto.elements) || !Array.isArray(mto.connections)) throw new TypeError('compareProjectWithMto: a parsed MTO (from parseMtoProject) is required.');
  const warnings = [];
  const sha = mto.source?.sourceDrawingSha256 || '';
  const { db } = project;
  if (mto.uncalibrated) warnings.push('MTO is UNCALIBRATED: MTO lengths are null and are never compared or imported.');
  const incomingRef = mto.libraryRef;
  if (incomingRef && db.libraryRef) {
    const { warning } = mergeLibraryRef(db.libraryRef, incomingRef);
    if (warning) warnings.push(warning);
  }

  // ---- devices ---------------------------------------------------------------------------------------------
  const dm = matchItems(db.elements, mto.elements, sha);
  const deviceRows = [];
  const deviceResults = [...dm.pairs.map((p) => ({ ...p, conflict: false })), ...dm.conflicts.map((p) => ({ ...p, conflict: true }))];
  const deviceOrder = new Map(mto.elements.map((e, i) => [e.sourceId, i]));
  deviceResults.sort((a, b) => deviceOrder.get(a.m.sourceId) - deviceOrder.get(b.m.sourceId));
  for (const r of deviceResults) {
    const diffs = [];
    if (r.d) {
      const push = (x) => { if (x) diffs.push(x); };
      push(fieldDiff('tag', r.d.tag, r.m.tag));
      push(fieldDiff('description', r.d.description, r.m.description));
      push(fieldDiff('subsystem', r.d.subsystem, r.m.subsystem));
      push(fieldDiff('zone', r.d.metadata?.zone ?? '', r.m.zone));
    }
    deviceRows.push(classify('device', r, diffs, r.conflict));
  }
  for (const m of mto.elements) {
    if (!dm.usedM.has(m.sourceId)) {
      deviceRows.push(makeRow('device', STATUS.MTO_ONLY, {
        mtoSourceId: m.sourceId, mtoTag: m.tag || '', actions: actionsFor(STATUS.MTO_ONLY), defaultAction: 'addMtoOnly', mto: m,
      }));
    }
  }
  for (const d of db.elements) {
    if (!dm.usedD.has(d.id) && !deviceRows.some((r) => r.status === STATUS.TAG_CONFLICT && r.conflictWith.includes(d.id))) {
      deviceRows.push(makeRow('device', STATUS.DIAGRAM_ONLY, { diagramId: d.id, diagramTag: d.tag }));
    }
  }

  // ---- connections -----------------------------------------------------------------------------------------
  const tagOfEl = new Map(db.elements.map((e) => [e.id, e.tag]));
  const cm = matchItems(db.connections, mto.connections, sha);
  const connResults = [...cm.pairs.map((p) => ({ ...p, conflict: false })), ...cm.conflicts.map((p) => ({ ...p, conflict: true }))];
  const connOrder = new Map(mto.connections.map((e, i) => [e.sourceId, i]));
  connResults.sort((a, b) => connOrder.get(a.m.sourceId) - connOrder.get(b.m.sourceId));
  const connectionRows = [];
  for (const r of connResults) {
    const diffs = [];
    if (r.d) {
      const push = (x) => { if (x) diffs.push(x); };
      push(fieldDiff('tag', r.d.tag, r.m.tag));
      push(fieldDiff('cableType', r.d.cableType, r.m.cableType));
      push(fieldDiff('cableOdMm', r.d.cableOdMm, r.m.cableOdMm, true));
      push(fieldDiff('fromTag', tagOfEl.get(r.d.fromElementId) ?? '', r.m.fromTag));
      push(fieldDiff('toTag', tagOfEl.get(r.d.toElementId) ?? '', r.m.toTag));
      push(fieldDiff('panelCircuit', r.d.panelCircuit, r.m.panelCircuit));
      if (r.d.mtoLink) push(fieldDiff('mtoLengthM', r.d.mtoLink.physicalLengthM ?? null, r.m.physicalLengthM, true));
    }
    connectionRows.push(classify('connection', r, diffs, r.conflict));
  }
  for (const m of mto.connections) {
    if (!cm.usedM.has(m.sourceId)) {
      connectionRows.push(makeRow('connection', STATUS.MTO_ONLY, {
        mtoSourceId: m.sourceId, mtoTag: m.tag || '', actions: actionsFor(STATUS.MTO_ONLY), defaultAction: 'addMtoOnly', mto: m,
      }));
    }
  }
  for (const c of db.connections) {
    if (!cm.usedD.has(c.id) && !connectionRows.some((r) => r.status === STATUS.TAG_CONFLICT && r.conflictWith.includes(c.id))) {
      connectionRows.push(makeRow('connection', STATUS.DIAGRAM_ONLY, { diagramId: c.id, diagramTag: c.tag }));
    }
  }

  const summary = {
    devices: countBy(deviceRows),
    connections: countBy(connectionRows),
    total: { devices: deviceRows.length, connections: connectionRows.length },
    mtoUncalibrated: !!mto.uncalibrated,
  };
  return {
    summary,
    devices: deviceRows,
    connections: connectionRows,
    warnings,
    projectRevision: db.revision,
    mto: {
      source: structuredClone(mto.source || {}), libraryRef: mto.libraryRef ? structuredClone(mto.libraryRef) : null, materials: structuredClone(mto.materials || []),
    },
  };
}

// ---------------------------------------------------------------------------
// Apply
// ---------------------------------------------------------------------------
function uniqueIn(used, base) {
  let id = base;
  for (let n = 2; used.has(id); n += 1) id = `${base}-${n}`;
  used.add(id);
  return id;
}

function normaliseSelections(selections) {
  if (Array.isArray(selections)) return selections;
  if (selections && typeof selections === 'object') return Object.entries(selections).map(([key, action]) => ({ key, action }));
  return [];
}

/**
 * Apply the user's decisions in ONE transaction (one undo step; `db.revision` + 1).
 * @param {object} project
 * @param {object} diff  result of compareProjectWithMto for this exact project revision
 * @param {{ key: string, action: 'acceptMto'|'linkMatch'|'addMtoOnly'|'keepDiagram', fields?: string[] }[]|Record<string,string>} selections
 * @param {{ expectedRevision?: number, placeNewOnSheetId?: string|null }} [options]
 * @returns {{ project: object, changed: boolean, applied: object[], skipped: object[], kept: string[], warnings: string[] }}
 *   When nothing could be applied the input project is returned unchanged (no revision bump, no undo step).
 */
export function applyReconcileDecisions(project, diff, selections, { expectedRevision = diff?.projectRevision, placeNewOnSheetId = null } = {}) {
  if (!diff || !Array.isArray(diff.devices) || !Array.isArray(diff.connections)) throw new TypeError('applyReconcileDecisions: a diff from compareProjectWithMto is required.');
  if (Number.isInteger(diff.projectRevision) && diff.projectRevision !== project.db.revision) throw new RevisionConflictError(diff.projectRevision, project.db.revision);
  if (placeNewOnSheetId && !project.sheets.some((s) => s.id === placeNewOnSheetId)) throw new RangeError(`Unknown sheet "${placeNewOnSheetId}".`);

  const rows = new Map([...diff.devices, ...diff.connections].map((r) => [r.key, r]));
  const chosen = normaliseSelections(selections);
  const applied = [];
  const skipped = [];
  const kept = [];
  const warnings = [];
  const skip = (key, reason) => skipped.push({ key, reason });

  // validate selections up front (stable order: devices before connections, then input order)
  const plan = [];
  const seen = new Set();
  for (const sel of chosen) {
    const row = rows.get(sel?.key);
    if (!row) { skip(sel?.key ?? '', 'Unknown row (the diff does not contain it).'); continue; }
    if (seen.has(row.key)) { skip(row.key, 'Selected more than once; first selection wins.'); continue; }
    seen.add(row.key);
    if (!ACTIONS.includes(sel.action)) { skip(row.key, `Unknown action "${sel.action}".`); continue; }
    if (sel.action === 'keepDiagram') { kept.push(row.key); continue; }
    if (!row.actions.includes(sel.action)) { skip(row.key, `Action "${sel.action}" is not available for a ${row.status} row.`); continue; }
    plan.push({ row, action: sel.action, fields: Array.isArray(sel.fields) ? sel.fields : null });
  }
  plan.sort((a, b) => (a.row.kind === b.row.kind ? 0 : a.row.kind === 'device' ? -1 : 1));

  const next = applyTransaction(project, (draft) => {
    const { db } = draft;
    const elById = new Map(db.elements.map((e) => [e.id, e]));
    const connById = new Map(db.connections.map((c) => [c.id, c]));
    const usedElIds = new Set(elById.keys());
    const usedConnIds = new Set(connById.keys());
    const mtoToDiagram = new Map(); // MTO point sourceId -> diagram element id
    for (const r of diff.devices) if (r.diagramId && r.mtoSourceId && r.status !== STATUS.TAG_CONFLICT && elById.has(r.diagramId)) mtoToDiagram.set(r.mtoSourceId, r.diagramId);
    const customIds = new Set(db.customMaterials.map((m) => m.id));
    const materialByKey = new Map((diff.mto?.materials || []).map((m) => [m.key, m]));

    const sheet = placeNewOnSheetId ? draft.sheets.find((s) => s.id === placeNewOnSheetId) : null;
    let place = null;
    if (sheet) {
      const paper = paperOf(sheet.paperSize);
      const cols = Math.max(1, Math.floor((paper.w - 160 + 40) / (NODE_SIZE.w + 40)));
      let bottom = 0;
      for (const l of Object.values(sheet.elementLayouts)) bottom = Math.max(bottom, (l.y ?? 0) + (l.height ?? NODE_SIZE.h));
      for (const l of Object.values(sheet.zoneLayouts)) bottom = Math.max(bottom, (l.y ?? 0) + (l.h ?? 0));
      const startY = snap(bottom ? bottom + 80 : 80);
      let n = 0;
      place = (id) => {
        sheet.elementLayouts[id] = {
          x: snap(80 + (n % cols) * (NODE_SIZE.w + 40)), y: snap(startY + Math.floor(n / cols) * (NODE_SIZE.h + 30)), scale: 1, _extra: {},
        };
        n += 1;
      };
    }

    const applyFields = (kind, item, row, fields) => {
      const wanted = new Set(fields ?? row.diffs.map((d) => d.field));
      const done = [];
      for (const diffItem of row.diffs) {
        if (!wanted.has(diffItem.field)) continue;
        const v = diffItem.mto;
        switch (diffItem.field) {
          case 'tag': item.tag = String(v); break;
          case 'description': item.description = String(v); break;
          case 'subsystem': item.subsystem = String(v); break;
          case 'zone': item.metadata = { ...item.metadata, zone: String(v) }; break;
          case 'cableType': item.cableType = String(v); break;
          case 'cableOdMm': item.cableOdMm = v; break; // full precision; rounding happens only at export
          case 'panelCircuit': item.panelCircuit = String(v); break;
          case 'fromTag': case 'toTag': {
            const sourceEnd = diffItem.field === 'fromTag' ? row.mto.fromSourceId : row.mto.toSourceId;
            const target = mtoToDiagram.get(sourceEnd);
            if (!target) { warnings.push(`Connection ${row.key}: ${diffItem.field} "${v}" has no matching diagram device; endpoint left unchanged.`); continue; }
            item[diffItem.field === 'fromTag' ? 'fromElementId' : 'toElementId'] = target;
            if (item.fromPortId && diffItem.field === 'fromTag') item.fromPortId = null;
            if (item.toPortId && diffItem.field === 'toTag') item.toPortId = null;
            break;
          }
          case 'mtoLengthM': break; // carried by the mtoLink refresh below
          default: continue;
        }
        done.push(diffItem.field);
      }
      return done;
    };

    for (const { row, action, fields } of plan) {
      if (row.status === STATUS.TAG_CONFLICT) { skip(row.key, 'TAG_CONFLICT rows must be resolved by renaming one side; nothing was changed.'); continue; }
      const store = row.kind === 'device' ? elById : connById;
      if (action === 'addMtoOnly') {
        if (row.kind === 'device') {
          const el = elementFromMto(row.mto, uniqueIn(usedElIds, row.mto.sourceId));
          db.elements.push(el); elById.set(el.id, el);
          mtoToDiagram.set(row.mto.sourceId, el.id);
          const key = row.mto.materialKey;
          const material = materialByKey.get(key);
          if (key && material && !isLibraryKey(key) && !customIds.has(`MTO:${key}`)) { db.customMaterials.push(customMaterialFromMto(material)); customIds.add(`MTO:${key}`); }
          if (place) place(el.id);
          applied.push({ key: row.key, action, id: el.id });
        } else {
          const from = mtoToDiagram.get(row.mto.fromSourceId);
          const to = mtoToDiagram.get(row.mto.toSourceId);
          if (!from || !to) { skip(row.key, 'An endpoint device is not in the diagram; add or link the device first.'); continue; }
          const conn = connectionFromMto(row.mto, from, to, uniqueIn(usedConnIds, row.mto.sourceId));
          db.connections.push(conn); connById.set(conn.id, conn);
          applied.push({ key: row.key, action, id: conn.id });
        }
        continue;
      }
      const item = store.get(row.diagramId);
      if (!item) { skip(row.key, 'The diagram item no longer exists.'); continue; }
      if (action === 'linkMatch') {
        if (!item.mtoLink) item.mtoLink = structuredClone(row.mto.mtoLink);
        applied.push({ key: row.key, action, id: item.id });
      } else { // acceptMto
        const done = applyFields(row.kind, item, row, fields);
        const refreshLink = !item.mtoLink || row.kind === 'device' || !fields || fields.includes('mtoLengthM');
        if (refreshLink) item.mtoLink = structuredClone(row.mto.mtoLink);
        applied.push({
          key: row.key, action, id: item.id, fields: done,
        });
      }
    }

    if (applied.length) {
      const merged = mergeLibraryRef(db.libraryRef, diff.mto?.libraryRef);
      db.libraryRef = merged.libraryRef;
      if (merged.warning) warnings.push(merged.warning);
    }
  }, { expectedRevision });

  if (!applied.length) return {
    project, changed: false, applied, skipped, kept, warnings,
  };
  return {
    project: next, changed: true, applied, skipped, kept, warnings,
  };
}
