// Unified material catalogue: BOQ preset symbols + MTO core library + project custom materials.
import presetSymbols from '../generated/presetSymbols.json' with { type: 'json' };
import coreLibrary from '../data/mtoCoreLibrary.json' with { type: 'json' };

export const LIBRARY_ID_PREFIX = 'LIB:';

export class LibraryRefusedError extends Error {
  constructor(code, message) { super(message); this.name = 'LibraryRefusedError'; this.code = code; }
}

const str = (v) => (v === undefined || v === null ? '' : String(v));
const isEmpty = (v) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '');

function subsystemResolver(library) {
  const map = new Map();
  for (const s of library?.picklists?.subsystems || []) {
    map.set(s.code.toUpperCase(), s.code);
    for (const alias of s.aliases || []) map.set(String(alias).toUpperCase(), s.code);
  }
  return (value) => { const raw = str(value).trim(); return map.get(raw.toUpperCase()) || raw; };
}

function searchText(entry) {
  return [entry.id, entry.name, entry.description, entry.subsystem, entry.subsystemRaw, entry.category, entry.boq, entry.libraryKey, entry.tagPrefix, ...(entry.matchNames || [])]
    .filter(Boolean).join(' ').toLowerCase();
}

/**
 * Build the merged catalogue. Built-in ids (presets, library) always win over a colliding custom id;
 * the collision is reported in `warnings` rather than silently shadowing.
 * @param {object[]} [customMaterials]  project.db.customMaterials
 * @param {{ presets?: object[], library?: object }} [sources]  injectable for tests
 * @returns {{ entries: object[], byId: Map<string, object>, picklists: object, mountingElevations: object[], libraryRef: {libraryId: string, revision: number}, warnings: string[] }}
 */
export function buildUnifiedCatalog(customMaterials = [], sources = {}) {
  const presets = sources.presets || presetSymbols;
  const library = sources.library || coreLibrary;
  const canon = subsystemResolver(library);
  const entries = [];
  const byId = new Map();
  const warnings = [];
  const add = (entry) => {
    if (byId.has(entry.id)) { warnings.push(`Catalogue id "${entry.id}" (${entry.source}) collides with an existing ${byId.get(entry.id).source} entry and was skipped.`); return; }
    entry.searchText = searchText(entry);
    byId.set(entry.id, entry);
    entries.push(entry);
  };

  for (const p of presets) {
    const m = p.metadata || {};
    add({
      id: p.id,
      source: 'preset',
      name: p.name || m.name || p.id,
      description: m.description || '',
      subsystem: canon(m.subsystem),
      subsystemRaw: str(m.subsystem),
      category: str(m.category),
      type: str(m.takeoffType) || 'point',
      unit: str(m.unit),
      layer: str(m.layer),
      color: str(m.color),
      boq: str(m.boq),
      materialId: str(m.materialId),
      viewBox: p.viewBox,
      svg: p.svg,
      status: 'active',
      metadata: m,
    });
  }
  for (const item of library.materials || []) {
    const m = item.material || {};
    add({
      id: `${LIBRARY_ID_PREFIX}${item.key}`,
      source: 'library',
      libraryKey: item.key,
      name: m.name || item.key,
      description: '',
      subsystem: canon(item.classification?.subsystem || item.classification?.system),
      subsystemRaw: str(item.classification?.subsystem),
      category: str(m.category),
      type: str(m.type) || 'point',
      unit: str(m.unit),
      layer: str(m.layer),
      color: str(m.color),
      symbolKey: str(m.symbol),
      tagPrefix: str(m.tagPrefix),
      typeCode: str(item.typeCode),
      matchNames: item.matchNames || [],
      status: item.status || 'active',
      replacedBy: item.replacedBy ?? null,
      metadata: { ...(item.metadataDefaults || {}), ...m },
    });
  }
  for (const c of customMaterials || []) {
    if (!c || isEmpty(c.id)) continue;
    const m = c.metadata || {};
    add({
      id: String(c.id),
      source: 'custom',
      name: c.name || m.name || String(c.id),
      description: m.description || '',
      subsystem: canon(m.subsystem),
      subsystemRaw: str(m.subsystem),
      category: str(m.category),
      type: str(m.takeoffType) || 'point',
      unit: str(m.unit),
      layer: str(m.layer),
      color: str(m.color),
      libraryKey: c.libraryKey,
      viewBox: c.viewBox,
      svg: c.svg,
      status: m.status || 'active',
      metadata: m,
    });
  }
  return {
    entries,
    byId,
    picklists: library.picklists || {},
    mountingElevations: library.picklists?.mountingElevations || [],
    libraryRef: { libraryId: library.libraryId, revision: library.revision },
    warnings,
  };
}

/**
 * Case-insensitive AND-of-terms search. `subsystem` accepts any alias (e.g. "CCTV" matches PCCTV).
 * Results keep catalogue order, with name-prefix matches first. Inactive entries are hidden unless `includeInactive`.
 */
export function searchCatalog(catalog, { query = '', subsystem = '', type = '', source = '', includeInactive = false } = {}) {
  const terms = str(query).toLowerCase().split(/\s+/).filter(Boolean);
  const canon = subsystemResolver({ picklists: catalog.picklists });
  const wantSub = subsystem ? canon(subsystem).toUpperCase() : '';
  const wantType = str(type).toLowerCase();
  const hits = catalog.entries.filter((e) => {
    if (!includeInactive && e.status !== 'active') return false;
    if (wantSub && str(e.subsystem).toUpperCase() !== wantSub) return false;
    if (wantType && e.type.toLowerCase() !== wantType) return false;
    if (source && e.source !== source) return false;
    return terms.every((t) => e.searchText.includes(t));
  });
  if (!terms.length) return hits;
  const first = terms[0];
  return [...hits.keys()].sort((a, b) => {
    const ra = hits[a].name.toLowerCase().startsWith(first) ? 0 : 1;
    const rb = hits[b].name.toLowerCase().startsWith(first) ? 0 : 1;
    return ra - rb || a - b;
  }).map((i) => hits[i]);
}

// ---------------------------------------------------------------------------
// adoptLibrary
// ---------------------------------------------------------------------------
const FILL_FIELDS = ['name', 'viewBox', 'svg'];

function materialFromLibraryItem(item) {
  const m = item.material || {};
  const metadata = {};
  const set = (key, value) => { if (!isEmpty(value)) metadata[key] = value; };
  set('name', m.name);
  set('materialId', item.key);
  set('subsystem', item.classification?.subsystem);
  set('system', item.classification?.system);
  set('category', m.category);
  set('unit', m.unit);
  set('takeoffType', m.type);
  set('layer', m.layer);
  set('color', m.color);
  set('symbolKey', m.symbol);
  set('tagPrefix', m.tagPrefix);
  set('typeCode', item.typeCode); // copied only when the library supplies one; never invented
  if (m.slack !== undefined) metadata.slack = m.slack;
  if (m.waste !== undefined) metadata.waste = m.waste;
  set('status', item.status);
  return {
    id: `${LIBRARY_ID_PREFIX}${item.key}`, name: m.name || item.key, libraryKey: item.key, metadata,
  };
}

/**
 * Merge an incoming library revision into a project's material list.
 * - Refuses (throws LibraryRefusedError) when the project already has a libraryRef and the incoming library has a
 *   different libraryId or a lower revision (no-downgrade).
 * - New materials are appended; existing ones (matched by id or libraryKey) are never re-id'd and never have a
 *   non-empty value overwritten — only empty fields are filled.
 * - Missing codes are never invented: absent source fields stay absent.
 * Pure: returns a new project; `db.revision` is left for the caller's transaction to bump.
 * @returns {{ project: object, added: string[], skipped: {id: string, reason: string}[], filled: string[], warnings: string[] }}
 */
export function adoptLibrary(project, incomingLibrary) {
  const lib = incomingLibrary;
  if (!lib || typeof lib !== 'object' || !Array.isArray(lib.materials) || typeof lib.libraryId !== 'string' || !lib.libraryId || !Number.isFinite(lib.revision)) {
    throw new LibraryRefusedError('INVALID_LIBRARY', 'Incoming library must have a libraryId, a numeric revision and a materials array.');
  }
  const ref = project?.db?.libraryRef;
  if (ref) {
    if (lib.libraryId !== ref.libraryId) throw new LibraryRefusedError('LIBRARY_MISMATCH', `Refusing to adopt library "${lib.libraryId}": the project is bound to "${ref.libraryId}".`);
    if (lib.revision < ref.revision) throw new LibraryRefusedError('LIBRARY_DOWNGRADE', `Refusing to downgrade library "${ref.libraryId}" from revision ${ref.revision} to ${lib.revision}.`);
  }
  const next = structuredClone(project);
  const warnings = [];
  const added = [];
  const filled = [];
  const skipped = [];
  const materials = next.db.customMaterials;
  const byId = new Map(materials.map((m) => [m.id, m]));
  const byKey = new Map(materials.filter((m) => m.libraryKey).map((m) => [m.libraryKey, m]));

  for (const item of lib.materials) {
    if (!item || typeof item.key !== 'string' || !item.key || !item.material) {
      skipped.push({ id: str(item?.key), reason: 'Library item has no key or material.' });
      warnings.push('A library item without a key/material was skipped.');
      continue;
    }
    const incoming = materialFromLibraryItem(item);
    const existing = byId.get(incoming.id) || byKey.get(item.key);
    if (!existing) {
      materials.push(incoming);
      byId.set(incoming.id, incoming);
      byKey.set(item.key, incoming);
      added.push(incoming.id);
      continue;
    }
    let changed = false;
    for (const field of FILL_FIELDS) {
      if (isEmpty(existing[field]) && !isEmpty(incoming[field])) { existing[field] = incoming[field]; changed = true; }
    }
    if (isEmpty(existing.libraryKey)) { existing.libraryKey = item.key; changed = true; }
    existing.metadata = existing.metadata && typeof existing.metadata === 'object' ? existing.metadata : {};
    for (const [key, value] of Object.entries(incoming.metadata)) {
      if (isEmpty(existing.metadata[key])) { existing.metadata[key] = value; changed = true; }
    }
    if (changed) filled.push(existing.id); else skipped.push({ id: existing.id, reason: 'Already present; no empty fields to fill.' });
  }
  next.db.libraryRef = { ...(ref || {}), libraryId: lib.libraryId, revision: Math.max(lib.revision, ref?.revision ?? -Infinity) };
  return {
    project: next, added, skipped, filled, warnings,
  };
}
