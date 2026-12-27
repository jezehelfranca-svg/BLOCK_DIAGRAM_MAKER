import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MAX_MTO_BYTES, parseMtoProject, parseElevationLabel, MtoImportError } from '../src/mto/importer.js';
import { buildProjectFromMto } from '../src/mto/autoLayout.js';
import { deriveCrossSheetOpcs, paperOf, NODE_SIZE } from '../src/core/projection.js';
import { validateProjectStructure } from '../src/core/schema.js';

const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const paga = () => parseMtoProject(fixture('mto-sample-paga-cctv.json'), { sourceFileName: 'paga.json', sourceDrawingSha256: 'abc123' });

const pt = (id, tagName, extra = {}) => ({
  id, type: 'point', materialKey: 'PCCTV.CAM.DOME-OUTDOOR', x: 10, y: 10, quantity: 1, metadata: { tagName }, ...extra,
});
const path = (id, from, to, extra = {}) => ({
  id, type: 'path', materialKey: 'SCS.CBL.CAT6A-UTP', points: [], linkedFromId: from, linkedToId: to, physicalValue: 10, metadata: { tagName: `CBL-${id}` }, ...extra,
});
const base = (over = {}) => ({
  calibration: { pixelsPerUnit: 10, unit: 'm' }, projectZones: [], wbsZones: [], materials: [], routeSegments: [], takeoffs: [], ...over,
});

test('MAX_MTO_BYTES is 50 MB', () => {
  assert.equal(MAX_MTO_BYTES, 50 * 1024 * 1024);
});

test('rejects oversized, malformed and non-MTO payloads', () => {
  assert.throws(() => parseMtoProject('x'.repeat(MAX_MTO_BYTES + 1)), (e) => e instanceof MtoImportError && e.code === 'TOO_LARGE');
  assert.throws(() => parseMtoProject('{nope'), (e) => e.code === 'BAD_JSON');
  assert.throws(() => parseMtoProject('[]'), (e) => e.code === 'BAD_STRUCTURE');
  assert.throws(() => parseMtoProject({ materials: [] }), (e) => e.code === 'BAD_STRUCTURE');
});

test('calibrated PAGA/CCTV fixture: tags, lengths, allowance, containment and mtoLink', () => {
  const { parsed, warnings } = paga();
  assert.equal(parsed.calibrated, true);
  assert.equal(parsed.uncalibrated, false);
  assert.deepEqual(parsed.projectZones, ['PAGA', 'PCCTV']);
  assert.deepEqual(parsed.libraryRef, { libraryId: 'ultimate-mto-telecom', revision: 3 });
  assert.equal(parsed.wbsZones.length, 1);
  assert.equal(parsed.wbsZones[0].points.length, 4);
  assert.equal(warnings.length, 0, warnings.join('\n'));

  assert.deepEqual(parsed.elements.map((e) => e.tag), ['HEC-PAGA-001', 'HEC-PCCTV-001']);
  assert.equal(parsed.elements[0].zone, 'Process Area'); // point inside the WBS polygon
  assert.equal(parsed.elements[0].subsystem, 'PAGA');
  assert.equal(parsed.elements[0].mtoLink.sourceDrawingSha256, 'abc123');
  assert.equal(parsed.elements[0].mtoLink.sourceCollection, 'takeoffs');
  assert.equal(parsed.elements[0].mtoLink.sourceId, 'tp-1');

  assert.equal(parsed.connections.length, 1);
  const [c] = parsed.connections;
  assert.equal(c.tag, 'HEC-PAGA-001-PCCTV-001-CBL-01');
  assert.equal(c.fromTag, 'HEC-PAGA-001');
  assert.equal(c.toTag, 'HEC-PCCTV-001');
  assert.equal(c.physicalLengthM, 4.123456789); // full precision, not rounded
  assert.equal(c.routeAllowanceM, 2.5);
  assert.equal(c.routeVerticalM, 3.2);
  assert.equal(c.cableOdMm, 12.5);
  assert.equal(c.panelCircuit, 'PNL-01/C3');
  assert.equal(c.subcircuitId, 'SC-1');
  assert.equal(c.loopReturn, true);
  assert.equal(c.manualRoute, false);
  assert.deepEqual(Object.keys(c.mtoLink).sort(), ['containmentTags', 'elevationLabel', 'odMm', 'physicalLengthM', 'routeAllowanceM', 'sourceCollection', 'sourceDrawingSha256', 'sourceId']);
  assert.equal(c.mtoLink.odMm, 12.5);
});

test('routeAllowanceLength is preserved and routeVerticalLength is never folded into it', () => {
  const { parsed } = paga();
  const [c] = parsed.connections;
  assert.equal(c.mtoLink.routeAllowanceM, 2.5);
  assert.notEqual(c.mtoLink.routeAllowanceM, 2.5 + 3.2);
  assert.equal(c.mtoLink.physicalLengthM, 4.123456789);
  assert.ok(!('routeVerticalM' in c.mtoLink), 'vertical length is reported separately, not inside the link totals');
});

test('calibration units convert to metres', () => {
  const raw = base({
    calibration: { pixelsPerUnit: 5, unit: 'mm' },
    takeoffs: [pt('a', 'A'), pt('b', 'B'), path('c1', 'a', 'b', { physicalValue: 5000, routeAllowanceLength: 250 })],
  });
  const [c] = parseMtoProject(raw).parsed.connections;
  assert.equal(c.physicalLengthM, 5);
  assert.equal(c.routeAllowanceM, 0.25);
  const ft = parseMtoProject({ ...raw, calibration: { pixelsPerUnit: 1, unit: 'ft' } }).parsed.connections[0];
  assert.ok(Math.abs(ft.physicalLengthM - 5000 * 0.3048) < 1e-9);
});

test('uncalibrated fixture: lengths are null, never pixel counts', () => {
  const { parsed, warnings } = parseMtoProject(fixture('mto-uncalibrated.json'));
  assert.equal(parsed.uncalibrated, true);
  assert.equal(parsed.calibrated, false);
  assert.equal(parsed.unlinkedPaths.length, 1);
  const [c] = parsed.unlinkedPaths;
  assert.equal(c.physicalLengthM, null);
  assert.equal(c.routeAllowanceM, null);
  assert.equal(c.mtoLink.physicalLengthM, null);
  assert.ok(warnings.some((w) => /uncalibrated/i.test(w)));
});

test('uncalibrated / invalid calibration nulls every length even when linked and non-zero', () => {
  const takeoffs = [pt('a', 'A'), pt('b', 'B'), path('c1', 'a', 'b', { physicalValue: 120, routeAllowanceLength: 30, routeVerticalLength: 12 })];
  for (const calibration of [{ pixelsPerUnit: 0, unit: 'px' }, { pixelsPerUnit: 50, unit: 'px' }, { pixelsPerUnit: 50, unit: 'yd' }, { pixelsPerUnit: -3, unit: 'm' }, undefined]) {
    const { parsed } = parseMtoProject(base({ calibration, takeoffs }));
    assert.equal(parsed.uncalibrated, true, JSON.stringify(calibration));
    const [c] = parsed.connections;
    assert.equal(c.physicalLengthM, null);
    assert.equal(c.routeAllowanceM, null);
    assert.equal(c.routeVerticalM, null);
    assert.equal(c.mtoLink.physicalLengthM, null);
    assert.equal(c.mtoLink.routeAllowanceM, null);
  }
});

test('point tag comes from metadata.tagName only', () => {
  const { parsed, warnings } = parseMtoProject(base({
    takeoffs: [pt('a', 'GOOD'), { id: 'b', type: 'point', materialKey: 'X', metadata: { tag: 'LEGACY-TAG' } }, { id: 'c', type: 'point', materialKey: 'X' }],
  }));
  assert.equal(parsed.elements[0].tag, 'GOOD');
  assert.equal(parsed.elements[1].tag, '');
  assert.equal(parsed.elements[2].tag, '');
  assert.equal(warnings.filter((w) => /no metadata\.tagName/.test(w)).length, 2);
  assert.ok(warnings.some((w) => /metadata\.tag is not accepted/.test(w)));
});

test('cableEntryElevation parses to numeric metres or null', () => {
  assert.equal(parseElevationLabel('EL +4.000'), 4);
  assert.equal(parseElevationLabel('EL -1.5'), -1.5);
  assert.equal(parseElevationLabel('+2.25'), 2.25);
  assert.equal(parseElevationLabel('3'), 3);
  assert.equal(parseElevationLabel('GL'), null);
  assert.equal(parseElevationLabel(''), null);
  const { parsed, warnings } = parseMtoProject(base({
    takeoffs: [pt('a', 'A', { metadata: { tagName: 'A', cableEntryElevation: 'EL +4.000' } }), pt('b', 'B', { metadata: { tagName: 'B', cableEntryElevation: 'above ceiling' } })],
  }));
  assert.equal(parsed.elements[0].elevationM, 4);
  assert.equal(parsed.elements[0].mtoLink.elevationLabel, 'EL +4.000');
  assert.equal(parsed.elements[1].elevationM, null);
  assert.ok(warnings.some((w) => /not numeric/.test(w)));
});

test('linked ids prefer metadata.*, fall back to top level; unlinked paths are not connections', () => {
  const { parsed, warnings } = parseMtoProject(base({
    takeoffs: [
      pt('a', 'A'), pt('b', 'B'), pt('c', 'C'),
      path('p1', 'c', 'c', { metadata: { tagName: 'P1', linkedFromId: 'a', linkedToId: 'b' } }),
      path('p2', 'a', 'c'),
      path('p3', '', 'b'),
      path('p4', 'a', 'ghost'),
    ],
  }));
  assert.deepEqual(parsed.connections.map((c) => [c.sourceId, c.fromSourceId, c.toSourceId]), [['p1', 'a', 'b'], ['p2', 'a', 'c']]);
  assert.deepEqual(parsed.unlinkedPaths.map((c) => c.sourceId), ['p3', 'p4']);
  assert.ok(warnings.some((w) => /p3/.test(w)) && warnings.some((w) => /p4/.test(w)));
});

test('route segments resolve containment tags; unknown / untagged segments warn', () => {
  const { parsed, warnings } = parseMtoProject(base({
    routeSegments: [{ id: 's1', metadata: { tagName: 'HEC-CT-001' } }, { id: 's2', tagName: 'HEC-PT-002' }, { id: 's3' }],
    takeoffs: [pt('a', 'A'), pt('b', 'B'), path('p', 'a', 'b', { routeSegmentIds: ['s1', 's2', 's3', 'nope'], manualRoute: true })],
  }));
  const [c] = parsed.connections;
  assert.deepEqual(c.containmentTags, ['HEC-CT-001', 'HEC-PT-002']);
  assert.deepEqual(c.mtoLink.containmentTags, ['HEC-CT-001', 'HEC-PT-002']);
  assert.equal(c.manualRoute, true);
  assert.ok(warnings.some((w) => /s3/.test(w)) && warnings.some((w) => /nope/.test(w)));
});

test('projectZones must be plain strings; wbsZones must be polygons', () => {
  const { parsed, warnings } = parseMtoProject(base({
    projectZones: ['PAGA', { name: 'OBJ' }, 7, 'PAGA'],
    wbsZones: ['not-a-polygon', { id: 'w', name: 'W', wbsCode: '1.2', cwaArea: 'CWA-3', points: [{ x: 0, y: 0 }, { x: 1, y: 0 }] }, { id: 'ok', name: 'Area', wbsCode: '1.1', cwaArea: 'CWA-1', points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }] }],
  }));
  assert.deepEqual(parsed.projectZones, ['PAGA', 'OBJ']);
  assert.deepEqual(parsed.wbsZones.map((z) => [z.id, z.wbsCode, z.cwaArea]), [['ok', '1.1', 'CWA-1']]);
  assert.equal(warnings.filter((w) => /projectZones/.test(w)).length, 2);
  assert.equal(warnings.filter((w) => /wbsZones/.test(w)).length, 2);
});

// ---------------------------------------------------------------------------
// autoLayout
// ---------------------------------------------------------------------------
test('buildProjectFromMto: PAGA fixture becomes a valid single-sheet hybrid-v2 project', () => {
  const { parsed } = paga();
  const { project, warnings } = buildProjectFromMto(parsed);
  assert.equal(project.schemaVersion, 'block-diagram-hybrid-v2');
  assert.deepEqual(validateProjectStructure(project).errors, []);
  assert.equal(project.sheets.length, 1);
  assert.equal(project.db.elements.length, 2);
  assert.equal(project.db.connections.length, 1);
  assert.deepEqual(project.db.libraryRef, { libraryId: 'ultimate-mto-telecom', revision: 3 });
  assert.deepEqual(project.db.tagConvention, parsed.tagConvention);
  assert.equal(project.db.zones.length, 1);
  assert.equal(project.db.zones[0].label, 'Process Area');
  const c = project.db.connections[0];
  assert.equal(c.mtoLink.routeAllowanceM, 2.5);
  assert.equal(c.cableOdMm, 12.5);
  assert.equal(c.fromElementId, 'tp-1');
  assert.equal(c.toElementId, 'tp-2');
  assert.ok(Array.isArray(warnings));
});

test('buildProjectFromMto never fabricates coordinates or lengths for an uncalibrated MTO', () => {
  const raw = base({
    calibration: { pixelsPerUnit: 0, unit: 'px' },
    takeoffs: [pt('a', 'A'), pt('b', 'B'), path('p', 'a', 'b', { physicalValue: 999, routeAllowanceLength: 77 })],
  });
  const { project, warnings } = buildProjectFromMto(parseMtoProject(raw).parsed);
  const [c] = project.db.connections;
  assert.equal(c.mtoLink.physicalLengthM, null);
  assert.equal(c.mtoLink.routeAllowanceM, null);
  assert.ok(warnings.some((w) => /UNCALIBRATED/.test(w)));
  for (const el of project.db.elements) assert.ok(!('x' in el) && !('y' in el));
});

const synthetic = (zones = 10, perZone = 50) => {
  const materials = [
    { key: 'TST.CAB.CORE', name: 'Test Core Cabinet', type: 'point', unit: 'pcs' },
    { key: 'TST.SW.EDGE', name: 'Test Edge Switch', type: 'point', unit: 'pcs' },
    { key: 'TST.CAM.DOME', name: 'Test Dome Camera', type: 'point', unit: 'pcs' },
    { key: 'TST.CBL.CAT6A', name: 'Test Cat6A', type: 'path', unit: 'm' },
  ];
  const takeoffs = [];
  const cabinets = [];
  for (let z = 1; z <= zones; z += 1) {
    const zone = `Z${String(z).padStart(2, '0')}`;
    const cabId = [];
    const swId = [];
    for (let i = 0; i < perZone; i += 1) {
      const kind = i < 2 ? 'CAB' : i < 10 ? 'SW' : 'CAM';
      const id = `${zone}-${kind}-${i}`;
      const key = { CAB: 'TST.CAB.CORE', SW: 'TST.SW.EDGE', CAM: 'TST.CAM.DOME' }[kind];
      takeoffs.push(pt(id, id, { materialKey: key, metadata: { tagName: id, zone }, x: i, y: z }));
      if (kind === 'CAB') cabId.push(id); else if (kind === 'SW') swId.push(id);
      if (kind === 'SW') takeoffs.push(path(`L-${id}`, id, cabId[i % 2], { materialKey: 'TST.CBL.CAT6A' }));
      if (kind === 'CAM') takeoffs.push(path(`L-${id}`, id, swId[i % swId.length], { materialKey: 'TST.CBL.CAT6A' }));
    }
    cabinets.push(cabId[0]);
  }
  for (let z = 0; z < cabinets.length - 1; z += 1) takeoffs.push(path(`X-${z}`, cabinets[z], cabinets[z + 1], { materialKey: 'TST.CBL.CAT6A' }));
  return base({ materials, takeoffs });
};

test('autoLayout: 500 devices paginate into clean multi-sheet diagrams with derived OPCs, fast', () => {
  const raw = synthetic();
  const t0 = performance.now();
  const { parsed } = parseMtoProject(raw);
  const { project, warnings } = buildProjectFromMto(parsed, { maxDevicesPerSheet: 40 });
  const ms = performance.now() - t0;
  assert.ok(ms < 1000, `took ${ms.toFixed(0)} ms`);

  assert.equal(project.db.elements.length, 500);
  assert.ok(project.sheets.length > 1, 'expected several sheets');
  assert.deepEqual(project.sheets.map((s) => s.sheetNo).slice(0, 3), ['SH-01', 'SH-02', 'SH-03']);
  assert.deepEqual(validateProjectStructure(project).errors, []);
  assert.ok(warnings.some((w) => /cross sheets/.test(w)));

  // every device placed exactly once; per-sheet cap respected
  const seen = new Map();
  for (const s of project.sheets) {
    assert.ok(Object.keys(s.elementLayouts).length <= 40, `${s.id} holds too many devices`);
    for (const id of Object.keys(s.elementLayouts)) seen.set(id, (seen.get(id) || 0) + 1);
  }
  assert.equal(seen.size, 500);
  assert.ok([...seen.values()].every((n) => n === 1));

  // geometry: zones inside the paper, zones never overlap, every device sits inside a zone, devices never overlap
  const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  for (const s of project.sheets) {
    const paper = paperOf(s.paperSize);
    const zones = Object.values(s.zoneLayouts);
    for (const z of zones) assert.ok(z.x >= 0 && z.y >= 0 && z.x + z.w <= paper.w && z.y + z.h <= paper.h, `zone leaves ${s.id}`);
    for (let i = 0; i < zones.length; i += 1) for (let j = i + 1; j < zones.length; j += 1) assert.ok(!overlap(zones[i], zones[j]), `zones overlap on ${s.id}`);
    const boxes = Object.values(s.elementLayouts).map((l) => ({
      x: l.x, y: l.y, w: NODE_SIZE.w, h: NODE_SIZE.h,
    }));
    for (const b of boxes) assert.ok(zones.some((z) => b.x >= z.x && b.y >= z.y && b.x + b.w <= z.x + z.w && b.y + b.h <= z.y + z.h), `device outside every zone on ${s.id}`);
    for (let i = 0; i < boxes.length; i += 1) for (let j = i + 1; j < boxes.length; j += 1) assert.ok(!overlap(boxes[i], boxes[j]), `devices overlap on ${s.id}`);
  }

  // derived cross-sheet OPCs come in OUT/IN pairs and are never stored in the db
  const opcs = deriveCrossSheetOpcs(project);
  const all = Object.values(opcs).flat();
  assert.ok(all.length > 0, 'expected cross-sheet OPCs');
  assert.equal(all.filter((o) => o.direction === 'OUT').length, all.filter((o) => o.direction === 'IN').length);
  assert.ok(Object.values(opcs).filter((list) => list.length).length > 1);
  assert.ok(!('opcs' in project.db));
});

test('autoLayout: tiers run left to right inside a zone, and the result is deterministic', () => {
  const { parsed } = parseMtoProject(synthetic(3, 12));
  const a = buildProjectFromMto(parsed, { maxDevicesPerSheet: 40 }).project;
  const b = buildProjectFromMto(parsed, { maxDevicesPerSheet: 40 }).project;
  assert.deepEqual(a, b);
  const sheet = a.sheets[0];
  const x = (kind) => a.db.elements.filter((e) => e.tag.startsWith('Z01-') && e.tag.includes(`-${kind}-`)).map((e) => sheet.elementLayouts[e.id].x);
  assert.ok(Math.max(...x('CAB')) < Math.min(...x('SW')));
  assert.ok(Math.max(...x('SW')) < Math.min(...x('CAM')));
});

test('autoLayout: unknown materials become custom materials, known library keys do not', () => {
  const raw = base({
    materials: [{ key: 'PAGA.SPK.WALL-6W-A', name: 'Spk' }, { key: 'ZZZ.NEW', name: 'New thing', type: 'point', unit: 'pcs' }],
    takeoffs: [pt('a', 'A', { materialKey: 'PAGA.SPK.WALL-6W-A' }), pt('b', 'B', { materialKey: 'ZZZ.NEW' })],
  });
  const { project } = buildProjectFromMto(parseMtoProject(raw).parsed);
  assert.deepEqual(project.db.customMaterials.map((m) => m.id), ['MTO:ZZZ.NEW']);
  assert.equal(project.db.elements[0].presetId, 'LIB:PAGA.SPK.WALL-6W-A');
  assert.equal(project.db.elements[1].presetId, 'MTO:ZZZ.NEW');
});
