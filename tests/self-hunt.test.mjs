/* Self-hunt regression tests — A.R.J (2026-12-25): UTF-8 chunk
   boundaries, loader/PATH env leak, untrusted tool paths, partial-query
   honesty, read-back on failed re-query, plan pinning/cap, report
   truncation, parser caps, IPC sender guard, atomic export. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createEngine, isTrustedToolPath, childEnv } = require('../engine.js');
const core = require('../core.js');
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

function mockCups() {
  const state = { jobs: [{ jobId: 'OfficeJet-7', user: 'bob', size: 10 }],
    failJobs: false, down: false, device: 'usb://Example/OfficeJet', calls: [] };
  const run = async (cmd, args) => {
    const tool = path.basename(cmd);
    state.calls.push([tool, ...args]);
    const ok = out => ({ code: 0, out: out || '', err: '', timedOut: false });
    if (state.down && tool === 'lpstat') {
      return { code: 1, out: '', err: 'lpstat: server-error', timedOut: false };
    }
    if (tool === 'lpstat' && args[0] === '-p') {
      return ok('printer OfficeJet is idle.  enabled since Mon\n');
    }
    if (tool === 'lpstat' && args[0] === '-a') return ok('OfficeJet accepting requests since Mon\n');
    if (tool === 'lpstat' && args[0] === '-d') return ok('system default destination: OfficeJet\n');
    if (tool === 'lpstat' && args[0] === '-v') return ok(`device for OfficeJet: ${state.device}\n`);
    if (tool === 'lpstat' && args[0] === '-o') {
      if (state.failJobs) return { code: 1, out: '', err: 'boom', timedOut: false };
      return ok(state.jobs.map(j => `${j.jobId}  ${j.user}  ${j.size}  Mon`).join('\n') + '\n');
    }
    if (tool === 'lpoptions' && args[0] === '-p') return ok("printer-make-and-model='X'");
    if (tool === 'cancel') { state.jobs = []; return ok(); }
    if (tool === 'cupsdisable') return ok();
    return { code: 1, out: '', err: 'unexpected', timedOut: false };
  };
  return { state, run, which: c => '/usr/bin/' + path.basename(c[0]) };
}
const engineFor = mock => createEngine({ run: mock.run, which: mock.which,
  tmpBase: fs.mkdtempSync(path.join(os.tmpdir(), 'pf-selfhunt-')) });

test('utf8: multi-byte char split across pipe chunks is not corrupted', async () => {
  const engine = createEngine();
  const r = await engine.run(process.execPath, ['-e',
    'process.stdout.write(Buffer.from([0xe2]));' +
    'setTimeout(() => process.stdout.write(Buffer.from([0x82, 0xac, 0x0a])), 50)'],
    { timeoutMs: 5000 });
  assert.equal(r.out, '€\n');
});

test('env: LD_PRELOAD/PATH from the session do not leak to helpers', async () => {
  const saved = { ...process.env };
  process.env.LD_PRELOAD = '/tmp/evil.so';
  process.env.DYLD_INSERT_LIBRARIES = '/tmp/evil.dylib';
  process.env.PATH = '/tmp/evilbin:' + (saved.PATH || '');
  try {
    const env = childEnv();
    assert.equal(env.LD_PRELOAD, undefined);
    assert.equal(env.DYLD_INSERT_LIBRARIES, undefined);
    assert.equal(env.PATH, '/usr/sbin:/usr/bin:/sbin:/bin');
    const engine = createEngine();
    const r = await engine.run(process.execPath, ['-e',
      'console.log(String(process.env.LD_PRELOAD)); console.log(process.env.PATH)'],
      { timeoutMs: 5000 });
    assert.match(r.out, /^undefined\n\/usr\/sbin:\/usr\/bin:\/sbin:\/bin/);
  } finally {
    delete process.env.LD_PRELOAD;
    delete process.env.DYLD_INSERT_LIBRARIES;
    process.env.PATH = saved.PATH;
  }
});

test('tool trust: user-writable or symlinked helper is refused', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-tool-'));
  const fake = path.join(dir, 'lpstat');
  fs.writeFileSync(fake, '#!/bin/sh\n', { mode: 0o777 });
  fs.chmodSync(fake, 0o777);
  assert.equal(isTrustedToolPath(fake), false,
    'world-writable / non-root-owned tool must be refused');
  assert.equal(isTrustedToolPath(path.join(dir, 'missing')), false);
  if (fs.existsSync('/bin/sh')) assert.equal(isTrustedToolPath('/bin/sh'), true);
});

test('partial snapshot: failed job query is disclosed, not an empty queue', async () => {
  const mock = mockCups();
  mock.state.failJobs = true;
  const snap = await engineFor(mock).snapshot();
  assert.equal(snap.available, true);
  assert.equal(snap.queryOk.jobs, false);
  assert.match(snap.note, /job-queue query failed/);
});

test('cancel read-back: failed re-query or CUPS down is never verified', async () => {
  for (const mutate of [
    s => { s.failJobs = true; },
    s => { s.down = true; },
  ]) {
    const mock = mockCups();
    const engine = engineFor(mock);
    const plan = await engine.createPlan({ action: 'cancel-job', jobId: 'OfficeJet-7' });
    assert.equal(plan.ok, true, JSON.stringify(plan));
    const orig = mock.run;
    // cancel lies (job stays), then the read-back query fails
    const lying = createEngine({
      which: mock.which,
      run: async (cmd, args) => {
        if (path.basename(cmd) === 'cancel') {
          mutate(mock.state);
          return { code: 0, out: '', err: '', timedOut: false };
        }
        return orig(cmd, args);
      },
    });
    // plan token lives in `engine`; recreate on the lying engine instead
    const plan2 = await lying.createPlan({ action: 'cancel-job', jobId: 'OfficeJet-7' });
    const r = await lying.executePlan({ token: plan2.token, confirm: true });
    assert.equal(r.ok, false, JSON.stringify(r));
    assert.equal(r.verified, false);
  }
});

test('plan pinning: job id reused by a different job is refused', async () => {
  const mock = mockCups();
  const engine = engineFor(mock);
  const plan = await engine.createPlan({ action: 'cancel-job', jobId: 'OfficeJet-7' });
  mock.state.jobs = [{ jobId: 'OfficeJet-7', user: 'mallory', size: 99999 }];
  const r = await engine.executePlan({ token: plan.token, confirm: true });
  assert.equal(r.ok, false);
  assert.match(r.error, /changed since the preview/);
  assert.equal(mock.state.calls.filter(c => c[0] === 'cancel').length, 0);
});

test('plan pinning: printer repointed to another device is refused', async () => {
  const mock = mockCups();
  const engine = engineFor(mock);
  const plan = await engine.createPlan({ action: 'disable', printer: 'OfficeJet' });
  mock.state.device = 'ipp://attacker.example/ipp';
  const r = await engine.executePlan({ token: plan.token, confirm: true });
  assert.equal(r.ok, false);
  assert.match(r.error, /different device/);
  assert.equal(mock.state.calls.filter(c => c[0] === 'cupsdisable').length, 0);
});

test('plans are capped', async () => {
  const mock = mockCups();
  const engine = engineFor(mock);
  let last;
  for (let i = 0; i < 40; i++) {
    last = await engine.createPlan({ action: 'disable', printer: 'OfficeJet' });
  }
  assert.equal(engine.pendingPlanCount(), 32);
  assert.equal(last.ok, false);
});

test('report carries truncation honesty in JSON and text', () => {
  const mock = mockCups();
  const engine = engineFor(mock);
  const report = engine.buildReport({ at: Date.now(), hostname: 'h', available: true,
    missingTools: [], note: '', defaultPrinter: null, printers: [], jobs: [],
    summary: {}, printersTruncated: true, printersTotal: 300,
    jobsTruncated: true, jobsTotal: 5000, detailsTruncated: true,
    detailsFailed: 2, skippedJobLines: 3, queryOk: { jobs: false } });
  assert.equal(report.printersTruncated, true);
  assert.equal(report.jobsTotal, 5000);
  const text = core.buildReportText(report);
  assert.match(text, /printer list truncated: showing 0 of 300/);
  assert.match(text, /job list truncated: showing 0 of 5000/);
  assert.match(text, /3 malformed job line/);
});

test('parser caps: huge job size, duplicate printers, surrogate cap', () => {
  const { jobs, skipped } = core.parseJobs(
    `OfficeJet-1 bob ${'9'.repeat(400)} Mon`);
  assert.equal(jobs.length, 0);
  assert.equal(skipped, 1);
  const printers = core.parseLpstatPrinters(
    'printer A is idle.  enabled since Mon\nprinter A disabled since Mon -\n');
  assert.equal(printers.length, 1);
  assert.equal(printers[0].enabled, true);
  const cleaned = core.cleanText('x'.repeat(299) + '\u{1F600}', 300);
  assert.ok(!/[\ud800-\udbff]$/.test(cleaned));
});

test('main: IPC sender guard, atomic export, settings rollback present', () => {
  const main = read('main.js');
  assert.match(main, /isTrustedSender/);
  assert.match(main, /frame\.parent/);
  assert.match(main, /will-attach-webview/);
  assert.match(main, /setPermissionRequestHandler/);
  for (const ch of ['pf:snapshot', 'pf:settings-get', 'pf:settings-set',
    'pf:plan', 'pf:execute', 'pf:export', 'pf:open-github']) {
    assert.match(main, new RegExp(`ipcMain\\.handle\\('${ch}', guard\\(`), ch);
  }
  assert.match(main, /readFile\(filePath, 'utf8'\)/);
  assert.match(main, /settingsQueue/);
  assert.match(main, /st\.size > 65536/);
});

test('renderer: refresh/plan/export guards and focus handling present', () => {
  const app = read('app.js');
  assert.match(app, /refreshAgain/);
  assert.match(app, /planBusy/);
  assert.match(app, /exportBusy/);
  assert.match(app, /focusKey/);
  assert.match(app, /confirmOpener/);
  assert.match(app, /Showing 5 of/);
});
