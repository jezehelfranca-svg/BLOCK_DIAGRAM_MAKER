import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { normalizeProject } from '../src/model.js';

const root = new URL('../', import.meta.url);
const readText = (rel) => readFileSync(fileURLToPath(new URL(rel, root)), 'utf8');
const readJson = (rel) => JSON.parse(readText(rel));
const fixture = (name) => readJson(`tests/fixtures/${name}`);

const library = readJson('src/data/mtoCoreLibrary.json');
const contract = readJson('src/data/mtoContractMeta.json');

test('core library parses with expected identity and 78 materials', () => {
  assert.equal(library.kind, 'ultimate-mto-library');
  assert.equal(library.revision, 3);
  assert.ok(Array.isArray(library.materials));
  assert.equal(library.materials.length, 78);
});

test('contract meta matches the vendored library', () => {
  assert.equal(contract.libraryId, library.libraryId);
  assert.equal(contract.revision, library.revision);
  assert.equal(contract.sourceRepo, 'jezehelfranca-svg/Ultimate-MTO-app');
  assert.equal(contract.libraryPath, 'library/core.json');
  assert.match(contract.sourceCommit, /^[0-9a-f]{40}$/);
  const sha = createHash('sha256').update(readFileSync(fileURLToPath(new URL('src/data/mtoCoreLibrary.json', root)))).digest('hex');
  assert.equal(contract.librarySha256, sha);
  assert.deepEqual(contract.d24CableScheduleHeaders, ['Cable No.', 'From', 'To', 'Cable Type', 'OD (mm)', 'Route', 'Qty']);
  assert.equal(contract.cardinalRounding.epsilon, 1e-9);
  assert.deepEqual(contract.cardinalRounding.hundredthFields, ['cableOdMm', 'fillPct', 'boreAreaMm2', 'containmentAreaMm2', 'concreteVolumeM3']);
});

test('legacy-v19 fixture shape', () => {
  const f = fixture('legacy-v19.json');
  for (const key of ['meta', 'nodes', 'links', 'zones', 'notes', 'customSymbols']) assert.ok(key in f, `missing ${key}`);
  for (const key of ['nodes', 'links', 'zones', 'notes', 'customSymbols']) assert.ok(Array.isArray(f[key]), `${key} not array`);
  assert.ok(f.nodes.length > 0 && f.links.length > 0);
});

test('reactflow-v1 fixture shape', () => {
  const f = fixture('reactflow-v1.json');
  assert.equal(f.schemaVersion, 'block-diagram-react-flow-v1');
  assert.equal(typeof f.meta, 'object');
  assert.ok(Array.isArray(f.nodes) && f.nodes.length > 0);
  assert.ok(Array.isArray(f.edges) && f.edges.length > 0);
});

test('mto-sample-paga-cctv fixture shape', () => {
  const f = fixture('mto-sample-paga-cctv.json');
  assert.deepEqual(f.calibration, { pixelsPerUnit: 50, unit: 'm' });
  assert.ok(Array.isArray(f.materials) && f.materials.length > 0);
  assert.ok(Array.isArray(f.projectZones) && f.projectZones.every((z) => typeof z === 'string'));
  assert.ok(Array.isArray(f.wbsZones) && f.wbsZones.every((z) => Array.isArray(z.points) && z.points.length >= 3));
  assert.ok(Array.isArray(f.routeSegments));
  assert.ok(f.tagConvention && typeof f.tagConvention === 'object');
  assert.equal(f.libraryRef.libraryId, library.libraryId);
  assert.ok(f.libraryRef.revision <= library.revision);

  const points = f.takeoffs.filter((t) => t.type === 'point');
  const paths = f.takeoffs.filter((t) => t.type === 'path');
  assert.ok(points.length > 0 && paths.length > 0);
  for (const p of points) assert.equal(typeof p.metadata?.tagName, 'string');
  const pointIds = new Set(points.map((p) => p.id));
  for (const p of paths) {
    assert.ok(pointIds.has(p.linkedFromId), 'linkedFromId resolves');
    assert.ok(pointIds.has(p.linkedToId), 'linkedToId resolves');
    for (const k of ['physicalValue', 'routeAllowanceLength', 'routeVerticalLength', 'cableOuterDiameterMm']) assert.equal(typeof p[k], 'number', k);
    for (const k of ['panelCircuit', 'subcircuitId']) assert.equal(typeof p[k], 'string', k);
    assert.equal(typeof p.loopReturn, 'boolean');
  }
  const materialKeys = new Set(library.materials.map((m) => m.key));
  for (const m of f.materials) assert.ok(materialKeys.has(m.key), `unknown library material ${m.key}`);
});

test('mto-uncalibrated fixture shape', () => {
  const f = fixture('mto-uncalibrated.json');
  assert.deepEqual(f.calibration, { pixelsPerUnit: 0, unit: 'px' });
  assert.ok(Array.isArray(f.takeoffs) && f.takeoffs.length > 0);
  assert.ok(Array.isArray(f.projectZones) && Array.isArray(f.wbsZones));
});

test('normalizeProject loads legacy-v19', () => {
  const raw = fixture('legacy-v19.json');
  const { meta, nodes, edges } = normalizeProject(raw);
  assert.equal(nodes.filter((n) => n.type === 'telecom').length, 3);
  assert.equal(nodes.filter((n) => n.type === 'zone').length, 1);
  assert.equal(nodes.filter((n) => n.type === 'note').length, 1);
  assert.equal(edges.length, 2);
  assert.ok(edges.every((e) => e.type === 'editable'));
  assert.equal(meta.customMaterials.length, 1);
});

test('normalizeProject loads reactflow-v1', () => {
  const raw = fixture('reactflow-v1.json');
  const { meta, nodes, edges } = normalizeProject(raw);
  assert.equal(nodes.length, raw.nodes.length);
  assert.equal(edges.length, raw.edges.length);
  assert.equal(edges[0].type, 'editable');
  assert.ok(Array.isArray(meta.customMaterials));
});

test('normalizeProject rejects MTO documents (not a diagram format)', () => {
  assert.throws(() => normalizeProject(fixture('mto-sample-paga-cctv.json')), /Unsupported/);
});
