import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { parseMtoProject } from '../src/mto/importer.js';
import { buildProjectFromMto } from '../src/mto/autoLayout.js';
import { exportD24CableScheduleCsv } from '../src/mto/exporter.js';
import { buildUnifiedCatalog } from '../src/core/catalog.js';
import { projectSheetToFlow, deriveCrossSheetOpcs } from '../src/core/projection.js';
import { validateProject } from '../src/core/validation.js';
import { computeBoqSummary } from '../src/core/calculators.js';
import { exportSheetToSvg } from '../src/export/svgExporter.js';
import { exportProjectToPdf } from '../src/export/pdfExporter.js';
import { exportProjectToDxf } from '../src/export/dxfExporter.js';

const DEVICES = 500;
const CABLES = 650;
const BUDGET_MS = 3000;

const SUBSYSTEMS = [
  { code: 'PAGA', key: 'PAGA.SPK.WALL-6W-A', name: 'PAGA LOUDSPEAKER - WALL/STRUCTURE MOUNTED "A" (6W)', color: '#eab308' },
  { code: 'PCCTV', key: 'PCCTV.CAM.DOME-OUTDOOR', name: 'SECURITY WEATHER PROOF OUTDOOR DOME CAMERA', color: '#14b8a6' },
  { code: 'SCS', key: 'SCS.AP.WIFI-INDOOR', name: 'Indoor Wireless Access Point', color: '#3b82f6' },
  { code: 'PAGA', key: 'PAGA.AMP.RACK-240W', name: 'PAGA Rack Power Amplifier 240W', color: '#f59e0b' },
];
const CABLE_KEYS = [
  { key: 'PAGA.CBL.TRUNK-2P12AWG', name: 'PAGA Speaker Trunk Cable - 2P-12AWG - OD 12.5 mm', od: 12.5 },
  { key: 'SCS.CBL.CAT6A-UTP', name: 'CAT6A UTP Cable - OD 7.2 mm', od: 7.2 },
];
const ZONES = ['Zone A - Process', 'Zone B - Utilities', 'Zone C - Offices', 'Zone D - Tank Farm', 'Zone E - Jetty'];

/** Deterministic synthetic Ultimate MTO export: 500 point takeoffs + 650 linked path takeoffs. */
function buildSyntheticMto() {
  const wbsZones = ZONES.map((name, i) => ({
    id: `wbs-${i + 1}`,
    name,
    points: [
      { x: i * 1000, y: 0 }, { x: i * 1000 + 990, y: 0 }, { x: i * 1000 + 990, y: 800 }, { x: i * 1000, y: 800 },
    ],
  }));
  const materials = [
    ...SUBSYSTEMS.map((s) => ({ key: s.key, name: s.name, type: 'point', unit: 'pcs', color: s.color })),
    ...CABLE_KEYS.map((c) => ({
      key: c.key, name: c.name, type: 'path', unit: 'm', color: '#F59E0B', slack: 1, waste: 5,
    })),
  ];
  const takeoffs = [];
  const idOf = (i) => `tp-${i + 1}`;
  for (let i = 0; i < DEVICES; i += 1) {
    const sub = SUBSYSTEMS[i % SUBSYSTEMS.length];
    const zoneIndex = Math.floor(i / (DEVICES / ZONES.length));
    takeoffs.push({
      id: idOf(i),
      type: 'point',
      materialKey: sub.key,
      x: zoneIndex * 1000 + 20 + ((i * 37) % 940),
      y: 20 + ((i * 53) % 760),
      quantity: 1,
      metadata: { tagName: `HEC-${sub.code}-${String(i + 1).padStart(4, '0')}` },
    });
  }
  for (let c = 0; c < CABLES; c += 1) {
    const from = c % DEVICES;
    let to = (from * 7 + 13 + c) % DEVICES;
    if (to === from) to = (to + 1) % DEVICES;
    const cable = CABLE_KEYS[c % CABLE_KEYS.length];
    takeoffs.push({
      id: `tk-${c + 1}`,
      type: 'path',
      materialKey: cable.key,
      points: [],
      linkedFromId: idOf(from),
      linkedToId: idOf(to),
      physicalValue: 5 + ((c * 11) % 90) + 0.123456789,
      routeAllowanceLength: 1.5,
      routeVerticalLength: 2.25,
      cableOuterDiameterMm: cable.od,
      metadata: { tagName: `HEC-CBL-${String(c + 1).padStart(4, '0')}` },
    });
  }
  return {
    calibration: { pixelsPerUnit: 50, unit: 'm' },
    libraryRef: { libraryId: 'ultimate-mto-telecom', revision: 3 },
    tagConvention: { project: 'HEC', uppercase: true, returnSuffix: 'RET' },
    projectZones: ZONES,
    wbsZones,
    materials,
    routeSegments: [],
    takeoffs,
  };
}

test(`${DEVICES}-device / ${CABLES}-cable MTO pipeline completes under ${BUDGET_MS} ms with all exports valid`, () => {
  const rawJson = JSON.stringify(buildSyntheticMto()); // generation is outside the timed pipeline

  const t0 = performance.now();
  const { parsed } = parseMtoProject(rawJson, { sourceFileName: 'synthetic-500.json', sourceDrawingSha256: 'perf' });
  const { project } = buildProjectFromMto(parsed, { maxDevicesPerSheet: 40 });
  const catalogMap = buildUnifiedCatalog(project.db.customMaterials).byId;
  const flow = projectSheetToFlow(project, project.sheets[0].id, catalogMap);
  const validation = validateProject(project);
  const boq = computeBoqSummary(project);
  const svg = exportSheetToSvg(project, project.sheets[0].id, catalogMap);
  const pdf = exportProjectToPdf(project, catalogMap);
  const dxf = exportProjectToDxf(project);
  const csv = exportD24CableScheduleCsv(project);
  const elapsed = performance.now() - t0;

  console.log(`perf-stress: ${project.db.elements.length} elements, ${project.db.connections.length} connections, ${project.sheets.length} sheets in ${elapsed.toFixed(0)} ms`);
  assert.ok(elapsed < BUDGET_MS, `pipeline took ${elapsed.toFixed(0)} ms (budget ${BUDGET_MS} ms)`);

  // counts preserved exactly
  assert.equal(parsed.elements.length, DEVICES);
  assert.equal(parsed.connections.length, CABLES);
  assert.equal(project.db.elements.length, DEVICES);
  assert.equal(project.db.connections.length, CABLES);

  // multi-sheet pagination with derived cross-sheet OPCs
  assert.ok(project.sheets.length > 1, 'expected multiple sheets');
  const placedIds = project.sheets.flatMap((s) => Object.keys(s.elementLayouts ?? {}));
  assert.equal(placedIds.length, DEVICES, 'every device is laid out on a sheet');
  assert.equal(new Set(placedIds).size, DEVICES, 'no device is laid out on two sheets');
  const opcList = Object.values(deriveCrossSheetOpcs(project)).flat();
  const outs = opcList.filter((o) => o.direction === 'OUT');
  const ins = opcList.filter((o) => o.direction === 'IN');
  assert.ok(outs.length > 0, 'cross-sheet cables must yield derived OPCs');
  assert.equal(outs.length, ins.length, 'every OUT OPC is paired with an IN OPC');
  assert.ok(flow && Array.isArray(flow.nodes) && flow.nodes.length > 0, 'sheet 1 projects to React Flow nodes');
  assert.ok(Array.isArray(flow.edges), 'sheet 1 projects to React Flow edges');

  // analysis outputs exist
  assert.ok(Array.isArray(validation.findings), 'validation returns findings');
  assert.ok(boq && typeof boq === 'object', 'BOQ summary computed');

  // exports are non-empty and well-formed
  assert.ok(svg.length > 0 && svg.includes('<svg'), 'SVG export');
  const pdfText = Buffer.from(pdf).toString('latin1');
  assert.ok(pdfText.length > 0 && pdfText.startsWith('%PDF-1.4'), 'PDF 1.4 export');
  assert.ok(dxf.length > 0 && dxf.includes('AC1009'), 'DXF AC1009 export');
  assert.ok(csv.startsWith('Cable No.,From,To,Cable Type,OD (mm),Route,Qty'), 'D-024/D-025 CSV headers');
  assert.equal(csv.split('\r\n').filter(Boolean).length, CABLES + 1, 'one CSV row per cable plus header');
});
