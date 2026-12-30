import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseMtoProject } from '../src/mto/importer.js';
import { buildProjectFromMto } from '../src/mto/autoLayout.js';
import {
  D24_HEADERS, exportD24CableScheduleCsv, exportMtoLogicalSeedJson, buildMtoLogicalSeed, csvField, ceilHundredths,
} from '../src/mto/exporter.js';
import { migrateToV2 } from '../src/core/schema.js';

const pagaProject = () => {
  const parsed = parseMtoProject(readFileSync(new URL('./fixtures/mto-sample-paga-cctv.json', import.meta.url), 'utf8'), { sourceDrawingSha256: 'sha' }).parsed;
  return buildProjectFromMto(parsed).project;
};

/** Minimal RFC 4180 parser (quoted fields, doubled quotes, CR/LF inside quotes). */
function parseCsv(textValue) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < textValue.length; i += 1) {
    const ch = textValue[i];
    if (quoted) {
      if (ch === '"') { if (textValue[i + 1] === '"') { field += '"'; i += 1; } else quoted = false; } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; } else if (ch === '\r' && textValue[i + 1] === '\n') { row.push(field); rows.push(row); row = []; field = ''; i += 1; } else field += ch;
  }
  row.push(field); rows.push(row);
  return rows;
}

const withConnections = (list) => migrateToV2({
  schemaVersion: 'block-diagram-hybrid-v2',
  db: {
    revision: 1,
    meta: {},
    elements: [{ id: 'A', tag: 'A-1' }, { id: 'B', tag: 'B-1' }],
    connections: list.map((c, i) => ({
      id: `CN-${i + 1}`, tag: `CBL-${i + 1}`, fromElementId: 'A', toElementId: 'B', ...c,
    })),
  },
  sheets: [{}],
}).project;

test('D-024 headers are exact and in order', () => {
  assert.deepEqual([...D24_HEADERS], ['Cable No.', 'From', 'To', 'Cable Type', 'OD (mm)', 'Route', 'Qty']);
  const csv = exportD24CableScheduleCsv(withConnections([]));
  assert.equal(csv, 'Cable No.,From,To,Cable Type,OD (mm),Route,Qty');
});

test('D-024 rows from the PAGA/CCTV fixture', () => {
  const rows = parseCsv(exportD24CableScheduleCsv(pagaProject()));
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[1], ['HEC-PAGA-001-PCCTV-001-CBL-01', 'HEC-PAGA-001', 'HEC-PCCTV-001', 'PAGA Speaker Trunk Cable - 2P-12AWG - OD 12.5 mm', '12.5', '', '1']);
});

test('unknown cableOdMm is blank, never 0; known values are rounded up once at export', () => {
  const project = withConnections([{ cableOdMm: null }, { cableOdMm: 0 }, { cableOdMm: 12.341 }, { cableOdMm: 4.35 }, { cableOdMm: 7 }]);
  const rows = parseCsv(exportD24CableScheduleCsv(project)).slice(1);
  assert.deepEqual(rows.map((r) => r[4]), ['', '', '12.35', '4.35', '7']);
  assert.equal(project.db.connections[2].cableOdMm, 12.341, 'stored precision is untouched');
  assert.equal(ceilHundredths(4.35), 4.35, 'epsilon prevents float noise from bumping a clean value');
  assert.equal(ceilHundredths(0.1 + 0.2), 0.3);
});

test('Route comes from mtoLink.containmentTags, then metadata.routeTags, else blank (AutoRoute)', () => {
  const link = (tags) => ({
    sourceDrawingSha256: '', sourceCollection: 'takeoffs', sourceId: 's', physicalLengthM: null, routeAllowanceM: null, containmentTags: tags, elevationLabel: '', odMm: null,
  });
  const project = withConnections([
    { mtoLink: link(['CT-001', 'PT-002']) },
    { metadata: { routeTags: ['TR-1', 'TR-2'] } },
    { metadata: { routeTags: 'DB-9' } },
    { mtoLink: link([]) },
    {},
  ]);
  assert.deepEqual(parseCsv(exportD24CableScheduleCsv(project)).slice(1).map((r) => r[5]), ['CT-001 > PT-002', 'TR-1 > TR-2', 'DB-9', '', '']);
});

test('formula injection is neutralised, including control-char prefixes', () => {
  const evil = ['\t=CMD', '\u0000+1', '@SUM(A1:A9)', '=1+1', '-2+3', '  =x', '﻿=BOM', '\r+cmd', '+1'];
  const project = withConnections(evil.map((cableType) => ({ cableType })));
  const text = exportD24CableScheduleCsv(project);
  const rows = parseCsv(text).slice(1);
  assert.equal(rows.length, evil.length);
  const trigger = /^[\s\u0000-\u001F﻿]*[=+\-@\t\r]/;
  rows.forEach((r, i) => {
    assert.equal(r[3], `'${evil[i]}`, `row ${i}`);
    for (const cell of r) {
      assert.ok(!trigger.test(cell) || cell.startsWith("'"), `unsafe cell ${JSON.stringify(cell)}`);
    }
  });
  assert.equal(csvField('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"');
  assert.equal(csvField('safe text'), 'safe text');
  assert.equal(csvField(null), '');
});

test('RFC 4180 quoting round-trips commas, quotes and line breaks; Qty defaults to 1', () => {
  const project = withConnections([{ cableType: 'A,"B"\nC', metadata: { quantity: 3 } }, { cableType: ' padded ' }]);
  const rows = parseCsv(exportD24CableScheduleCsv(project)).slice(1);
  assert.equal(rows[0][3], 'A,"B"\nC');
  assert.equal(rows[0][6], '3');
  assert.equal(rows[1][3], ' padded ');
  assert.equal(rows[1][6], '1');
  assert.ok(exportD24CableScheduleCsv(project).includes('\r\n'));
});

test('logical seed JSON: uncalibrated, plain-string zones, no coordinates or lengths', () => {
  const project = pagaProject();
  const text = exportMtoLogicalSeedJson(project);
  const seed = JSON.parse(text);
  assert.deepEqual(seed, buildMtoLogicalSeed(project));
  assert.equal(seed.kind, 'block-diagram-mto-seed');
  assert.equal(seed.calibrated, false);
  assert.deepEqual(seed.calibration, { pixelsPerUnit: 0, unit: 'px' });
  assert.ok(Array.isArray(seed.projectZones) && seed.projectZones.every((z) => typeof z === 'string'));
  assert.deepEqual(seed.projectZones, ['Process Area']);
  assert.deepEqual(seed.libraryRef, { libraryId: 'ultimate-mto-telecom', revision: 3 });
  assert.equal(seed.tagConvention.project, 'HEC');
  assert.equal(seed.elements.length, 2);
  assert.equal(seed.cables.length, 1);
  assert.equal(seed.cables[0].fromTag, 'HEC-PAGA-001');
  assert.equal(seed.cables[0].cableOdMm, 12.5);
  assert.deepEqual(seed.materials.map((m) => m.key).sort(), ['PAGA.CBL.TRUNK-2P12AWG', 'PAGA.SPK.WALL-6W-A', 'PCCTV.CAM.DOME-OUTDOOR']);
  assert.equal(seed.materials.find((m) => m.key === 'PAGA.SPK.WALL-6W-A').type, 'point');

  const keys = new Set();
  const walk = (v) => { if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { keys.add(k); walk(x); } };
  walk({ ...seed, calibration: undefined });
  const forbidden = [...keys].filter((k) => /^(x|y|z|points|position)$/i.test(k) || /length|physical|allowance|vertical/i.test(k));
  assert.deepEqual(forbidden, [], 'no coordinates or lengths may be fabricated');
});
