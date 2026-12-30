import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ROUTE_CLASSES, ARMOUR_TYPES, FIRE_RATINGS, VOLTAGE_RATINGS, TERMINATION_TYPES, CABLE_MEDIUMS,
  getCableCatalog, applyCableMaterialToConnection, computeCableAreaMm2, computeCableMtoMetrics,
} from '../src/core/cableMeta.js';
import { computeCableMtoRollup, computeBoqSummary } from '../src/core/calculators.js';
import { buildMtoLogicalSeed } from '../src/mto/exporter.js';
import { buildTemplateProject, TEMPLATE_KEYS } from '../src/data/templates.js';
import coreLibrary from '../src/data/mtoCoreLibrary.json' with { type: 'json' };

const near = (actual, expected, msg) => assert.ok(Math.abs(actual - expected) < 1e-9, `${msg || ''} expected ${expected}, got ${actual}`);

const projectOf = (connections, extra = {}) => ({
  db: {
    elements: [{ id: 'A', tag: 'A-1' }, { id: 'B', tag: 'B-1' }],
    connections: connections.map((c, i) => ({
      id: `CN-${i + 1}`, tag: `CBL-${i + 1}`, fromElementId: 'A', toElementId: 'B', ...c,
    })),
    zones: [],
    customMaterials: [],
    ...extra,
  },
});

// ---------------------------------------------------------------------------
test('picklists are the canonical sets and the termination types come from the vendored library', () => {
  assert.deepEqual([...ROUTE_CLASSES], ['Telecom', 'ELV', 'Fiber', 'Power', 'Shared']);
  assert.deepEqual([...ARMOUR_TYPES], ['Unarmoured', 'SWA (Steel Wire Armoured)', 'GSWB (Braided)', 'CST (Corrugated Steel Tape)', 'Non-Metallic']);
  assert.deepEqual([...FIRE_RATINGS], ['IEC 60331 Fire Resistant', 'IEC 60332-3 Flame Retardant', 'LSZH', 'PVC', 'Plenum']);
  assert.deepEqual([...VOLTAGE_RATINGS], ['Optical', 'ELV (<50V)', '24VDC', '100V Line', '230VAC', '400VAC']);
  assert.deepEqual([...CABLE_MEDIUMS], ['Fiber Optic', 'Copper UTP/STP', 'Speaker Cable', 'Intercom Cable', 'Power Cable', 'Instrumentation', 'Coax', 'Hybrid']);
  assert.deepEqual([...TERMINATION_TYPES], coreLibrary.picklists.terminationPointTypes.map((t) => t.code));
  assert.ok(TERMINATION_TYPES.includes('JB Terminal'));
  for (const list of [ROUTE_CLASSES, ARMOUR_TYPES, FIRE_RATINGS, VOLTAGE_RATINGS, TERMINATION_TYPES, CABLE_MEDIUMS]) assert.ok(Object.isFrozen(list));
});

// ---------------------------------------------------------------------------
test('getCableCatalog: library cables in, containment out, every entry has the full shape, no invented ODs', () => {
  const catalog = getCableCatalog();
  const keys = new Set(catalog.map((e) => e.key));
  assert.equal(keys.size, catalog.length, 'keys are unique');
  for (const k of ['SCS.CBL.CAT6A-UTP', 'OSP.CBL.FIBER-BACKBONE', 'CBL.CORD.FIBER-PATCH', 'PAGA.CBL.SPEAKER-PROV-A', 'PAGA.CBL.HSS-HOMERUN', 'PRESET-S.1.1.3.1', 'PRESET-S.10.20']) assert.ok(keys.has(k), k);
  for (const k of ['CT.TRAY.TELECOM', 'CDT.CONDUIT.TELECOM', 'CDT.CONDUIT.EMT-1IN', 'DB.DUCT.OSP-UG']) assert.ok(!keys.has(k), `${k} is containment`);
  assert.ok(!keys.has('PRESET-S.13.2'), 'a splice closure is not a cable');
  const shape = ['key', 'name', 'cableType', 'subsystem', 'medium', 'routeClass', 'layer', 'color', 'slackM', 'wastePct', 'conductorSpec', 'fireRating', 'armourType', 'voltageRating', 'cores'];
  for (const e of catalog) {
    assert.deepEqual(Object.keys(e).sort(), [...shape].sort(), e.key);
    assert.ok(CABLE_MEDIUMS.includes(e.medium), `${e.key}: ${e.medium}`);
    assert.ok(ROUTE_CLASSES.includes(e.routeClass), `${e.key}: ${e.routeClass}`);
    assert.ok(!('odMm' in e) && !('cableOdMm' in e), 'no OD on a catalogue entry');
  }
  const std = catalog.filter((e) => e.key.startsWith('STD.'));
  assert.ok(std.length >= 5, 'open-standard telecom templates are present');
  assert.ok(std.every((e) => !/vendor/i.test(e.name) && e.conductorSpec === '' && e.cores === null), 'templates name a cable class only: no vendor, no invented conductor data');
  const fibre = catalog.find((e) => e.key === 'OSP.CBL.FIBER-BACKBONE');
  assert.equal(fibre.medium, 'Fiber Optic');
  assert.equal(fibre.routeClass, 'Fiber');
  assert.equal(fibre.voltageRating, 'Optical');
  assert.equal(fibre.slackM, 5);
  assert.equal(fibre.wastePct, 10);
  const spk = catalog.find((e) => e.key === 'PAGA.CBL.SPEAKER-PROV-A');
  assert.equal(spk.conductorSpec, '2C x 2.5 mm2');
  assert.equal(spk.cores, 2);
  assert.equal(spk.layer, 'E-PA-CABL-NETA');
});

test('getCableCatalog: custom path / cable materials are added, custom containment is not', () => {
  const custom = [
    { id: 'LIB:ZZ.CBL.CUSTOM', name: 'Project Custom Cable', metadata: { takeoffType: 'path', unit: 'm', color: '#123456', slack: 2, waste: 7, layer: 'E-X-CABL' } },
    { id: 'mat-tray', name: 'Custom Tray', metadata: { takeoffType: 'path' } },
    { id: 'mat-point', name: 'Some Point Device', metadata: { takeoffType: 'point' } },
  ];
  const catalog = getCableCatalog(custom);
  const entry = catalog.find((e) => e.key === 'ZZ.CBL.CUSTOM');
  assert.ok(entry);
  assert.equal(entry.name, 'Project Custom Cable');
  assert.equal(entry.slackM, 2);
  assert.equal(entry.wastePct, 7);
  assert.equal(entry.color, '#123456');
  assert.ok(!catalog.some((e) => e.key === 'mat-tray' || e.key === 'mat-point'));
  assert.ok(getCableCatalog(undefined).length < catalog.length);
});

// ---------------------------------------------------------------------------
test('applyCableMaterialToConnection fills blanks, keeps user values, overwrites only on request', () => {
  const mat = getCableCatalog().find((e) => e.key === 'PAGA.CBL.SPEAKER-PROV-A');
  const fresh = { id: 'X', medium: '', cableType: '', cores: null, metadata: {} };
  const out = applyCableMaterialToConnection(fresh, mat);
  assert.equal(out, fresh, 'returns the same connection');
  assert.equal(fresh.metadata.materialKey, mat.key);
  assert.equal(fresh.medium, mat.medium);
  assert.equal(fresh.cableType, mat.cableType);
  assert.equal(fresh.cores, 2);
  assert.equal(fresh.lineColor, mat.color);
  assert.equal(fresh.metadata.subsystem, 'PAGA');
  assert.equal(fresh.metadata.routeClass, mat.routeClass);
  assert.equal(fresh.metadata.conductorSpec, '2C x 2.5 mm2');
  assert.equal(fresh.metadata.cadLayer, mat.layer);
  assert.equal(fresh.metadata.slackM, 1);
  assert.equal(fresh.metadata.wastePct, 5);

  const user = {
    medium: 'Coax', cableType: 'My Cable', cores: 12, lineColor: '#000000', metadata: { slackM: 0, wastePct: 0, fireRating: 'PVC', routeClass: '  ' },
  };
  applyCableMaterialToConnection(user, { ...mat, fireRating: 'LSZH' });
  assert.equal(user.medium, 'Coax');
  assert.equal(user.cableType, 'My Cable');
  assert.equal(user.cores, 12);
  assert.equal(user.lineColor, '#000000');
  assert.equal(user.metadata.slackM, 0, 'an explicit 0 is a user value, not blank');
  assert.equal(user.metadata.wastePct, 0);
  assert.equal(user.metadata.fireRating, 'PVC');
  assert.equal(user.metadata.routeClass, mat.routeClass, 'whitespace-only counts as blank');
  assert.equal(user.metadata.materialKey, mat.key);

  applyCableMaterialToConnection(user, { ...mat, fireRating: 'LSZH' }, { overwrite: true });
  assert.equal(user.medium, mat.medium);
  assert.equal(user.cores, 2);
  assert.equal(user.metadata.fireRating, 'LSZH');
  assert.equal(user.metadata.slackM, 1);

  const keep = { cableType: 'Keep', metadata: {} };
  applyCableMaterialToConnection(keep, { key: 'K', cableType: '', cores: null, slackM: 1 }, { overwrite: true });
  assert.equal(keep.cableType, 'Keep', 'an empty material value never erases a field');
  assert.ok(!('cores' in keep));

  const noMeta = { id: 'N' };
  applyCableMaterialToConnection(noMeta, mat);
  assert.equal(noMeta.metadata.materialKey, mat.key, 'creates metadata when missing');
});

// ---------------------------------------------------------------------------
test('computeCableAreaMm2: full precision, null when the OD is unknown', () => {
  near(computeCableAreaMm2(10), Math.PI * 25);
  assert.equal(computeCableAreaMm2(10), Math.PI * (10 / 2) ** 2);
  assert.equal(computeCableAreaMm2(12.34), Math.PI * (12.34 / 2) ** 2, 'not rounded');
  for (const bad of [0, -1, null, undefined, '', NaN, Infinity, 'x']) assert.equal(computeCableAreaMm2(bad), null, String(bad));
});

test('computeCableMtoMetrics: MTO provenance already includes the route allowance', () => {
  const m = computeCableMtoMetrics({
    cableOdMm: 8,
    mtoLink: { physicalLengthM: 100, routeAllowanceM: 6 },
    metadata: {
      slackM: 2, wastePct: 10, quantity: 3, designLengthM: 55, routeTags: ['IGNORED'],
    },
  });
  assert.equal(m.lengthSource, 'MTO');
  assert.equal(m.baseLengthM, 100);
  assert.equal(m.allowanceM, 6);
  assert.equal(m.sagLengthM, 100, 'allowance is NOT added again');
  assert.equal(m.odMm, 8);
  near(m.areaMm2, Math.PI * 16);
  assert.equal(m.quantity, 3);
  near(m.takeoffPerRunM, 100 * 1.1 + 2);
  near(m.totalTakeoffM, (100 * 1.1 + 2) * 3);
});

test('computeCableMtoMetrics: ESTIMATED adds the design allowance; UNKNOWN stays null', () => {
  const est = computeCableMtoMetrics({ metadata: { designLengthM: 40, allowanceLengthM: 5, slackM: 1, wastePct: 5 } });
  assert.equal(est.lengthSource, 'ESTIMATED');
  assert.equal(est.baseLengthM, 40);
  assert.equal(est.allowanceM, 5);
  assert.equal(est.sagLengthM, 45);
  near(est.takeoffPerRunM, 45 * 1.05 + 1);
  assert.equal(est.quantity, 1);
  assert.equal(est.odMm, null);
  assert.equal(est.areaMm2, null);

  const noAllowance = computeCableMtoMetrics({ metadata: { designLengthM: 40 } });
  assert.equal(noAllowance.allowanceM, 0);
  assert.equal(noAllowance.takeoffPerRunM, 40);

  const unknown = computeCableMtoMetrics({ metadata: {} });
  assert.equal(unknown.lengthSource, 'UNKNOWN');
  for (const k of ['baseLengthM', 'allowanceM', 'sagLengthM', 'takeoffPerRunM', 'totalTakeoffM']) assert.equal(unknown[k], null, k);
  assert.equal(computeCableMtoMetrics({ metadata: { allowanceLengthM: 3 } }).allowanceM, 3, 'a typed allowance survives without a length');
  assert.equal(computeCableMtoMetrics({ metadata: { allowanceLengthM: 3 } }).sagLengthM, null);
  assert.equal(computeCableMtoMetrics(null).lengthSource, 'UNKNOWN');
  assert.equal(computeCableMtoMetrics({}).quantity, 1);
});

test('computeCableMtoMetrics: a zero length is a real length, junk values are ignored', () => {
  assert.equal(computeCableMtoMetrics({ mtoLink: { physicalLengthM: 0 } }).lengthSource, 'MTO');
  assert.equal(computeCableMtoMetrics({ mtoLink: { physicalLengthM: 0 } }).totalTakeoffM, 0);
  assert.equal(computeCableMtoMetrics({ mtoLink: { physicalLengthM: -3 }, metadata: {} }).lengthSource, 'UNKNOWN');
  assert.equal(computeCableMtoMetrics({ mtoLink: { physicalLengthM: null } }).lengthSource, 'UNKNOWN');
  assert.equal(computeCableMtoMetrics({ metadata: { designLengthM: '' } }).lengthSource, 'UNKNOWN');
  const junk = computeCableMtoMetrics({ cableOdMm: -2, metadata: { quantity: 0, slackM: -1, wastePct: 'abc', designLengthM: 10 } });
  assert.equal(junk.odMm, null);
  assert.equal(junk.quantity, 1);
  assert.equal(junk.slackM, 0);
  assert.equal(junk.wastePct, 0);
  assert.equal(junk.takeoffPerRunM, 10);
});

test('computeCableMtoMetrics: route text prefers MTO containment tags, then metadata tags', () => {
  assert.equal(computeCableMtoMetrics({ mtoLink: { containmentTags: ['CT-01', 'CDT-02'] }, metadata: { routeTags: ['X'] } }).routeText, 'CT-01 > CDT-02');
  assert.equal(computeCableMtoMetrics({ mtoLink: { containmentTags: [] }, metadata: { routeTags: ['A', 'B'] } }).routeText, 'A > B');
  assert.equal(computeCableMtoMetrics({ metadata: { routeTags: '  TRAY-9  ' } }).routeText, 'TRAY-9');
  assert.equal(computeCableMtoMetrics({ mtoLink: { containmentTags: 'oops' } }).routeText, '');
  assert.equal(computeCableMtoMetrics({}).routeText, '');
});

// ---------------------------------------------------------------------------
test('computeCableMtoRollup: groups, provenance counts and Cardinal whole-number round-up', () => {
  const project = projectOf([
    { cableType: 'FO', metadata: { routeClass: 'Fiber', quantity: 2 }, mtoLink: { physicalLengthM: 10.2 } },
    { cableType: 'FO', metadata: { routeClass: 'Fiber' }, mtoLink: { physicalLengthM: 20.3 } },
    { cableType: 'UTP', medium: 'Ethernet', metadata: { routeClass: 'Telecom', designLengthM: 5.5, slackM: 1 } },
    { medium: 'Coax', mtoLink: null },
    { cableType: '', medium: '' },
  ]);
  const { groups, totals } = computeCableMtoRollup(project);
  const by = Object.fromEntries(groups.map((g) => [g.key, g]));
  assert.deepEqual(Object.keys(by).sort(), ['Coax', 'FO', 'UTP', 'Unspecified Cable']);

  // FO: base = 10.2 * 2 + 20.3 = 40.7 -> 41; the two lines are NOT rounded one by one (11 * 2 + 21 = 43)
  assert.deepEqual(by.FO, {
    key: 'FO', cableType: 'FO', medium: '', routeClass: 'Fiber', cableCount: 2, totalRuns: 3, mtoCount: 2, estimatedCount: 0, unknownCount: 0, baseLengthM: 41, takeoffLengthM: 41, partialTakeoffM: 41, status: 'MTO',
  });
  // UTP: 5.5 + slack 1 = 6.5 -> 7
  assert.equal(by.UTP.status, 'ESTIMATED');
  assert.equal(by.UTP.estimatedCount, 1);
  assert.equal(by.UTP.baseLengthM, 6);
  assert.equal(by.UTP.takeoffLengthM, 7);
  assert.equal(by.UTP.medium, 'Ethernet');
  // unknown groups never produce a length, and are never coerced to 0
  for (const k of ['Coax', 'Unspecified Cable']) {
    assert.equal(by[k].status, 'UNKNOWN', k);
    assert.equal(by[k].baseLengthM, null, k);
    assert.equal(by[k].takeoffLengthM, null, k);
    assert.equal(by[k].unknownCount, 1, k);
    assert.equal(by[k].partialTakeoffM, 0, k);
  }
  assert.equal(totals.totalCables, 5);
  assert.equal(totals.totalRuns, 6);
  assert.equal(totals.unknownCount, 2);
  assert.equal(totals.totalTakeoffM, null, 'unknown cables make the grand total unknown');
  // exact: 10.2*2 + 20.3 + 6.5 = 47.2 -> 48 once (not 41 + 7 = 48 by luck: base alone is 40.7 + 5.5 = 46.2 -> 47)
  assert.equal(totals.partialTakeoffM, 48);
  assert.equal(totals.totalKnownBaseM, 47);
});

test('computeCableMtoRollup: MIXED status, a fully known project has a numeric grand total, empty project is clean', () => {
  const mixed = computeCableMtoRollup(projectOf([
    { cableType: 'X', mtoLink: { physicalLengthM: 10 } },
    { cableType: 'X', metadata: { designLengthM: 4 } },
    { cableType: 'X' },
  ]));
  assert.equal(mixed.groups[0].status, 'MIXED');
  assert.equal(mixed.groups[0].baseLengthM, null);
  assert.equal(mixed.groups[0].takeoffLengthM, null);
  assert.equal(mixed.groups[0].partialTakeoffM, 14);
  assert.deepEqual([mixed.groups[0].mtoCount, mixed.groups[0].estimatedCount, mixed.groups[0].unknownCount], [1, 1, 1]);

  const mixedKnown = computeCableMtoRollup(projectOf([
    { cableType: 'X', mtoLink: { physicalLengthM: 10 } },
    { cableType: 'X', metadata: { designLengthM: 4.2 } },
  ]));
  assert.equal(mixedKnown.groups[0].status, 'MIXED');
  assert.equal(mixedKnown.groups[0].takeoffLengthM, 15, '14.2 rounds up once');
  assert.equal(mixedKnown.totals.totalTakeoffM, 15);
  assert.equal(mixedKnown.totals.unknownCount, 0);

  // 0.4 + 0.4 -> 1, not 1 + 1
  const small = computeCableMtoRollup(projectOf([
    { cableType: 'S', mtoLink: { physicalLengthM: 0.4 } },
    { cableType: 'S', mtoLink: { physicalLengthM: 0.4 } },
  ]));
  assert.equal(small.groups[0].takeoffLengthM, 1);
  assert.equal(small.totals.totalTakeoffM, 1);

  const rc = computeCableMtoRollup(projectOf([{ cableType: 'R', metadata: { routeClass: 'ELV' } }, { cableType: 'R', metadata: { routeClass: 'Power' } }]));
  assert.equal(rc.groups[0].routeClass, 'Mixed');

  const empty = computeCableMtoRollup({ db: { connections: [] } });
  assert.deepEqual(empty.groups, []);
  assert.deepEqual(empty.totals, {
    totalCables: 0, totalRuns: 0, totalKnownBaseM: 0, totalTakeoffM: 0, partialTakeoffM: 0, unknownCount: 0,
  });
  assert.equal(computeCableMtoRollup(null).totals.totalCables, 0);
});

test('computeBoqSummary stays backward compatible next to the Cable MTO roll-up', () => {
  const project = projectOf([
    { cableType: 'FO', mtoLink: { physicalLengthM: 0.4 }, metadata: { slackM: 10, wastePct: 50 } },
    { cableType: 'FO', mtoLink: { physicalLengthM: 0.4 } },
  ]);
  const boq = computeBoqSummary(project);
  assert.equal(boq.cables[0].lengthM, 1, 'BOQ still rounds the raw MTO length only');
  assert.equal(boq.cables[0].status, 'KNOWN');
  assert.equal(boq.totalLengthM, 1);
});

// ---------------------------------------------------------------------------
test('starter templates carry Cable MTO metadata but never an invented OD or length', () => {
  const catalogKeys = new Set(getCableCatalog().map((e) => e.key));
  const libraryKeys = new Set(coreLibrary.materials.map((m) => m.key));
  for (const key of TEMPLATE_KEYS) {
    const p = buildTemplateProject(key);
    for (const c of p.db.connections) {
      const id = `${key}/${c.id}`;
      assert.equal(c.cableOdMm, null, id);
      assert.equal(c.metadata.designLengthM, null, id);
      assert.ok(!c.mtoLink, id);
      assert.ok(c.cableType, `${id} cableType`);
      assert.ok(c.metadata.subsystem && c.metadata.routeClass && c.metadata.voltageRating && c.metadata.cadLayer && c.metadata.wbsCode && c.metadata.remarks, `${id} metadata`);
      assert.ok(ROUTE_CLASSES.includes(c.metadata.routeClass), id);
      assert.ok(ARMOUR_TYPES.includes(c.metadata.armourType), id);
      assert.ok(FIRE_RATINGS.includes(c.metadata.fireRating), id);
      assert.ok(VOLTAGE_RATINGS.includes(c.metadata.voltageRating), id);
      assert.ok(TERMINATION_TYPES.includes(c.metadata.terminationFrom), `${id} from ${c.metadata.terminationFrom}`);
      assert.ok(TERMINATION_TYPES.includes(c.metadata.terminationTo), `${id} to ${c.metadata.terminationTo}`);
      assert.equal(c.metadata.quantity, 1, id);
      if (c.metadata.materialKey) assert.ok(catalogKeys.has(c.metadata.materialKey) || libraryKeys.has(c.metadata.materialKey), `${id} ${c.metadata.materialKey}`);
      assert.equal(computeCableMtoMetrics(c).lengthSource, 'UNKNOWN', id);
    }
    const rollup = computeCableMtoRollup(p);
    assert.equal(rollup.totals.totalTakeoffM, null, `${key}: the starter has no lengths`);
    assert.equal(rollup.totals.unknownCount, p.db.connections.length);
  }
  const tags = buildTemplateProject('PAGA').db.connections.map((c) => c.tag);
  for (const t of ['PAGA-CBL-A02', 'PAGA-CBL-B01', 'PAGA-CBL-B02']) assert.ok(tags.includes(t), t);
  assert.ok(buildTemplateProject('PCCTV').db.connections.some((c) => c.tag === 'CCTV-FOC-001'));
  assert.ok(buildTemplateProject('ITVOICE').db.connections.some((c) => c.tag === 'IT-FOC-001'));
  const a = buildTemplateProject('PAGA').db.connections.find((c) => c.id === 'P-A1');
  assert.equal(a.metadata.cableTag, 'PAGA-CBL-A01');
  assert.equal(a.panelCircuit, 'C01');
  assert.equal(a.cores, 2);
});

// ---------------------------------------------------------------------------
test('buildMtoLogicalSeed preserves the Cable MTO metadata without fabricating lengths or coordinates', () => {
  const project = buildTemplateProject('PAGA');
  const conn = project.db.connections.find((c) => c.id === 'P-A2');
  conn.metadata.designLengthM = 77; // a designer estimate must NOT leak into the seed as a measurement
  conn.cableOdMm = 11.5;
  const seed = buildMtoLogicalSeed(project);
  const cable = seed.cables.find((c) => c.id === 'P-A2');
  assert.equal(cable.tag, 'PAGA-CBL-A02');
  assert.equal(cable.materialKey, 'PAGA.CBL.SPEAKER-PROV-A');
  assert.equal(cable.medium, 'Speaker Cable');
  assert.equal(cable.service, 'PAGA');
  assert.equal(cable.cableType, conn.cableType);
  assert.equal(cable.cableOdMm, 11.5);
  assert.equal(cable.cores, 2);
  assert.equal(cable.panelCircuit, 'C01');
  assert.equal(cable.subcircuitId, 'S02');
  assert.equal(cable.subsystem, 'PAGA');
  assert.equal(cable.routeClass, 'ELV');
  assert.equal(cable.conductorSpec, '2C x 2.5 mm2');
  assert.equal(cable.armourType, 'Unarmoured');
  assert.equal(cable.fireRating, 'IEC 60331 Fire Resistant');
  assert.equal(cable.voltageRating, '100V Line');
  assert.equal(cable.cadLayer, 'E-PA-CABL-NETA');
  assert.equal(cable.terminationFrom, 'JB Terminal');
  assert.equal(cable.terminationTo, 'Device Cable Gland');
  assert.equal(cable.wbsCode, 'PAGA.A.FIELD');
  assert.equal(cable.quantity, 1);
  assert.equal(cable.slackM, 1);
  assert.equal(cable.wastePct, 5);
  assert.ok(cable.remarks);
  // no lengths, no coordinates, still uncalibrated
  assert.ok(!('designLengthM' in cable) && !('physicalLengthM' in cable) && !('lengthM' in cable));
  assert.ok(!JSON.stringify(seed).includes('77'), 'the design estimate is not exported');
  assert.equal(seed.calibrated, false);
  assert.deepEqual(seed.calibration, { pixelsPerUnit: 0, unit: 'px' });
  for (const entity of [...seed.elements, ...seed.cables]) assert.ok(!('x' in entity) && !('y' in entity), entity.id);
  // the materials used by the cables are listed with their slack / waste
  const mat = seed.materials.find((m) => m.key === 'PAGA.CBL.SPEAKER-PROV-A');
  assert.equal(mat.type, 'path');
  assert.equal(mat.slack, 1);

  // a plain connection stays free of empty metadata keys
  const plain = buildMtoLogicalSeed(projectOf([{ cableType: 'Z' }], { tagConvention: null, libraryRef: null })).cables[0];
  for (const k of ['subsystem', 'routeClass', 'conductorSpec', 'wbsCode', 'quantity', 'slackM', 'remarks']) assert.ok(!(k in plain), k);
  assert.equal(plain.cores, null);
});
