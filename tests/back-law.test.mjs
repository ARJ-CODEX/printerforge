/* Back/close law (2026-12-17) regression tests by A.R.J. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

test('window close is intercepted and asks Stay/Exit with Stay default', () => {
  const main = read('main.js');
  assert.match(main, /target\.on\('close'/);
  assert.match(main, /event\.preventDefault\(\)/);
  assert.match(main, /buttons: \['Stay', 'Exit'\]/);
  assert.match(main, /defaultId: 0/);
  assert.match(main, /cancelId: 0/);
  assert.match(main, /installCloseGuard\(win\)/);
});

test('cleanup runs only after Exit is confirmed', () => {
  const main = read('main.js');
  const stay = main.indexOf('if (response !== 1) return;');
  const cleanup = main.indexOf('await arjCleanupBeforeExit()');
  const allow = main.indexOf('arjAllowClose = true;');
  assert.ok(stay > 0 && cleanup > stay && allow > cleanup);
});

test('renderer reports unsaved/running state; guide documents closing', () => {
  assert.match(read('app.js'), /window\.__arjCloseState/);
  assert.match(read('guide.js'), /Closing the app/);
  assert.match(read('GUIDE.md'), /## Closing the app/);
  assert.match(read('docs/LESSONS.md'), /Back\/close law/);
  assert.equal(JSON.parse(read('package.json')).version, '1.0.2');
});
