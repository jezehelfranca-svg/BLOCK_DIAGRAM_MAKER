import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CARDINAL_EPSILON, roundUpWhole, roundUpHundredth, computeBoqSummary, boqToCsv, computePagaLoopAnalysis, computePoeBudgetAnalysis, buildOpcCrossReference, resolveElementPower,
} from '../src/core/calculators.js';
import { migrateToV2 } from '../src/core/schema.js';
import { formatLengthM, formatLengthCell } from '../src/ui/edges/format.js';

/** Build a normalised v2 project from raw pieces. `layouts` maps sheetId -> [elementIds] (placed at distinct points). */
function makeProject({
  elements = [], connections = [], layouts = { 'SH-01': null }, sourceRefs = [],
} = {}) {
  const sheets = Object.entries(layouts).map(([id, ids]) => ({
    id,
    sheetNo: id,
    elementLayouts: Object.fromEntries((ids ?? elements.map((e) => e.id)).map((eid, i) => [eid, { x: 100 + i * 200, y: 100 }])),
  }));
  return migrateToV2({
    schemaVersion: 'block-diagram-hybrid-v2',
    db: {
      revision: 1, meta: {}, elements, connections, zones: [], sourceRefs,
    },
    sheets,
  }).project;
}
const el = (id, extra = {}) => ({ id, tag: id, deviceType: 'Preset Symbol', ...extra });
const cn = (id, from, to, extra = {}) => ({
  id, tag: id, fromElementId: from, toElementId: to, ...extra,
});

// ---------------------------------------------------------------------------
test('Cardinal rounding goldens', () => {
  assert.equal(CARDINAL_EPSILON, 1e-9);
  assert.equal(roundUpWhole(39.000000001), 39);
  assert.equal(roundUpWhole(39.1), 40);
  assert.equal(roundUpWhole(39), 39);
  assert.equal(roundUpWhole(0.1 + 0.2 + 3.7), 4);
  assert.equal(roundUpHundredth(1.234), 1.24);
  assert.equal(roundUpHundredth(12.3), 12.3, 'float noise must not bump a clean value');
  assert.equal(roundUpHundredth(0.1 + 0.2), 0.3);
  assert.equal(roundUpHundredth(1.2), 1.2);
});

test('Cardinal rounding: non-finite and null are null (never 0); -0 becomes 0', () => {
  for (const bad of [null, undefined, NaN, Infinity, -Infinity, '4.5', {}]) {
    assert.equal(roundUpWhole(bad), null, String(bad));
    assert.equal(roundUpHundredth(bad), null, String(bad));
  }
  assert.ok(Object.is(roundUpWhole(-0), 0));
  assert.ok(Object.is(roundUpWhole(-1e-10), 0));
  assert.ok(Object.is(roundUpHundredth(-0), 0));
});

test('format: whole metres rounded up once; null stays blank / UNKNOWN', () => {
  assert.equal(formatLengthM(4.12), '5 m');
  assert.equal(formatLengthM(4), '4 m');
  assert.equal(formatLengthM(null), '');
  assert.equal(formatLengthM(undefined), '');
  assert.equal(formatLengthCell(4.12), '5');
  assert.equal(formatLengthCell(null), 'UNKNOWN');
});

// ---------------------------------------------------------------------------
test('computeBoqSummary counts each DB element once across sheets and rounds up once per line', () => {
  const project = makeProject({
    elements: [
      el('E1', { materialId: 'MAT-A', quantity: 1.25 }),
      el('E2', { materialId: 'MAT-A', quantity: 2.5 }),
      el('E3', { presetId: 'PRESET-X', quantity: 2 }),
      el('E4', { deviceType: 'Loose Device', quantity: 1 }),
    ],
    layouts: { 'SH-01': ['E1', 'E3'], 'SH-02': ['E1', 'E2'] }, // E1 is drawn on both sheets
  });
  const boq = computeBoqSummary(project);
  const line = (key) => boq.elements.find((l) => l.key === key);
  assert.equal(line('MAT-A').quantity, 4, '1.25 + 2.5 = 3.75 at full precision, rounded up once');
  assert.equal(line('MAT-A').elementCount, 2, 'E1 counted once although placed on two sheets');
  assert.equal(line('PRESET-X').quantity, 2);
  assert.equal(line('Loose Device').quantity, 1);
  assert.equal(boq.totalElementQuantity, 7);
});

test('computeBoqSummary: cable length is UNKNOWN (null) unless EVERY cable in the group is calibrated', () => {
  const project = makeProject({
    elements: [el('A'), el('B'), el('C')],
    connections: [
      cn('K1', 'A', 'B', { cableType: 'CAT6', mtoLink: { physicalLengthM: 10.2 } }),
      cn('K2', 'B', 'C', { cableType: 'CAT6', mtoLink: { physicalLengthM: 4.0 } }),
      cn('K3', 'A', 'C', { cableType: 'FIBRE', mtoLink: { physicalLengthM: null } }), // uncalibrated
      cn('K4', 'A', 'C', { cableType: 'FIBRE', mtoLink: { physicalLengthM: 7 } }),
      cn('K5', 'B', 'C', { medium: 'Copper' }), // no MTO link at all
      cn('K6', 'B', 'C'),
    ],
  });
  const boq = computeBoqSummary(project);
  const line = (key) => boq.cables.find((l) => l.key === key);
  assert.equal(line('CAT6').lengthM, 15, '10.2 + 4 = 14.2 at full precision, rounded up once');
  assert.equal(line('CAT6').status, 'KNOWN');
  assert.equal(line('FIBRE').lengthM, null);
  assert.equal(line('FIBRE').status, 'UNKNOWN');
  assert.equal(line('FIBRE').unknownCount, 1);
  assert.equal(line('Copper').lengthM, null, 'no mtoLink -> UNKNOWN, never 0');
  assert.equal(line('Unspecified Cable').lengthM, null);
  assert.equal(boq.totalLengthM, null, 'any UNKNOWN line makes the total UNKNOWN');
  assert.equal(boq.partialTotalM, 15);
  assert.equal(boq.unknownCableLines, 3);
});

test('computeBoqSummary: total is the sum of rounded-up lines when every line is known', () => {
  const project = makeProject({
    elements: [el('A'), el('B')],
    connections: [
      cn('K1', 'A', 'B', { cableType: 'T1', mtoLink: { physicalLengthM: 1.1 } }),
      cn('K2', 'A', 'B', { cableType: 'T2', mtoLink: { physicalLengthM: 2.1 } }),
    ],
  });
  const boq = computeBoqSummary(project);
  assert.deepEqual(boq.cables.map((l) => l.lengthM), [2, 3]);
  assert.equal(boq.totalLengthM, 5);
  assert.equal(computeBoqSummary(makeProject()).totalLengthM, 0, 'no cables at all is a genuine 0, not UNKNOWN');
});

test('boqToCsv exports UNKNOWN literally and guards formula injection', () => {
  const project = makeProject({
    elements: [el('A', { materialId: '=EVIL()', description: 'x' }), el('B')],
    connections: [cn('K1', 'A', 'B', { cableType: 'CAT6' })],
  });
  const csv = boqToCsv(computeBoqSummary(project));
  assert.match(csv, /Cable,CAT6,.*UNKNOWN,m,UNKNOWN/);
  assert.match(csv, /Total,Cable,,,UNKNOWN,m,UNKNOWN/);
  assert.ok(!/(^|,)=EVIL/.test(csv), 'formula start must be neutralised');
});

// ---------------------------------------------------------------------------
const pagaParts = (circuit, net, { withReturn = true, speakerExtra = {}, loopFlag = true } = {}) => {
  const he = `HE-${circuit}`;
  const s1 = `S1-${circuit}`;
  const s2 = `S2-${circuit}`;
  return {
    elements: [
      el(he, { subsystem: 'PAGA', description: 'PAGA amplifier head-end' }),
      el(s1, { subsystem: 'PAGA', description: 'PAGA horn speaker', powerW: 30, ...speakerExtra }),
      el(s2, { subsystem: 'PAGA', description: 'PAGA ceiling speaker 15W' }),
    ],
    connections: [
      cn(`${circuit}-1`, he, s1, { service: `PAGA-${net}`, panelCircuit: circuit }),
      cn(`${circuit}-2`, s1, s2, { service: `PAGA-${net}`, panelCircuit: circuit }),
      ...(withReturn ? [cn(`${circuit}-RET`, s2, he, { service: `PAGA-${net}`, panelCircuit: circuit, loopReturn: loopFlag })] : []),
    ],
  };
};
const merge = (...parts) => ({ elements: parts.flatMap((p) => p.elements), connections: parts.flatMap((p) => p.connections) });

test('computePagaLoopAnalysis: closed A and B loops, open loop, speaker wattage with provenance', () => {
  const project = makeProject({
    ...merge(pagaParts('C01', 'A'), pagaParts('C02', 'B'), pagaParts('C03', 'A', { withReturn: false })),
  });
  const r = computePagaLoopAnalysis(project);
  assert.deepEqual(r.summary, {
    totalCircuits: 3, closedLoops: 2, openLoops: 1, networkACount: 2, networkBCount: 1,
  });
  const c01 = r.circuits.find((c) => c.circuit === 'C01');
  assert.equal(c01.status, 'closed');
  assert.equal(c01.network, 'A');
  assert.equal(c01.returnCount, 1);
  assert.equal(c01.speakerCount, 2);
  const spk = (id) => c01.speakers.find((s) => s.elementId === id);
  assert.deepEqual([spk('S1-C01').powerW, spk('S1-C01').provenance], [30, 'sourced']);
  assert.deepEqual([spk('S2-C01').powerW, spk('S2-C01').provenance], [15, 'assumed'], 'inferred from the description');
  assert.equal(c01.totalW, 45);
  assert.equal(c01.wattageProvenance, 'assumed');
  assert.equal(r.circuits.find((c) => c.circuit === 'C02').network, 'B');
  assert.deepEqual(r.warnings.map((w) => [w.code, w.circuit]), [['PAGA_OPEN_LOOP', 'C03']]);
  assert.equal(r.circuits.find((c) => c.circuit === 'C03').openReason, 'NO_RETURN');
});

test('computePagaLoopAnalysis: unknown speaker power is UNKNOWN, never 0', () => {
  const parts = pagaParts('C01', 'A');
  parts.elements.push(el('S3', { subsystem: 'PAGA', description: 'PAGA speaker' }));
  parts.connections.push(cn('C01-3', 'S2-C01', 'S3', { service: 'PAGA-A', panelCircuit: 'C01' }));
  const c = computePagaLoopAnalysis(makeProject(parts)).circuits[0];
  assert.equal(c.unknownSpeakerCount, 1);
  assert.equal(c.totalW, null);
  assert.equal(c.partialW, 45);
  assert.equal(c.wattageProvenance, 'UNKNOWN');
  assert.equal(c.speakers.find((s) => s.elementId === 'S3').powerW, null);
});

test('computePagaLoopAnalysis: mixed A/B network is flagged; tag patterns identify the circuit and return', () => {
  const mixed = merge(
    { elements: [el('HE', { subsystem: 'PAGA' }), el('SP', { subsystem: 'PAGA', description: 'horn speaker' })], connections: [] },
  );
  mixed.connections.push(
    cn('M1', 'HE', 'SP', { tag: 'PAGA-CBL-A-C04-S01', service: 'PAGA' }),
    cn('M2', 'SP', 'HE', { tag: 'PAGA-CBL-B-C04-S02-RET', service: 'PAGA' }),
  );
  const r = computePagaLoopAnalysis(makeProject(mixed));
  assert.equal(r.circuits.length, 1);
  assert.equal(r.circuits[0].circuit, 'C04');
  assert.equal(r.circuits[0].network, 'MIXED');
  assert.equal(r.circuits[0].status, 'closed', 'the -RET tag counts as the loop return');
  assert.deepEqual(r.warnings.map((w) => w.code), ['PAGA_NETWORK_MIX']);
  assert.deepEqual([r.summary.networkACount, r.summary.networkBCount], [0, 0], 'a mixed circuit belongs to neither network');
});

test('computePagaLoopAnalysis: discontinuous loop is open; non-PAGA cables are ignored', () => {
  const parts = merge(pagaParts('C01', 'A'));
  parts.elements.push(el('X1'), el('X2'));
  parts.connections.push(cn('LAN', 'X1', 'X2', { service: 'Ethernet' }));
  parts.connections = parts.connections.filter((c) => c.id !== 'C01-2'); // break the chain
  const r = computePagaLoopAnalysis(makeProject(parts));
  assert.equal(r.summary.totalCircuits, 1);
  assert.equal(r.circuits[0].status, 'open');
  assert.equal(r.circuits[0].openReason, 'DISCONTINUOUS');
  assert.deepEqual(computePagaLoopAnalysis(makeProject()).summary, {
    totalCircuits: 0, closedLoops: 0, openLoops: 0, networkACount: 0, networkBCount: 0,
  });
});

// ---------------------------------------------------------------------------
const cameras = (n, extra = {}) => Array.from({ length: n }, (_, i) => el(`CAM${i + 1}`, { description: 'IP camera', ...extra }));
const camLinks = (n, switchId = 'SW1') => Array.from({ length: n }, (_, i) => cn(`L${i + 1}`, switchId, `CAM${i + 1}`));

test('computePoeBudgetAnalysis: port over-subscription and wattage over-budget', () => {
  const project = makeProject({
    elements: [el('SW1', { description: '4-port PoE switch', portCount: 4, metadata: { poeBudgetW: 60 } }), ...cameras(5, { powerW: 15 })],
    connections: camLinks(5),
  });
  const r = computePoeBudgetAnalysis(project);
  const sw = r.switches[0];
  assert.equal(sw.portCount, 4);
  assert.equal(sw.portCountProvenance, 'sourced');
  assert.equal(sw.connectedPorts, 5);
  assert.equal(sw.portsExceeded, true);
  assert.equal(sw.totalW, 75);
  assert.equal(sw.budgetW, 60);
  assert.equal(sw.overBudget, true);
  assert.deepEqual(r.warnings.map((w) => w.code).sort(), ['POE_OVER_BUDGET', 'POE_PORT_EXCEEDED']);
  assert.deepEqual(r.summary, {
    totalSwitches: 1, overBudget: 1, portsExceeded: 1, unknownPowerDevices: 0, totalDevices: 5,
  });
});

test('computePoeBudgetAnalysis: within limits is clean; exactly at budget is not over', () => {
  const project = makeProject({
    elements: [el('SW1', { description: 'PoE switch', portCount: 8, metadata: { poeBudgetW: 30 } }), ...cameras(2, { powerW: 15 })],
    connections: camLinks(2),
  });
  const sw = computePoeBudgetAnalysis(project).switches[0];
  assert.equal(sw.overBudget, false);
  assert.equal(sw.portsExceeded, false);
});

test('computePoeBudgetAnalysis: absent port count is assumed, absent budget / power are UNKNOWN (never 0)', () => {
  const project = makeProject({
    elements: [el('SW1', { description: 'PoE switch' }), ...cameras(2), el('CAM3', { description: 'IP camera', metadata: { poeClass: 3 } })],
    connections: camLinks(3),
  });
  const r = computePoeBudgetAnalysis(project);
  const sw = r.switches[0];
  assert.deepEqual([sw.portCount, sw.portCountProvenance], [24, 'assumed']);
  assert.deepEqual([sw.budgetW, sw.budgetProvenance], [null, 'UNKNOWN']);
  assert.equal(sw.overBudget, null, 'cannot judge without a budget');
  assert.equal(sw.unknownPowerCount, 2);
  const cam3 = sw.devices.find((d) => d.elementId === 'CAM3');
  assert.deepEqual([cam3.powerW, cam3.provenance], [15.4, 'assumed'], 'PoE class 3 -> 15.4 W');
  assert.equal(sw.devices.find((d) => d.elementId === 'CAM1').powerW, null);
  assert.ok(r.warnings.some((w) => w.code === 'POE_UNKNOWN_POWER'));
  assert.ok(r.warnings.some((w) => w.code === 'POE_BUDGET_UNKNOWN'));
});

test('computePoeBudgetAnalysis: over budget is still detected when some draws are UNKNOWN; uplinks are not counted as ports', () => {
  const project = makeProject({
    elements: [
      el('SW1', { description: 'PoE switch', portCount: 8, metadata: { poeBudgetW: 20 } }),
      el('SW2', { description: 'PoE core switch', portCount: 8 }),
      el('CAM1', { description: 'IP camera', powerW: 25 }),
      el('CAM2', { description: 'IP camera' }),
    ],
    connections: [cn('L1', 'SW1', 'CAM1'), cn('L2', 'SW1', 'CAM2'), cn('UP', 'SW1', 'SW2')],
  });
  const sw = computePoeBudgetAnalysis(project).switches.find((s) => s.elementId === 'SW1');
  assert.equal(sw.connectedPorts, 2, 'the SW1-SW2 uplink is not an access port');
  assert.equal(sw.overBudget, true);
  assert.equal(sw.unknownPowerCount, 1);
});

test('resolveElementPower never defaults to 0', () => {
  assert.deepEqual(resolveElementPower({ powerW: null }), { powerW: null, provenance: 'UNKNOWN' });
  assert.deepEqual(resolveElementPower({ powerW: 0 }), { powerW: 0, provenance: 'sourced' });
  assert.deepEqual(resolveElementPower({ powerW: null, description: 'Horn 30 W' }), { powerW: 30, provenance: 'assumed' });
});

// ---------------------------------------------------------------------------
test('buildOpcCrossReference lists one row per cross-sheet connection with grid refs', () => {
  const project = makeProject({
    elements: [el('A'), el('B'), el('C')],
    connections: [cn('K1', 'A', 'B', { service: 'DATA' }), cn('K2', 'A', 'C')],
    layouts: { 'SH-01': ['A', 'C'], 'SH-02': ['B'] },
  });
  const rows = buildOpcCrossReference(project);
  assert.equal(rows.length, 1, 'K2 is drawn on one shared sheet, so it is not an OPC');
  assert.deepEqual(
    [rows[0].connectionId, rows[0].fromTag, rows[0].fromSheetId, rows[0].toTag, rows[0].toSheetId, rows[0].service],
    ['K1', 'A', 'SH-01', 'B', 'SH-02', 'DATA'],
  );
  assert.match(rows[0].fromGrid, /^[A-H][1-8]$/);
  assert.match(rows[0].toGrid, /^[A-H][1-8]$/);
});
