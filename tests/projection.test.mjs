import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PAPER_SIZES, computeGridRef, deriveCrossSheetOpcs, projectSheetToFlow, deleteSheet, duplicateSheet, addSheet,
  unplaceElements, deleteElements, createConnection, placeNewElement, snap,
} from '../src/core/projection.js';
import { createEmptyProject, validateProjectStructure } from '../src/core/schema.js';
import { applyTransaction } from '../src/core/store.js';
import { buildUnifiedCatalog } from '../src/core/catalog.js';
import { buildTemplateProject, TEMPLATE_KEYS, TEMPLATE_SPECS } from '../src/data/templates.js';
import presetSymbols from '../src/generated/presetSymbols.json' with { type: 'json' };

const tx = (project, fn) => applyTransaction(project, fn, { expectedRevision: project.db.revision });

test('PAPER_SIZES are the ISO sheet sizes in flow units', () => {
  assert.deepEqual({ ...PAPER_SIZES.A3 }, { w: 1188, h: 840 });
  assert.deepEqual({ ...PAPER_SIZES.A2 }, { w: 1680, h: 1188 });
  assert.deepEqual({ ...PAPER_SIZES.A1 }, { w: 2376, h: 1680 });
  assert.deepEqual({ ...PAPER_SIZES.A0 }, { w: 3360, h: 2376 });
});

test('computeGridRef: corners, quadrants, clamping and defaults', () => {
  const { w, h } = PAPER_SIZES.A1;
  assert.equal(computeGridRef(0, 0), 'A1');
  assert.equal(computeGridRef(w - 1, h - 1), 'H8');
  assert.equal(computeGridRef(w - 1, 0), 'A8');
  assert.equal(computeGridRef(0, h - 1), 'H1');
  assert.equal(computeGridRef((w / 8) * 2 + 1, (h / 8) * 2 + 1), 'C3'); // column 3 / row C start at 2/8
  assert.equal(computeGridRef((w / 8) * 2 - 1, (h / 8) * 2 - 1), 'B2'); // just before the boundary
  assert.equal(computeGridRef(w * 0.4, h * 0.2, 'A1'), 'B4');
  assert.equal(computeGridRef(w * 0.99, h * 0.99), 'H8');
  assert.equal(computeGridRef(-50, -50), 'A1');
  assert.equal(computeGridRef(99999, 99999), 'H8');
  assert.equal(computeGridRef(1187, 839, 'A3'), 'H8');
  assert.equal(computeGridRef(1188 / 2 + 1, 840 / 2 + 1, 'A3'), 'E5');
  assert.equal(computeGridRef(100, 100, 'bogus'), 'A1'); // unknown paper falls back to A1
});

test('PAGA starter is a 2-sheet v2 project that validates', () => {
  const project = buildTemplateProject('PAGA');
  assert.equal(project.schemaVersion, 'block-diagram-hybrid-v2');
  assert.deepEqual(project.sheets.map((s) => s.id), ['SH-01', 'SH-02']);
  assert.ok(validateProjectStructure(project).valid);
  assert.ok(project.db.sourceRefs.length >= 1);
});

test('every template resolves its preset symbols and places every element exactly once', () => {
  const presetIds = new Set(presetSymbols.map((p) => p.id));
  for (const key of TEMPLATE_KEYS) {
    const project = buildTemplateProject(key);
    assert.ok(validateProjectStructure(project).valid, key);
    for (const [, presetId, tag] of TEMPLATE_SPECS[key].nodes) if (presetId) assert.ok(presetIds.has(presetId), `${key}: ${tag}`);
    for (const el of project.db.elements) {
      const placed = project.sheets.filter((s) => Object.hasOwn(s.elementLayouts, el.id));
      assert.equal(placed.length, 1, `${key}:${el.id}`);
    }
  }
});

test('deriveCrossSheetOpcs produces paired OUT / IN descriptors with remote sheet + grid refs', () => {
  const project = buildTemplateProject('PAGA');
  const opcs = deriveCrossSheetOpcs(project);
  const out = opcs['SH-01'].find((o) => o.opcKey === 'OPC:P-A1:OUT');
  const inn = opcs['SH-02'].find((o) => o.opcKey === 'OPC:P-A1:IN');
  assert.ok(out && inn);
  assert.equal(out.direction, 'OUT');
  assert.equal(out.connectionId, 'P-A1');
  assert.equal(out.connectionTag, 'GROUP A CIRCUIT');
  assert.equal(out.service, 'PAGA');
  assert.equal(out.medium, 'Speaker Cable');
  assert.equal(out.remoteSheetId, 'SH-02');
  assert.equal(out.remoteSheetNo, 'SH-02');
  assert.equal(out.remoteElementId, 'JB-A');
  assert.equal(out.remoteElementTag, 'DISTRIBUTION JB - A');
  // JB-A sits at (400,180) 180x110 on A1 => centre (490,235) => column 2 (297 wide), row B (210 tall).
  assert.equal(out.remoteGridRef, computeGridRef(490, 235, 'A1'));
  assert.equal(out.remoteGridRef, 'B2');
  assert.equal(inn.direction, 'IN');
  assert.equal(inn.remoteSheetId, 'SH-01');
  assert.equal(inn.remoteSheetNo, 'SH-01');
  assert.equal(inn.remoteElementId, 'MC-A');
  assert.equal(inn.remoteGridRef, 'B2'); // MC-A centre (530,235)
  // 4 cross-sheet connections -> 4 OUT on SH-01 and 4 IN on SH-02; intra-sheet ones produce none.
  assert.equal(opcs['SH-01'].length, 4);
  assert.ok(opcs['SH-01'].every((o) => o.direction === 'OUT'));
  assert.equal(opcs['SH-02'].length, 4);
  assert.ok(opcs['SH-02'].every((o) => o.direction === 'IN'));
});

test('OPCs are never stored in db; only their visual position lives on the sheet', () => {
  const project = buildTemplateProject('PAGA');
  assert.ok(!JSON.stringify(project.db).includes('OPC:'));
  assert.ok(Object.keys(project.sheets[0].opcLayouts).every((k) => k.startsWith('OPC:')));
  const flow = projectSheetToFlow(project, 'SH-01');
  const opcNode = flow.nodes.find((n) => n.id === 'OPC:P-A1:OUT');
  assert.deepEqual(opcNode.position, { x: 720, y: 170 }); // from sheet.opcLayouts
  const moved = tx(project, (d) => { delete d.sheets[0].opcLayouts['OPC:P-A1:OUT']; });
  const auto = projectSheetToFlow(moved, 'SH-01').nodes.find((n) => n.id === 'OPC:P-A1:OUT');
  assert.ok(Number.isFinite(auto.position.x) && Number.isFinite(auto.position.y)); // default placement
  assert.ok(!JSON.stringify(moved.db).includes('OPC:'));
});

test('projectSheetToFlow: nodes, zones, ordinary edges and OPC half-edges', () => {
  const project = buildTemplateProject('PAGA');
  const catalog = buildUnifiedCatalog(project.db.customMaterials);
  const flow = projectSheetToFlow(project, 'SH-01', catalog.byId);
  assert.equal(flow.sheet.id, 'SH-01');
  const byType = (t) => flow.nodes.filter((n) => n.type === t).map((n) => n.id).sort();
  assert.deepEqual(byType('telecom'), ['MC-A', 'MC-B', 'OAP']);
  assert.deepEqual(byType('zone'), ['zone-control']);
  assert.deepEqual(byType('opc'), ['OPC:P-A1:OUT', 'OPC:P-B1:OUT', 'OPC:P-BCN:OUT', 'OPC:P-HSS:OUT']);
  const mc = flow.nodes.find((n) => n.id === 'MC-A');
  assert.equal(mc.data.tag, 'PAGA MAIN CABINET A');
  assert.equal(mc.data.subsystem, 'PAGA');
  assert.equal(mc.data.quantity, 1);
  assert.ok(mc.data.ports.length > 0, 'typed ports default from getDefaultPortsForElement');
  assert.ok(mc.data.symbol?.svg, 'symbol artwork resolved from the catalogue');
  // Only the intra-sheet connection is an ordinary edge; the rest are half-edges element -> OPC.
  assert.deepEqual(flow.edges.filter((e) => !e.data.opc).map((e) => e.id), ['P-OAP']);
  const half = flow.edges.find((e) => e.id === 'EDGE:OPC:P-A1:OUT');
  assert.equal(half.source, 'MC-A');
  assert.equal(half.target, 'OPC:P-A1:OUT');
  const flow2 = projectSheetToFlow(project, 'SH-02', catalog.byId);
  const inHalf = flow2.edges.find((e) => e.id === 'EDGE:OPC:P-A1:IN');
  assert.equal(inHalf.source, 'OPC:P-A1:IN');
  assert.equal(inHalf.target, 'JB-A');
  assert.equal(flow2.derivedOpcs.length, 4);
  assert.throws(() => projectSheetToFlow(project, 'SH-99'), RangeError);
});

test('explicit element ports are projected and ports default when absent', () => {
  const project = tx(buildTemplateProject('PAGA'), (d) => {
    d.db.elements.find((e) => e.id === 'MC-A').ports = [{ id: 'X1', label: 'Custom', family: 'ETH', direction: 'out', capacity: 3 }];
  });
  const flow = projectSheetToFlow(project, 'SH-01');
  assert.deepEqual(flow.nodes.find((n) => n.id === 'MC-A').data.ports.map((p) => p.id), ['X1']);
  assert.ok(flow.nodes.find((n) => n.id === 'MC-B').data.ports.length > 0);
});

test('changing a tag in db.elements updates its node AND the remote sheet OPC label', () => {
  const project = buildTemplateProject('PAGA');
  const renamed = tx(project, (d) => { d.db.elements.find((e) => e.id === 'JB-A').tag = 'JB-A-RENAMED'; });
  const sh2 = projectSheetToFlow(renamed, 'SH-02');
  assert.equal(sh2.nodes.find((n) => n.id === 'JB-A').data.tag, 'JB-A-RENAMED');
  const sh1 = projectSheetToFlow(renamed, 'SH-01');
  assert.equal(sh1.nodes.find((n) => n.id === 'OPC:P-A1:OUT').data.remoteElementTag, 'JB-A-RENAMED');
  assert.equal(sh1.derivedOpcs.find((o) => o.opcKey === 'OPC:P-A1:OUT').remoteElementTag, 'JB-A-RENAMED');
  // ...and the reverse direction.
  const renamed2 = tx(project, (d) => { d.db.elements.find((e) => e.id === 'MC-A').tag = 'MC-A-NEW'; });
  assert.equal(projectSheetToFlow(renamed2, 'SH-02').nodes.find((n) => n.id === 'OPC:P-A1:IN').data.remoteElementTag, 'MC-A-NEW');
});

test('changing a sheetNo flows into the remote OPC reference text', () => {
  const project = tx(buildTemplateProject('PAGA'), (d) => { d.sheets[1].sheetNo = 'SH-07'; });
  const node = projectSheetToFlow(project, 'SH-01').nodes.find((n) => n.id === 'OPC:P-A1:OUT');
  assert.equal(node.data.remoteSheetNo, 'SH-07');
  assert.match(node.data.remoteRef, /→ SH-07 \[B2\]/);
});

test('moving an element to another sheet re-derives the OPCs (no stored OPC to go stale)', () => {
  const project = tx(buildTemplateProject('PAGA'), (d) => {
    // Put JB-A on SH-01 next to MC-A: P-A1 becomes an ordinary edge on SH-01.
    delete d.sheets[1].elementLayouts['JB-A'];
    d.sheets[0].elementLayouts['JB-A'] = { x: 900, y: 180, scale: 1 };
  });
  const opcs = deriveCrossSheetOpcs(project);
  assert.ok(!opcs['SH-01'].some((o) => o.connectionId === 'P-A1'));
  assert.ok(!opcs['SH-02'].some((o) => o.connectionId === 'P-A1'));
  assert.ok(projectSheetToFlow(project, 'SH-01').edges.some((e) => e.id === 'P-A1' && !e.data.opc));
  // P-A2 (JB-A -> SPK-A) is now cross-sheet in the other direction.
  assert.ok(opcs['SH-01'].some((o) => o.opcKey === 'OPC:P-A2:OUT' && o.remoteSheetId === 'SH-02'));
});

test('deleting a sheet keeps every db element (they become unplaced) and drops its OPCs', () => {
  const project = buildTemplateProject('PAGA');
  const before = project.db.elements.map((e) => e.id).sort();
  const after = tx(project, (d) => deleteSheet(d, 'SH-02'));
  assert.deepEqual(after.db.elements.map((e) => e.id).sort(), before);
  assert.equal(after.db.connections.length, project.db.connections.length);
  assert.equal(after.db.zones.length, project.db.zones.length);
  assert.deepEqual(after.sheets.map((s) => s.id), ['SH-01']);
  const placed = new Set(Object.keys(after.sheets[0].elementLayouts));
  const unplaced = after.db.elements.filter((e) => !placed.has(e.id)).map((e) => e.id).sort();
  assert.deepEqual(unplaced, ['BCN', 'HSS', 'JB-A', 'JB-B', 'SPK-A', 'SPK-B']);
  assert.equal(deriveCrossSheetOpcs(after)['SH-01'].length, 0);
  assert.ok(validateProjectStructure(after).valid);
  assert.throws(() => tx(after, (d) => deleteSheet(d, 'SH-01')), /at least one sheet/);
  assert.throws(() => tx(project, (d) => deleteSheet(d, 'SH-404')), RangeError);
  assert.equal(project.sheets.length, 2, 'input project is not mutated');
});

test('unplace keeps the record, hard delete removes it with its connections and layouts', () => {
  const project = buildTemplateProject('PAGA');
  const unplaced = tx(project, (d) => unplaceElements(d, 'SH-01', ['MC-A']));
  assert.ok(unplaced.db.elements.some((e) => e.id === 'MC-A'));
  assert.ok(!('MC-A' in unplaced.sheets[0].elementLayouts));
  const gone = tx(project, (d) => deleteElements(d, ['MC-A']));
  assert.ok(!gone.db.elements.some((e) => e.id === 'MC-A'));
  assert.ok(!gone.db.connections.some((c) => c.fromElementId === 'MC-A' || c.toElementId === 'MC-A'));
  assert.ok(!Object.keys(gone.sheets[0].opcLayouts).some((k) => k.startsWith('OPC:P-A1:') || k.startsWith('OPC:P-HSS:')));
  assert.ok(validateProjectStructure(gone).valid);
});

test('addSheet / duplicateSheet clone content as new db records and keep the project valid', () => {
  const project = buildTemplateProject('PAGA');
  const added = tx(project, (d) => { addSheet(d); });
  assert.deepEqual(added.sheets.map((s) => s.id), ['SH-01', 'SH-02', 'SH-03']);
  const dup = tx(project, (d) => { duplicateSheet(d, 'SH-02'); }); // mutators must not return a value
  assert.equal(dup.sheets.length, 3);
  const copy = dup.sheets[2];
  assert.equal(Object.keys(copy.elementLayouts).length, Object.keys(project.sheets[1].elementLayouts).length);
  assert.equal(dup.db.elements.length, project.db.elements.length + Object.keys(project.sheets[1].elementLayouts).length);
  assert.ok(Object.keys(copy.elementLayouts).every((id) => !project.db.elements.some((e) => e.id === id)));
  assert.ok(validateProjectStructure(dup).valid);
});

test('placeNewElement + createConnection build valid, uniquely tagged records', () => {
  const catalog = buildUnifiedCatalog([]);
  const entry = catalog.byId.get('PRESET-S.2.1');
  const project = tx(createEmptyProject({ project: 'T' }), (d) => {
    placeNewElement(d, 'SH-01', entry, 103, 205, { sourceRef: 'DOC-1' });
    placeNewElement(d, 'SH-01', entry, 400, 205);
  });
  const [a, b] = project.db.elements;
  assert.notEqual(a.id, b.id);
  assert.notEqual(a.tag, b.tag);
  assert.deepEqual({ x: project.sheets[0].elementLayouts[a.id].x, y: project.sheets[0].elementLayouts[a.id].y }, { x: snap(103), y: snap(205) });
  assert.equal(a.sourceRef, 'DOC-1');
  const linked = tx(project, (d) => {
    createConnection(d, { fromElementId: a.id, toElementId: b.id });
    createConnection(d, { fromElementId: a.id, toElementId: b.id });
  });
  assert.equal(linked.db.connections.length, 2);
  assert.notEqual(linked.db.connections[0].tag, linked.db.connections[1].tag);
  assert.ok(validateProjectStructure(linked).valid);
  assert.throws(() => tx(linked, (d) => createConnection(d, { fromElementId: a.id, toElementId: 'nope' })), RangeError);
});
