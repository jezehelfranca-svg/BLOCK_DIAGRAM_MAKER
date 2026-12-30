import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  SCHEMA_VERSION, LIMITS, createEmptyProject, migrateToV2, exportToLegacyV19, validateProjectStructure, projectToReactFlow,
} from '../src/core/schema.js';
import {
  applyTransaction, RevisionConflictError, createHistoryState, pushHistory, undoHistory, redoHistory, canUndo, canRedo, HISTORY_LIMIT, saveProjectStorage, loadProjectStorage,
} from '../src/core/store.js';
import { normalizeProject, toHybridProject } from '../src/model.js';

const root = new URL('../', import.meta.url);
const fixture = (name) => JSON.parse(readFileSync(fileURLToPath(new URL(`tests/fixtures/${name}`, root)), 'utf8'));
const json = (v) => JSON.parse(JSON.stringify(v));

test('SCHEMA_VERSION and empty project shape', () => {
  assert.equal(SCHEMA_VERSION, 'block-diagram-hybrid-v2');
  const p = createEmptyProject({ project: 'HEC', title: 'T' });
  assert.equal(p.schemaVersion, SCHEMA_VERSION);
  assert.equal(p.db.revision, 1);
  assert.equal(p.db.meta.project, 'HEC');
  for (const k of ['elements', 'connections', 'zones', 'customMaterials', 'sourceRefs']) assert.deepEqual(p.db[k], []);
  assert.equal(p.db.libraryRef, null);
  assert.equal(p.db.tagConvention, null);
  assert.equal(p.sheets.length, 1);
  assert.deepEqual(
    Object.keys(p.sheets[0]).sort(),
    ['_extra', 'edgeWaypoints', 'elementLayouts', 'id', 'notes', 'opcLayouts', 'paperSize', 'revision', 'sheetNo', 'title', 'titleBlock', 'zoneLayouts'],
  );
  assert.equal(p.sheets[0].id, 'SH-01');
  assert.equal(p.sheets[0].paperSize, 'A1');
  assert.ok(validateProjectStructure(p).valid);
});

test('legacy V19 migrates and round-trips back to an equivalent V19 payload', () => {
  const raw = fixture('legacy-v19.json');
  const { project, warnings } = migrateToV2(raw);
  assert.match(warnings.join('\n'), /legacy-v19/);
  assert.equal(project.db.elements.length, 3);
  assert.equal(project.db.connections.length, 2);
  assert.equal(project.db.zones.length, 1);
  assert.equal(project.db.customMaterials.length, 1);
  assert.equal(project.sheets[0].notes.length, 1);
  assert.deepEqual(project.sheets[0].elementLayouts.N2, { x: 420, y: 120, scale: 1, _extra: {} });
  assert.deepEqual(project.sheets[0].edgeWaypoints.L2, [{ x: 100, y: 320 }]);
  assert.equal(project.db.connections[0].fromPortId, null, "'auto' port becomes null");
  assert.equal(project.db.connections[1].fromPortId, 'right');
  assert.ok(validateProjectStructure(project).valid);

  const { payload, warnings: down } = exportToLegacyV19(project);
  assert.deepEqual(down, [], 'single-sheet project without v2-only data downgrades cleanly');
  const expected = { ...json(raw), grid: true, snap: true };
  expected.meta = { ...project.db.meta };
  assert.deepEqual(json(payload), expected);
});

test('legacy V19 unknown fields survive in _extra at every level', () => {
  const raw = fixture('legacy-v19.json');
  raw.vendorTop = { a: 1 };
  raw.nodes[0].vendorNode = 'n';
  raw.links[0].vendorLink = ['l'];
  raw.zones[0].vendorZone = true;
  raw.notes[0].vendorNote = 7;
  const { project } = migrateToV2(raw);
  assert.deepEqual(project._extra.vendorTop, { a: 1 });
  assert.equal(project.db.elements[0]._extra.vendorNode, 'n');
  assert.deepEqual(project.db.connections[0]._extra.vendorLink, ['l']);
  assert.equal(project.db.zones[0]._extra.vendorZone, true);
  assert.equal(project.sheets[0].notes[0]._extra.vendorNote, 7);
  const { payload } = exportToLegacyV19(project);
  assert.deepEqual(payload.vendorTop, { a: 1 });
  assert.equal(payload.nodes[0].vendorNode, 'n');
  assert.deepEqual(payload.links[0].vendorLink, ['l']);
  assert.equal(payload.zones[0].vendorZone, true);
  assert.equal(payload.notes[0].vendorNote, 7);
});

test('react-flow-v1 migrates; flow -> v2 -> flow keeps nodes, edges and unknown props', () => {
  const raw = fixture('reactflow-v1.json');
  raw.nodes[0].data.vendorData = 'keep';
  raw.nodes[0].selected = false;
  raw.edges[0].markerEnd = { type: 'arrowclosed' };
  const { project } = migrateToV2(raw);
  assert.equal(project.db.elements.length, 2);
  assert.equal(project.db.zones.length, 1);
  assert.equal(project.db.connections[0].tag, raw.edges[0].label);
  assert.equal(project.db.elements[0]._extra.vendorData, 'keep');
  assert.equal(project.sheets[0].elementLayouts.n1._extra.selected, false);
  assert.deepEqual(project.db.connections[0]._extra.rfEdge.markerEnd, { type: 'arrowclosed' });
  const flow = projectToReactFlow(project);
  assert.equal(flow.nodes.length, raw.nodes.length);
  assert.equal(flow.edges.length, raw.edges.length);
  assert.equal(flow.nodes.find((n) => n.id === 'n1').data.vendorData, 'keep');
  assert.deepEqual(flow.edges[0].markerEnd, { type: 'arrowclosed' });
  const again = migrateToV2(toHybridProject(flow.nodes, flow.edges, flow.meta).project).project;
  assert.deepEqual(again.db.elements, project.db.elements);
  assert.deepEqual(again.db.connections, project.db.connections);
  assert.deepEqual(again.sheets[0].elementLayouts, project.sheets[0].elementLayouts);
});

test('v2 documents round-trip with unknown fields preserved in _extra', () => {
  const base = createEmptyProject({ project: 'HEC' });
  base.db.elements.push({ id: 'E1', tag: 'T1', vendorEl: { deep: [1, 2] }, ports: [{ id: 'P1', family: 'ETH', direction: 'bidir', capacity: 1 }] });
  base.db.elements.push({ id: 'E2', tag: 'T2' });
  base.db.connections.push({ id: 'C1', fromElementId: 'E1', toElementId: 'E2', vendorCn: 'x', panelCircuit: 'C01', loopReturn: true });
  base.sheets[0].elementLayouts.E1 = { x: 1, y: 2, vendorLayout: 3 };
  base.vendorTop = 'top';
  base.db.vendorDb = 'db';
  base.sheets[0].vendorSheet = 'sh';
  const first = migrateToV2(json(base)).project;
  assert.equal(first._extra.vendorTop, 'top');
  assert.equal(first.db._extra.vendorDb, 'db');
  assert.deepEqual(first.db.elements[0]._extra.vendorEl, { deep: [1, 2] });
  assert.equal(first.db.connections[0]._extra.vendorCn, 'x');
  assert.equal(first.sheets[0]._extra.vendorSheet, 'sh');
  assert.equal(first.sheets[0].elementLayouts.E1._extra.vendorLayout, 3);
  const second = migrateToV2(json(first)).project;
  assert.deepEqual(second, first, 'migration is idempotent on v2');
  assert.equal(second.db.connections[0].loopReturn, true);
});

test('migration repairs bad input with warnings: duplicate ids, non-finite numbers, bad libraryRef', () => {
  const p = createEmptyProject();
  p.db.elements.push({ id: 'E1' }, { id: 'E1' });
  p.db.libraryRef = { libraryId: 5 };
  p.sheets[0].elementLayouts.E1 = { x: 'NaN?', y: 4 };
  const { project, warnings } = migrateToV2(json(p));
  assert.deepEqual(project.db.elements.map((e) => e.id), ['E1', 'E1-2']);
  assert.equal(project.db.libraryRef, null);
  assert.equal(project.sheets[0].elementLayouts.E1.x, 0);
  assert.ok(warnings.some((w) => /duplicate id/.test(w)));
  assert.ok(warnings.some((w) => /libraryRef/.test(w)));
  assert.ok(warnings.some((w) => /non-finite/.test(w)));
});

test('unsupported inputs throw', () => {
  assert.throws(() => migrateToV2(fixture('mto-sample-paga-cctv.json')), /Unsupported/);
  assert.throws(() => migrateToV2(null), /Unsupported/);
  assert.throws(() => migrateToV2({ schemaVersion: 'block-diagram-hybrid-v9', db: {} }), /Unsupported schema version/);
});

test('lossy downgrade warnings: multiple sheets and v2-only fields', () => {
  const { project } = migrateToV2(fixture('legacy-v19.json'));
  project.sheets.push({ ...structuredClone(project.sheets[0]), id: 'SH-02', sheetNo: 'SH-02' });
  project.db.elements[0].ports = [{ id: 'P1', label: 'P', family: 'ETH', direction: 'bidir', capacity: 1 }];
  project.db.elements[1].mtoLink = { takeoffId: 'tk-1' };
  project.db.tagConvention = { project: 'HEC' };
  project.db.libraryRef = { libraryId: 'ultimate-mto-telecom', revision: 3 };
  const { payload, warnings } = exportToLegacyV19(project);
  const text = warnings.join('\n');
  for (const code of ['sheets', 'ports', 'mtoLink', 'tagConvention', 'libraryRef']) assert.match(text, new RegExp(`LOSSY_DOWNGRADE\\[${code}\\]`), code);
  assert.match(text, /SH-02/);
  assert.equal(payload.nodes.length, 3, 'only sheet 1 content is exported');
});

test('validateProjectStructure flags structural problems', () => {
  const good = createEmptyProject();
  good.db.elements.push({ id: 'E1' }, { id: 'E2' });
  good.db.connections.push({ id: 'C1', fromElementId: 'E1', toElementId: 'E2' });
  good.sheets[0].elementLayouts.E1 = { x: 0, y: 0 };
  assert.ok(validateProjectStructure(good).valid);

  const bad = structuredClone(good);
  bad.sheets[0].elementLayouts.E1.x = Infinity;
  bad.sheets[0].edgeWaypoints.C1 = [{ x: 1, y: NaN }];
  bad.db.connections.push({ id: 'C2', fromElementId: 'E1', toElementId: 'GHOST' });
  delete bad.db.zones;
  const result = validateProjectStructure(bad);
  assert.equal(result.valid, false);
  const text = result.errors.join('\n');
  assert.match(text, /non-finite coordinates/);
  assert.match(text, /waypoints.*non-finite/);
  assert.match(text, /missing element "GHOST"/);
  assert.match(text, /db\.zones must be an array/);

  const big = createEmptyProject();
  big.db.zones = Array.from({ length: LIMITS.maxZones + 1 }, (_, i) => ({ id: `Z${i}` }));
  assert.match(validateProjectStructure(big).errors.join(), /limit is 500/);
  assert.equal(validateProjectStructure({}).valid, false);
});

test('model.normalizeProject accepts hybrid v2 documents', () => {
  const { project } = migrateToV2(fixture('legacy-v19.json'));
  const { meta, nodes, edges } = normalizeProject(json(project));
  assert.equal(nodes.filter((n) => n.type === 'telecom').length, 3);
  assert.equal(nodes.filter((n) => n.type === 'zone').length, 1);
  assert.equal(nodes.filter((n) => n.type === 'note').length, 1);
  assert.equal(edges.length, 2);
  assert.ok(edges.every((e) => e.type === 'editable'));
  assert.equal(meta.customMaterials.length, 1);
});

// ---------------------------------------------------------------------------
// store.js
// ---------------------------------------------------------------------------
const addElement = (id) => (draft) => { draft.db.elements.push({ id, tag: id }); };

test('applyTransaction increments revision, never mutates the input', () => {
  const p0 = createEmptyProject();
  const p1 = applyTransaction(p0, addElement('E1'), { expectedRevision: 1 });
  assert.equal(p0.db.revision, 1);
  assert.equal(p0.db.elements.length, 0);
  assert.equal(p1.db.revision, 2);
  assert.equal(p1.db.elements.length, 1);
  const p2 = applyTransaction(p1, (d) => ({ ...d, db: { ...d.db, meta: { ...d.db.meta, title: 'X' } } }), { expectedRevision: 2 });
  assert.equal(p2.db.revision, 3);
  assert.equal(p2.db.meta.title, 'X');
});

test('applyTransaction rejects stale or missing revisions and invalid results', () => {
  const p1 = applyTransaction(createEmptyProject(), addElement('E1'), { expectedRevision: 1 });
  assert.throws(() => applyTransaction(p1, addElement('E2'), { expectedRevision: 1 }), (e) => e instanceof RevisionConflictError && e.expected === 1 && e.actual === 2 && e.code === 'REVISION_CONFLICT');
  assert.throws(() => applyTransaction(p1, addElement('E2'), {}), TypeError);
  assert.throws(() => applyTransaction(p1, addElement('E1'), { expectedRevision: 2 }), /invalid project.*duplicated/);
  assert.throws(() => applyTransaction(p1, () => { throw new Error('boom'); }, { expectedRevision: 2 }), /boom/);
  assert.equal(p1.db.elements.length, 1, 'failed transactions leave the source untouched');
});

test('history: undo / redo, redo cleared on new push, bounded at 80', () => {
  let project = createEmptyProject();
  let h = createHistoryState(project);
  assert.equal(canUndo(h), false);
  assert.equal(undoHistory(h), h);
  assert.equal(redoHistory(h), h);
  for (const id of ['A', 'B', 'C']) {
    project = applyTransaction(h.present, addElement(id), { expectedRevision: h.present.db.revision });
    h = pushHistory(h, project);
  }
  assert.deepEqual(h.present.db.elements.map((e) => e.id), ['A', 'B', 'C']);
  const before = h.present.db.revision;
  h = undoHistory(h);
  assert.deepEqual(h.present.db.elements.map((e) => e.id), ['A', 'B']);
  assert.ok(h.present.db.revision > before, 'restored snapshot gets a fresh, higher revision');
  assert.ok(canRedo(h));
  h = undoHistory(h);
  h = redoHistory(h);
  assert.deepEqual(h.present.db.elements.map((e) => e.id), ['A', 'B']);
  h = pushHistory(h, applyTransaction(h.present, addElement('D'), { expectedRevision: h.present.db.revision }));
  assert.equal(canRedo(h), false);
  assert.ok(applyTransaction(h.present, addElement('Z'), { expectedRevision: h.present.db.revision }), 'present is always writable at its own revision');

  let long = createHistoryState(createEmptyProject());
  for (let i = 0; i < HISTORY_LIMIT + 25; i += 1) long = pushHistory(long, applyTransaction(long.present, addElement(`E${i}`), { expectedRevision: long.present.db.revision }));
  assert.equal(long.past.length, HISTORY_LIMIT);
  let steps = 0;
  while (canUndo(long)) { long = undoHistory(long); steps += 1; }
  assert.equal(steps, HISTORY_LIMIT);
  assert.equal(long.present.db.elements.length, 25, 'oldest 25 snapshots were evicted');
});

test('persistence: localStorage fallback, IndexedDB primary, corrupt data throws', async () => {
  const mem = new Map();
  const ls = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, v) };
  const project = migrateToV2(json(applyTransaction(createEmptyProject({ project: 'HEC' }), addElement('E1'), { expectedRevision: 1 }))).project;

  assert.equal(await loadProjectStorage('k', { indexedDB: undefined, localStorage: ls }), null);
  assert.deepEqual(await saveProjectStorage('k', project, { indexedDB: undefined, localStorage: ls }), { backend: 'localstorage' });
  const loaded = await loadProjectStorage('k', { indexedDB: undefined, localStorage: ls });
  assert.equal(loaded.backend, 'localstorage');
  assert.deepEqual(loaded.project, project);

  // legacy react-flow-v1 JSON already in localStorage upgrades on load
  mem.set('old', JSON.stringify(fixture('reactflow-v1.json')));
  const upgraded = await loadProjectStorage('old', { indexedDB: undefined, localStorage: ls });
  assert.equal(upgraded.project.schemaVersion, SCHEMA_VERSION);

  mem.set('bad', '{nope');
  await assert.rejects(loadProjectStorage('bad', { indexedDB: undefined, localStorage: ls }), /not valid JSON/);
  await assert.rejects(saveProjectStorage('k', project, { indexedDB: undefined, localStorage: undefined }), /No storage backend/);

  // minimal fake IndexedDB
  const records = new Map();
  const fakeIdb = {
    open() {
      const req = {};
      queueMicrotask(() => {
        const db = {
          objectStoreNames: { contains: () => true },
          close() {},
          transaction() {
            const tx = {};
            tx.objectStore = () => ({
              put(value, key) { records.set(key, value); queueMicrotask(() => tx.oncomplete?.()); return {}; },
              get(key) { const r = {}; queueMicrotask(() => { r.result = records.get(key); r.onsuccess?.(); }); return r; },
            });
            return tx;
          },
        };
        req.result = db;
        req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
  };
  assert.deepEqual(await saveProjectStorage('idb', project, { indexedDB: fakeIdb, localStorage: ls }), { backend: 'indexeddb' });
  assert.equal(mem.has('idb'), false, 'no duplicate localStorage write when IndexedDB succeeds');
  const fromIdb = await loadProjectStorage('idb', { indexedDB: fakeIdb, localStorage: ls });
  assert.equal(fromIdb.backend, 'indexeddb');
  assert.deepEqual(fromIdb.project, project);

  const brokenIdb = { open() { const r = {}; queueMicrotask(() => r.onerror?.()); return r; } };
  assert.deepEqual(await saveProjectStorage('fb', project, { indexedDB: brokenIdb, localStorage: ls }), { backend: 'localstorage' });
});
