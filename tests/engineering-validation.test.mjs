import test from 'node:test';
import assert from 'node:assert/strict';
import { validateProject, elementSheetId, connectionSheetId } from '../src/core/validation.js';
import { migrateToV2 } from '../src/core/schema.js';
import { buildTemplateProject } from '../src/data/templates.js';

function makeProject({
  elements = [], connections = [], layouts = { 'SH-01': null }, sourceRefs = [], zones = [], zoneLayouts = {}, opcLayouts = {},
} = {}) {
  const sheets = Object.entries(layouts).map(([id, ids]) => ({
    id,
    sheetNo: id,
    elementLayouts: Object.fromEntries((ids ?? elements.map((e) => e.id)).map((eid, i) => [eid, { x: 100 + i * 200, y: 100 }])),
    zoneLayouts: zoneLayouts[id] || {},
    opcLayouts: opcLayouts[id] || {},
  }));
  return migrateToV2({
    schemaVersion: 'block-diagram-hybrid-v2',
    db: {
      revision: 1, meta: {}, elements, connections, zones, sourceRefs,
    },
    sheets,
  }).project;
}
const el = (id, extra = {}) => ({
  id, tag: id, deviceType: 'Preset Symbol', metadata: { wbs: 'W1' }, ...extra,
});
const cn = (id, from, to, extra = {}) => ({
  id, tag: id, fromElementId: from, toElementId: to, ...extra,
});
const byCode = (result, code) => result.findings.filter((f) => f.code === code);

test('a clean project has no findings and zero counts', () => {
  const r = validateProject(makeProject({ elements: [el('A'), el('B')], connections: [cn('K1', 'A', 'B')] }));
  assert.deepEqual(r.findings, []);
  assert.deepEqual(r.counts, { errors: 0, warnings: 0, info: 0 });
});

test('finding shape: unique ids, severities, counts add up', () => {
  const r = validateProject(makeProject({
    elements: [el('A', { tag: 'Dup' }), el('B', { tag: 'dup' }), el('C')],
    connections: [cn('K1', 'A', 'GONE')],
  }));
  assert.equal(new Set(r.findings.map((f) => f.id)).size, r.findings.length);
  for (const f of r.findings) {
    assert.ok(['error', 'warning', 'info'].includes(f.severity));
    assert.equal(typeof f.code, 'string');
    assert.equal(typeof f.message, 'string');
  }
  const tally = (s) => r.findings.filter((f) => f.severity === s).length;
  assert.deepEqual(r.counts, { errors: tally('error'), warnings: tally('warning'), info: tally('info') });
});

test('DUPLICATE_TAG (error): case-insensitive, per kind, with jump targets', () => {
  const project = makeProject({
    elements: [el('A', { tag: 'SW-001' }), el('B', { tag: 'sw-001 ' }), el('C', { tag: 'SW-002' })],
    connections: [cn('K1', 'A', 'B', { tag: 'CBL-1' }), cn('K2', 'B', 'C', { tag: 'cbl-1' }), cn('K3', 'A', 'C', { tag: 'SW-001' })],
  });
  const dups = byCode(validateProject(project), 'DUPLICATE_TAG');
  assert.deepEqual(dups.filter((f) => f.elementId).map((f) => f.elementId).sort(), ['A', 'B']);
  assert.deepEqual(dups.filter((f) => f.connectionId).map((f) => f.connectionId).sort(), ['K1', 'K2'], 'an element tag equal to a cable tag is not a duplicate');
  assert.ok(dups.every((f) => f.severity === 'error' && f.sheetId === 'SH-01'));
});

test('BROKEN_CONNECTION (error) for a missing from / to element', () => {
  const r = validateProject(makeProject({ elements: [el('A')], connections: [cn('K1', 'A', 'GONE'), cn('K2', 'LOST', 'A')] }));
  const broken = byCode(r, 'BROKEN_CONNECTION');
  assert.deepEqual(broken.map((f) => f.connectionId).sort(), ['K1', 'K2']);
  assert.ok(broken.every((f) => f.severity === 'error' && f.sheetId === 'SH-01'));
  assert.match(broken.find((f) => f.connectionId === 'K1').message, /GONE/);
});

test('ORPHAN_ELEMENT (warning) and UNPLACED_ELEMENT (info) with jump metadata', () => {
  const project = makeProject({
    elements: [el('A'), el('B'), el('LONE'), el('OFF')],
    connections: [cn('K1', 'A', 'B'), cn('K2', 'A', 'OFF')],
    layouts: { 'SH-01': ['A', 'B', 'LONE'], 'SH-02': [] },
  });
  const r = validateProject(project);
  const orphan = byCode(r, 'ORPHAN_ELEMENT');
  assert.deepEqual(orphan.map((f) => [f.elementId, f.severity, f.sheetId]), [['LONE', 'warning', 'SH-01']]);
  const unplaced = byCode(r, 'UNPLACED_ELEMENT');
  assert.deepEqual(unplaced.map((f) => [f.elementId, f.severity]), [['OFF', 'info']]);
  assert.equal(unplaced[0].sheetId, undefined, 'an unplaced element has no sheet to jump to');
});

test('PORT_MISMATCH (warning): incompatible port families / directions / unknown ports', () => {
  const cam = (id) => el(id, { description: 'IP camera' });
  const project = makeProject({
    elements: [cam('C1'), cam('C2'), cam('C3')],
    connections: [
      cn('K1', 'C1', 'C2', { fromPortId: 'POE-IN', toPortId: 'POE-IN' }), // IN cannot drive IN
      cn('K2', 'C1', 'C3', { fromPortId: 'NOPE', toPortId: 'POE-IN' }), // unknown port
    ],
  });
  const mism = byCode(validateProject(project), 'PORT_MISMATCH');
  assert.deepEqual(mism.map((f) => f.connectionId).sort(), ['K1', 'K2']);
  assert.ok(mism.every((f) => f.severity === 'warning' && f.sheetId === 'SH-01'));
});

test('PORT_OVERSUBSCRIBED (error) when a port exceeds its capacity', () => {
  const ports = [{
    id: 'P1', label: 'P1', family: 'GENERIC', direction: 'bidir', capacity: 1,
  }];
  const project = makeProject({
    elements: [el('HUB', { ports }), el('A'), el('B')],
    connections: [cn('K1', 'HUB', 'A', { fromPortId: 'P1' }), cn('K2', 'HUB', 'B', { fromPortId: 'P1' })],
  });
  const over = byCode(validateProject(project), 'PORT_OVERSUBSCRIBED');
  assert.deepEqual(over.map((f) => [f.elementId, f.severity, f.sheetId]), [['HUB', 'error', 'SH-01']]);
  assert.match(over[0].message, /P1 2\/1/);
});

test('OPC_INTEGRITY: far end unplaced (info), far end missing (warning), stale stored OPC position (info)', () => {
  const project = makeProject({
    elements: [el('A'), el('B'), el('OFF')],
    connections: [cn('K1', 'A', 'OFF'), cn('K2', 'B', 'GONE'), cn('K3', 'A', 'B')],
    layouts: { 'SH-01': ['A'], 'SH-02': ['B'] },
    opcLayouts: { 'SH-01': { 'OPC:K3:OUT': { x: 1, y: 2 }, 'OPC:DELETED:OUT': { x: 5, y: 5 } } },
  });
  const opc = byCode(validateProject(project), 'OPC_INTEGRITY');
  const k1 = opc.find((f) => f.connectionId === 'K1');
  assert.deepEqual([k1.severity, k1.elementId, k1.sheetId], ['info', 'A', 'SH-01']);
  const k2 = opc.find((f) => f.connectionId === 'K2');
  assert.deepEqual([k2.severity, k2.elementId, k2.sheetId], ['warning', 'B', 'SH-02']);
  const stale = opc.find((f) => /DELETED/.test(f.message));
  assert.deepEqual([stale.severity, stale.sheetId], ['info', 'SH-01']);
  assert.equal(opc.length, 3, 'the valid OPC:K3:OUT position is not stale');
});

test('PAGA_OPEN_LOOP and PAGA_NETWORK_MIX (warning) come from the loop analysis', () => {
  const project = makeProject({
    elements: [el('HE', { subsystem: 'PAGA' }), el('SP', { subsystem: 'PAGA', description: 'horn speaker', powerW: 30 })],
    connections: [
      cn('P1', 'HE', 'SP', { service: 'PAGA-A', panelCircuit: 'C01' }), // outgoing, no return -> open
      cn('P2', 'HE', 'SP', { service: 'PAGA-A', panelCircuit: 'C02' }),
      cn('P3', 'SP', 'HE', { service: 'PAGA-B', panelCircuit: 'C02', loopReturn: true }), // A out / B return -> mixed
    ],
  });
  const r = validateProject(project);
  const open = byCode(r, 'PAGA_OPEN_LOOP');
  assert.deepEqual(open.map((f) => [f.severity, f.connectionId, f.sheetId]), [['warning', 'P1', 'SH-01']]);
  const mix = byCode(r, 'PAGA_NETWORK_MIX');
  assert.deepEqual(mix.map((f) => [f.severity, f.connectionId, f.sheetId]), [['warning', 'P2', 'SH-01']]);
  assert.equal(r.paga.summary.totalCircuits, 2);
});

test('POE_OVER_BUDGET (error) and POE_PORT_EXCEEDED (error when sourced, warning when assumed)', () => {
  const cams = Array.from({ length: 3 }, (_, i) => el(`CAM${i + 1}`, { description: 'IP camera', powerW: 20 }));
  const links = (sw) => cams.map((c, i) => cn(`${sw}-L${i}`, sw, c.id));
  const sourced = validateProject(makeProject({
    elements: [el('SW1', { description: 'PoE switch', portCount: 2, metadata: { wbs: 'W1', poeBudgetW: 40 } }), ...cams],
    connections: links('SW1'),
  }));
  assert.deepEqual(byCode(sourced, 'POE_OVER_BUDGET').map((f) => [f.severity, f.elementId, f.sheetId]), [['error', 'SW1', 'SH-01']]);
  assert.deepEqual(byCode(sourced, 'POE_PORT_EXCEEDED').map((f) => [f.severity, f.elementId]), [['error', 'SW1']]);

  const assumed = validateProject(makeProject({
    elements: [el('SW2', { description: '2-port PoE switch', metadata: { wbs: 'W1', poeBudgetW: 500 } }), ...cams],
    connections: links('SW2'),
  }));
  assert.deepEqual(byCode(assumed, 'POE_OVER_BUDGET'), [], 'within budget');
  assert.deepEqual(byCode(assumed, 'POE_PORT_EXCEEDED').map((f) => f.severity), ['warning'], 'port count came from the description, so it is assumed');
});

test('MISSING_SOURCE_REF (warning) only when the project has source references', () => {
  const elements = [el('A', { sourceRef: 'DOC-1' }), el('B')];
  const connections = [cn('K1', 'A', 'B'), cn('K2', 'A', 'B', { sourceRef: 'DOC-1' })];
  assert.deepEqual(byCode(validateProject(makeProject({ elements, connections })), 'MISSING_SOURCE_REF'), []);
  const r = validateProject(makeProject({ elements, connections, sourceRefs: ['DOC-1'] }));
  const missing = byCode(r, 'MISSING_SOURCE_REF');
  assert.deepEqual(missing.map((f) => f.elementId || f.connectionId).sort(), ['B', 'K1']);
  assert.ok(missing.every((f) => f.severity === 'warning' && f.sheetId === 'SH-01'));
});

test('MTO_UNCALIBRATED (warning) and UNKNOWN_CABLE_OD (info) only for MTO-linked cables', () => {
  const project = makeProject({
    elements: [el('A'), el('B')],
    connections: [
      cn('K1', 'A', 'B', { mtoLink: { physicalLengthM: null, odMm: null } }),
      cn('K2', 'A', 'B', { mtoLink: { physicalLengthM: 12.5, odMm: 6.1 } }),
      cn('K3', 'A', 'B', { mtoLink: { physicalLengthM: 3, odMm: null }, cableOdMm: 7 }), // OD known from the cable itself
      cn('K4', 'A', 'B'), // not MTO-linked: nothing to say
    ],
  });
  const r = validateProject(project);
  assert.deepEqual(byCode(r, 'MTO_UNCALIBRATED').map((f) => [f.connectionId, f.severity, f.sheetId]), [['K1', 'warning', 'SH-01']]);
  assert.deepEqual(byCode(r, 'UNKNOWN_CABLE_OD').map((f) => [f.connectionId, f.severity]), [['K1', 'info']]);
});

test('MISSING_WBS_ZONE (info) unless metadata.wbs is set or the element sits inside a zone', () => {
  const project = makeProject({
    elements: [
      { id: 'A', tag: 'A', deviceType: 'X' }, // no wbs, outside the zone
      { id: 'B', tag: 'B', deviceType: 'X' }, // no wbs, inside the zone (x = 300)
      el('C'),
    ],
    connections: [cn('K1', 'A', 'B'), cn('K2', 'B', 'C')],
    zones: [{ id: 'ZN-1', label: 'ROOM' }],
    zoneLayouts: { 'SH-01': { 'ZN-1': { x: 250, y: 50, w: 100, h: 200 } } },
  });
  const wbs = byCode(validateProject(project), 'MISSING_WBS_ZONE');
  assert.deepEqual(wbs.map((f) => [f.elementId, f.severity, f.sheetId]), [['A', 'info', 'SH-01']]);
});

test('jump helpers resolve the sheet of an element / connection', () => {
  const project = makeProject({
    elements: [el('A'), el('B'), el('C')],
    connections: [cn('K1', 'A', 'B'), cn('K2', 'A', 'C')],
    layouts: { 'SH-01': ['A'], 'SH-02': ['B', 'C'] },
  });
  assert.equal(elementSheetId(project, 'B'), 'SH-02');
  assert.equal(elementSheetId(project, 'NOPE'), undefined);
  assert.equal(connectionSheetId(project, project.db.connections[0]), 'SH-01', 'no shared sheet: falls back to the from-end sheet');
});

test('the PAGA starter template validates without throwing and reports structured findings', () => {
  const r = validateProject(buildTemplateProject('PAGA'));
  assert.ok(Array.isArray(r.findings));
  assert.ok(r.findings.every((f) => f.id && f.code && f.severity && f.message));
});
