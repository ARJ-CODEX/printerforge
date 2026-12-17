/* Similar-bugs regression tests by A.R.J (GameBoostForge MiniMax patterns,
   2026-12-17): spawn wrapper must settle and reap grandchildren, CSP must
   not block bar widths, atomic writes must not follow planted symlinks. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createEngine } = require('../engine.js');
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

// Shell leader exits at once; the sleep grandchild stays in its process
// group holding the stdout pipe -- the exact hang/orphan shape.
const GRANDCHILD = 'sleep 30 & echo grandchild:$!; exit 0';
const STUBBORN = "trap '' TERM; (trap '' TERM; exec sleep 30) & echo grandchild:$!; wait";
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function assertDead(pid) {
  for (let i = 0; i < 40; i++) {
    try { process.kill(pid, 0); } catch { return; }
    await sleep(50);
  }
  assert.fail(`grandchild ${pid} is still alive (orphaned)`);
}
function grandchildPid(out) {
  const m = /grandchild:(\d+)/.exec(out || '');
  assert.ok(m, `expected grandchild pid in output: ${out}`);
  return Number(m[1]);
}

test('spawn: grandchild holding the pipe cannot hang the wrapper or survive it', async () => {
  const engine = createEngine();
  const started = Date.now();
  const res = await engine.run('/bin/sh', ['-c', GRANDCHILD], { timeoutMs: 10000 });
  assert.ok(Date.now() - started < 3000, 'wrapper must settle on exit, not wait for pipe close');
  assert.equal(res.code, 0);
  await assertDead(grandchildPid(res.out));
});

test('spawn: timeout kills the whole group even when SIGTERM is ignored', async () => {
  const engine = createEngine();
  const started = Date.now();
  const res = await engine.run('/bin/sh', ['-c', STUBBORN], { timeoutMs: 1500 });
  assert.ok(Date.now() - started < 6000, 'timeout path must be bounded');
  assert.equal(res.timedOut, true);
  await assertDead(grandchildPid(res.out));
});

test('spawn: killAllChildren reaps the whole group and settles the wrapper', async () => {
  const engine = createEngine();
  const pending = engine.run('/bin/sh', ['-c', STUBBORN], { timeoutMs: 30000 });
  await sleep(1500);
  engine.killAllChildren();
  const res = await pending;
  await assertDead(grandchildPid(res.out));
});

test('spawn: missing tool fails closed, normal output captured', async () => {
  const engine = createEngine();
  const missing = await engine.run('printerforge-no-such-tool-xyz', [], { timeoutMs: 5000 });
  assert.equal(missing.code, -1);
  const ok = await engine.run(process.execPath, ['-e', "console.log('hello')"], { timeoutMs: 5000 });
  assert.equal(ok.code, 0);
  assert.match(ok.out, /hello/);
});

test('CSP: style-src self, no inline style attributes, bars via CSSOM', () => {
  const index = read('index.html');
  assert.match(index, /style-src 'self'/);
  assert.doesNotMatch(index, /unsafe-inline/);
  for (const f of ['app.js', 'index.html', 'guide.js']) {
    assert.doesNotMatch(read(f), /style\s*=\s*["']/, `${f} must not use inline style attributes (blocked by CSP)`);
  }
  // PrinterForge renders no width bars; the guard above keeps it that way
  // unless widths are set through CSSOM like the other FORGE apps.
});

test('path safety: settings write uses unique wx tmp; export path is dialog-only', () => {
  const main = read('main.js');
  assert.match(main, /flag: 'wx'/);
  assert.match(main, /\.tmp-/);
  assert.doesNotMatch(main, /input\.(filePath|path)/);
  // The timeout timer must never be unref'd away while a command runs.
  assert.doesNotMatch(read('engine.js'), /\.unref\(\)/);
});
