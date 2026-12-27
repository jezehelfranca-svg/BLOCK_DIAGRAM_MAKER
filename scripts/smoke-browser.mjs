// Headless browser smoke test for HEC Telecom Block Diagram Studio.
// Zero dependencies: node:http, node:child_process and Node 22's built-in WebSocket (Chrome DevTools Protocol).
//
//   node scripts/smoke-browser.mjs
//
// Verifies (A) the built dist/ served over http://127.0.0.1:<port>/, (B) the single-file offline HTML opened
// via file:// with every non-file:/data:/blob: request aborted through CDP Fetch (proves 100% offline execution), and
// (C) the offline HTML served over HTTP under a strict CSP without 'unsafe-eval' (no EvalError / CSP violations).
// Browser lookup: MTO_BROWSER_PATH, then Chrome / Edge in their default Windows locations.
// Exit codes: 0 = all checks passed, 1 = a check failed, 2 = no Chrome/Edge binary (or build output) found.

import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import {
  existsSync, mkdtempSync, readFileSync, rmSync, statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const distDir = resolve(root, 'dist');
const offlineHtml = resolve(root, 'Telecom_Block_Diagram_Maker_ReactFlow_Offline.html');
const STEP_TIMEOUT_MS = 20000;
const OFFLINE_TITLE = 'HEC Telecom Block Diagram Studio - Offline';

const CANDIDATES = [
  process.env.MTO_BROWSER_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].filter(Boolean);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (m) => console.log(m);

function findBrowser() {
  for (const p of CANDIDATES) if (existsSync(p)) return p;
  return null;
}

// ---- static server for dist/ ------------------------------------------------------------------------------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.ico': 'image/x-icon', '.map': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff',
};

const STRICT_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'none';";

// Serves a single file at "/" with a strict Content-Security-Policy header (no 'unsafe-eval').
function startStrictCspServer(file) {
  const server = createServer((req, res) => {
    try {
      const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
      if (pathname !== '/' && pathname !== '/index.html') { res.writeHead(404).end('not found'); return; }
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'content-security-policy': STRICT_CSP,
      });
      res.end(readFileSync(file));
    } catch (error) {
      res.writeHead(500).end(String(error?.message || error));
    }
  });
  return new Promise((ok, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => ok({ server, port: server.address().port }));
  });
}

function startStaticServer(dir) {
  const server = createServer((req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      let rel = decodeURIComponent(url.pathname);
      if (rel.endsWith('/')) rel += 'index.html';
      const file = resolve(dir, `.${rel}`);
      if (file !== dir && !file.startsWith(dir + sep)) { res.writeHead(403).end('forbidden'); return; }
      if (!existsSync(file) || !statSync(file).isFile()) { res.writeHead(404).end('not found'); return; }
      res.writeHead(200, { 'content-type': MIME[extname(file).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-store' });
      res.end(readFileSync(file));
    } catch (error) {
      res.writeHead(500).end(String(error?.message || error));
    }
  });
  return new Promise((ok, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => ok({ server, port: server.address().port }));
  });
}

// ---- minimal CDP client -----------------------------------------------------------------------------------
class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = [];
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8'));
      if (msg.id !== undefined) {
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(`${p.method}: ${msg.error.message}`)); else p.resolve(msg.result);
      } else {
        for (const l of this.listeners) l(msg);
      }
    });
    ws.addEventListener('close', () => {
      for (const p of this.pending.values()) p.reject(new Error(`${p.method}: connection closed`));
      this.pending.clear();
    });
  }

  static connect(url) {
    return new Promise((ok, fail) => {
      const ws = new WebSocket(url);
      ws.addEventListener('open', () => ok(new Cdp(ws)), { once: true });
      ws.addEventListener('error', () => fail(new Error(`could not open CDP websocket ${url}`)), { once: true });
    });
  }

  send(method, params = {}, sessionId) {
    const id = this.nextId++;
    return new Promise((resolve_, reject) => {
      this.pending.set(id, { resolve: resolve_, reject, method });
      this.ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
    });
  }

  on(fn) { this.listeners.push(fn); }

  close() { try { this.ws.close(); } catch { /* already closed */ } }
}

async function launchBrowser(binary) {
  const profile = mkdtempSync(join(tmpdir(), 'hec-smoke-'));
  const child = spawn(binary, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
    '--disable-gpu', '--disable-extensions', '--disable-background-networking', '--window-size=1600,1000', 'about:blank',
  ], { stdio: 'ignore', windowsHide: true });
  let exited = false;
  child.once('exit', () => { exited = true; });
  // With --remote-debugging-port=0 Chromium writes the chosen port + browser ws path into DevToolsActivePort.
  const portFile = join(profile, 'DevToolsActivePort');
  const deadline = Date.now() + 30000;
  let wsUrl = null;
  while (Date.now() < deadline && !exited) {
    if (existsSync(portFile)) {
      const [port, path] = readFileSync(portFile, 'utf8').split(/\r?\n/);
      if (port && path) { wsUrl = `ws://127.0.0.1:${port}${path}`; break; }
    }
    await sleep(100);
  }
  if (!wsUrl) {
    child.kill();
    throw new Error('browser did not expose a DevTools endpoint within 30 s');
  }
  const cdp = await Cdp.connect(wsUrl);
  const shutdown = async () => {
    try { await cdp.send('Browser.close'); } catch { /* ignore */ }
    cdp.close();
    if (!exited) {
      await Promise.race([new Promise((r) => child.once('exit', r)), sleep(5000)]);
      if (!exited) child.kill();
    }
    await sleep(300);
    try { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* temp profile; best effort */ }
  };
  return { cdp, shutdown };
}

// ---- page driver ------------------------------------------------------------------------------------------
async function openPage(cdp, { blockNetwork }) {
  const { browserContextId } = await cdp.send('Target.createBrowserContext');
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const call = (method, params) => cdp.send(method, params, sessionId);

  const problems = [];
  const blocked = [];
  const cspViolations = [];
  cdp.on((msg) => {
    if (msg.sessionId !== sessionId) return;
    if (msg.method === 'Log.entryAdded') {
      const e = msg.params.entry;
      if (/content security policy|refused to|violates the following/i.test(e.text || '')) cspViolations.push(`${e.text} (${e.url || ''})`);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails;
      problems.push(`uncaught exception: ${d.exception?.description || d.text} (${d.url || ''}:${d.lineNumber ?? ''})`);
    } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      problems.push(`console.error: ${msg.params.args.map((a) => a.value ?? a.description ?? a.type).join(' ')}`);
    } else if (msg.method === 'Fetch.requestPaused') {
      const { requestId, request } = msg.params;
      const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(request.url)?.[1]?.toLowerCase();
      if (['file', 'data', 'blob'].includes(scheme)) {
        call('Fetch.continueRequest', { requestId }).catch(() => {});
      } else {
        blocked.push(request.url);
        call('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }).catch(() => {});
      }
    }
  });

  await call('Runtime.enable');
  await call('Page.enable');
  await call('Log.enable');
  if (blockNetwork) await call('Fetch.enable', { patterns: [{ urlPattern: '*' }] });

  const evaluate = async (expression) => {
    const r = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(`evaluate failed: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
    return r.result.value;
  };
  const waitFor = async (label, expression, timeout = STEP_TIMEOUT_MS) => {
    const end = Date.now() + timeout;
    let last;
    while (Date.now() < end) {
      try { last = await evaluate(expression); } catch (error) { last = error.message; }
      if (last === true) return;
      await sleep(100);
    }
    throw new Error(`timed out waiting for: ${label}${typeof last === 'string' ? ` (${last})` : ''}`);
  };
  const clickButton = async (label, text, scope = 'document') => {
    const clicked = await evaluate(`(() => {
      const scope = ${scope};
      if (!scope) return false;
      const btn = [...scope.querySelectorAll('button')].find((b) => b.textContent.includes(${JSON.stringify(text)}) && !b.disabled);
      if (!btn) return false;
      btn.click();
      return true;
    })()`);
    if (!clicked) throw new Error(`button not found: ${label} ("${text}")`);
  };
  const close = async () => {
    try { await cdp.send('Target.closeTarget', { targetId }); } catch { /* ignore */ }
    try { await cdp.send('Target.disposeBrowserContext', { browserContextId }); } catch { /* ignore */ }
  };
  return {
    call, evaluate, waitFor, clickButton, problems, blocked, cspViolations, close,
  };
}

async function runChecks(page, { url, label, expectOfflineTitle, strictCsp = false }) {
  const results = [];
  const step = async (name, fn) => {
    try { await fn(); results.push({ name, ok: true }); log(`  PASS  [${label}] ${name}`); } catch (error) {
      results.push({ name, ok: false, error: error.message });
      log(`  FAIL  [${label}] ${name}: ${error.message}`);
    }
  };

  await page.call('Page.navigate', { url });

  await step('Studio title / topbar renders', async () => {
    await page.waitFor('topbar brand', `document.querySelector('.topbar .brand strong')?.textContent.includes('HEC Telecom Block Diagram Studio') === true`);
    if (expectOfflineTitle) {
      const title = await page.evaluate('document.title');
      if (title !== OFFLINE_TITLE) throw new Error(`document.title is "${title}", expected "${OFFLINE_TITLE}"`);
    }
  });
  await step('Sheet tabs SH-01 and SH-02 exist', async () => {
    await page.waitFor('sheet tabs', `(() => { const t = [...document.querySelectorAll('.sheet-bar [role=tab]')].map((b) => b.textContent.trim()); return t.some((x) => x.startsWith('SH-01')) && t.some((x) => x.startsWith('SH-02')); })()`);
  });
  await step('Clicking SH-02 switches the active sheet', async () => {
    await page.clickButton('SH-02 tab', 'SH-02', `document.querySelector('.sheet-bar')`);
    await page.waitFor('SH-02 active', `document.querySelector('.sheet-bar [role=tab][aria-selected=true]')?.textContent.trim().startsWith('SH-02') === true`);
  });
  await step('Register renders the 4-tab Engineering Grids', async () => {
    await page.clickButton('Register', 'Register', `document.querySelector('.top-actions')`);
    await page.waitFor('engineering grid tabs', `(() => { const t = [...document.querySelectorAll('.eng-tabs [role=tab]')].map((b) => b.textContent.trim()); return t.length === 4 && t[0] === 'Equipment Register' && t[3] === 'BOQ Roll-up'; })()`);
    await page.clickButton('Diagram', 'Diagram', `document.querySelector('.top-actions')`);
    await page.waitFor('diagram view', `document.querySelectorAll('.eng-tabs').length === 0`);
  });
  await step('Cable Schedule topbar button opens the Cable MTO workbench directly', async () => {
    await page.clickButton('Cable Schedule', 'Cable Schedule', `document.querySelector('.top-actions')`);
    await page.waitFor('Cable & Circuit Schedule tab selected', `document.querySelector('.eng-tabs [role=tab][aria-selected=true]')?.textContent.trim() === 'Cable & Circuit Schedule'`);
    await page.waitFor('Cable Schedule topbar button highlighted', `[...document.querySelectorAll('.top-actions button.active')].some((b) => b.textContent.includes('Cable Schedule'))`);
    await page.waitFor('MTO KPI strip', `document.querySelectorAll('.mto-kpi-strip .mto-kpi').length === 5`);
    await page.waitFor('+ Add Cable button', `[...document.querySelectorAll('.eng-body button')].some((b) => b.textContent.trim() === '+ Add Cable')`);
    await page.waitFor('Export D-024 MTO CSV button', `[...document.querySelectorAll('.eng-body button')].some((b) => b.textContent.trim() === 'Export D-024 MTO CSV')`);
    await page.waitFor('Cable MTO roll-up table', `[...document.querySelectorAll('.eng-body .grid-heading')].some((h) => h.textContent.includes('Cable MTO Roll-up'))`);
    await page.clickButton('Diagram', 'Diagram', `document.querySelector('.top-actions')`);
    await page.waitFor('diagram view', `document.querySelectorAll('.eng-tabs').length === 0`);
  });
  await step('Validation opens the QA drawer', async () => {
    await page.clickButton('Validation', 'Validation', `document.querySelector('.validation-drawer')`);
    await page.waitFor('drawer open', `document.querySelector('.validation-drawer.open .drawer-body') !== null`);
  });
  await step('MTO Bridge opens the MTO modal', async () => {
    await page.clickButton('MTO Bridge', 'MTO Bridge', `document.querySelector('.top-actions')`);
    await page.waitFor('MTO dialog', `document.querySelector('[role=dialog]')?.getAttribute('aria-label')?.startsWith('MTO Bridge') === true`);
    await page.clickButton('Close MTO', 'Close', `document.querySelector('[role=dialog] .modal-head')`);
    await page.waitFor('MTO dialog closed', `document.querySelector('[role=dialog]') === null`);
  });
  await step('Export… opens the Export Pack modal', async () => {
    await page.clickButton('Export…', 'Export', `document.querySelector('.top-actions')`);
    await page.waitFor('Export dialog', `document.querySelector('[role=dialog]')?.getAttribute('aria-label') === 'Export Pack'`);
    await page.clickButton('Close Export', 'Close', `document.querySelector('[role=dialog] .modal-head')`);
  });

  await sleep(500); // let late async errors surface
  await step('No uncaught exceptions or console.error events', async () => {
    if (page.problems.length) throw new Error(`${page.problems.length} problem(s):\n      ${page.problems.join('\n      ')}`);
  });
  if (strictCsp) {
    await step('No EvalError and no CSP violations under strict CSP', async () => {
      const evalErrors = page.problems.filter((p) => /EvalError|unsafe-eval/i.test(p));
      if (evalErrors.length) throw new Error(`EvalError detected:\n      ${evalErrors.join('\n      ')}`);
      if (page.cspViolations.length) throw new Error(`${page.cspViolations.length} CSP violation(s):\n      ${page.cspViolations.join('\n      ')}`);
    });
  }
  if (expectOfflineTitle && !strictCsp) {
    await step('No network request escaped file:// (all non-file:/data:/blob: aborted)', async () => {
      if (page.blocked.length) throw new Error(`blocked ${page.blocked.length} request(s): ${[...new Set(page.blocked)].slice(0, 5).join(', ')}`);
    });
  }
  return results;
}

// ---- main -------------------------------------------------------------------------------------------------
async function main() {
  const binary = findBrowser();
  if (!binary) {
    console.error('smoke-browser: no Chrome or Edge binary found. Set MTO_BROWSER_PATH to chrome.exe / msedge.exe, or install one of:\n  ' + CANDIDATES.join('\n  '));
    return 2;
  }
  if (!existsSync(join(distDir, 'index.html'))) {
    console.error('smoke-browser: dist/index.html is missing. Run `npm run build` first.');
    return 2;
  }
  if (!existsSync(offlineHtml)) {
    console.error('smoke-browser: the offline bundle is missing. Run `npm run build:offline` first.');
    return 2;
  }
  log(`smoke-browser: using ${binary}`);

  const { server, port } = await startStaticServer(distDir);
  let browser;
  let csp;
  const all = [];
  try {
    browser = await launchBrowser(binary);
    log(`\n(A) dist/ over http://127.0.0.1:${port}/`);
    const pageA = await openPage(browser.cdp, { blockNetwork: false });
    all.push(...await runChecks(pageA, { url: `http://127.0.0.1:${port}/`, label: 'dist/http', expectOfflineTitle: false }));
    await pageA.close();

    const fileUrl = pathToFileURL(offlineHtml).href;
    log(`\n(B) offline single-file HTML over ${fileUrl} (network blocked)`);
    const pageB = await openPage(browser.cdp, { blockNetwork: true });
    all.push(...await runChecks(pageB, { url: fileUrl, label: 'offline/file', expectOfflineTitle: true }));
    await pageB.close();

    csp = await startStrictCspServer(offlineHtml);
    log(`\n(C) offline single-file HTML over http://127.0.0.1:${csp.port}/ with strict CSP (no 'unsafe-eval')`);
    const pageC = await openPage(browser.cdp, { blockNetwork: false });
    all.push(...await runChecks(pageC, { url: `http://127.0.0.1:${csp.port}/`, label: 'offline/strict-csp', expectOfflineTitle: true, strictCsp: true }));
    await pageC.close();
  } finally {
    if (browser) await browser.shutdown();
    server.close();
    if (csp) csp.server.close();
  }

  const failed = all.filter((r) => !r.ok);
  log(`\nsmoke-browser: ${all.length - failed.length}/${all.length} checks passed`);
  if (failed.length) { console.error('smoke-browser: FAILED'); return 1; }
  log('smoke-browser: PASS');
  return 0;
}

main().then((code) => process.exit(code), (error) => {
  console.error(`smoke-browser: ${error?.stack || error}`);
  process.exit(1);
});
