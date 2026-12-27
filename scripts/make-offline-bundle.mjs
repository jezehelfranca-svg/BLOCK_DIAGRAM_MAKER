import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const dist = resolve(root, 'dist');
const distIndex = resolve(dist, 'index.html');
const output = resolve(root, 'Telecom_Block_Diagram_Maker_ReactFlow_Offline.html');
const legacyEditor = resolve(root, 'Telecom_Block_Diagram_Maker_CAD_Editing_V19.html');

const built = readFileSync(distIndex, 'utf8');
const legacyHtml = readFileSync(legacyEditor, 'utf8');
const legacyHtmlBase64 = Buffer.from(legacyHtml, 'utf8').toString('base64');

const TITLE = 'HEC Telecom Block Diagram Studio - Offline';
const MAX_BUNDLE_BYTES = 3.5 * 1024 * 1024;

const cssMatch = built.match(/<link[^>]+rel=["']stylesheet["'][^>]+href=["']([^"']+)["'][^>]*>/i)
  || built.match(/<link[^>]+href=["']([^"']+\.css)["'][^>]*>/i);
if (!cssMatch) throw new Error('Could not locate Vite CSS bundle in dist/index.html');

const jsMatch = built.match(/<script[^>]+src=["']([^"']+\.js)["'][^>]*><\/script>/i);
if (!jsMatch) throw new Error('Could not locate Vite JavaScript bundle in dist/index.html');

const cssPath = resolve(dist, cssMatch[1].replace(/^\.\//, '').replace(/^\//, ''));
const jsPath = resolve(dist, jsMatch[1].replace(/^\.\//, '').replace(/^\//, ''));

let css = readFileSync(cssPath, 'utf8');
let js = readFileSync(jsPath, 'utf8').replace(/\/\/# sourceMappingURL=.*$/m, '');

// Protect the HTML parser from a closing style sequence.
css = css.replace(/<\/style/gi, '<\\/style');

// Vite has already bundled application imports. The production bundle should
// therefore be executable as a classic script. Fail loudly if module-only
// syntax survives bundling rather than emitting a broken offline file.
if (/\bimport\.meta\b/.test(js) || /^\s*(?:import|export)\s/m.test(js)) {
  throw new Error('Production bundle still contains module-only syntax; cannot create classic offline bundle safely.');
}

// The bundle is inlined directly as a classic script (no eval / new Function), so it runs under strict CSPs that
// forbid 'unsafe-eval'. Escape HTML script-data breakout sequences so the parser cannot terminate the script early.
js = js.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--');

// Fail loudly if the escaped bundle does not compile as a classic script.
new Script(js, { filename: 'offline-bundle.js' });

const render = (legacyBase64) => `<!doctype html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${TITLE}</title>
<meta name="generator" content="HEC Block Diagram Maker offline React Flow bundle">
<style>
${css}
</style>
</head>
<body>
<div id="root"></div>
<script>
${legacyBase64 ? `window.__HEC_LEGACY_EDITOR_BASE64__ = '${legacyBase64}';
` : ''}window.addEventListener('error', function (event) {
  var root = document.getElementById('root');
  if (root && root.childNodes.length) return;
  var error = event && event.error;
  document.body.innerHTML =
    '<pre style="white-space:pre-wrap;padding:24px;font:14px/1.5 monospace;color:#fee2e2;background:#111827;min-height:100vh;margin:0">' +
    'React Flow offline startup error:\\n\\n' +
    String(error && (error.stack || error.message) || (event && event.message) || error)
      .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;') +
    '</pre>';
});
</script>
<script>
${js}
</script>
</body>
</html>
`;

// ---- strict validation (nothing is written unless every check passes) -------------------------------------
let html = render(legacyHtmlBase64);
let legacyEmbedded = true;
if (Buffer.byteLength(html) >= MAX_BUNDLE_BYTES) {
  // Over the cap with the inline legacy editor: drop the base64 embed; App.jsx falls back to the sibling link.
  html = render('');
  legacyEmbedded = false;
  console.warn('Bundle exceeds 3.5 MB with the inline legacy editor; omitting legacyHtmlBase64 (sibling link fallback).');
}

const bytes = Buffer.byteLength(html);
const failures = [];
const closingScripts = html.match(/<\/script>/gi) || [];
if (closingScripts.length !== 2) failures.push('expected exactly two closing scripts, found ' + closingScripts.length);
if (html.includes('(0, eval)(')) failures.push('found forbidden (0, eval)( call');
if (html.includes('new Function(')) failures.push('found forbidden new Function( call');
if (bytes >= MAX_BUNDLE_BYTES) failures.push(`bundle is ${bytes.toLocaleString()} bytes; limit is ${MAX_BUNDLE_BYTES.toLocaleString()} (3.5 MB)`);
if (/https?:\/\/(cdn|unpkg|jsdelivr|fonts\.googleapis)/i.test(html)) failures.push('found a CDN / web-font reference');
if (/@import|url\(\s*["']?(?:https?:)?\/\//i.test(css)) failures.push('CSS references a remote resource (@import / url(http...))');
if ((html.match(/(?:src|href)=["'][^"']*assets\//gi) || []).length !== 0) failures.push('found external asset references (src/href -> assets/)');
if (!html.includes(`<title>${TITLE}</title>`)) failures.push('title was not set to "' + TITLE + '"');
if (failures.length) throw new Error('Offline bundle validation failed:\n - ' + failures.join('\n - '));

writeFileSync(output, html);
console.log('Created offline bundle: ' + output);
console.log('Bundle size: ' + bytes.toLocaleString() + ' bytes (' + bytes + ' B, limit ' + MAX_BUNDLE_BYTES + ' B)');
console.log('Legacy editor inline embed: ' + (legacyEmbedded ? 'yes' : 'omitted (sibling link fallback)'));
console.log('Size cap (< 3.5 MB) check: PASS');
console.log('Zero CDN / external reference check: PASS');
console.log('Self-contained asset check: PASS');
console.log('HTML script terminator check: PASS');
console.log('Title check: PASS (' + TITLE + ')');
