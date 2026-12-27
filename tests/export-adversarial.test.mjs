import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTemplateProject } from '../src/data/templates.js';
import { buildUnifiedCatalog } from '../src/core/catalog.js';
import { PAPER_SIZES } from '../src/core/projection.js';
import {
  sanitizeCsvCell, exportEquipmentCsv, exportCableScheduleCsv, exportOpcScheduleCsv, exportBoqCsv, exportD24CableScheduleCsv,
  CABLE_HEADERS, CABLE_COLUMN, buildCableRows,
} from '../src/export/csvExporter.js';
import { exportD24CableScheduleCsv as mtoD24 } from '../src/mto/exporter.js';
import { exportSheetToSvg, exportAllSheetsToSvg, xmlEscape } from '../src/export/svgExporter.js';
import {
  exportProjectToPdf, sanitizePdfText, pdfLiteral, PDF_SCHEDULE_ROWS_PER_PAGE,
} from '../src/export/pdfExporter.js';
import { exportProjectToDxf, sanitizeDxfText } from '../src/export/dxfExporter.js';

const project = () => structuredClone(buildTemplateProject('PAGA'));
const catalog = buildUnifiedCatalog(project().db.customMaterials).byId;
const latin1 = (bytes) => Buffer.from(bytes).toString('latin1');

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

/** Every start tag is closed in order, no stray `<` `>` in text, no bare `&`. */
function assertWellFormedXml(xml) {
  const body = xml.replace(/^<\?xml[^>]*\?>\s*/, '');
  assert.ok(!/&(?!(?:amp|lt|gt|quot|apos);)/.test(body), 'bare ampersand');
  const re = /<(\/?)([A-Za-z][\w:.-]*)((?:\s+[\w:.-]+="[^"<>]*")*)\s*(\/?)>/g;
  const stack = [];
  let last = 0;
  let m;
  while ((m = re.exec(body)) !== null) {
    assert.ok(!/[<>]/.test(body.slice(last, m.index)), `stray angle bracket near: ${body.slice(Math.max(0, m.index - 40), m.index)}`);
    last = re.lastIndex;
    const [, closing, name, , selfClose] = m;
    if (closing) assert.equal(stack.pop(), name, `mismatched </${name}>`);
    else if (!selfClose) stack.push(name);
  }
  assert.ok(!/[<>]/.test(body.slice(last)), 'trailing stray angle bracket');
  assert.deepEqual(stack, [], 'unclosed elements');
}

const startTags = (xml) => [...xml.matchAll(/<([A-Za-z][\w:.-]*)((?:\s+[\w:.-]+="[^"<>]*")*)\s*\/?>/g)];

// ---------------------------------------------------------------------------
// SVG
// ---------------------------------------------------------------------------
test('SVG: valid document, ISO paper size, border grid and engineering title block', () => {
  const p = project();
  p.sheets[0].paperSize = 'A3';
  const svg = exportSheetToSvg(p, p.sheets[0].id, catalog);
  assert.match(svg, /^<\?xml version="1\.0" encoding="UTF-8"\?>\n<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" /);
  assert.ok(svg.includes('width="420mm" height="297mm"'));
  assert.ok(svg.includes(`viewBox="0 0 ${PAPER_SIZES.A3.w} ${PAPER_SIZES.A3.h}"`));
  assertWellFormedXml(svg);
  for (const label of ['PROJECT', 'CLIENT', 'CONTRACTOR', 'TITLE', 'DOCUMENT NO.', 'SHEET', 'REV', 'SOURCE REFERENCES']) assert.ok(svg.includes(`>${label}</text>`), label);
  assert.ok(svg.includes(`>${xmlEscape(p.db.meta.documentNo)}</text>`));
  assert.ok(svg.includes(`>${xmlEscape(p.db.meta.project)}</text>`));
  assert.ok(svg.includes('>SH-01 of 2</text>'));
  for (const n of ['1', '8', 'A', 'H']) assert.ok(svg.includes(`>${n}</text>`), `grid ${n}`);
  for (const el of p.db.elements.filter((e) => p.sheets[0].elementLayouts[e.id])) assert.ok(svg.includes(xmlEscape(el.tag)), el.tag);
});

test('SVG: all sheets, unique file names, off-page connector chevrons', () => {
  const p = project();
  const files = exportAllSheetsToSvg(p, catalog);
  assert.equal(files.length, p.sheets.length);
  assert.equal(new Set(files.map((f) => f.filename)).size, files.length);
  for (const f of files) {
    assert.match(f.filename, /^[A-Za-z0-9._-]+\.svg$/);
    assert.equal(f.sheetNo, p.sheets.find((s) => s.id === f.sheetId).sheetNo);
    assertWellFormedXml(f.svg);
  }
  assert.ok(files[0].svg.includes('class="opc"'), 'derived OPC drawn on the sheet that owns the cross-sheet end');
  assert.equal(exportAllSheetsToSvg(p, catalog, { sheetIds: [p.sheets[1].id] }).length, 1);
});

test('SVG: monochrome theme is black-on-white only; colour theme keeps colours', () => {
  const p = project();
  const colours = (svg) => new Set([...svg.matchAll(/(?:stroke|fill)="(#[0-9a-fA-F]{3,8})"/g)].map((m) => m[1].toLowerCase()));
  const mono = colours(exportSheetToSvg(p, p.sheets[0].id, catalog, { monochrome: true }));
  assert.ok([...mono].every((c) => c === '#000000' || c === '#ffffff'), [...mono].join(','));
  assert.ok(colours(exportSheetToSvg(p, p.sheets[0].id, catalog, { monochrome: false })).size > 2);
});

test('SVG XSS: hostile symbol artwork is stripped at the export boundary', () => {
  const p = project();
  const sheet = p.sheets[0];
  const placed = p.db.elements.filter((e) => sheet.elementLayouts[e.id]);
  const hostile = new Map(catalog);
  const evil = [
    '<script>alert(1)</script>',
    '<g onload="alert(2)"><circle cx="5" cy="5" r="3" onclick="alert(3)" fill="url(javascript:alert(4))"/></g>',
    '<foreignObject><div xmlns="http://www.w3.org/1999/xhtml">x</div></foreignObject>',
    '<style>*{background:url(javascript:alert(5))}</style>',
    '<a href="javascript:alert(6)"><rect x="1" y="1" width="9" height="9"/></a>',
    '<path d="M0 0L9 9" stroke="red"/>',
  ].join('');
  placed.forEach((el, i) => {
    const entry = catalog.get(el.presetId) || catalog.get(el.materialId);
    assert.ok(entry, `catalogue entry for ${el.id}`);
    // first: markup that stays parseable (sanitised), second: markup that breaks out of the <svg> wrapper (rejected outright)
    hostile.set(entry.id, { ...entry, svg: i % 2 === 0 ? evil : `</svg><script>alert(7)</script><svg xmlns="http://www.w3.org/2000/svg">${evil}` });
  });
  const svg = exportSheetToSvg(p, sheet.id, hostile);
  assertWellFormedXml(svg);
  assert.ok(!/<script/i.test(svg), '<script> survived');
  assert.ok(!/javascript:/i.test(svg), 'javascript: survived');
  assert.ok(!/<foreignObject|<style|<a[ >]/i.test(svg), 'disallowed element survived');
  for (const [, , attrText] of startTags(svg)) assert.ok(!/\son[a-z]+\s*=/i.test(attrText), `event handler attribute survived: ${attrText.slice(0, 80)}`);
  assert.ok(svg.includes('<path d="M0 0L9 9"'), 'allow-listed artwork is kept');
});

test('SVG XSS: project text and attribute values are escaped, colours are validated', () => {
  const p = project();
  const sheet = p.sheets[0];
  const payload = '"><script>alert(1)</script><img src=x onerror=alert(2)>&\'';
  const placed = p.db.elements.filter((e) => sheet.elementLayouts[e.id]);
  placed[0].tag = payload;
  placed[0].description = payload;
  p.db.meta.project = payload;
  p.db.meta.client = '\u0001\u0008bad￾ control';
  sheet.title = payload;
  p.db.zones[0].label = payload;
  p.db.zones[0].lineColor = 'red" onload="alert(3)';
  p.db.zones[0].fillColor = 'url(javascript:alert(4))';
  p.db.connections[0].lineColor = '#fff" onmouseover="alert(5)';
  p.db.connections[0].tag = payload;
  sheet.notes.push({
    id: 'NT-X', kind: 'text', text: `${payload}\n${payload}`, x: 10, y: 10, fontSize: 12, fontWeight: '700', color: '"><script>', _extra: {},
  });
  const svg = exportSheetToSvg(p, sheet.id, catalog);
  assertWellFormedXml(svg);
  assert.ok(!/<script/i.test(svg) && !/<img/i.test(svg));
  assert.ok(svg.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(!/[\u0001\u0008￾]/.test(svg), 'XML-illegal characters removed');
  for (const [, , attrText] of startTags(svg)) assert.ok(!/\son[a-z]+\s*=/i.test(attrText), `event handler attribute survived: ${attrText.slice(0, 80)}`);
  assert.ok(!svg.includes('javascript:'));
});

test('SVG: non-finite coordinates never reach the output', () => {
  const p = project();
  const sheet = p.sheets[0];
  const first = Object.keys(sheet.elementLayouts)[0];
  sheet.elementLayouts[first].x = Number.NaN;
  sheet.elementLayouts[first].y = Number.POSITIVE_INFINITY;
  sheet.notes.push({
    id: 'NT-N', kind: 'text', text: 'n', x: Number.NaN, y: 1, fontSize: Number.NaN, fontWeight: '400', color: '#000000', _extra: {},
  });
  const svg = exportSheetToSvg(p, sheet.id, catalog);
  assert.ok(!/NaN|Infinity/.test(svg));
  assertWellFormedXml(svg);
});

test('SVG: unknown sheet is an error, not a silent empty drawing', () => {
  assert.throws(() => exportSheetToSvg(project(), 'NOPE', catalog), RangeError);
});

// ---------------------------------------------------------------------------
// PDF 1.4
// ---------------------------------------------------------------------------
function pdfObjects(bytes) {
  const text = latin1(bytes);
  const startxref = Number(/startxref\n(\d+)\n%%EOF$/.exec(text)?.[1]);
  assert.ok(Number.isInteger(startxref), 'startxref present');
  assert.equal(text.slice(startxref, startxref + 5), 'xref\n');
  const lines = text.slice(startxref).split('\n');
  const [first, count] = lines[1].split(' ').map(Number);
  assert.equal(first, 0);
  const entries = lines.slice(2, 2 + count);
  assert.equal(entries[0], '0000000000 65535 f ');
  entries.slice(1).forEach((entry, i) => {
    assert.match(entry, /^\d{10} 00000 n $/);
    assert.equal(entry.length, 19, 'each xref entry is 20 bytes with its newline');
    assert.ok(text.startsWith(`${i + 1} 0 obj\n`, Number(entry.slice(0, 10))), `xref offset of object ${i + 1}`);
  });
  assert.match(text, new RegExp(`/Size ${count} /Root 1 0 R`));
  return text;
}

const pageCount = (text) => (text.match(/\/Type \/Page(?![s\w])/g) || []).length;

/** Tokenise a content stream; return the operators outside string literals, failing on an unterminated string. */
function operatorsOf(stream) {
  const ops = [];
  let i = 0;
  while (i < stream.length) {
    const ch = stream[i];
    if (ch === '(') {
      let depth = 1;
      i += 1;
      while (i < stream.length && depth > 0) {
        if (stream[i] === '\\') i += 1;
        else if (stream[i] === '(') depth += 1;
        else if (stream[i] === ')') depth -= 1;
        i += 1;
      }
      assert.equal(depth, 0, 'unterminated PDF string');
    } else if (/\s|\[|\]/.test(ch)) i += 1;
    else {
      let j = i;
      while (j < stream.length && !/[\s()[\]]/.test(stream[j])) j += 1;
      const token = stream.slice(i, j);
      if (/^[A-Za-z*]+$/.test(token)) ops.push(token);
      i = j;
    }
  }
  return ops;
}
function withoutStrings(stream) {
  let out = '';
  let i = 0;
  while (i < stream.length) {
    if (stream[i] === '(') {
      let depth = 1;
      i += 1;
      while (i < stream.length && depth > 0) {
        if (stream[i] === '\\') i += 1;
        else if (stream[i] === '(') depth += 1;
        else if (stream[i] === ')') depth -= 1;
        i += 1;
      }
      out += '()';
    } else { out += stream[i]; i += 1; }
  }
  return out;
}
const ALLOWED_OPS =new Set(['q', 'Q', 'cm', 'j', 'J', 'w', 'd', 'RG', 'rg', 're', 'm', 'l', 'c', 'h', 'S', 'f', 'B', 'n', 'BT', 'ET', 'Tf', 'Tm', 'Tj']);

test('PDF 1.4: header, EOF, xref offsets, built-in fonts, page count = sheets + schedule pages', () => {
  const p = project();
  const bytes = exportProjectToPdf(p, catalog);
  assert.ok(bytes instanceof Uint8Array);
  const text = pdfObjects(bytes);
  assert.ok(text.startsWith('%PDF-1.4\n'));
  assert.ok(text.endsWith('%%EOF'));
  assert.ok(text.includes('/BaseFont /Helvetica ') && text.includes('/BaseFont /Helvetica-Bold '));
  assert.ok(!/\/FontFile|http:|https:|\/URI|\/JavaScript|\/OpenAction|\/Launch/.test(text), 'no external fonts, links or actions');
  assert.equal(pageCount(text), p.sheets.length + 2, 'sheets + 1 equipment page + 1 cable page');
  assert.equal(pageCount(latin1(exportProjectToPdf(p, catalog, { includeSchedules: false }))), p.sheets.length);
  assert.equal(pageCount(latin1(exportProjectToPdf(p, catalog, { sheetIds: [p.sheets[1].id] }))), 1 + 2);
  assert.match(text, /\/Type \/Pages \/Count \d+ \/Kids/);
  const sheetPage = /\/MediaBox \[0 0 (\d+(?:\.\d+)?) (\d+(?:\.\d+)?)\]/.exec(text);
  assert.ok(Math.abs(Number(sheetPage[1]) - 841 * (72 / 25.4)) < 0.1, 'A1 landscape width in points');
});

test('PDF: schedules paginate (28 rows per page) and the page count follows', () => {
  const p = project();
  const template = p.db.elements[0];
  for (let i = 0; i < 3 * PDF_SCHEDULE_ROWS_PER_PAGE; i += 1) p.db.elements.push({ ...structuredClone(template), id: `X-${i}`, tag: `X-${i}` });
  const text = pdfObjects(exportProjectToPdf(p, catalog));
  const equipmentPages = Math.ceil(p.db.elements.length / PDF_SCHEDULE_ROWS_PER_PAGE);
  assert.equal(pageCount(text), p.sheets.length + equipmentPages + 1);
});

test('PDF: empty selection still yields a valid one-page file', () => {
  const text = pdfObjects(exportProjectToPdf(project(), catalog, { sheetIds: [], includeSchedules: false }));
  assert.equal(pageCount(text), 1);
});

test('PDF: literal-string escaping and ASCII transliteration', () => {
  assert.equal(sanitizePdfText('日本語 é→(x)'), '??? e->(x)');
  assert.equal(sanitizePdfText('a\u0000b\r\nc\u007Fd'), 'abcd');
  assert.equal(pdfLiteral('a\\b(c)d'), '(a\\\\b\\(c\\)d)');
  assert.equal(pdfLiteral(null), '()');
});

test('PDF adversarial: hostile text cannot close a string or inject operators; output stays ASCII and finite', () => {
  const p = project();
  const sheet = p.sheets[0];
  const placed = p.db.elements.filter((e) => sheet.elementLayouts[e.id]);
  const attack = ') Tj ET /F9 99 Tf 0 0 m 9999 9999 l S BT (';
  placed[0].tag = attack;
  placed[0].description = `${attack}\\\\ 日本語 \u0000\r\n`;
  p.db.meta.project = `${attack} \\) \\`;
  p.db.meta.title = '))))((((';
  sheet.title = attack;
  p.db.zones[0].label = attack;
  p.db.connections[0].tag = attack;
  p.db.connections[0].cableType = attack;
  sheet.notes.push({
    id: 'NT-P', kind: 'text', text: `${attack}\n${attack}`, x: Number.NaN, y: 5, fontSize: 12, fontWeight: '700', color: '#000000', _extra: {},
  });
  const bytes = exportProjectToPdf(p, catalog);
  const text = pdfObjects(bytes);
  assert.ok(bytes.every((b, i) => i < 16 || b < 128), 'plain ASCII after the binary-marker comment');
  assert.ok(!/NaN|Infinity/.test(text));
  const streams = [...text.matchAll(/stream\n([\s\S]*?)\nendstream/g)].map((m) => m[1]);
  assert.equal(streams.length, pageCount(text));
  for (const stream of streams) {
    const ops = operatorsOf(stream);
    assert.ok(ops.every((op) => ALLOWED_OPS.has(op)), `unexpected operator: ${ops.find((op) => !ALLOWED_OPS.has(op))}`);
    const count = (op) => ops.filter((o) => o === op).length;
    assert.equal(count('BT'), count('ET'));
    assert.equal(count('BT'), count('Tj'), 'every text object shows exactly one string');
    assert.equal(count('q'), count('Q'));
  }
  // The payload text is still present, but only INSIDE string literals: nothing outside them selects font F9.
  for (const stream of streams) assert.ok(!/\/F9/.test(withoutStrings(stream)), 'no injected font resource selection');
});

// ---------------------------------------------------------------------------
// DXF R12 (AC1009)
// ---------------------------------------------------------------------------
function dxfPairs(dxf) {
  const lines = dxf.split('\r\n');
  assert.equal(lines.pop(), '', 'file ends with a line break');
  assert.equal(lines.length % 2, 0, 'group code / value pairs');
  const pairs = [];
  for (let i = 0; i < lines.length; i += 2) {
    assert.match(lines[i], /^\d+$/, `group code expected at line ${i + 1}, got "${lines[i]}"`);
    pairs.push([Number(lines[i]), lines[i + 1]]);
  }
  return pairs;
}
const countPair = (pairs, code, value) => pairs.filter(([c, v]) => c === code && v === value).length;

test('DXF R12: structure, layers, tiled sheets and HEC_TELECOM XDATA', () => {
  const p = project();
  const dxf = exportProjectToDxf(p);
  const pairs = dxfPairs(dxf);
  assert.deepEqual(pairs[0], [0, 'SECTION']);
  assert.deepEqual(pairs.at(-1), [0, 'EOF']);
  assert.ok(pairs.some(([c, v]) => c === 1 && v === 'AC1009'));
  assert.deepEqual(pairs.filter(([c]) => c === 2).filter(([, v]) => ['HEADER', 'TABLES', 'ENTITIES'].includes(v)).map(([, v]) => v), ['HEADER', 'TABLES', 'ENTITIES']);
  assert.equal(countPair(pairs, 0, 'SECTION'), 3);
  assert.equal(countPair(pairs, 0, 'ENDSEC'), 3);
  assert.equal(countPair(pairs, 0, 'EOF'), 1);
  const layerNames = new Set(pairs.filter(([c], i) => c === 2 && pairs[i - 1]?.[1] === 'LAYER').map(([, v]) => v));
  for (const name of ['TC_TITLEBLOCK', 'TC_ZONE', 'TC_ZONE_TEXT', 'TC_LINK', 'TC_LINK_TEXT', 'TC_OPC', 'TC_ANNOTATION']) assert.ok(layerNames.has(name), name);
  assert.ok([...layerNames].some((n) => n.startsWith('E-TC-')), 'per-element E-TC-* layer');
  const entityLayers = new Set(pairs.filter(([c]) => c === 8).map(([, v]) => v));
  assert.ok([...entityLayers].every((n) => n === '0' || layerNames.has(n)), 'every entity layer is defined in the LAYER table');
  assert.ok(pairs.some(([c, v]) => c === 1001 && v === 'HEC_TELECOM'));
  assert.ok(countPair(pairs, 0, 'POINT') >= p.db.elements.length);
  assert.ok(pairs.some(([c, v]) => c === 1000 && v === `TAG=${p.db.elements[0].tag}`));
  // tiled: second sheet sits right of the first, separated by tileSpacing
  const widths = p.sheets.map((s) => PAPER_SIZES[s.paperSize].w);
  const extmax = pairs[pairs.findIndex(([c, v]) => c === 9 && v === '$EXTMAX') + 1];
  assert.equal(Number(extmax[1]), widths[0] + 200 + widths[1]);
  const single = dxfPairs(exportProjectToDxf(p, { sheetIds: [p.sheets[0].id], tileSpacing: 999 }));
  const singleMax = single[single.findIndex(([c, v]) => c === 9 && v === '$EXTMAX') + 1];
  assert.equal(Number(singleMax[1]), widths[0]);
});

test('DXF: sanitizeDxfText strips CR / LF and all ASCII control characters', () => {
  assert.equal(sanitizeDxfText('A\r\n0\r\nENDSEC'), 'A0ENDSEC');
  assert.equal(sanitizeDxfText('a\u0000b\u001Fc\u007Fd\te'), 'abcde');
  assert.equal(sanitizeDxfText(undefined), '');
  assert.equal(sanitizeDxfText(42), '42');
});

test('DXF adversarial: line-break injection cannot forge group codes or sections', () => {
  const p = project();
  const sheet = p.sheets[0];
  const placed = p.db.elements.filter((e) => sheet.elementLayouts[e.id]);
  placed[0].tag = 'A\r\n0\r\nENDSEC';
  placed[0].description = 'x\n0\nEOF\n0\nSECTION\n2\nENTITIES';
  placed[1].tag = 'ENDSEC';
  placed[1].subsystem = 'bad\r\n0\r\nENDSEC';
  placed[1].layer = 'E-TC-X\r\n0\r\nENDSEC';
  placed[1].materialId = 'EOF';
  p.db.meta.project = 'P\r\n0\r\nENDSEC\r\n0\r\nEOF';
  sheet.title = 'T\n0\nSECTION';
  p.db.zones[0].label = 'Z\r\n0\r\nENDSEC';
  p.db.connections[0].tag = 'C\r\n0\r\nENDSEC';
  p.db.connections[0].cableType = 'k\n0\nENDSEC';
  sheet.notes.push({
    id: 'NT-D', kind: 'text', text: 'n1\r\n0\r\nENDSEC\r\n0\r\nEOF\n0\nPOINT\n8\n0', x: 1, y: 2, fontSize: 12, fontWeight: '700', color: '#000', _extra: {},
  });
  sheet.notes.push({
    id: 'NT-E', kind: 'text', text: 'x'.repeat(5000), x: Number.NaN, y: Number.POSITIVE_INFINITY, fontSize: Number.NaN, fontWeight: '700', color: '#000', _extra: {},
  });
  const dxf = exportProjectToDxf(p);
  assert.ok(!/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(dxf), 'no control characters other than the CRLF separators');
  assert.ok(!/NaN|Infinity|undefined|null/.test(dxf));
  const pairs = dxfPairs(dxf);
  assert.equal(countPair(pairs, 0, 'ENDSEC'), 3, 'exactly the three genuine ENDSEC markers');
  assert.equal(countPair(pairs, 0, 'SECTION'), 3);
  assert.equal(countPair(pairs, 0, 'EOF'), 1);
  const lines = dxf.split('\r\n');
  assert.equal(lines.filter((l) => l === 'ENDSEC').length, 3, 'no value line is a bare ENDSEC either');
  assert.equal(lines.filter((l) => l === 'EOF').length, 1);
  assert.ok(pairs.every(([c, v]) => (c >= 1 && c <= 9) || c >= 1000 ? v.length <= 255 : true), 'string groups stay within the R12 length limit');
  assert.ok(pairs.some(([c, v]) => c === 1 && v === 'A0ENDSEC'), 'the hostile tag survives only as inert text');
});

test('DXF: non-ASCII text is written as \\U+XXXX escapes', () => {
  const p = project();
  p.db.elements.find((e) => p.sheets[0].elementLayouts[e.id]).tag = 'Café';
  const dxf = exportProjectToDxf(p, { sheetIds: [p.sheets[0].id] });
  assert.ok(/[ -~\r\n]+/.test(dxf) && !/[^ -~\r\n]/.test(dxf), 'ASCII only');
  assert.ok(dxf.includes('Caf\\U+00E9'));
});

// ---------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------
const FORMULA = /^[\s\u0000-\u001F﻿]*[=+\-@\t\r]/;

test('CSV: sanitizeCsvCell quoting and formula neutralisation', () => {
  const cases = [
    ['=CMD|"/c calc"!A0', `"'=CMD|""/c calc""!A0"`],
    ['=1+1', "'=1+1"],
    ['+1+1', "'+1+1"],
    ['-2+3', "'-2+3"],
    ['@SUM(A1)', "'@SUM(A1)"],
    ['  =1+1', "'  =1+1"], // the marker is now the first character, so no further quoting is needed
    ['﻿=1', "'﻿=1"],
    ['plain', 'plain'],
    ['a,b', '"a,b"'],
    ['say "hi"', '"say ""hi"""'],
    ['line1\nline2', '"line1\nline2"'],
    [null, ''],
    [undefined, ''],
    [-5, '-5'],
    [12.5, '12.5'],
  ];
  for (const [input, expected] of cases) assert.equal(sanitizeCsvCell(input), expected, JSON.stringify(input));
  for (const input of ['\t=SUM(1,1)', '\u0000+1', '\r@evil', '\u001F\u0000 =x']) {
    const out = sanitizeCsvCell(input);
    assert.ok(out.startsWith('"\''), `${JSON.stringify(input)} -> ${JSON.stringify(out)}`);
    const [[cell]] = parseCsv(out);
    assert.ok(cell.startsWith("'"));
    assert.ok(!FORMULA.test(cell), 'a spreadsheet reads this as text');
  }
});

test('CSV adversarial: every exporter neutralises formula payloads in every column', () => {
  const p = project();
  const payloads = ['=CMD|"/c calc"!A0', '\t=SUM(1,1)', '\u0000+1', '\r@evil', '   =HYPERLINK("http://x")', '-2+3', '﻿=1'];
  let n = 0;
  const next = () => payloads[n++ % payloads.length];
  for (const e of p.db.elements) {
    e.tag = next(); e.description = next(); e.deviceType = next(); e.subsystem = next(); e.category = next(); e.materialId = next(); e.layer = next(); e.status = next(); e.sourceRef = next();
  }
  for (const c of p.db.connections) {
    c.tag = next(); c.medium = next(); c.service = next(); c.cableType = next(); c.panelCircuit = next(); c.subcircuitId = next(); c.status = next();
    c.mtoLink = { containmentTags: [next(), next()] };
    c.fromPortId = next(); c.toPortId = next();
    for (const field of ['subsystem', 'materialKey', 'conductorSpec', 'routeClass', 'voltageRating', 'armourType', 'fireRating', 'wbsCode', 'cadLayer', 'terminationFrom', 'terminationTo', 'remarks']) c.metadata[field] = next();
  }
  for (const s of p.sheets) s.sheetNo = next();
  const outputs = {
    equipment: exportEquipmentCsv(p),
    cable: exportCableScheduleCsv(p),
    opc: exportOpcScheduleCsv(p),
    boq: exportBoqCsv(p),
    d24: exportD24CableScheduleCsv(p),
  };
  for (const [name, csv] of Object.entries(outputs)) {
    const rows = parseCsv(csv);
    assert.ok(rows.length > 1, `${name} has data rows`);
    const width = rows[0].length;
    let neutralised = 0;
    for (const row of rows) {
      assert.equal(row.length, width, `${name}: ragged row`);
      for (const cell of row) {
        assert.ok(!FORMULA.test(cell), `${name}: formula cell ${JSON.stringify(cell)}`);
        if (cell.startsWith("'")) neutralised += 1;
      }
    }
    assert.ok(neutralised > 0, `${name}: payloads were neutralised, not dropped`);
  }
  assert.equal(parseCsv(outputs.opc).length - 1, 4, 'four cross-sheet cables in the PAGA starter');

  // every one of the expanded Cable Schedule columns carries a payload in this fixture, and none survives as a formula
  const cableRows = parseCsv(outputs.cable);
  const textColumns = ['Cable No.', 'From Port', 'To Port', 'Subsystem', 'Material Key', 'Medium', 'Service', 'Cable Type', 'Conductor Spec', 'Route Class', 'Voltage Rating', 'Armour', 'Fire Rating', 'Panel Circuit', 'Subcircuit', 'Route', 'WBS', 'CAD Layer', 'From Termination', 'To Termination', 'Status', 'Remarks'];
  for (const name of textColumns) {
    const idx = cableRows[0].indexOf(name);
    assert.ok(idx >= 0, `cable header ${name}`);
    assert.ok(cableRows.slice(1).every((r) => r[idx].startsWith("'")), `cable column ${name} is neutralised on every row`);
  }
});

test('CSV: Cable Schedule headers are the expanded Cable MTO set and every row matches their width', () => {
  assert.deepEqual([...CABLE_HEADERS], ['Cable No.', 'From', 'To', 'From Port', 'To Port', 'Subsystem', 'Material Key', 'Medium', 'Service', 'Cable Type', 'Conductor Spec', 'Cores', 'OD (mm)', 'Area (mm2)', 'Route Class', 'Voltage Rating', 'Armour', 'Fire Rating', 'Panel Circuit', 'Subcircuit', 'Loop Return', 'Route', 'Qty', 'Length Source', 'Base Length (m)', 'Allowance (m)', 'Slack (m)', 'Waste (%)', 'MTO Takeoff (m)', 'WBS', 'CAD Layer', 'From Termination', 'To Termination', 'Status', 'Remarks']);
  const p = project();
  const rows = parseCsv(exportCableScheduleCsv(p));
  assert.deepEqual(rows[0], [...CABLE_HEADERS]);
  assert.equal(rows.length - 1, p.db.connections.length);
  assert.ok(rows.every((r) => r.length === CABLE_HEADERS.length));
  assert.ok(buildCableRows(p).every((r) => r.length === CABLE_HEADERS.length));
  assert.equal(CABLE_COLUMN['Cable Type'], 9);
});

test('CSV Cable MTO columns: provenance, area, slack / waste / quantity, UNKNOWN is never 0', () => {
  const p = project();
  const [a, b, c] = p.db.connections;
  a.mtoLink = { physicalLengthM: 100, routeAllowanceM: 4 };
  a.cableOdMm = 10;
  a.metadata.quantity = 2;
  a.metadata.slackM = 1.5;
  a.metadata.wastePct = 10;
  b.mtoLink = null;
  b.metadata.designLengthM = 20;
  b.metadata.allowanceLengthM = 2;
  c.mtoLink = null;
  c.metadata.designLengthM = null;
  const rows = parseCsv(exportCableScheduleCsv(p));
  const col = (name) => rows[0].indexOf(name);
  // MTO: (100 * 1.1 + 1.5) * 2 = 223
  assert.equal(rows[1][col('Length Source')], 'MTO');
  assert.equal(rows[1][col('Base Length (m)')], '100');
  assert.equal(rows[1][col('Allowance (m)')], '4');
  assert.equal(rows[1][col('Slack (m)')], '2');
  assert.equal(rows[1][col('Waste (%)')], '10');
  assert.equal(rows[1][col('Qty')], '2');
  assert.equal(rows[1][col('MTO Takeoff (m)')], '223');
  assert.equal(rows[1][col('OD (mm)')], '10');
  assert.equal(rows[1][col('Area (mm2)')], '78.54'); // pi * 5^2 = 78.5398 -> rounded up once to hundredths
  // ESTIMATED: (20 + 2) * (1 + 5 / 100) + 1 = 24.1
  assert.equal(rows[2][col('Length Source')], 'ESTIMATED');
  assert.equal(rows[2][col('MTO Takeoff (m)')], '25');
  assert.equal(rows[2][col('OD (mm)')], '', 'unknown OD is blank, never 0');
  assert.equal(rows[2][col('Area (mm2)')], '');
  // UNKNOWN
  assert.equal(rows[3][col('Length Source')], 'UNKNOWN');
  for (const name of ['Base Length (m)', 'Allowance (m)', 'MTO Takeoff (m)']) assert.equal(rows[3][col(name)], 'UNKNOWN', name);
});

test('CSV: re-exported D-024 is the MTO exporter; headers are unchanged', () => {
  assert.equal(exportD24CableScheduleCsv, mtoD24);
  assert.equal(exportD24CableScheduleCsv(project()).split('\r\n')[0], 'Cable No.,From,To,Cable Type,OD (mm),Route,Qty');
});

test('CSV Cardinal rounding: lengths rounded up once; UNKNOWN is never 0', () => {
  const p = project();
  const [a, b, c] = p.db.connections;
  // the starter cables carry their own slack / waste allowances; zero them so this test isolates the length rounding
  for (const conn of p.db.connections) { conn.metadata.slackM = 0; conn.metadata.wastePct = 0; }
  a.mtoLink = { physicalLengthM: 12.0001 };
  a.cableOdMm = 12.341;
  b.mtoLink = { physicalLengthM: 0.4 };
  c.mtoLink = null;
  const rows = parseCsv(exportCableScheduleCsv(p));
  const col = (name) => rows[0].indexOf(name);
  assert.equal(rows[1][col('Base Length (m)')], '13');
  assert.equal(rows[1][col('MTO Takeoff (m)')], '13');
  assert.equal(rows[1][col('OD (mm)')], '12.35');
  assert.equal(rows[2][col('Base Length (m)')], '1');
  assert.equal(rows[2][col('MTO Takeoff (m)')], '1');
  assert.equal(rows[3][col('Base Length (m)')], 'UNKNOWN');
  assert.equal(rows[3][col('MTO Takeoff (m)')], 'UNKNOWN');
  assert.ok(!rows.slice(1).some((r) => r[col('Base Length (m)')] === '0' || r[col('MTO Takeoff (m)')] === '0'));

  // BOQ: sum at full precision, round up once per group (0.4 + 0.4 -> 1, not 1 + 1)
  const q = project();
  q.db.connections.forEach((conn) => { conn.cableType = 'X'; conn.mtoLink = { physicalLengthM: 0.4 }; });
  q.db.connections = q.db.connections.slice(0, 2);
  const boq = parseCsv(exportBoqCsv(q));
  assert.deepEqual(boq.find((r) => r[0] === 'Cable'), ['Cable', 'X', '2 cable(s)', '', '1', 'm', 'KNOWN']);
  assert.deepEqual(boq.find((r) => r[0] === 'Total' && r[1] === 'Cable'), ['Total', 'Cable', '', '', '1', 'm', 'KNOWN']);
  q.db.connections[0].mtoLink = null;
  const unknown = parseCsv(exportBoqCsv(q));
  assert.deepEqual(unknown.find((r) => r[0] === 'Cable'), ['Cable', 'X', '2 cable(s)', '', 'UNKNOWN', 'm', 'UNKNOWN']);
  assert.deepEqual(unknown.find((r) => r[0] === 'Total' && r[1] === 'Cable'), ['Total', 'Cable', '', '', 'UNKNOWN', 'm', 'UNKNOWN']);
});

test('CSV: Equipment Register reports placement and rounds quantity up once', () => {
  const p = project();
  p.db.elements[0].quantity = 2.0000001;
  p.db.elements[1].quantity = 0.2;
  const rows = parseCsv(exportEquipmentCsv(p));
  const head = rows[0];
  assert.equal(rows.length - 1, p.db.elements.length);
  assert.equal(rows[1][head.indexOf('Qty')], '3');
  assert.equal(rows[2][head.indexOf('Qty')], '1');
  assert.match(rows[1][head.indexOf('Grid Ref')], /^[A-H][1-8]$/);
  p.sheets.forEach((s) => { delete s.elementLayouts[p.db.elements[0].id]; });
  assert.equal(parseCsv(exportEquipmentCsv(p))[1][head.indexOf('Sheet')], 'UNPLACED');
});
