/* Permanent-test audit regression tests by A.R.J (2026-12-17, group D):
   main-process job claim, read-back verification, truncated flags. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createEngine } = require('../engine.js');
const core = require('../core.js');
const sleep = ms => new Promise(r => setTimeout(r, ms));

function mockCups() {
  const state = { defaultPrinter: 'OfficeJet', enabled: true,
    jobs: [{ jobId: 'OfficeJet-7', user: 'bob', size: 2048 }], calls: [] };
  const run = async (cmd, args) => {
    const tool = path.basename(cmd);
    state.calls.push([tool, ...args]);
    const ok = out => ({ code: 0, out: out || '', err: '', timedOut: false });
    if (tool === 'lpstat' && args[0] === '-p') return ok(state.enabled
      ? 'printer OfficeJet is idle.  enabled since Mon 01 Dec 2025 09:00:00 AM CET\n'
      : 'printer OfficeJet disabled since Sun 30 Nov 2025 08:00:00 PM CET -\n');
    if (tool === 'lpstat' && args[0] === '-a') return ok('OfficeJet accepting requests since Mon\n');
    if (tool === 'lpstat' && args[0] === '-d') return ok(`system default destination: ${state.defaultPrinter}\n`);
    if (tool === 'lpstat' && args[0] === '-v') return ok('device for OfficeJet: usb://Example/OfficeJet\n');
    if (tool === 'lpstat' && args[0] === '-o') return ok(state.jobs.map(j =>
      `${j.jobId}  ${j.user}  ${j.size}  Mon 01 Dec 2025`).join('\n') + '\n');
    if (tool === 'lpoptions' && args[0] === '-p') return ok(
      "printer-make-and-model='Example OfficeJet' printer-is-accepting-jobs=true");
    if (tool === 'lpoptions' && args[0] === '-d') { state.defaultPrinter = args[1]; return ok(); }
    if (tool === 'cupsdisable') { state.enabled = false; return ok(); }
    if (tool === 'cupsenable') { state.enabled = true; return ok(); }
    if (tool === 'cancel') {
      state.jobs = state.jobs.filter(j => j.jobId !== args[0]); return ok();
    }
    return { code: 1, out: '', err: 'unexpected', timedOut: false };
  };
  const which = c => '/usr/bin/' + path.basename(c[0]);
  return { state, run, which };
}
const engineFor = mock => createEngine({ run: mock.run, which: mock.which,
  tmpBase: fs.mkdtempSync(path.join(os.tmpdir(), 'pf-audit-')) });

test('printer/job caps are flagged truncated with totals', () => {
  const pText = Array.from({ length: 260 }, (_, i) =>
    `printer P${i} is idle.  enabled since Mon`).join('\n');
  const printers = core.parseLpstatPrinters(pText);
  assert.equal(printers.length, 256);
  assert.equal(printers.truncated, true);
  assert.equal(printers.total, 260);
  const jText = Array.from({ length: 4100 }, (_, i) =>
    `OfficeJet-${i + 1}  bob  10  Mon`).join('\n');
  const { jobs, truncated, total } = core.parseJobs(jText);
  assert.equal(jobs.length, 4096);
  assert.equal(truncated, true);
  assert.equal(total, 4100);
});

test('concurrent execute: one wins, busy refusal keeps the other plan', async () => {
  const mock = mockCups();
  let release; const gate = new Promise(r => { release = r; });
  let gated = false;
  const run = async (cmd, args) => {
    if (!gated && path.basename(cmd) === 'cupsdisable') { gated = true; await gate; }
    return mock.run(cmd, args);
  };
  const engine = createEngine({ run, which: mock.which,
    tmpBase: fs.mkdtempSync(path.join(os.tmpdir(), 'pf-audit-')) });
  const p1 = await engine.createPlan({ action: 'disable', printer: 'OfficeJet' });
  const p2 = await engine.createPlan({ action: 'cancel-job', jobId: 'OfficeJet-7' });
  assert.equal(p1.ok, true, JSON.stringify(p1));
  assert.equal(p2.ok, true, JSON.stringify(p2));
  const first = engine.executePlan({ token: p1.token, confirm: true });
  await sleep(30);
  const busy = await engine.executePlan({ token: p2.token, confirm: true });
  assert.equal(busy.ok, false);
  assert.equal(busy.busy, true);
  release();
  const r1 = await first;
  assert.equal(r1.ok, true, JSON.stringify(r1));
  assert.equal(r1.verified, true);
  const r2 = await engine.executePlan({ token: p2.token, confirm: true });
  assert.equal(r2.ok, true, JSON.stringify(r2));
  assert.equal(r2.verified, true);
});

test('read-back mismatch is failure, not success', async () => {
  const mock = mockCups();
  const run = async (cmd, args) => {
    if (path.basename(cmd) === 'cupsdisable') {
      return { code: 0, out: '', err: '', timedOut: false }; // lies: stays enabled
    }
    return mock.run(cmd, args);
  };
  const engine = createEngine({ run, which: mock.which,
    tmpBase: fs.mkdtempSync(path.join(os.tmpdir(), 'pf-audit-')) });
  const plan = await engine.createPlan({ action: 'disable', printer: 'OfficeJet' });
  const r = await engine.executePlan({ token: plan.token, confirm: true });
  assert.equal(r.ok, false);
  assert.equal(r.verified, false);
  assert.match(r.error, /read-back did not confirm/);
});
