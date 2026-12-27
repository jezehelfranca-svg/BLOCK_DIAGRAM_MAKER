import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildUnifiedCatalog, searchCatalog, adoptLibrary, LibraryRefusedError } from '../src/core/catalog.js';
import {
  DEFAULT_TAG_CONVENTION, TagGenerationError, generateTag, previewRenumber, parsePagaCircuitIdentity,
} from '../src/core/tags.js';
import {
  PORT_FAMILIES, getDefaultPortsForElement, checkPortCompatibility, getPortUtilization,
} from '../src/core/ports.js';
import { createEmptyProject, migrateToV2 } from '../src/core/schema.js';

const root = new URL('../', import.meta.url);
const read = (rel) => readFileSync(fileURLToPath(new URL(rel, root)), 'utf8');
const library = JSON.parse(read('src/data/mtoCoreLibrary.json'));
const presets = JSON.parse(read('src/generated/presetSymbols.json'));
const fresh = () => { const p = createEmptyProject({ project: 'HEC' }); return p; };
const fixedCounters = () => ({ perTag: {}, running: {} });

// ---------------------------------------------------------------------------
// catalog
// ---------------------------------------------------------------------------
test('unified catalogue merges 261 preset rows (260 unique ids) + 78 library materials + custom materials', () => {
  assert.equal(presets.length, 261);
  const custom = [{ id: 'CUSTOM-X', name: 'My Gizmo', metadata: { subsystem: 'CCTV', category: 'Custom', description: 'special gizmo' } }];
  const catalog = buildUnifiedCatalog(custom);
  const by = (s) => catalog.entries.filter((e) => e.source === s);
  // the generated data has 261 rows, but PRESET-S.2.14 is emitted twice upstream (identical BOQ + name)
  assert.equal(by('preset').length, 260);
  assert.equal(by('library').length, 78);
  assert.equal(by('custom').length, 1);
  assert.equal(new Set(catalog.entries.map((e) => e.id)).size, catalog.entries.length, 'ids are unique');
  assert.deepEqual(catalog.libraryRef, { libraryId: 'ultimate-mto-telecom', revision: 3 });
  assert.ok(catalog.picklists.systems.length > 0);
  assert.ok(catalog.mountingElevations.length > 0 && typeof catalog.mountingElevations[0].elevationM === 'number');
  assert.equal(catalog.warnings.length, 1);
  assert.match(catalog.warnings[0], /PRESET-S\.2\.14/);
  assert.ok(catalog.byId.get('LIB:PAGA.SPK.WALL-6W-A'));
});

test('custom ids never shadow built-ins; collisions are reported', () => {
  const catalog = buildUnifiedCatalog([{ id: presets[0].id, name: 'Imposter' }]);
  assert.equal(catalog.byId.get(presets[0].id).source, 'preset');
  assert.match(catalog.warnings.join(), /collides/);
});

test('searchCatalog: query terms, subsystem aliases, type, source', () => {
  const catalog = buildUnifiedCatalog([{ id: 'CUSTOM-X', name: 'My Gizmo', metadata: { subsystem: 'CCTV', takeoffType: 'point' } }]);
  assert.equal(searchCatalog(catalog, {}).length, catalog.entries.length);
  const speakers = searchCatalog(catalog, { query: 'paga loudspeaker' });
  assert.ok(speakers.length > 0 && speakers.every((e) => /paga/.test(e.searchText) && /loudspeaker/.test(e.searchText)));
  assert.deepEqual(searchCatalog(catalog, { query: 'zzzz-no-such-thing' }), []);
  const viaAlias = searchCatalog(catalog, { subsystem: 'CCTV' });
  const viaCode = searchCatalog(catalog, { subsystem: 'PCCTV' });
  assert.equal(viaAlias.length, viaCode.length);
  assert.ok(viaAlias.length > 0 && viaAlias.every((e) => e.subsystem === 'PCCTV'));
  assert.ok(viaAlias.some((e) => e.id === 'CUSTOM-X'), 'custom CCTV material found through the alias');
  assert.ok(searchCatalog(catalog, { type: 'path' }).every((e) => e.type === 'path'));
  assert.ok(searchCatalog(catalog, { type: 'path' }).length > 0);
  assert.ok(searchCatalog(catalog, { source: 'library' }).length === 78);
  const ranked = searchCatalog(catalog, { query: 'backbone' });
  assert.equal(ranked[0].libraryKey, 'OSP.CBL.FIBER-BACKBONE');
});

test('adoptLibrary: first adoption sets libraryRef, adds all, does not mutate the input', () => {
  const project = fresh();
  const snapshot = structuredClone(project);
  const result = adoptLibrary(project, library);
  assert.deepEqual(project, snapshot);
  assert.equal(result.added.length, 78);
  assert.deepEqual(result.skipped, []);
  assert.deepEqual(result.project.db.libraryRef, { libraryId: 'ultimate-mto-telecom', revision: 3 });
  assert.equal(result.project.db.customMaterials.length, 78);
  const spk = result.project.db.customMaterials.find((m) => m.libraryKey === 'PAGA.SPK.WALL-6W-A');
  assert.equal(spk.id, 'LIB:PAGA.SPK.WALL-6W-A');
  assert.equal(spk.metadata.typeCode, 'PAGA');
  assert.equal(spk.metadata.layer, 'E-PA-EQUP-SPKR');
  // idempotent
  const again = adoptLibrary(result.project, library);
  assert.equal(again.added.length, 0);
  assert.equal(again.skipped.length, 78);
  assert.deepEqual(again.project.db.customMaterials, result.project.db.customMaterials);
});

test('adoptLibrary never overwrites user values, re-ids, or invents codes', () => {
  const project = fresh();
  project.db.customMaterials.push(
    { id: 'LIB:PAGA.SPK.WALL-6W-A', name: 'My Own Speaker', metadata: { layer: 'USER-LAYER', color: '' } },
    { id: 'USER-ID-7', name: 'Renamed Horn', libraryKey: 'PAGA.HORN.15W', metadata: {} },
  );
  const { project: next, added, filled } = adoptLibrary(project, library);
  const spk = next.db.customMaterials.find((m) => m.id === 'LIB:PAGA.SPK.WALL-6W-A');
  assert.equal(spk.name, 'My Own Speaker');
  assert.equal(spk.metadata.layer, 'USER-LAYER');
  assert.equal(spk.metadata.color, '#eab308', 'empty user value is filled');
  const horn = next.db.customMaterials.find((m) => m.libraryKey === 'PAGA.HORN.15W');
  assert.equal(horn.id, 'USER-ID-7', 'existing material keeps its id');
  assert.equal(horn.name, 'Renamed Horn');
  assert.ok(!next.db.customMaterials.some((m) => m.id === 'LIB:PAGA.HORN.15W'), 'no duplicate created for a matched libraryKey');
  assert.equal(added.length, 76);
  assert.ok(filled.includes('LIB:PAGA.SPK.WALL-6W-A') && filled.includes('USER-ID-7'));

  const bare = { ...library, revision: 4, materials: [{ key: 'X.NEW', status: 'active', material: { name: 'No Codes', type: 'point' }, classification: {} }, { material: { name: 'no key' } }] };
  const out = adoptLibrary(fresh(), bare);
  const m = out.project.db.customMaterials[0];
  assert.equal(m.id, 'LIB:X.NEW');
  for (const code of ['typeCode', 'tagPrefix', 'layer', 'subsystem']) assert.ok(!(code in m.metadata), `${code} not invented`);
  assert.equal(out.skipped.length, 1);
  assert.match(out.warnings.join(), /without a key/);
});

test('adoptLibrary refuses downgrades and mismatched libraryId', () => {
  const bound = fresh();
  bound.db.libraryRef = { libraryId: 'ultimate-mto-telecom', revision: 3 };
  assert.throws(() => adoptLibrary(bound, { ...library, revision: 2 }), (e) => e instanceof LibraryRefusedError && e.code === 'LIBRARY_DOWNGRADE' && /from revision 3 to 2/.test(e.message));
  assert.throws(() => adoptLibrary(bound, { ...library, libraryId: 'someone-elses-library' }), (e) => e.code === 'LIBRARY_MISMATCH');
  assert.throws(() => adoptLibrary(bound, { libraryId: 'ultimate-mto-telecom', materials: [] }), (e) => e.code === 'INVALID_LIBRARY');
  assert.doesNotThrow(() => adoptLibrary(bound, library), 'same revision is allowed');
  const upgraded = adoptLibrary(bound, { ...library, revision: 5 });
  assert.equal(upgraded.project.db.libraryRef.revision, 5);
  assert.equal(bound.db.libraryRef.revision, 3, 'input untouched');
  // a failed adoption must not leave a partial result: nothing is returned, input unchanged
  assert.equal(bound.db.customMaterials.length, 0);
});

// ---------------------------------------------------------------------------
// tags
// ---------------------------------------------------------------------------
test('default convention mirrors the vendored library tagSchema', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(DEFAULT_TAG_CONVENTION.schemas)), library.tagSchema.schemas);
  assert.equal(DEFAULT_TAG_CONVENTION.returnSuffix, library.tagSchema.returnSuffix);
  assert.deepEqual(DEFAULT_TAG_CONVENTION.containmentCodes, library.tagSchema.containmentCodes);
});

test('tags.js contains no dynamic code execution', () => {
  const src = read('src/core/tags.js');
  assert.doesNotMatch(src, /\beval\s*\(|\bnew\s+Function\b|\bFunction\s*\(|\bsetTimeout\s*\(\s*['"`]|\bimport\s*\(/);
});

test('generateTag: device tags are deterministic with per-prefix sequences', () => {
  const conv = { project: 'HEC' };
  const counters = fixedCounters();
  assert.equal(generateTag(conv, 'device', { system: 'PAGA' }, counters), 'HEC-PAGA-001');
  assert.equal(generateTag(conv, 'device', { system: 'PAGA' }, counters), 'HEC-PAGA-002');
  assert.equal(generateTag(conv, 'device', { system: 'DAT' }, counters), 'HEC-DAT-001', 'new prefix restarts at 001');
  assert.equal(generateTag(conv, 'device', { system: 'CCTV' }, counters), 'HEC-PCCTV-001', 'subsystem alias resolved');
  assert.equal(generateTag(conv, 'device', { system: 'paga' }, fixedCounters()), 'HEC-PAGA-001', 'uppercased');
  const a = generateTag(conv, 'device', { system: 'PAGA' }, fixedCounters());
  const b = generateTag(conv, 'device', { system: 'PAGA' }, fixedCounters());
  assert.equal(a, b);
  assert.equal(generateTag(conv, 'device', { system: 'PAGA' }), 'HEC-PAGA-001', 'counters are optional');
  const frozen = Object.freeze({ project: 'HEC' });
  assert.doesNotThrow(() => generateTag(frozen, 'device', { system: 'PAGA' }));
});

test('generateTag: cable tags, return suffix and blocked segments', () => {
  const conv = { project: 'HEC' };
  const counters = fixedCounters();
  assert.equal(generateTag(conv, 'cable', { from: 'A1', to: 'B2' }, counters), 'HEC-A1-B2-CBL-01');
  assert.equal(generateTag(conv, 'cable', { from: 'A1', to: 'B2' }, counters), 'HEC-A1-B2-CBL-02');
  assert.equal(generateTag(conv, 'cable', { from: 'A1', to: 'B2', loopReturn: true }, counters), 'HEC-A1-B2-CBL-03-RET');
  assert.equal(generateTag({ project: 'HEC', returnSuffix: 'rtn' }, 'cable', { from: 'A1', to: 'B2', loopReturn: true }), 'HEC-A1-B2-CBL-01-RTN');
  assert.throws(() => generateTag(conv, 'cable', { from: 'A1' }), (e) => e instanceof TagGenerationError && e.code === 'EMPTY_SEGMENT');
  assert.throws(() => generateTag(conv, 'nonsense', {}), (e) => e.code === 'UNKNOWN_KIND');
});

test('generateTag: custom segments (all supported types, running seq, placeholder, digits)', () => {
  const conv = {
    project: 'HEC',
    uppercase: true,
    schemas: {
      device: {
        separator: '.',
        segments: [
          { type: 'project' }, { type: 'area' }, { type: 'wbs' }, { type: 'location' }, { type: 'zone' }, { type: 'network' }, { type: 'type' },
          { type: 'text', value: 'x y' }, { type: 'system', ifEmpty: 'placeholder', placeholder: 'NA' },
          { type: 'seq', digits: 4, scope: 'running' },
        ],
      },
    },
    typeCodes: { speaker: 'SPK' },
  };
  const counters = fixedCounters();
  const ctx = {
    area: 'cwa1', wbs: '1.2', location: 'sub-1', zone: 'z a', network: 'a', type: 'speaker',
  };
  assert.equal(generateTag(conv, 'device', ctx, counters), 'HEC.CWA1.1.2.SUB-1.ZA.A.SPK.XY.NA.0001');
  assert.equal(generateTag(conv, 'device', { ...ctx, system: 'PAGA' }, counters), 'HEC.CWA1.1.2.SUB-1.ZA.A.SPK.XY.PAGA.0002', 'running counter ignores the prefix');
  const lower = { ...conv, uppercase: false, schemas: { device: { segments: [{ type: 'text', value: 'abC' }, { type: 'seq', digits: 2 }] } } };
  assert.equal(generateTag(lower, 'device', {}), 'abC-01');
  assert.throws(() => generateTag({ schemas: { device: { segments: [{ type: 'constructor' }] } } }, 'device', {}), (e) => e.code === 'UNKNOWN_SEGMENT');
  // convention text is data, never code
  const hostile = { schemas: { device: { segments: [{ type: 'text', value: '${process.exit(9)}' }] } } };
  assert.equal(generateTag(hostile, 'device', {}), '${PROCESS.EXIT(9)}');
  assert.equal(generateTag({ systemOverrides: [{ match: 'DAT', code: 'NET' }], project: 'P' }, 'device', { system: 'DAT' }), 'P-NET-001');
});

test('previewRenumber proposes changes without mutating, using proposed device tags for cables', () => {
  const project = fresh();
  project.db.tagConvention = { project: 'HEC' };
  project.db.elements.push(
    { id: 'E1', tag: 'OLD-1', subsystem: 'PAGA' },
    { id: 'E2', tag: 'HEC-PAGA-002', subsystem: 'PAGA' },
    { id: 'E3', tag: 'X', subsystem: 'DATA_NETWORK' },
  );
  project.db.connections.push({ id: 'C1', tag: 'OLD-C', fromElementId: 'E1', toElementId: 'E3' }, { id: 'C2', tag: '', fromElementId: 'E1', toElementId: 'GHOST' });
  const normalized = migrateToV2(JSON.parse(JSON.stringify(project))).project;
  const before = structuredClone(normalized);
  const preview = previewRenumber(normalized);
  assert.deepEqual(normalized, before, 'input not mutated');
  assert.deepEqual(preview.changes.map((c) => [c.kind, c.id, c.oldTag, c.newTag]), [
    ['device', 'E1', 'OLD-1', 'HEC-PAGA-001'],
    ['device', 'E3', 'X', 'HEC-DAT-001'],
    ['cable', 'C1', 'OLD-C', 'HEC-HEC-PAGA-001-HEC-DAT-001-CBL-01'],
  ]);
  assert.equal(preview.unchanged, 1, 'E2 already has its proposed tag');
  assert.deepEqual(preview.collisions, []);
  assert.deepEqual(preview.blocked.map((b) => b.id), ['C2'], 'a cable to an unknown element is blocked, not guessed');
});

test('previewRenumber: blocked cables, collisions and zone context', () => {
  const project = fresh();
  project.db.elements.push({ id: 'E1', tag: 'A', subsystem: 'PAGA' }, { id: 'E2', tag: 'B', subsystem: 'PAGA' });
  project.db.zones.push({ id: 'Z1', label: 'ROOM A', wbsCode: 'W1', cwaArea: 'CWA-1' });
  project.db.connections.push({ id: 'C1', tag: '', fromElementId: 'E1', toElementId: 'NOPE' });
  project.sheets[0].elementLayouts.E1 = { x: 10, y: 10 };
  project.sheets[0].zoneLayouts.Z1 = { x: 0, y: 0, w: 100, h: 100 };
  const normalized = migrateToV2(JSON.parse(JSON.stringify(project))).project;
  const convention = { project: 'HEC', schemas: { device: { segments: [{ type: 'project' }, { type: 'area', ifEmpty: 'placeholder', placeholder: 'NOAREA' }, { type: 'wbs', ifEmpty: 'omit' }] } } };
  const preview = previewRenumber(normalized, convention);
  assert.deepEqual(preview.changes.filter((c) => c.kind === 'device').map((c) => c.newTag), ['HEC-CWA-1-W1', 'HEC-NOAREA']);
  assert.deepEqual(preview.blocked.map((b) => b.id), ['C1']);
  const dup = previewRenumber(normalized, { project: 'HEC', schemas: { device: { segments: [{ type: 'project' }] } } });
  assert.deepEqual(dup.collisions, [{ tag: 'HEC', ids: ['E1', 'E2'] }]);
});

test('parsePagaCircuitIdentity: structured fields win, legacy tags fill gaps', () => {
  assert.deepEqual(
    parsePagaCircuitIdentity({ panelCircuit: 'C07', subcircuitId: 'S3', loopReturn: true, tag: 'CBL-B-C01-S01' }),
    {
      network: 'B', panelCircuit: 'C07', subcircuitId: 'S3', loopReturn: true, feeder: false, circuitKey: 'B-C07-S3', source: { panelCircuit: 'field', subcircuitId: 'field', loopReturn: 'field' },
    },
  );
  const legacy = parsePagaCircuitIdentity({ tag: 'CBL-A-C01-S02-RET' });
  assert.equal(legacy.network, 'A');
  assert.equal(legacy.panelCircuit, 'C01');
  assert.equal(legacy.subcircuitId, 'S02');
  assert.equal(legacy.loopReturn, true);
  assert.deepEqual(legacy.source, { panelCircuit: 'tag', subcircuitId: 'tag', loopReturn: 'tag' });
  assert.equal(legacy.circuitKey, 'A-C01-S02');

  const feeder = parsePagaCircuitIdentity({ tag: 'hec-cbl-b-c12-fdr' });
  assert.deepEqual([feeder.network, feeder.panelCircuit, feeder.subcircuitId, feeder.loopReturn, feeder.feeder], ['B', 'C12', null, false, true]);

  const mixed = parsePagaCircuitIdentity({ panelCircuit: 'C09', tag: 'CBL-A-C01-02-RET', loopReturn: false });
  assert.equal(mixed.panelCircuit, 'C09');
  assert.equal(mixed.subcircuitId, '02', 'missing field falls back to tag');
  assert.equal(mixed.loopReturn, true, 'false means unset: tag RET applies');
  assert.deepEqual(mixed.source, { panelCircuit: 'field', subcircuitId: 'tag', loopReturn: 'tag' });

  const service = parsePagaCircuitIdentity({ tag: 'unrelated', service: 'PAGA-B' });
  assert.equal(service.network, 'B');
  assert.equal(service.panelCircuit, null);
  assert.equal(service.circuitKey, 'B');

  // the library cable format must not be misread as a PAGA circuit
  const generated = parsePagaCircuitIdentity({ tag: 'HEC-A1-B2-CBL-01' });
  assert.equal(generated.panelCircuit, null);
  assert.equal(generated.subcircuitId, null);
  assert.deepEqual(parsePagaCircuitIdentity(undefined).circuitKey, null);
});

// ---------------------------------------------------------------------------
// ports
// ---------------------------------------------------------------------------
test('default ports by subsystem/category', () => {
  assert.deepEqual([...PORT_FAMILIES], ['FOC', 'ETH', 'POE', 'PAGA-A', 'PAGA-B', 'PWR', 'SERIAL', 'DRY-CONTACT', 'RF', 'GENERIC']);
  const shape = (p) => Object.keys(p).sort().join();
  const speakerA = getDefaultPortsForElement({ subsystem: 'PAGA', materialId: 'PAGA.SPK.WALL-6W-A', description: 'Wall loudspeaker' });
  const speakerB = getDefaultPortsForElement({ subsystem: 'PAGA', materialId: 'PAGA.SPK.WALL-6W-B', description: 'Wall loudspeaker' });
  assert.deepEqual(speakerA.map((p) => p.family), ['PAGA-A', 'PAGA-A']);
  assert.deepEqual(speakerB.map((p) => p.family), ['PAGA-B', 'PAGA-B']);
  assert.equal(shape(speakerA[0]), 'capacity,direction,family,id,label');
  const sw = getDefaultPortsForElement({ subsystem: 'DATA_NETWORK', description: '48 port ethernet switch' });
  assert.equal(sw.find((p) => p.id === 'ETH-DOWN').capacity, 48);
  assert.equal(getDefaultPortsForElement({ subsystem: 'DATA_NETWORK', description: 'PoE switch', portCount: 12 })[0].family, 'POE');
  assert.deepEqual(getDefaultPortsForElement({ subsystem: 'CCTV', description: 'Dome camera' }).map((p) => p.family), ['POE']);
  assert.equal(getDefaultPortsForElement({ subsystem: 'WLAN', description: 'Access point' })[0].family, 'POE');
  assert.ok(getDefaultPortsForElement({ subsystem: 'OSP', description: 'Fibre patch panel FODP' }).every((p) => p.family === 'FOC'));
  assert.ok(getDefaultPortsForElement({ subsystem: 'ACS', description: 'Door contact' })[0].family === 'DRY-CONTACT');
  assert.equal(getDefaultPortsForElement({ subsystem: 'ACS', description: 'Card reader' })[0].family, 'SERIAL');
  assert.equal(getDefaultPortsForElement({ subsystem: 'UPS_POWER', description: 'UPS' })[0].family, 'PWR');
  assert.equal(getDefaultPortsForElement({ subsystem: 'IDAS', description: 'Antenna' })[0].family, 'RF');
  assert.equal(getDefaultPortsForElement({ subsystem: 'MIS', description: 'Thing' })[0].family, 'GENERIC');
  assert.equal(getDefaultPortsForElement({}).length, 1);
  const own = getDefaultPortsForElement({ ports: [{ id: 'A', family: 'BOGUS', direction: 'sideways', capacity: -3 }, { id: 'A' }, {}] });
  assert.deepEqual(own.map((p) => [p.id, p.family, p.direction, p.capacity]), [['A', 'GENERIC', 'bidir', 1], ['A-2', 'GENERIC', 'bidir', 1], ['P3', 'GENERIC', 'bidir', 1]]);
});

test('checkPortCompatibility', () => {
  const p = (family, direction = 'bidir', capacity = 1) => ({ id: family, label: family, family, direction, capacity });
  assert.equal(checkPortCompatibility(p('ETH'), p('ETH')).compatible, true);
  assert.equal(checkPortCompatibility(p('POE', 'out'), p('POE', 'in')).compatible, true);
  assert.equal(checkPortCompatibility(p('ETH', 'out'), p('POE', 'in')).compatible, true, 'copper data families interoperate');
  assert.equal(checkPortCompatibility(p('GENERIC'), p('FOC')).compatible, true);
  assert.equal(checkPortCompatibility(p('FOC'), p('FOC')).compatible, true);
  const media = checkPortCompatibility(p('FOC'), p('ETH'));
  assert.equal(media.compatible, false);
  assert.match(media.reason, /media converter/);
  const seg = checkPortCompatibility(p('PAGA-A', 'out'), p('PAGA-B', 'in'));
  assert.equal(seg.compatible, false);
  assert.match(seg.reason, /segregation/);
  assert.equal(checkPortCompatibility(p('PAGA-A', 'out'), p('PAGA-A', 'in')).compatible, true);
  assert.equal(checkPortCompatibility(p('PWR', 'out'), p('ETH', 'in')).compatible, false);
  assert.equal(checkPortCompatibility(p('RF'), p('SERIAL')).compatible, false);
  const dir = checkPortCompatibility(p('ETH', 'in'), p('ETH', 'out'));
  assert.equal(dir.compatible, false);
  assert.equal(dir.reversible, true);
  assert.match(dir.reason, /Direction mismatch/);
  const both = checkPortCompatibility(p('ETH', 'in'), p('ETH', 'in'));
  assert.equal(both.compatible, false);
  assert.equal(both.reversible, false);
  assert.equal(checkPortCompatibility(null, p('ETH')).compatible, false);
});

test('getPortUtilization and over-subscription', () => {
  const cam = { id: 'CAM', subsystem: 'CCTV', description: 'Dome camera' };
  const conn = (id, from, to, fromPortId = null, toPortId = null) => ({ id, fromElementId: from, toElementId: to, fromPortId, toPortId });
  assert.deepEqual(getPortUtilization(cam, []), {
    used: 0, total: 1, overSubscribed: false, byPort: { 'POE-IN': { used: 0, capacity: 1, over: false } }, unassigned: 0,
  });
  const one = getPortUtilization(cam, [conn('c1', 'SW', 'CAM', 'ETH-DOWN', 'POE-IN'), conn('x', 'A', 'B')]);
  assert.equal(one.used, 1);
  assert.equal(one.overSubscribed, false);
  const two = getPortUtilization(cam, [conn('c1', 'SW', 'CAM', null, 'POE-IN'), conn('c2', 'SW2', 'CAM', null, 'POE-IN')]);
  assert.equal(two.used, 2);
  assert.equal(two.byPort['POE-IN'].over, true);
  assert.equal(two.overSubscribed, true);

  const sw = { id: 'SW', subsystem: 'DAT', description: '4 port ethernet switch' };
  const total = getPortUtilization(sw, []).total;
  const many = Array.from({ length: total + 1 }, (_, i) => conn(`c${i}`, 'SW', `D${i}`));
  const full = getPortUtilization(sw, many.slice(0, total));
  assert.equal(full.overSubscribed, false, 'exactly at capacity is fine');
  assert.equal(full.unassigned, total);
  const over = getPortUtilization(sw, many);
  assert.equal(over.overSubscribed, true);
  assert.equal(over.used, total + 1);

  const looped = getPortUtilization(cam, [conn('self', 'CAM', 'CAM')]);
  assert.equal(looped.used, 2, 'a self-connection uses both ends');
  assert.equal(looped.overSubscribed, true);
});
