import test from 'node:test';
import assert from 'node:assert/strict';
import {
  sanitizeSvgMarkup, SvgSanitizeError, SVG_NS, MAX_SVG_BYTES, MAX_SVG_ELEMENTS, ALLOWED_ELEMENTS, ALLOWED_ATTRIBUTES,
} from '../src/core/svgSanitizer.js';

const wrap = (inner, rootAttrs = '') => `<svg xmlns="${SVG_NS}" ${rootAttrs}>${inner}</svg>`;
const clean = (inner, rootAttrs) => sanitizeSvgMarkup(wrap(inner, rootAttrs));
const assertSafe = (svg) => {
  assert.doesNotMatch(svg, /<\s*(script|foreignObject|use|animate|set|image|iframe|a)\b/i);
  assert.doesNotMatch(svg, /\son\w+\s*=/i);
  assert.doesNotMatch(svg, /href/i);
  assert.doesNotMatch(svg, /javascript:|data:|url\(|expression\(/i);
};

test('node path is exercised (no DOMParser in this runtime)', () => {
  assert.equal(typeof DOMParser, 'undefined');
});

test('benign SVG round-trips to canonical markup', () => {
  const out = sanitizeSvgMarkup(`<?xml version="1.0"?><svg xmlns="${SVG_NS}" viewBox="0 0 100 50"><g transform="translate(1,2)"><rect x="1" y="2" width="3" height="4" fill="#fff" stroke-width="2"/><text x="5" y="6" font-size="10">A &amp; B<tspan font-weight="700">!</tspan></text></g><path d="M0 0L10 10"/></svg>`);
  assert.equal(out.viewBox, '0 0 100 50');
  assert.equal(out.svg, '<g transform="translate(1,2)"><rect x="1" y="2" width="3" height="4" fill="#fff" stroke-width="2"/><text x="5" y="6" font-size="10">A &amp; B<tspan font-weight="700">!</tspan></text></g><path d="M0 0L10 10"/>');
  assert.equal(out.elementCount, 5);
  assert.deepEqual(out.removed, []);
});

test('allowlists match the contract exactly', () => {
  assert.deepEqual([...ALLOWED_ELEMENTS].sort(), ['circle', 'ellipse', 'g', 'line', 'path', 'polygon', 'polyline', 'rect', 'text', 'tspan']);
  assert.equal(ALLOWED_ATTRIBUTES.size, 29);
  assert.equal(MAX_SVG_BYTES, 128 * 1024);
  assert.equal(MAX_SVG_ELEMENTS, 500);
});

test('viewBox defaults and normalisation', () => {
  assert.equal(clean('<rect/>').viewBox, '0 0 64 64');
  assert.equal(sanitizeSvgMarkup(wrap('<rect/>', 'width="40" height="20"')).viewBox, '0 0 40 20');
  assert.equal(sanitizeSvgMarkup(wrap('<rect/>', 'viewBox="0, 0, 10, 10"')).viewBox, '0 0 10 10');
  assert.equal(sanitizeSvgMarkup(wrap('<rect/>', 'viewBox="0 0 -1 10"')).viewBox, '0 0 64 64');
  assert.equal(sanitizeSvgMarkup(wrap('<rect/>', 'viewBox="javascript:alert(1)"')).viewBox, '0 0 64 64');
});

test('active content elements are removed with their whole subtree', () => {
  const out = clean('<script>alert(1)</script><rect id="ok"/><foreignObject width="10" height="10"><div xmlns="http://www.w3.org/1999/xhtml"><rect/></div></foreignObject><use href="#a"/><animate attributeName="x"/><animateTransform/><set attributeName="x" to="1"/><image href="x.png"/><iframe/><circle r="1"><animate attributeName="r"/></circle>');
  assertSafe(out.svg);
  assert.equal(out.svg, '<rect/><circle r="1"/>');
  assert.ok(out.removed.length >= 8);
});

test('event handlers, href variants and unsafe attribute values are stripped', () => {
  const out = sanitizeSvgMarkup(`<svg xmlns="${SVG_NS}" xmlns:xlink="http://www.w3.org/1999/xlink" onload="alert(1)"><rect x="1" onload="alert(1)" onclick="alert(2)" ONMOUSEOVER="alert(3)"/><path d="M0 0" xlink:href="javascript:alert(1)"/><path href="javascript:alert(1)" d="M1 1"/><rect fill="url(#evil)" stroke="data:text/html,x"/><rect style="fill:url(javascript:alert(1))" width="3"/><rect style="width:expression(alert(1))"/><rect fill="java&#x09;script:alert(1)"/><rect fill="JaVaScRiPt:alert(1)"/><rect fill="&#106;avascript:alert(1)"/><rect stroke="vbscript:x"/></svg>`);
  assertSafe(out.svg);
  assert.equal(out.svg, '<rect x="1"/><path d="M0 0"/><path d="M1 1"/><rect/><rect width="3"/><rect/><rect/><rect/><rect/><rect/>');
  assert.ok(out.removed.some((r) => /xlink:href/.test(r)));
});

test('style attribute is never allowed through', () => {
  const out = clean('<rect style="fill:red" width="1"/><rect style="background:url(x)"/>');
  assert.equal(out.svg, '<rect width="1"/><rect/>');
});

test('namespace handling: foreign-namespace and prefixed elements', () => {
  const out = sanitizeSvgMarkup(`<svg xmlns="${SVG_NS}"><rect xmlns="http://evil.example/ns"/><x:script xmlns:x="http://www.w3.org/1999/xhtml">alert(1)</x:script><s:circle xmlns:s="${SVG_NS}" r="2"/></svg>`);
  assert.equal(out.svg, '<circle r="2"/>', 'same-named elements in other namespaces are dropped; prefixed SVG is normalised');
  assert.throws(() => sanitizeSvgMarkup('<svg><rect/></svg>'), /namespace/);
  assert.throws(() => sanitizeSvgMarkup('<svg xmlns="http://evil.example/ns"><rect/></svg>'), /namespace/);
  assert.throws(() => sanitizeSvgMarkup(`<html xmlns="http://www.w3.org/1999/xhtml"><svg xmlns="${SVG_NS}"/></html>`), /Root element/);
  assert.throws(() => sanitizeSvgMarkup(wrap('<u:rect/>')), /Unbound namespace prefix/);
});

test('tspan only survives inside text; stray text nodes are dropped', () => {
  assert.equal(clean('<tspan>x</tspan>hello<g>world<text>ok</text></g>').svg, '<g><text>ok</text></g>');
});

test('DOCTYPE and ENTITY declarations are rejected', () => {
  const xxe = `<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><svg xmlns="${SVG_NS}"><text>&xxe;</text></svg>`;
  assert.throws(() => sanitizeSvgMarkup(xxe), /DOCTYPE/);
  assert.throws(() => sanitizeSvgMarkup(`<!DOCTYPE svg><svg xmlns="${SVG_NS}"/>`), /DOCTYPE/);
  assert.throws(() => sanitizeSvgMarkup(wrap('<!ENTITY a "b">')), /ENTITY/);
  assert.throws(() => sanitizeSvgMarkup(wrap('<!  ENTITY a "b">')), /ENTITY/);
  assert.throws(() => sanitizeSvgMarkup(wrap('<text>&xxe;</text>')), /entity/i);
  assert.throws(() => sanitizeSvgMarkup(wrap('<text>a & b</text>')), /entity/i);
  assert.throws(() => sanitizeSvgMarkup(wrap('<text>&#0;</text>')), /character reference/);
  assert.throws(() => sanitizeSvgMarkup(wrap('<text>&#xD800;</text>')), /character reference/);
  assert.ok(clean('<text>&lt;&#65;&#x42;</text>').svg.includes('&lt;AB'));
  assert.throws(() => sanitizeSvgMarkup(wrap('<?xml-stylesheet href="x"?><rect/>')), /Processing instructions/);
});

test('size cap: > 128 KB rejected, exactly at the cap accepted', () => {
  const pad = (n) => ' '.repeat(n);
  const head = `<svg xmlns="${SVG_NS}"><rect/>`;
  const tail = '</svg>';
  const exact = head + pad(MAX_SVG_BYTES - head.length - tail.length) + tail;
  assert.equal(new TextEncoder().encode(exact).length, MAX_SVG_BYTES);
  assert.doesNotThrow(() => sanitizeSvgMarkup(exact));
  assert.throws(() => sanitizeSvgMarkup(`${exact} `), /limit is 131072 bytes/);
  assert.throws(() => sanitizeSvgMarkup(wrap(`<text>${'x'.repeat(MAX_SVG_BYTES)}</text>`)), SvgSanitizeError);
  // multibyte characters count as bytes, not characters
  assert.throws(() => sanitizeSvgMarkup(wrap(`<text>${'€'.repeat(MAX_SVG_BYTES / 3)}</text>`)), /bytes/);
  assert.throws(() => sanitizeSvgMarkup(wrap('<rect/>'), { maxBytes: 10 }), /bytes/, 'caller may tighten the cap');
  assert.throws(() => sanitizeSvgMarkup(`${exact} `, { maxBytes: 10 * MAX_SVG_BYTES }), /bytes/, 'but never raise it');
});

test('element cap: > 500 elements rejected, 500 accepted', () => {
  const rects = (n) => '<rect/>'.repeat(n);
  assert.equal(sanitizeSvgMarkup(wrap(rects(MAX_SVG_ELEMENTS - 1))).elementCount, MAX_SVG_ELEMENTS - 1); // + root = 500
  assert.throws(() => sanitizeSvgMarkup(wrap(rects(MAX_SVG_ELEMENTS))), /500-element limit/);
  assert.throws(() => sanitizeSvgMarkup(wrap(`<script>${'<b/>'.repeat(600)}</script>`)), /500-element limit/, 'stripped subtrees still count toward the cap');
  assert.throws(() => sanitizeSvgMarkup(wrap('<g>'.repeat(100) + '</g>'.repeat(100))), /nesting/);
});

test('malformed XML is rejected, not repaired', () => {
  for (const bad of [
    wrap('<rect></g>'),
    wrap('<rect>'),
    wrap('<rect x=1/>'),
    wrap('<rect x="1" x="2"/>'),
    wrap('<rect x="a<b"/>'),
    `<svg xmlns="${SVG_NS}"/><svg xmlns="${SVG_NS}"/>`,
    `${wrap('')}trailing`,
    'not xml at all',
    '',
    wrap('<![CDATA[ unterminated'),
    wrap('<!-- unterminated'),
  ]) assert.throws(() => sanitizeSvgMarkup(bad), SvgSanitizeError, bad.slice(0, 40));
  assert.throws(() => sanitizeSvgMarkup(null), /must be a string/);
});

test('CDATA and comments cannot smuggle markup', () => {
  const out = clean('<!-- <script>alert(1)</script> --><text><![CDATA[<script>alert(1)</script>]]></text>');
  assert.equal(out.svg, '<text>&lt;script&gt;alert(1)&lt;/script&gt;</text>');
  assertSafe(out.svg);
});

test('attribute values are escaped on output', () => {
  const out = clean('<text font-family="a&quot;b&lt;c&amp;d">x</text>');
  assert.equal(out.svg, '<text font-family="a&quot;b&lt;c&amp;d">x</text>');
});

test('strict mode throws instead of stripping', () => {
  assert.throws(() => sanitizeSvgMarkup(wrap('<script/>'), { strict: true }), /Disallowed SVG content: element <script>/);
  assert.throws(() => sanitizeSvgMarkup(wrap('<rect onclick="x"/>'), { strict: true }), /attribute onclick/);
  assert.throws(() => sanitizeSvgMarkup(wrap('<rect fill="url(#a)"/>'), { strict: true }), /unsafe value/);
  assert.doesNotThrow(() => sanitizeSvgMarkup(wrap('<rect fill="#fff"/>'), { strict: true }));
});

test('adversarial corpus: nothing active survives', () => {
  const corpus = [
    '<script>alert(1)</script>',
    '<svg onload="alert(1)"/>',
    '<rect onload="alert(1)" width="1"/>',
    '<foreignObject><body xmlns="http://www.w3.org/1999/xhtml" onload="alert(1)"/></foreignObject>',
    '<use xlink:href="data:image/svg+xml;base64,PHN2Zy8+"/>',
    '<use href="javascript:alert(1)"/>',
    '<a xlink:href="javascript:alert(1)"><rect/></a>',
    '<set attributeName="onmouseover" to="alert(1)"/>',
    '<animate attributeName="href" values="javascript:alert(1)"/>',
    '<image href="data:text/html,<script>alert(1)</script>"/>',
    '<g style="background:url(javascript:alert(1))"><rect/></g>',
    '<text x="1">&lt;script&gt;alert(1)&lt;/script&gt;</text>',
    '<path d="M0 0" fill="javascript&#58;alert(1)"/>',
    '<path d="M0 0" fill="java\u0000script:alert(1)"/>',
  ];
  for (const inner of corpus) {
    const markup = `<svg xmlns="${SVG_NS}" xmlns:xlink="http://www.w3.org/1999/xlink">${inner}</svg>`;
    let out;
    try { out = sanitizeSvgMarkup(markup); } catch (error) { assert.ok(error instanceof SvgSanitizeError, `${inner} -> ${error.message}`); continue; }
    assertSafe(out.svg);
  }
});
