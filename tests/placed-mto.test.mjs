import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseMtoProject } from '../src/mto/importer.js';
import { buildProjectFromMto } from '../src/mto/autoLayout.js';
import { buildPlacedMtoProject, exportPlacedMtoJson, PLACED_MTO_VERSION } from '../src/mto/placedExporter.js';
import { buildSheetScene } from '../src/export/sheetScene.js';
import { exportSheetToSvg } from '../src/export/svgExporter.js';
import { validateProjectStructure } from '../src/core/schema.js';

const RAW = readFileSync(new URL('./fixtures/mto-placed-blockdiagram.json', import.meta.url), 'utf8');
const imported = (options = {}) => buildProjectFromMto(parseMtoProject(RAW).parsed, { placement: 'mto', ...options });

test('importer: reads positions from points[], pages, design status and annotations', () => {
  const { parsed, warnings } = parseMtoProject(RAW);
  assert.deepEqual(warnings, []);
  const a = parsed.elements.find((e) => e.tag === 'A-001');
  assert.deepEqual(a.placement, { page: 1, x: 600, y: 500 });
  assert.equal(a.designStatus, 'PROPOSED');
  assert.equal(a.nodeKind, 'HEAD_END');
  assert.equal(a.system, 'TEL-01');
  assert.equal(parsed.elements.find((e) => e.tag === 'SC-AB-B').spliceOnLink, 'LINK-AB');
  const cable = parsed.connections.find((c) => c.sourceId === 'T1-LAB');
  assert.equal(cable.page, 1);
  assert.equal(cable.drawnPoints.length, 4);
  assert.equal(cable.cableTag, 'TEL01-FOC-001');
  assert.equal(parsed.annotations.length, 6);
  assert.equal(parsed.wbsZones.find((z) => z.id === 'T1-A-WBS').nodeId, 'A-001');
});

test('importer: the default (generated) layout is unchanged and still ignores coordinates', () => {
  const { project } = buildProjectFromMto(parseMtoProject(RAW).parsed);
  assert.ok(project.sheets.every((s) => !s._extra?.mtoPlacement));
  const el = project.db.elements.find((e) => e.tag === 'A-001');
  assert.equal(el.metadata.mtoMetadata, undefined, 'raw MTO metadata is only kept for the placed import');
});

test('placed import: one sheet per page, positions scaled, status, closures without cards, no duplicate labels', () => {
  const { project, warnings } = imported();
  assert.equal(validateProjectStructure(project).valid, true);
  assert.deepEqual(project.sheets.map((s) => s.sheetNo), ['TEL-01', 'TEL-02']);
  assert.equal(project.sheets[0].title, 'DATA LAN');
  assert.equal(project.sheets[0].revision, 'Rev19');
  assert.deepEqual(project.sheets[0]._extra.mtoPlacement, { page: 1, flowPerPixel: 0.5, originX: 0, originY: 0 });

  const s1 = project.sheets[0];
  const a = s1.elementLayouts['T1-A']; // WBS enclosure 360..840 x 395..605 -> 240 x 105 at half scale
  assert.deepEqual([a.x, a.y, a.width, a.height], [180, 197.5, 240, 105]);
  assert.equal(s1.elementLayouts['T1-SC'], undefined, 'a splice closure has no card');
  assert.deepEqual(Object.keys(s1.elementLayouts).sort(), ['T1-A', 'T1-B', 'T1-C']);

  const texts = s1.notes.map((n) => n.text);
  assert.deepEqual(texts, ['WBS 100 | PROPOSED | basis note', 'DESIGN HOLDS: route survey'], 'title, block label and cable tag are not repeated as notes');
  assert.equal(s1.notes[0].fontSize, 9.1, 'labelScale 0.65 at half scale');

  assert.ok(warnings.some((w) => /LINK-AD|TEL12-X-001/.test(w)), 'the cable between pages is reported');
  const cable = project.db.connections.find((c) => c.id === 'T1-LAB');
  assert.equal(cable.tag, 'TEL01-FOC-001');
  assert.equal(cable.metadata.linkTag, 'LINK-AB');
  assert.equal(cable.lineColor, '#DB2777');
});

test('placed import: refuses a file with no drawn positions', () => {
  const raw = JSON.parse(RAW);
  for (const t of raw.takeoffs) if (t.type === 'point') t.points = [];
  assert.throws(() => buildProjectFromMto(parseMtoProject(raw).parsed, { placement: 'mto' }), /no placed point takeoffs/);
});

test('placed import: a page that does not fit A1 moves up a size, then shrinks', () => {
  const widen = (x) => {
    const raw = JSON.parse(RAW);
    raw.takeoffs.find((t) => t.id === 'T2-E').points[0].x = x;
    raw.wbsZones.find((z) => z.id === 'T2-E-WBS').points = [{ x: x - 240, y: 395 }, { x: x + 240, y: 395 }, { x: x + 240, y: 605 }, { x: x - 240, y: 605 }];
    return buildProjectFromMto(parseMtoProject(raw).parsed, { placement: 'mto' });
  };
  const wide = widen(5200);
  assert.equal(wide.project.sheets[1].paperSize, 'A0');
  assert.equal(wide.project.sheets[1]._extra.mtoPlacement.flowPerPixel, 0.5);
  const huge = widen(20000);
  assert.equal(huge.project.sheets[1].paperSize, 'A0');
  assert.ok(huge.project.sheets[1]._extra.mtoPlacement.flowPerPixel < 0.5);
  assert.ok(huge.warnings.some((w) => /[Pp]age 2/.test(w)));
});

test('the placed project draws with status colours, a closure on its cable, and no overlapping callouts', () => {
  const { project } = imported();
  const scene = buildSheetScene(project, 'TEL-01');
  assert.deepEqual(scene.elements.map((e) => [e.tag, e.design?.key ?? null]).sort(), [['A-001', 'PROPOSED'], ['B-001', 'EXISTING'], ['C-001', null]]);
  assert.equal(scene.splices.length, 1);
  assert.equal(scene.splices[0].end, 'to');
  assert.match(exportSheetToSvg(project, 'TEL-01'), /class="splice-closure"/);
});

test('placed export: every card, cable and closure lands on its MTO page at its drawn place', () => {
  const { project } = imported();
  const { master, stats, warnings } = buildPlacedMtoProject(project, { savedAt: '2026-12-30T00:00:00Z' });
  assert.equal(master.version, PLACED_MTO_VERSION);
  assert.equal(master.savedAt, '2026-12-30T00:00:00Z');
  assert.deepEqual(stats, {
    sheets: 2, points: 6, paths: 3, annotations: master.annotations.length, wbsZones: 5, materials: 2,
  });

  const byId = new Map(master.takeoffs.map((t) => [t.id, t]));
  const a = byId.get('T1-A');
  assert.equal(a.type, 'point');
  assert.equal(a.page, 1);
  assert.deepEqual(a.points, [{ x: 600, y: 500, z: 0 }], 'card centre on the original pixel');
  assert.equal(a.metadata.tagName, 'A-001', 'AGENTS contract: point tag in metadata.tagName');
  assert.equal(byId.get('T2-D').page, 2);

  const cable = byId.get('T1-LAB');
  assert.equal(cable.type, 'path');
  assert.equal(cable.metadata.linkedFromId, 'T1-A');
  assert.equal(cable.metadata.linkedToId, 'T1-B');
  assert.equal(cable.metadata.tagName, 'LINK-AB');
  assert.equal(cable.metadata.cableTag, 'TEL01-FOC-001');
  assert.equal(cable.physicalValue, null, 'no length is invented');
  assert.ok(cable.points.length >= 2);
  assert.equal(cable.points[0].x, 840, 'leaves the card edge');
  assert.equal(cable.points.at(-1).x, 1560, 'enters the other card edge');

  const closure = byId.get('T1-SC');
  assert.equal(closure.page, 1);
  assert.equal(closure.metadata.spliceOnLink, 'LINK-AB');
  assert.equal(closure.metadata.atNode, 'B-001');
  assert.ok(closure.points[0].x > 1500 && closure.points[0].x < 1560, 'near the B end of the cable');

  assert.equal(byId.has('T12-LAD'), false, 'a cable between two pages has no page to live on');
  assert.ok(warnings.some((w) => /TEL12-X-001/.test(w)));
  assert.ok(warnings.some((w) => /uncalibrated/.test(w)));
});

test('placed export: contract invariants (zones, calibration, no rounded lengths)', () => {
  const { project } = imported();
  const { master } = buildPlacedMtoProject(project, {});
  assert.ok(master.projectZones.every((z) => typeof z === 'string'));
  assert.equal(master.projectZones[0], 'Default');
  assert.ok(master.wbsZones.every((z) => Array.isArray(z.points) && z.points.length >= 3));
  assert.deepEqual(master.calibration.pixelsPerUnit, 0);
  assert.equal(master.calibration.unit, 'px');
  assert.equal(master.drawingSource, null);
  assert.deepEqual(master.libraryRef, { libraryId: 'ultimate-mto-telecom', revision: 3 });
  assert.ok(master.takeoffs.every((t) => t.physicalValue === null));
  // what the MTO app needs to open a file
  assert.ok(master.calibration && Array.isArray(master.materials) && Array.isArray(master.takeoffs));
  const ids = new Set(master.materials.map((m) => m.id));
  assert.ok(master.takeoffs.every((t) => ids.has(t.materialId)), 'every takeoff names a material that the file defines');
  // text annotations: title, block labels, cable tags and the notes
  const texts = master.annotations.map((x) => x.text);
  assert.ok(texts.includes('TEL-01 DATA LAN | SYSTEM BLOCK DIAGRAM | REV 19 | PRELIMINARY'));
  assert.ok(texts.includes('Core switch'));
  assert.ok(texts.includes('TEL01-FOC-001'));
  assert.ok(texts.includes('DESIGN HOLDS: route survey'));
  assert.equal(master.annotations.every((x) => x.type === 'text' && Array.isArray(x.points) && x.points.length === 1), true);
  assert.equal(buildPlacedMtoProject(project, { labels: false }).master.annotations.length, 2, 'labels:false keeps only the notes that were imported');
});

test('placed export: update in place keeps the drawing, calibration and history of the base file', () => {
  const { project } = imported();
  const base = JSON.parse(RAW);
  base.revisionHistory = { schema: 'mto-revision-history', revisions: [{ id: 1 }] };
  base.projectData = { schema: 'ultimate-mto-project-data', revision: 7 };
  const { master, warnings } = buildPlacedMtoProject(project, { baseMaster: base, savedAt: 'now' });
  assert.deepEqual(master.drawingSource, base.drawingSource);
  assert.deepEqual(master.calibration, base.calibration);
  assert.deepEqual(master.revisionHistory, base.revisionHistory);
  assert.deepEqual(master.projectData, base.projectData);
  assert.deepEqual(master.materials, base.materials, 'base materials win');
  assert.equal(master.version, '2.4');
  assert.equal(master.savedAt, 'now');
  assert.ok(!warnings.some((w) => /uncalibrated/.test(w)));
  assert.ok(base.takeoffs.length === 10 && JSON.stringify(base).includes('"T12-LAD"'), 'the base object is not modified');
});

test('placed round trip: import -> export -> import gives the same blocks, cables, links and positions', () => {
  const first = imported().project;
  const { master } = buildPlacedMtoProject(first, { baseMaster: JSON.parse(RAW) });
  const second = buildProjectFromMto(parseMtoProject(JSON.stringify(master)).parsed, { placement: 'mto' }).project;
  assert.deepEqual(second.db.elements.map((e) => [e.id, e.tag, e.metadata.designStatus ?? null]), first.db.elements.map((e) => [e.id, e.tag, e.metadata.designStatus ?? null]));
  assert.deepEqual(second.db.connections.map((c) => [c.id, c.fromElementId, c.toElementId, c.tag]), first.db.connections.filter((c) => c.id !== 'T12-LAD').map((c) => [c.id, c.fromElementId, c.toElementId, c.tag]));
  for (const sheet of first.sheets) {
    const other = second.sheets.find((s) => s.sheetNo === sheet.sheetNo);
    assert.deepEqual(Object.fromEntries(Object.entries(other.elementLayouts).map(([k, v]) => [k, [v.x, v.y, v.width, v.height]])), Object.fromEntries(Object.entries(sheet.elementLayouts).map(([k, v]) => [k, [v.x, v.y, v.width, v.height]])));
  }
});

test('exportPlacedMtoJson returns parseable JSON with its warnings', () => {
  const out = exportPlacedMtoJson(imported().project, {});
  assert.equal(JSON.parse(out.json).takeoffs.length, out.stats.points + out.stats.paths);
  assert.ok(Array.isArray(out.warnings));
});
