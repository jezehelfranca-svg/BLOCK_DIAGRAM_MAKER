// Transactional project store: optimistic-concurrency reducer, bounded history, browser persistence.
// Pure ES module; storage backends are looked up lazily so it also loads under plain Node.

import { migrateToV2, validateProjectStructure } from './schema.js';

export const HISTORY_LIMIT = 80;
export const IDB_NAME = 'hec_block_diagram_studio_idb';
const IDB_STORE = 'projects';
const IDB_VERSION = 1;

export class RevisionConflictError extends Error {
  constructor(expected, actual) {
    super(`Revision conflict: expected db.revision ${expected} but the project is at ${actual}.`);
    this.name = 'RevisionConflictError';
    this.code = 'REVISION_CONFLICT';
    this.expected = expected;
    this.actual = actual;
  }
}

// ---------------------------------------------------------------------------
// Reducer
// ---------------------------------------------------------------------------
/**
 * Apply `mutatorFn` to a deep clone of `project` and return the next project with `db.revision + 1`.
 * The input is never mutated; if the mutator throws, or the result is structurally invalid, nothing changes.
 * `mutatorFn(draft)` may mutate `draft` in place or return a replacement project.
 */
export function applyTransaction(project, mutatorFn, { expectedRevision } = {}) {
  if (typeof mutatorFn !== 'function') throw new TypeError('applyTransaction: mutatorFn must be a function.');
  if (!Number.isInteger(expectedRevision)) throw new TypeError('applyTransaction: options.expectedRevision (integer) is required.');
  const current = project?.db?.revision;
  if (current !== expectedRevision) throw new RevisionConflictError(expectedRevision, current);

  const draft = structuredClone(project);
  const returned = mutatorFn(draft);
  const next = returned !== undefined && returned !== null ? returned : draft;
  if (typeof next !== 'object' || !next.db) throw new Error('applyTransaction: mutator must leave a project with a db.');
  next.db.revision = current + 1;
  const { valid, errors } = validateProjectStructure(next);
  if (!valid) throw new Error(`applyTransaction: transaction produced an invalid project: ${errors.slice(0, 5).join(' | ')}`);
  return next;
}

// ---------------------------------------------------------------------------
// Undo / redo (snapshot based, max HISTORY_LIMIT undo steps)
// ---------------------------------------------------------------------------
export function createHistoryState(project, limit = HISTORY_LIMIT) {
  return {
    past: [], present: project, future: [], limit: Math.max(1, Math.min(limit, HISTORY_LIMIT)),
  };
}

/** Record `next` as the new present. Pass the result of applyTransaction (a fresh object). */
export function pushHistory(history, next) {
  if (next === history.present) return history;
  return {
    ...history,
    past: [...history.past, history.present].slice(-history.limit),
    present: next,
    future: [],
  };
}

// Restored snapshots get a revision above the one being replaced so stale writers are still detected.
const restamp = (snapshot, replaced) => ({ ...snapshot, db: { ...snapshot.db, revision: replaced.db.revision + 1 } });

export function undoHistory(history) {
  if (!history.past.length) return history;
  const previous = history.past[history.past.length - 1];
  return {
    ...history,
    past: history.past.slice(0, -1),
    present: restamp(previous, history.present),
    future: [history.present, ...history.future].slice(0, history.limit),
  };
}

export function redoHistory(history) {
  if (!history.future.length) return history;
  const [next, ...rest] = history.future;
  return {
    ...history,
    past: [...history.past, history.present].slice(-history.limit),
    present: restamp(next, history.present),
    future: rest,
  };
}

export const canUndo = (history) => history.past.length > 0;
export const canRedo = (history) => history.future.length > 0;

// ---------------------------------------------------------------------------
// Persistence: IndexedDB primary, localStorage fallback
// ---------------------------------------------------------------------------
const idbRequest = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error || new Error('IndexedDB request failed.'));
});

function openDb(idb) {
  return new Promise((resolve, reject) => {
    const request = idb.open(IDB_NAME, IDB_VERSION);
    request.onupgradeneeded = () => { if (!request.result.objectStoreNames.contains(IDB_STORE)) request.result.createObjectStore(IDB_STORE); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Could not open IndexedDB.'));
    request.onblocked = () => reject(new Error('IndexedDB open was blocked.'));
  });
}

async function idbPut(idb, key, value) {
  const db = await openDb(idb);
  try {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    const done = new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted.')); });
    tx.objectStore(IDB_STORE).put(value, key);
    await done;
  } finally { db.close(); }
}

async function idbGet(idb, key) {
  const db = await openDb(idb);
  try {
    return await idbRequest(db.transaction(IDB_STORE, 'readonly').objectStore(IDB_STORE).get(key));
  } finally { db.close(); }
}

const pickBackends = (options = {}) => ({
  idb: 'indexedDB' in options ? options.indexedDB : globalThis.indexedDB,
  ls: 'localStorage' in options ? options.localStorage : (() => { try { return globalThis.localStorage; } catch { return undefined; } })(),
});

/**
 * Persist a project. IndexedDB first; localStorage if IndexedDB is unavailable or fails.
 * `options.indexedDB` / `options.localStorage` allow injecting backends (tests, workers).
 * @returns {Promise<{ backend: 'indexeddb' | 'localstorage' }>} rejects if no backend accepted the write.
 */
export async function saveProjectStorage(key, project, options) {
  const { idb, ls } = pickBackends(options);
  let idbError = null;
  if (idb) {
    try {
      await idbPut(idb, key, structuredClone(project));
      return { backend: 'indexeddb' };
    } catch (error) { idbError = error; }
  }
  if (ls) {
    try {
      ls.setItem(key, JSON.stringify(project));
      return { backend: 'localstorage' };
    } catch (error) { throw new Error(`Could not save project to localStorage: ${error.message}`); }
  }
  throw new Error(`No storage backend available${idbError ? ` (IndexedDB failed: ${idbError.message})` : ''}.`);
}

/**
 * Load a project and migrate it to the current schema (older stores holding react-flow-v1 / V19 JSON upgrade on read).
 * @returns {Promise<{ project: object, warnings: string[], backend: string } | null>} null when nothing is stored.
 * Throws if stored data exists but is corrupt or unsupported (never silently discards user data).
 */
export async function loadProjectStorage(key, options) {
  const { idb, ls } = pickBackends(options);
  let raw;
  let backend;
  if (idb) {
    try {
      const value = await idbGet(idb, key);
      if (value !== undefined && value !== null) { raw = value; backend = 'indexeddb'; }
    } catch { /* fall through to localStorage */ }
  }
  if (raw === undefined && ls) {
    const text = ls.getItem(key);
    if (text !== null && text !== undefined) {
      try { raw = JSON.parse(text); } catch (error) { throw new Error(`Stored project "${key}" is not valid JSON: ${error.message}`); }
      backend = 'localstorage';
    }
  }
  if (raw === undefined) return null;
  const { project, warnings } = migrateToV2(raw);
  return { project, warnings, backend };
}
