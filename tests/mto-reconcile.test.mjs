import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseMtoProject } from '../src/mto/importer.js';
import { buildProjectFromMto } from '../src/mto/autoLayout.js';
import { compareProjectWithMto, applyReconcileDecisions } from '../src/mto/reconcile.js';
import { migrateToV2 } from '../src/core/schema.js';
import { RevisionConflictError, createHistoryState, pushHistory, undoHistory, redoHistory } from '../src/core/store.js';

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));
const link = (sourceId, extra = {}) => ({
  sourceDrawingSha256: '', sourceCollection: 'takeoffs', sourceId, physicalLengthM: null, routeAllowanceM: null, containmentTags: [], elevationLabel: '', odMm: null, ...extra,
});
const pt = (id, tagName, extra = {}) => ({
  id, type: 'point', materialKey: 'PCCTV.CAM.DOME-OUTDOOR', x: 1, y: 1, quantity: 1, ...extra, metadata: { tagName, ...(extra.metadata || {}) },
});
const cable = (id, tagName, from, to, extra = {}) => ({
  id, type: 'path', materialKey: 'SCS.CBL.CAT6A-UTP', points: [], linkedFromId: from, linkedToId: to, physicalValue: 4, metadata: { tagName }, ...extra,
});
const mto = (takeoffs, opts, over = {}) => parseMtoProject({
  calibration: { pixelsPerUnit: 10, unit: 'm' }, libraryRef: { libraryId: 'ultimate-mto-telecom', revision: 3 }, projectZones: [], wbsZones: [], materials: [], routeSegments: [], takeoffs, ...over,
}, opts).parsed;

const projectOf = ({ elements = [], connections = [], libraryRef = null }) => migrateToV2({
  schemaVersion: 'block-diagram-hybrid-v2',
  db: {
    revision: 1, meta: {}, elements, connections, zones: [], customMaterials: [], libraryRef,
  },
  sheets: [{}],
}).project;
const el = (id, tag, extra = {}) => ({ id, tag, ...extra });

const row = (rows, pred) => rows.find(pred);

test('importing then comparing the same MTO: everything MATCHED', () => {
  const parsed = parseMtoProject(fixture('mto-sample-paga-cctv.json'), { sourceDrawingSha256: 'sha-1' }).parsed;
  const { project } = buildProjectFromMto(parsed);
  const diff = compareProjectWithMto(project, parsed);
  assert.deepEqual(diff.summary.devices, {
    MATCHED: 2, DIAGRAM_ONLY: 0, MTO_ONLY: 0, TAG_CONFLICT: 0, ATTR_DRIFT: 0,
  });
  assert.deepEqual(diff.summary.connections, {
    MATCHED: 1, DIAGRAM_ONLY: 0, MTO_ONLY: 0, TAG_CONFLICT: 0, ATTR_DRIFT: 0,
  });
  assert.ok(diff.devices.every((r) => r.matchedBy === 'sourceId' && !r.needsLink));
  assert.equal(compareProjectWithMto(project, { parsed }).summary.total.devices, 2, 'a { parsed } wrapper is accepted');
});

// A diagram + MTO exercising every status at once.
function scenario() {
  const parsed = mto([
    pt('a', 'A-1'), // linked, identical            -> MATCHED
    pt('b', 'B-1', { metadata: { subsystem: 'PCCTV', zone: 'North' } }), // linked, tag/zone drift -> ATTR_DRIFT
    pt('d', 'd-1 '), // unlinked diagram tag D-1     -> MATCHED by tag, needs link
    pt('e', 'E-1'), // tag held by another identity -> TAG_CONFLICT
    pt('f', 'F-1'), // only in MTO                  -> MTO_ONLY
    cable('k1', 'CBL-1', 'a', 'b', { cableType: 'Cat6A', cableOuterDiameterMm: 7.25, physicalValue: 12.5, routeAllowanceLength: 2.5, routeVerticalLength: 3, panelCircuit: 'PNL-9' }), // drift
    cable('k2', 'CBL-2', 'a', 'f'), // MTO only
    cable('k3', 'CBL-3', 'b', 'a'), // tag conflict with diagram CBL-3 linked elsewhere
  ]);
  const project = projectOf({
    libraryRef: { libraryId: 'ultimate-mto-telecom', revision: 4 },
    elements: [
      el('EL-A', 'A-1', { mtoLink: link('a'), subsystem: 'PCCTV' }),
      el('EL-B', 'B-OLD', { mtoLink: link('b'), subsystem: 'PCCTV', metadata: { zone: 'South' } }),
      el('EL-C', 'C-1'), // diagram only
      el('EL-D', 'D-1', { subsystem: 'PCCTV' }),
      el('EL-E', 'E-1', { mtoLink: link('zzz') }),
    ],
    connections: [
      {
        id: 'CN-1', tag: 'CBL-1', fromElementId: 'EL-A', toElementId: 'EL-B', cableType: 'Old Type', cableOdMm: 6, mtoLink: link('k1', { physicalLengthM: 10, routeAllowanceM: 1 }), panelCircuit: 'PNL-1',
      },
      { id: 'CN-X', tag: 'CBL-X', fromElementId: 'EL-A', toElementId: 'EL-C' }, // diagram only
      {
        id: 'CN-3', tag: 'CBL-3', fromElementId: 'EL-A', toElementId: 'EL-D', mtoLink: link('other'),
      },
    ],
  });
  return { parsed, project };
}

test('compare classifies MATCHED / ATTR_DRIFT / TAG_CONFLICT / MTO_ONLY / DIAGRAM_ONLY', () => {
  const { parsed, project } = scenario();
  const diff = compareProjectWithMto(project, parsed);
  const dev = (sid) => row(diff.devices, (r) => r.mtoSourceId === sid);
  assert.equal(dev('a').status, 'MATCHED');
  assert.equal(dev('b').status, 'ATTR_DRIFT');
  assert.deepEqual(dev('b').diffs.map((d) => d.field).sort(), ['tag', 'zone']);
  assert.deepEqual(dev('b').diffs.find((d) => d.field === 'tag'), { field: 'tag', diagram: 'B-OLD', mto: 'B-1' });
  assert.equal(dev('d').status, 'MATCHED');
  assert.equal(dev('d').matchedBy, 'tag');
  assert.equal(dev('d').needsLink, true);
  assert.deepEqual(dev('d').actions, ['linkMatch', 'keepDiagram']);
  assert.equal(dev('e').status, 'TAG_CONFLICT');
  assert.deepEqual(dev('e').conflictWith, ['EL-E']);
  assert.equal(dev('f').status, 'MTO_ONLY');
  assert.equal(row(diff.devices, (r) => r.diagramId === 'EL-C').status, 'DIAGRAM_ONLY');
  assert.deepEqual(diff.summary.devices, {
    MATCHED: 2, DIAGRAM_ONLY: 1, MTO_ONLY: 1, TAG_CONFLICT: 1, ATTR_DRIFT: 1,
  });

  const con = (sid) => row(diff.connections, (r) => r.mtoSourceId === sid);
  assert.equal(con('k1').status, 'ATTR_DRIFT');
  assert.deepEqual(con('k1').diffs.map((d) => d.field).sort(), ['cableOdMm', 'cableType', 'mtoLengthM', 'panelCircuit', 'toTag']);
  assert.equal(con('k1').diffs.find((d) => d.field === 'mtoLengthM').diagram, 10);
  assert.equal(con('k1').diffs.find((d) => d.field === 'mtoLengthM').mto, 12.5);
  assert.equal(con('k2').status, 'MTO_ONLY');
  assert.equal(con('k3').status, 'TAG_CONFLICT');
  assert.equal(row(diff.connections, (r) => r.diagramId === 'CN-X').status, 'DIAGRAM_ONLY');
  assert.ok(diff.warnings.some((w) => /older than the project/.test(w)), 'libraryRef downgrade is flagged');
});

test('a blank / uncalibrated MTO value never counts as drift', () => {
  const parsed = mto([pt('a', 'A-1'), pt('b', 'B-1'), cable('k', 'K-1', 'a', 'b', { physicalValue: 50 })], {}, { calibration: { pixelsPerUnit: 0, unit: 'px' } });
  const project = projectOf({
    elements: [el('EL-A', 'A-1', { mtoLink: link('a'), description: 'Hand written', subsystem: 'PCCTV' }), el('EL-B', 'B-1', { mtoLink: link('b'), subsystem: 'PCCTV' })],
    connections: [{
      id: 'CN-1', tag: 'K-1', fromElementId: 'EL-A', toElementId: 'EL-B', cableOdMm: 6.5, mtoLink: link('k', { physicalLengthM: 9 }),
    }],
  });
  const diff = compareProjectWithMto(project, parsed);
  assert.equal(diff.summary.devices.ATTR_DRIFT, 0);
  assert.equal(diff.summary.connections.ATTR_DRIFT, 0);
  assert.ok(diff.warnings.some((w) => /UNCALIBRATED/.test(w)));
});

test('matching by sourceId is scoped to sourceDrawingSha256', () => {
  const parsed = mto([pt('a', 'Y-1')], { sourceDrawingSha256: 'BBB' });
  const project = projectOf({ elements: [el('EL-A', 'X-1', { mtoLink: link('a', { sourceDrawingSha256: 'AAA' }) })] });
  const diff = compareProjectWithMto(project, parsed);
  assert.deepEqual(diff.summary.devices, {
    MATCHED: 0, DIAGRAM_ONLY: 1, MTO_ONLY: 1, TAG_CONFLICT: 0, ATTR_DRIFT: 0,
  });
  const same = compareProjectWithMto(projectOf({ elements: [el('EL-A', 'X-1', { mtoLink: link('a', { sourceDrawingSha256: 'BBB' }) })] }), parsed);
  assert.equal(same.devices[0].status, 'ATTR_DRIFT'); // same drawing: matched by id, tag drifted
  assert.equal(same.devices[0].matchedBy, 'sourceId');
});

test('applyReconcileDecisions: one atomic transaction, one revision, one undo step', () => {
  const { parsed, project } = scenario();
  const before = structuredClone(project);
  const diff = compareProjectWithMto(project, parsed);
  const dev = (sid) => row(diff.devices, (r) => r.mtoSourceId === sid);
  const con = (sid) => row(diff.connections, (r) => r.mtoSourceId === sid);
  const selections = [
    { key: dev('b').key, action: 'acceptMto' },
    { key: dev('d').key, action: 'linkMatch' },
    { key: dev('e').key, action: 'acceptMto' }, // conflict: refused
    { key: dev('f').key, action: 'addMtoOnly' },
    { key: con('k1').key, action: 'acceptMto' },
    { key: con('k2').key, action: 'addMtoOnly' },
    { key: row(diff.devices, (r) => r.diagramId === 'EL-C').key, action: 'keepDiagram' },
    { key: 'dev|nope|nope', action: 'acceptMto' },
  ];
  const result = applyReconcileDecisions(project, diff, selections, { expectedRevision: project.db.revision });
  assert.deepEqual(project, before, 'input project is never mutated');
  assert.equal(result.changed, true);
  assert.equal(result.project.db.revision, project.db.revision + 1);
  assert.equal(result.applied.length, 5);
  assert.deepEqual(result.skipped.map((s) => s.key).sort(), [dev('e').key, 'dev|nope|nope'].sort());
  assert.equal(result.kept.length, 1);

  const { db } = result.project;
  const get = (id) => db.elements.find((e) => e.id === id);
  assert.equal(get('EL-B').tag, 'B-1');
  assert.equal(get('EL-B').metadata.zone, 'North');
  assert.equal(get('EL-D').mtoLink.sourceId, 'd');
  assert.equal(get('EL-D').tag, 'D-1', 'linkMatch changes the link only');
  assert.equal(get('EL-E').mtoLink.sourceId, 'zzz', 'TAG_CONFLICT is left untouched');
  assert.equal(get('EL-C').tag, 'C-1');
  const added = get('f');
  assert.equal(added.tag, 'F-1');
  assert.equal(added.mtoLink.sourceId, 'f');
  assert.ok(!result.project.sheets.some((s) => Object.hasOwn(s.elementLayouts, 'f')), 'MTO-only devices stay unplaced by default');
  assert.ok(!('x' in added) && !('y' in added) && !('z' in added), 'no MTO coordinates are copied or invented');

  const k1 = db.connections.find((c) => c.id === 'CN-1');
  assert.equal(k1.cableOdMm, 7.25);
  assert.equal(k1.cableType, 'Cat6A');
  assert.equal(k1.panelCircuit, 'PNL-9');
  assert.equal(k1.mtoLink.physicalLengthM, 12.5);
  assert.equal(k1.mtoLink.routeAllowanceM, 2.5, 'routeAllowance travels through mtoLink untouched');
  assert.equal(db.connections.find((c) => c.id === 'k2').fromElementId, 'EL-A');
  assert.equal(db.connections.find((c) => c.id === 'k2').toElementId, 'f');
  assert.equal(db.connections.find((c) => c.id === 'CN-3').mtoLink.sourceId, 'other');
  assert.equal(db.libraryRef.revision, 4, 'libraryRef is never downgraded');

  // single undo step restores everything; redo re-applies
  const history = pushHistory(createHistoryState(project), result.project);
  assert.equal(history.past.length, 1);
  const undone = undoHistory(history);
  assert.deepEqual(undone.present.db.elements, project.db.elements);
  assert.deepEqual(undone.present.db.connections, project.db.connections);
  assert.equal(undone.past.length, 0);
  assert.deepEqual(redoHistory(undone).present.db.elements, result.project.db.elements);
});

test('applyReconcileDecisions: optional placement on a sheet, unknown sheet rejected', () => {
  const { parsed, project } = scenario();
  const diff = compareProjectWithMto(project, parsed);
  const f = row(diff.devices, (r) => r.mtoSourceId === 'f');
  const result = applyReconcileDecisions(project, diff, [{ key: f.key, action: 'addMtoOnly' }], { expectedRevision: 1, placeNewOnSheetId: project.sheets[0].id });
  const layout = result.project.sheets[0].elementLayouts.f;
  assert.ok(layout && Number.isFinite(layout.x) && Number.isFinite(layout.y));
  assert.throws(() => applyReconcileDecisions(project, diff, [{ key: f.key, action: 'addMtoOnly' }], { expectedRevision: 1, placeNewOnSheetId: 'SH-99' }), RangeError);
});

test('applyReconcileDecisions: connections need both endpoints; field subsets and endpoint re-pointing', () => {
  const parsed = mto([pt('a', 'A-1'), pt('b', 'B-1'), pt('c', 'C-1'), cable('k1', 'K-1', 'a', 'c'), cable('k2', 'K-2', 'b', 'c')]);
  const project = projectOf({
    elements: [el('EL-A', 'A-1', { mtoLink: link('a') }), el('EL-B', 'B-1', { mtoLink: link('b') }), el('EL-C', 'C-1', { mtoLink: link('c') })],
    connections: [{
      id: 'CN-1', tag: 'K-1', fromElementId: 'EL-B', toElementId: 'EL-C', cableType: 'T', mtoLink: link('k1'),
    }],
  });
  const diff = compareProjectWithMto(project, parsed);
  const k1 = row(diff.connections, (r) => r.mtoSourceId === 'k1');
  assert.ok(k1.diffs.some((d) => d.field === 'fromTag'));
  const done = applyReconcileDecisions(project, diff, [{ key: k1.key, action: 'acceptMto', fields: ['fromTag'] }], { expectedRevision: 1 });
  assert.equal(done.project.db.connections[0].fromElementId, 'EL-A');
  assert.equal(done.project.db.connections[0].cableType, 'T', 'only the chosen fields change');

  // adding a cable whose device is MTO-only requires the device to be added in the same batch
  const project2 = projectOf({ elements: [el('EL-A', 'A-1', { mtoLink: link('a') })] });
  const diff2 = compareProjectWithMto(project2, parsed);
  const k2 = row(diff2.connections, (r) => r.mtoSourceId === 'k2');
  const alone = applyReconcileDecisions(project2, diff2, [{ key: k2.key, action: 'addMtoOnly' }], { expectedRevision: 1 });
  assert.equal(alone.changed, false);
  assert.equal(alone.project, project2, 'nothing applied -> same object, no revision bump');
  assert.match(alone.skipped[0].reason, /endpoint/);
  const keysFor = (...ids) => ids.map((id) => row(diff2.devices, (r) => r.mtoSourceId === id)).filter(Boolean).map((r) => ({ key: r.key, action: 'addMtoOnly' }));
  const together = applyReconcileDecisions(project2, diff2, [{ key: k2.key, action: 'addMtoOnly' }, ...keysFor('b', 'c')], { expectedRevision: 1 });
  assert.equal(together.project.db.elements.length, 3);
  assert.equal(together.project.db.connections.length, 1, 'devices are processed before connections regardless of selection order');
  assert.equal(together.project.db.revision, 2);
});

test('applyReconcileDecisions: stale diffs and wrong revisions are rejected, no partial writes', () => {
  const { parsed, project } = scenario();
  const diff = compareProjectWithMto(project, parsed);
  const f = row(diff.devices, (r) => r.mtoSourceId === 'f');
  assert.throws(() => applyReconcileDecisions(project, diff, [{ key: f.key, action: 'addMtoOnly' }], { expectedRevision: 7 }), RevisionConflictError);
  const bumped = structuredClone(project);
  bumped.db.revision = 2;
  assert.throws(() => applyReconcileDecisions(bumped, diff, [{ key: f.key, action: 'addMtoOnly' }], { expectedRevision: 2 }), RevisionConflictError);
  assert.equal(project.db.elements.length, 5);
});

test('object-map selections are accepted; actions not offered for a row are skipped', () => {
  const { parsed, project } = scenario();
  const diff = compareProjectWithMto(project, parsed);
  const a = row(diff.devices, (r) => r.mtoSourceId === 'a');
  const f = row(diff.devices, (r) => r.mtoSourceId === 'f');
  const result = applyReconcileDecisions(project, diff, { [f.key]: 'addMtoOnly', [a.key]: 'acceptMto' }, { expectedRevision: 1 });
  assert.equal(result.applied.length, 1);
  assert.match(result.skipped[0].reason, /not available/);
});
