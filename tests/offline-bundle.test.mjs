import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const file = resolve(root, 'Telecom_Block_Diagram_Maker_ReactFlow_Offline.html');
const TITLE = 'HEC Telecom Block Diagram Studio - Offline';

test('offline bundle exists and is under 3.5 MB', () => {
  assert.ok(existsSync(file), 'offline bundle is missing; run npm run build:offline');
  assert.ok(statSync(file).size < 3.5 * 1024 * 1024);
});

test('offline bundle has the expected title, two script blocks, and no eval', () => {
  const html = readFileSync(file, 'utf8');
  assert.ok(html.includes(`<title>${TITLE}</title>`));
  assert.equal((html.match(/<\/script>/gi) || []).length, 2);
  assert.ok(!html.includes('(0, eval)('));
  assert.ok(!html.includes('new Function('));
});
