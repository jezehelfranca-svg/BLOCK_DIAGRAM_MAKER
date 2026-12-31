import test from 'node:test';
import assert from 'node:assert/strict';
import { createEmptyProject, createEmptySheet } from '../src/core/schema.js';
import { resolveElementStatus, statusStyle, canonicalStatus, statusKey } from '../src/core/status.js';
import { spliceTarget, connectionMatches, pointAlong } from '../src/core/splice.js';
import { placeEdgeLabels, calloutSize } from '../src/export/labelPlacement.js';
import { buildSheetScene } from '../src/export/sheetScene.js';
import { exportSheetToSvg } from '../src/export/svgExporter.js';
import { exportProjectToPdf } from '../src/export/pdfExporter.js';
import { exportProjectToDxf } from '../src/export/dxfExporter.js';
import { validateProject } from '../src/core/validation.js';
import { buildPlacedMtoProject } from '../src/mto/placedExporter.js';

// ---------------------------------------------------------------------------
// Fixture: three cards in a row, the first two joined by two cables that share the same run, plus closures
// ---------------------------------------------------------------------------
function el(id, tag, over = {}) {
  return {
    id,
    tag,
    materialId: '',
    presetId: '',
    deviceType: 'Block',
    description: `${tag} description`,
    quantity: 1,
    status: 'Conceptual',
    subsystem: 'OSP',
    category: '',
    layer: '',
    elevationM: null,
    powerW: null,
    portCount: null,
    ports: [],
    sourceRef: '',
    mtoLink: null,
    metadata: {},
    _extra: {},
    ...over,
  };
}
function conn(id, tag, from, to, over = {}) {
  return {
    id,
    tag,
    fromElementId: from,
    toElementId: to,
    fromPortId: null,
    toPortId: null,
    medium: 'FIBER',
    service: '',
    cableType: 'ROUTE A, 96C SMF',
    cableOdMm: null,
    cores: null,
    status: 'Connected',
    sourceRef: '',
    panelCircuit: '',
    subcircuitId: '',
    loopReturn: false,
    mtoLink: null,
    lineStyle: 'solid',
    lineColor: '#d6246e',
    lineWidth: 2,
    metadata: {},
    _extra: {},
    ...over,
  };
}
const layout = (x, y) => ({
  x, y, scale: 1, width: 240, height: 100, _extra: {},
});

function fixture() {
  const project = createEmptyProject({ project: 'P', documentNo: 'D-1', title: 'T' });
  const sheet = createEmptySheet(0);
  sheet.id = 'S1';
  sheet.sheetNo = 'S1';
  sheet.paperSize = 'A1';
  project.sheets = [sheet];
  project.db.elements = [
    el('A', 'BLD-A', { metadata: { designStatus: 'PROPOSED' } }),
    el('B', 'BLD-B', { metadata: { metaLine: 'WBS 5100 | EXISTING INTERFACE | note' } }),
    el('C', 'BLD-C', { status: 'Required - new' }),
    el('D', 'BLD-D'),
    el('SC1', 'SC-A-1', { description: 'Splice closure on LINK-AB at BLD-A', metadata: { spliceOnLink: 'LINK-AB', atNode: 'BLD-A' } }),
    el('SC2', 'SC-B-1', { description: 'Splice closure on LINK-AB at BLD-B' }), // words only: parsed from the description
    el('SC3', 'SC-X-1', { description: 'Splice closure on LINK-NOPE at BLD-A', metadata: { spliceOnLink: 'LINK-NOPE' } }),
  ];
  db(project).connections = [
    conn('C1', 'FOC-001', 'A', 'B', { metadata: { linkTag: 'LINK-AB' } }),
    conn('C2', 'CU-001', 'A', 'B', { medium: 'COPPER', cableType: 'CU', lineColor: '#15803d' }),
    conn('C3', 'FOC-002', 'B', 'C'),
  ];
  sheet.elementLayouts = {
    A: layout(100, 300), B: layout(700, 300), C: layout(1300, 300), D: layout(700, 700),
  };
  return project;
}
const db = (p) => p.db;

// ---------------------------------------------------------------------------
test('status: names, aliases and the three places a design status can live', () => {
  assert.equal(statusKey(' Required - new '), 'REQUIRED_NEW');
  assert.equal(canonicalStatus('existing interface'), 'EXISTING');
  assert.equal(canonicalStatus('Scope TBC'), 'SCOPE_TBC');
  assert.equal(canonicalStatus('Conceptual'), '', 'a lifecycle word is not a design status');
  assert.equal(canonicalStatus(undefined), '');
  assert.equal(statusStyle('proposed').fill, '#dbeafe');
  assert.equal(resolveElementStatus({ status: 'Active', metadata: { designStatus: 'PROPOSED' } }).key, 'PROPOSED');
  assert.equal(resolveElementStatus({ status: 'Required new', metadata: {} }).key, 'REQUIRED_NEW');
  assert.equal(resolveElementStatus({ status: 'Conceptual', metadata: { metaLine: 'WBS 1900 | CONFIRM SOURCE | SoF p77' } }).key, 'CONFIRM_SOURCE');
  assert.equal(resolveElementStatus({ status: 'Conceptual', metadata: { designStatus: 'EXISTING', metaLine: 'WBS | PROPOSED' } }).key, 'EXISTING', 'explicit field wins over the text line');
  assert.equal(resolveElementStatus({ status: 'Conceptual', metadata: { metaLine: 'WBS TBC | INTERFACE_ONLY | note' } }), null);
  assert.equal(resolveElementStatus(null), null);
});

test('splice: target from fields, from words, and cable matching', () => {
  assert.deepEqual(spliceTarget({ metadata: { spliceOnLink: 'L1', atNode: 'N1' } }), { link: 'L1', node: 'N1' });
  assert.deepEqual(spliceTarget({ description: 'Splice closure on OSP-LINK-001 at OSP-EXT-001' }), { link: 'OSP-LINK-001', node: 'OSP-EXT-001' });
  assert.equal(spliceTarget({ description: 'Fibre cabinet', metadata: {} }), null);
  assert.equal(connectionMatches({ id: 'TEL12-LINK-OSP-LINK-001', tag: 'TEL12-FOC-001', metadata: { linkTag: 'OSP-LINK-001' } }, 'OSP-LINK-001'), true);
  assert.equal(connectionMatches({ id: 'TEL12-LINK-OSP-LINK-001', tag: 'x', metadata: {} }, 'OSP-LINK-001'), true, 'id suffix');
  assert.equal(connectionMatches({ id: 'a', tag: 'b', metadata: {} }, 'c'), false);
  const along = pointAlong([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }], 120);
  assert.deepEqual([along.x, along.y], [100, 20]);
  const fromEnd = pointAlong([{ x: 0, y: 0 }, { x: 100, y: 0 }], 30, true);
  assert.deepEqual([fromEnd.x, fromEnd.y], [70, 0]);
});

// ---------------------------------------------------------------------------
test('label placement: callouts that share a midpoint are separated, stay on their cable and off the cards', () => {
  const run = [{ x: 0, y: 100 }, { x: 600, y: 100 }];
  const size = calloutSize('TEL-FOC-001', 'ROUTE A');
  const items = ['a', 'b', 'c'].map((id) => ({ id, points: run, ...size }));
  const card = { x: 250, y: 60, w: 40, h: 80, weight: 3 }; // a card sitting on the midpoint
  const placed = placeEdgeLabels(items, [card], { x: 0, y: 0, w: 600, h: 300 });
  const boxes = [...placed.values()];
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      const a = boxes[i];
      const b = boxes[j];
      const overlap = Math.min(a.x + a.w, b.x + b.w) > Math.max(a.x, b.x) && Math.min(a.y + a.h, b.y + b.h) > Math.max(a.y, b.y);
      assert.equal(overlap, false, 'no two callouts overlap');
    }
    const onCard = Math.min(boxes[i].x + boxes[i].w, card.x + card.w) > Math.max(boxes[i].x, card.x) && Math.min(boxes[i].y + boxes[i].h, card.y + card.h) > Math.max(boxes[i].y, card.y);
    assert.equal(onCard, false, 'no callout covers the card');
    assert.ok(Math.abs(boxes[i].cy - 100) < size.h * 2.5, 'still next to its own cable');
  }
  const again = placeEdgeLabels(items, [card], { x: 0, y: 0, w: 600, h: 300 });
  assert.deepEqual([...again.entries()], [...placed.entries()], 'deterministic');
});

test('label placement: a lone callout keeps the midpoint', () => {
  const run = [{ x: 0, y: 0 }, { x: 400, y: 0 }];
  const size = calloutSize('T', '');
  const [only] = placeEdgeLabels([{ id: 'a', points: run, ...size }], [], null).values();
  assert.equal(only.moved, false);
  assert.equal(only.cx, 200);
});

// ---------------------------------------------------------------------------
test('scene: statuses, closures riding on cables, legend and clear callouts', () => {
  const project = fixture();
  const scene = buildSheetScene(project, 'S1');
  const byTag = Object.fromEntries(scene.elements.map((e) => [e.tag, e]));
  assert.equal(byTag['BLD-A'].design.key, 'PROPOSED');
  assert.equal(byTag['BLD-B'].design.key, 'EXISTING');
  assert.equal(byTag['BLD-C'].design.key, 'REQUIRED_NEW');
  assert.equal(byTag['BLD-D'].design, null);

  // closures SC1 + SC2 sit on the C1 cable; SC3 names a cable that is not drawn; none of them is a card
  assert.equal(scene.elements.some((e) => e.tag.startsWith('SC-')), false);
  assert.deepEqual(scene.splices.map((s) => s.tag).sort(), ['SC-A-1', 'SC-B-1']);
  const c1 = scene.edges.find((e) => e.connectionId === 'C1');
  for (const sp of scene.splices) {
    assert.equal(sp.edgeId, c1.id);
    const onLine = c1.points.some((p, i) => i > 0 && Math.abs(p.y - sp.y) < 1e-6 && sp.x >= Math.min(c1.points[i - 1].x, p.x) - 1e-6 && sp.x <= Math.max(c1.points[i - 1].x, p.x) + 1e-6);
    assert.ok(onLine, `${sp.tag} lies on its cable`);
  }
  const ends = Object.fromEntries(scene.splices.map((s) => [s.tag, s.end]));
  assert.deepEqual(ends, { 'SC-A-1': 'from', 'SC-B-1': 'to' });

  assert.deepEqual(scene.legend.rows.map((r) => r.key), ['PROPOSED', 'REQUIRED_NEW', 'EXISTING', 'SPLICE']);
  assert.equal(buildSheetScene(project, 'S1', undefined, { legend: false }).legend, null);

  // the two parallel cables A-B print their tags apart
  const labels = scene.edges.filter((e) => e.label).map((e) => e.label);
  assert.equal(labels.length, 3);
  for (let i = 0; i < labels.length; i += 1) {
    for (let j = i + 1; j < labels.length; j += 1) {
      const a = labels[i];
      const b = labels[j];
      assert.equal(Math.min(a.x + a.w, b.x + b.w) > Math.max(a.x, b.x) && Math.min(a.y + a.h, b.y + b.h) > Math.max(a.y, b.y), false);
    }
  }
});

test('scene: two closures at one cable end are spaced along the cable', () => {
  const project = fixture();
  project.db.elements.push(el('SC4', 'SC-A-2', { metadata: { spliceOnLink: 'LINK-AB', atNode: 'BLD-A' } }));
  const scene = buildSheetScene(project, 'S1');
  const atA = scene.splices.filter((s) => s.end === 'from').sort((a, b) => a.x - b.x);
  assert.equal(atA.length, 2);
  assert.ok(atA[1].x - atA[0].x >= 14 - 1e-6);
});

test('SVG: status fills, closure squares, legend; monochrome stays black and white; legend can be switched off', () => {
  const project = fixture();
  const svg = exportSheetToSvg(project, 'S1');
  assert.match(svg, /data-status="PROPOSED"/);
  assert.match(svg, /fill="#dbeafe"/);
  assert.match(svg, /fill="#ffedd5"/);
  assert.match(svg, /class="splice-closure"/);
  assert.match(svg, /<g id="legend">/);
  assert.match(svg, />REQUIRED - NEW</);
  const mono = exportSheetToSvg(project, 'S1', undefined, { monochrome: true });
  assert.doesNotMatch(mono, /#dbeafe|#ffedd5|#facc15/);
  assert.match(mono, />PROPOSED</, 'the status word is still printed');
  assert.doesNotMatch(exportSheetToSvg(project, 'S1', undefined, { legend: false }), /<g id="legend">/);
});

test('PDF and DXF carry the same statuses, closures and legend', () => {
  const project = fixture();
  const pdf = Buffer.from(exportProjectToPdf(project, undefined, { monochrome: false, includeSchedules: false })).toString('latin1');
  assert.ok(pdf.startsWith('%PDF-1.4'));
  assert.match(pdf, /LEGEND/);
  assert.match(pdf, /PROPOSED/);
  const dxf = exportProjectToDxf(project);
  assert.match(dxf, /TC_SPLICE/);
  assert.match(dxf, /TC_STATUS_PROPOSED/);
  assert.match(dxf, /STATUS=PROPOSED/);
  assert.match(dxf, /\r?\n1\r?\nLEGEND\r?\n/);
  assert.match(dxf, /SC-A-1/);
  assert.doesNotMatch(exportProjectToDxf(project, { legend: false }), /\r?\n1\r?\nLEGEND\r?\n/);
});

test('validation: a closure drawn on its cable is not reported as orphaned or unplaced', () => {
  const project = fixture();
  const report = validateProject(project);
  const about = (id) => report.findings.filter((f) => f.elementId === id).map((f) => f.code);
  assert.deepEqual(about('SC1'), []);
  assert.deepEqual(about('SC2'), []);
  assert.ok(about('SC3').includes('ORPHAN_ELEMENT'), 'a closure whose cable does not exist still is');
});

test('a route corridor is drawn as the line only, and drawAs brings the card back', () => {
  const project = createEmptyProject({ project: 'P', documentNo: 'D-1', title: 'T' });
  const sheet = project.sheets[0];
  project.db.elements.push(
    { id: 'A', tag: 'A-001', description: 'Head end', metadata: {} },
    { id: 'R', tag: 'RTE-001', description: 'Common Pipe Rack', metadata: { nodeKind: 'ROUTE_CORRIDOR' } },
  );
  project.db.connections.push({ id: 'C', tag: 'FOC-001', fromElementId: 'A', toElementId: 'R', metadata: {} });
  sheet.elementLayouts.A = { x: 100, y: 100, width: 200, height: 100 };
  sheet.elementLayouts.R = { x: 600, y: 110, width: 200, height: 100 };
  const scene = buildSheetScene(project, sheet.id);
  assert.deepEqual(scene.elements.map((e) => e.tag), ['A-001']);
  assert.deepEqual(scene.junctions.map((e) => e.tag), ['RTE-001']);
  assert.deepEqual(scene.edges[0].points.at(-1), { x: 700, y: 150 }, 'the cable runs straight to the middle of the route');
  assert.equal(scene.edges[0].noArrow, true);
  assert.ok(scene.notes.some((n) => n.text === 'Common Pipe Rack'), 'the name stays on the line');
  const svg = exportSheetToSvg(project, sheet.id);
  assert.ok(!svg.includes('RTE-001</text>'));
  assert.equal(buildPlacedMtoProject(project, {}).stats.paths, 1, 'the MTO file keeps the route and its cable');

  // A corridor with more than two cables is a hub and keeps its card.
  for (const id of ['C2', 'C3']) project.db.connections.push({ id, tag: id, fromElementId: 'A', toElementId: 'R', metadata: {} });
  assert.deepEqual(buildSheetScene(project, sheet.id).elements.map((e) => e.tag), ['A-001', 'RTE-001']);
  project.db.connections.length = 1;

  project.db.elements[1].metadata.drawAs = 'card';
  assert.deepEqual(buildSheetScene(project, sheet.id).elements.map((e) => e.tag), ['A-001', 'RTE-001']);
});
