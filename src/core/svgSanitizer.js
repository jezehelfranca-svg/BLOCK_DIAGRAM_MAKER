// Strict, namespace-aware SVG sanitizer. Pure ES module, no React/DOM hard dependency.
//
// Pipeline: size/DTD guard on raw text -> parse into a neutral tree (DOMParser when it
// exists, otherwise a strict built-in XML tokenizer) -> rebuild a clean tree from an
// allowlist -> serialise ourselves (never trust the parser's serialiser).

export const SVG_NS = 'http://www.w3.org/2000/svg';
export const MAX_SVG_BYTES = 128 * 1024;
export const MAX_SVG_ELEMENTS = 500;
const MAX_DEPTH = 64;
const DEFAULT_VIEWBOX = '0 0 64 64';

export const ALLOWED_ELEMENTS = new Set(['g', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'path', 'text', 'tspan']);
export const ALLOWED_ATTRIBUTES = new Set([
  'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'width', 'height', 'd', 'points',
  'fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-dasharray',
  'font-size', 'font-weight', 'font-family', 'text-anchor', 'transform', 'viewBox', 'preserveAspectRatio',
]);
const TEXT_PARENTS = new Set(['text', 'tspan']);

export class SvgSanitizeError extends Error {
  constructor(message) { super(message); this.name = 'SvgSanitizeError'; }
}
const fail = (message) => { throw new SvgSanitizeError(message); };

const byteLength = (text) => (typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(text).length : unescape(encodeURIComponent(text)).length);

// ---------------------------------------------------------------------------
// Value safety
// ---------------------------------------------------------------------------
// Strip whitespace/control/zero-width characters so "java\tscript:" cannot slip through.
const isInvisible = (c) => c <= 32 || (c >= 127 && c <= 159) || (c >= 8203 && c <= 8207) || c === 8232 || c === 8233 || c === 65279;
const squash = (value) => { let out = ""; for (const ch of value) if (!isInvisible(ch.codePointAt(0))) out += ch; return out.toLowerCase(); };
const DANGEROUS_VALUE = ['javascript:', 'vbscript:', 'data:', 'url(', 'expression(', '@import'];
const isDangerousValue = (value) => { const s = squash(value); return DANGEROUS_VALUE.some((needle) => s.includes(needle)); };

const escapeAttr = (value) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const escapeText = (value) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// ---------------------------------------------------------------------------
// Strict XML tokenizer (pure-Node path)
// ---------------------------------------------------------------------------
const NAME = '[A-Za-z_][A-Za-z0-9_.\\-]*';
const QNAME_RE = new RegExp(`(?:(${NAME}):)?(${NAME})`, 'y');
const ATTR_RE = new RegExp(`\\s+(${NAME}(?::${NAME})?)\\s*=\\s*(?:"([^"<]*)"|'([^'<]*)')`, 'y');
const BAD_AMP_RE = /&(?!(?:#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);)/;
const ENTITY_RE = /&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g;
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decodeEntities(raw) {
  if (BAD_AMP_RE.test(raw)) fail('Undefined or malformed entity reference in SVG.');
  return raw.replace(ENTITY_RE, (_, body) => {
    if (body[0] !== '#') return NAMED[body];
    const code = body[1] === 'x' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
    const control = code < 0x20 && code !== 9 && code !== 10 && code !== 13;
    if (!Number.isInteger(code) || code <= 0 || code > 0x10ffff || control || (code >= 0xd800 && code <= 0xdfff)) fail('Invalid character reference in SVG.');
    return String.fromCodePoint(code);
  });
}

function tokenizeXml(src, limits) {
  let pos = src.charCodeAt(0) === 0xfeff ? 1 : 0;
  const xmlDecl = /^<\?xml\s[^>]*\?>/.exec(src.slice(pos));
  if (xmlDecl) pos += xmlDecl[0].length;
  let root = null;
  let count = 0;
  const stack = []; // frames: { node, scope }
  const rootScope = { xml: 'http://www.w3.org/XML/1998/namespace' };

  const resolve = (prefix, scope, isAttr) => {
    if (isAttr && !prefix) return null;
    const ns = scope[prefix || ''];
    if (prefix && ns === undefined) fail(`Unbound namespace prefix "${prefix}" in SVG.`);
    return ns === undefined ? null : ns;
  };

  while (pos < src.length) {
    const lt = src.indexOf('<', pos);
    const textEnd = lt === -1 ? src.length : lt;
    if (textEnd > pos) {
      const chunk = src.slice(pos, textEnd);
      if (stack.length) stack[stack.length - 1].node.children.push({ text: decodeEntities(chunk) });
      else if (chunk.trim()) fail('Unexpected text outside the SVG root element.');
      pos = textEnd;
    }
    if (lt === -1) break;

    if (src.startsWith('<!--', pos)) {
      const end = src.indexOf('-->', pos + 4);
      if (end === -1) fail('Unterminated comment in SVG.');
      pos = end + 3;
    } else if (src.startsWith('<![CDATA[', pos)) {
      const end = src.indexOf(']]>', pos + 9);
      if (end === -1 || !stack.length) fail('Malformed CDATA section in SVG.');
      stack[stack.length - 1].node.children.push({ text: src.slice(pos + 9, end) });
      pos = end + 3;
    } else if (src.startsWith('<?', pos)) {
      fail('Processing instructions are not allowed in SVG.');
    } else if (src.startsWith('<!', pos)) {
      fail('Markup declarations are not allowed in SVG.');
    } else if (src.startsWith('</', pos)) {
      QNAME_RE.lastIndex = pos + 2;
      const m = QNAME_RE.exec(src);
      if (!m) fail('Malformed end tag in SVG.');
      let end = QNAME_RE.lastIndex;
      while (/\s/.test(src[end] || '')) end += 1;
      if (src[end] !== '>') fail('Malformed end tag in SVG.');
      const top = stack.pop();
      if (!top || top.node.qname !== m[0]) fail(`Mismatched closing tag </${m[0]}> in SVG.`);
      pos = end + 1;
    } else {
      QNAME_RE.lastIndex = pos + 1;
      const m = QNAME_RE.exec(src);
      if (!m) fail('Malformed start tag in SVG.');
      if (!stack.length && root) fail('SVG must have a single root element.');
      count += 1;
      if (count > limits.maxElements) fail(`SVG exceeds the ${limits.maxElements}-element limit.`);
      if (stack.length >= MAX_DEPTH) fail(`SVG nesting exceeds ${MAX_DEPTH} levels.`);
      pos = QNAME_RE.lastIndex;
      const rawAttrs = [];
      const seen = new Set();
      for (;;) {
        ATTR_RE.lastIndex = pos;
        const a = ATTR_RE.exec(src);
        if (!a) break;
        if (seen.has(a[1])) fail(`Duplicate attribute "${a[1]}" in SVG.`);
        seen.add(a[1]);
        rawAttrs.push([a[1], decodeEntities(a[2] ?? a[3])]);
        pos = ATTR_RE.lastIndex;
      }
      while (/\s/.test(src[pos] || '')) pos += 1;
      const selfClose = src[pos] === '/';
      if (selfClose) pos += 1;
      if (src[pos] !== '>') fail(`Malformed attribute syntax on <${m[0]}> (quoted values required).`);
      pos += 1;

      const parentScope = stack.length ? stack[stack.length - 1].scope : rootScope;
      let scope = parentScope;
      const attrs = [];
      for (const [name, value] of rawAttrs) {
        if (name === 'xmlns' || name.startsWith('xmlns:')) {
          if (scope === parentScope) scope = { ...parentScope };
          scope[name === 'xmlns' ? '' : name.slice(6)] = value;
        } else attrs.push([name, value]);
      }
      const node = {
        qname: m[0], local: m[2], ns: resolve(m[1], scope, false), attrs: [], children: [],
      };
      for (const [name, value] of attrs) {
        const colon = name.indexOf(':');
        node.attrs.push({
          name, local: colon === -1 ? name : name.slice(colon + 1), ns: colon === -1 ? null : resolve(name.slice(0, colon), scope, true), value,
        });
      }
      if (stack.length) stack[stack.length - 1].node.children.push(node); else root = node;
      if (!selfClose) stack.push({ node, scope });
    }
  }
  if (stack.length) fail(`Unclosed element <${stack[stack.length - 1].node.qname}> in SVG.`);
  if (!root) fail('No SVG root element found.');
  return root;
}

// ---------------------------------------------------------------------------
// DOMParser path (browser): convert the parsed DOM into the same neutral tree
// ---------------------------------------------------------------------------
function domToTree(markup, limits) {
  const doc = new DOMParser().parseFromString(markup, 'image/svg+xml');
  if (doc.getElementsByTagName('parsererror').length) fail('The SVG is not well-formed XML.');
  let count = 0;
  const convert = (el, depth) => {
    count += 1;
    if (count > limits.maxElements) fail(`SVG exceeds the ${limits.maxElements}-element limit.`);
    if (depth > MAX_DEPTH) fail(`SVG nesting exceeds ${MAX_DEPTH} levels.`);
    const node = {
      qname: el.tagName, local: el.localName, ns: el.namespaceURI || null, attrs: [], children: [],
    };
    for (const a of Array.from(el.attributes)) {
      if (a.name === 'xmlns' || a.name.startsWith('xmlns:')) continue;
      node.attrs.push({
        name: a.name, local: a.localName, ns: a.namespaceURI || null, value: a.value,
      });
    }
    for (const child of Array.from(el.childNodes)) {
      if (child.nodeType === 1) node.children.push(convert(child, depth + 1));
      else if (child.nodeType === 3 || child.nodeType === 4) node.children.push({ text: child.nodeValue });
    }
    return node;
  };
  return convert(doc.documentElement, 1);
}

// ---------------------------------------------------------------------------
// Allowlist rebuild + serialisation
// ---------------------------------------------------------------------------
function normalizeViewBox(root) {
  const attr = root.attrs.find((a) => a.name === 'viewBox');
  if (attr) {
    const parts = attr.value.trim().split(/[\s,]+/).map(Number);
    if (parts.length === 4 && parts.every((n) => Number.isFinite(n) && Math.abs(n) <= 1e6) && parts[2] > 0 && parts[3] > 0) return parts.join(' ');
  }
  const dim = (name) => {
    const a = root.attrs.find((x) => x.name === name);
    const n = a ? Number.parseFloat(a.value) : NaN;
    return Number.isFinite(n) && n > 0 && n <= 1e6 ? n : null;
  };
  const w = dim('width');
  const h = dim('height');
  return w && h ? `0 0 ${w} ${h}` : DEFAULT_VIEWBOX;
}

/**
 * Sanitise untrusted SVG markup.
 * @param {string} markup
 * @param {{strict?: boolean, maxBytes?: number, maxElements?: number, useDomParser?: boolean}} [options]
 *   strict: throw instead of silently stripping disallowed content.
 * @returns {{ viewBox: string, svg: string, elementCount: number, removed: string[] }}
 *   `svg` is the serialised inner markup (children of the root); `elementCount` excludes the root.
 */
export function sanitizeSvgMarkup(markup, options = {}) {
  if (typeof markup !== 'string') fail('SVG markup must be a string.');
  const limits = {
    maxBytes: Math.min(options.maxBytes ?? MAX_SVG_BYTES, MAX_SVG_BYTES),
    maxElements: Math.min(options.maxElements ?? MAX_SVG_ELEMENTS, MAX_SVG_ELEMENTS),
  };
  const size = byteLength(markup);
  if (size > limits.maxBytes) fail(`SVG is ${size} bytes; the limit is ${limits.maxBytes} bytes (${limits.maxBytes / 1024} KB).`);
  if (/<!\s*DOCTYPE/i.test(markup)) fail('SVG must not contain a <!DOCTYPE> declaration.');
  if (/<!\s*ENTITY/i.test(markup)) fail('SVG must not contain <!ENTITY> declarations.');

  const useDom = options.useDomParser !== false && typeof DOMParser !== 'undefined';
  const tree = useDom ? domToTree(markup, limits) : tokenizeXml(markup, limits);

  if (tree.local !== 'svg' || tree.ns !== SVG_NS) fail(`Root element must be <svg> in the ${SVG_NS} namespace.`);

  const removed = [];
  const strip = (what) => {
    if (options.strict) fail(`Disallowed SVG content: ${what}.`);
    removed.push(what);
  };

  let kept = 0;
  const build = (node, parentLocal) => {
    if (node.ns !== SVG_NS || !ALLOWED_ELEMENTS.has(node.local) || (node.local === 'tspan' && !TEXT_PARENTS.has(parentLocal))) {
      strip(`element <${node.qname}>`);
      return '';
    }
    kept += 1;
    const attrs = [];
    for (const a of node.attrs) {
      if (a.ns !== null || a.name.includes(':') || !ALLOWED_ATTRIBUTES.has(a.name)) { strip(`attribute ${a.name} on <${node.local}>`); continue; }
      if (isDangerousValue(a.value)) { strip(`unsafe value in ${a.name} on <${node.local}>`); continue; }
      attrs.push(` ${a.name}="${escapeAttr(a.value)}"`);
    }
    let inner = '';
    for (const child of node.children) {
      if (child.text !== undefined) { if (TEXT_PARENTS.has(node.local)) inner += escapeText(child.text); } else inner += build(child, node.local);
    }
    return inner ? `<${node.local}${attrs.join('')}>${inner}</${node.local}>` : `<${node.local}${attrs.join('')}/>`;
  };

  for (const a of tree.attrs) {
    if (a.name === 'viewBox' || a.name === 'preserveAspectRatio' || a.name === 'width' || a.name === 'height') continue;
    if (/^on/i.test(a.name) || /href$/i.test(a.name) || a.name === 'style') strip(`root attribute ${a.name}`);
  }
  const svg = tree.children.map((child) => (child.text !== undefined ? '' : build(child, 'svg'))).join('');
  return {
    viewBox: normalizeViewBox(tree), svg, elementCount: kept, removed,
  };
}
