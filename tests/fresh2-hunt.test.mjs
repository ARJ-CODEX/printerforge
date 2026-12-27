/* Fresh2 adversarial self-hunt regression tests — A.R.J (2026-12-27).
   Each test pins a probe-verified bug: cancel-all unseen jobs, credential
   leak in malformed device URIs, oldest-first "recent" history, wrong-
   printer lp request id, duplicate-line state flips, stale default,
   truncated-queue cancel-all, export honesty, link allowlist slash,
   token leak on Escape-cancel, close-state coverage, version sync. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createEngine } = require('../engine.js');
const core = require('../core.js');
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

function mockCups(overrides = {}) {
  const state = { printers: ['OfficeJet', 'Laser'], defaultPrinter: 'OfficeJet',
    jobs: ['OfficeJet-1', 'OfficeJet-2'], completed: [], calls: [],
    lpId: 'OfficeJet-9', truncJobs: false, now: 1_000_000, advanceOnRun: 0,
    ...overrides };
  const run = async (cmd, args) => {
    const tool = path.basename(cmd);
    state.calls.push([tool, ...args]);
    if (state.advanceOnRun) state.now += state.advanceOnRun;
    const ok = out => ({ code: 0, out: out || '', err: '', timedOut: false,
      truncated: state.truncJobs && tool === 'lpstat' && args[0] === '-o' });
    if (tool === 'lpstat' && args[0] === '-p') {
      return ok(state.printers.map(p => `printer ${p} is idle.  enabled since Mon`).join('\n') + '\n');
    }
    if (tool === 'lpstat' && args[0] === '-a') {
      return ok(state.printers.map(p => `${p} accepting requests since Mon`).join('\n') + '\n');
    }
    if (tool === 'lpstat' && args[0] === '-d') {
      return ok(`system default destination: ${state.defaultPrinter}\n`);
    }
    if (tool === 'lpstat' && args[0] === '-v') {
      return ok(state.printers.map(p => `device for ${p}: usb://Example/${p}`).join('\n') + '\n');
    }
    if (tool === 'lpstat' && args[0] === '-W') {
      return ok(state.completed.map(j => `${j}  bob  10  Mon`).join('\n') + '\n');
    }
    if (tool === 'lpstat' && args[0] === '-o') {
      return ok(state.jobs.map(j => `${j}  bob  10  Mon`).join('\n') + '\n');
    }
    if (tool === 'lpoptions' && args[0] === '-p') return ok("printer-make-and-model='X'");
    if (tool === 'cancel' && args[0] === '-a') {
      state.jobs = state.jobs.filter(j => !j.startsWith(args[1] + '-'));
      return ok();
    }
    if (tool === 'lp') return ok(`request id is ${state.lpId} (1 file(s))\n`);
    return { code: 1, out: '', err: 'unexpected ' + tool, timedOut: false };
  };
  const engine = createEngine({ run, which: c => '/usr/bin/' + path.basename(c[0]),
    now: () => state.now });
  return { state, engine };
}

test('cancel-all: job arriving after preview is never cancelled unseen', async () => {
  const { state, engine } = mockCups();
  const plan = await engine.createPlan({ action: 'cancel-all', printer: 'OfficeJet' });
  assert.equal(plan.ok, true, JSON.stringify(plan));
  assert.match(plan.preview.warning, /cancels 2 real/);
  state.jobs.push('OfficeJet-3'); // arrived after the preview
  const r = await engine.executePlan({ token: plan.token, confirm: true });
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.match(r.error, /changed since the preview/);
  assert.equal(state.calls.filter(c => c[0] === 'cancel').length, 0);
  assert.equal(state.jobs.length, 3);
});

test('cancel-all: exact unchanged queue still executes and verifies', async () => {
  const { state, engine } = mockCups();
  const plan = await engine.createPlan({ action: 'cancel-all', printer: 'OfficeJet' });
  const r = await engine.executePlan({ token: plan.token, confirm: true });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.verified, true);
  assert.deepEqual(state.jobs, []);
});

test('cancel-all: truncated queue listing is refused at plan time', async () => {
  const { engine } = mockCups({ truncJobs: true });
  const snap = await engine.snapshot();
  assert.equal(snap.jobsOutputTruncated, true);
  assert.equal(snap.outputTruncated, true);
  const plan = await engine.createPlan({ action: 'cancel-all', printer: 'OfficeJet' });
  assert.equal(plan.ok, false, JSON.stringify(plan));
  assert.match(plan.error, /too large to list completely/);
});

test('sanitizeUri: malformed URI cannot leak part of an embedded password', () => {
  assert.equal(core.sanitizeUri('ipp://user:p@ss@host:99999/printers/X'),
    'ipp://host:99999/printers/X');
  assert.ok(!core.sanitizeUri('ipp://user:secret@ho st/printers/X').includes('secret'));
  assert.equal(core.sanitizeUri('ipp://user:secret@host:631/printers/X?token=abc#frag'),
    'ipp://host:631/printers/X');
  assert.equal(core.sanitizeUri('hp:/usb/OfficeJet?serial=1234'), 'hp:/usb/OfficeJet');
  assert.equal(core.sanitizeUri('usb://HP/OfficeJet?serial=ABC'), 'usb://HP/OfficeJet');
  assert.equal(core.sanitizeUri('ipp://[::1]:631/printers/X'), 'ipp://[::1]:631/printers/X');
});

test('history: most recent first, truncation disclosed', async () => {
  const completed = Array.from({ length: 600 }, (_, i) => `OfficeJet-${i + 1}`);
  const { engine } = mockCups({ completed });
  const h = await engine.history();
  assert.equal(h.ok, true);
  assert.equal(h.jobs[0].jobId, 'OfficeJet-600');
  assert.equal(h.jobs[h.jobs.length - 1].jobId, 'OfficeJet-101');
  assert.equal(h.total, 600);
  assert.equal(h.truncated, true);
});

test('test-page: lp request id for a different printer is not verified', async () => {
  const { engine } = mockCups({ lpId: 'Laser-99' });
  const plan = await engine.createPlan({ action: 'test-page', printer: 'OfficeJet' });
  assert.equal(plan.ok, true, JSON.stringify(plan));
  const r = await engine.executePlan({ token: plan.token, confirm: true });
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.verified, false);
});

test('duplicate accepting/device lines: first report wins', () => {
  assert.equal(core.parseAccepting(
    'A accepting requests since Mon\nA not accepting requests since Tue\n').get('A'), true);
  assert.equal(core.parseDevices(
    'device for A: usb://one/A\ndevice for A: ipp://evil/A\n').get('A'), 'usb://one/A');
});

test('diagnose: reported default missing from printer list is a warning', () => {
  const issues = core.diagnose({ available: true, queryOk: {}, defaultPrinter: 'Ghost',
    printers: [{ name: 'OfficeJet', valid: true, enabled: true, accepting: true,
      isDefault: false, supplies: [] }], jobs: [] });
  assert.ok(issues.some(i => /Ghost is not in the printer list/.test(i.text)),
    JSON.stringify(issues));
  assert.ok(!issues.some(i => /No printer problems/.test(i.text)));
});

test('export honesty: CSV and text carry partial/truncation/history notes', () => {
  const report = { printers: [], jobs: [],
    completedJobs: [{ jobId: 'A-1', printer: 'A', user: 'bob', sizeBytes: 1, submitted: 'Mon' }],
    completedTotal: 900, completedTruncated: true,
    note: 'Partial data: job-queue query failed; the queue shown may be incomplete.',
    jobsTruncated: true, jobsTotal: 5000, outputTruncated: true };
  const csv = core.buildReportCsv(report);
  assert.match(csv, /"note","Partial data: job-queue query failed/);
  assert.match(csv, /Job list truncated: showing 0 of 5000/);
  assert.match(csv, /Completed-job history truncated: showing 1 of 900/);
  const text = core.buildReportText({ available: true, generatedAt: 'x', hostname: 'h',
    defaultPrinter: 'A', ...report });
  assert.match(text, /completed-job history truncated: showing 1 of 900/);
  assert.match(text, /listing exceeded the safety limit/);
  const failed = core.buildReportText({ available: true, generatedAt: 'x', hostname: 'h',
    defaultPrinter: 'A', printers: [], jobs: [], completedJobs: [],
    historyError: 'lpstat exploded' });
  assert.match(failed, /completed-job history could not be read: lpstat exploded/);
});

test('plan expiring during execute re-check does not run the command', async () => {
  const { state, engine } = mockCups();
  const plan = await engine.createPlan({ action: 'cancel-all', printer: 'OfficeJet' });
  assert.equal(plan.ok, true, JSON.stringify(plan));
  // Each helper run during the gate snapshot advances time past the TTL.
  state.advanceOnRun = 60_000;
  const r = await engine.executePlan({ token: plan.token, confirm: true });
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.match(r.error, /expired while/);
  assert.equal(state.calls.filter(c => c[0] === 'cancel').length, 0);
});

test('main: link allowlist matches browser-normalized anchor hrefs', () => {
  const main = read('main.js');
  for (const url of ['https://github.com/ARJ-CODEX',
    'https://arj-apps.pages.dev/', 'https://arj-donate.pages.dev/']) {
    assert.ok(main.includes(`'${url}'`), url);
  }
  // Anchor href normalization is the root cause; pin it down.
  assert.equal(new URL('https://arj-apps.pages.dev').href, 'https://arj-apps.pages.dev/');
});

test('main: export chooses destination before generating fresh report', () => {
  const main = read('main.js');
  const dialogAt = main.indexOf("dialog.showSaveDialog");
  const snapAt = main.indexOf('const snap = await engine.snapshot();', dialogAt);
  assert.ok(dialogAt > 0 && snapAt > dialogAt, 'snapshot must follow the save dialog');
  assert.match(main, /snap\.historyError/);
  assert.match(main, /snap\.completedTruncated/);
});

test('renderer: Escape-cancelled preview destroys its token; close state covers in-flight work', () => {
  const app = read('app.js');
  const startAction = app.slice(app.indexOf('async function startAction'),
    app.indexOf('function showPlan'));
  assert.match(startAction, /planCancelled[\s\S]*cancelPlan\(plan\.token\)/);
  const closeState = app.slice(app.indexOf('window.__arjCloseState'));
  for (const needle of ['planBusy', 'exportBusy', 'pfDirty', 'optDirty']) {
    assert.ok(closeState.includes(needle), needle);
  }
  assert.match(app, /historySeq/);
  assert.match(app, /selectSigs/);
  assert.match(app, /lastListSig/);
  assert.match(app, /queued jobs unknown \(queue could not be read\)/);
});

test('version 1.1.1 is consistent across package, report, docs and guide', () => {
  assert.equal(JSON.parse(read('package.json')).version, '1.1.1');
  const { engine } = mockCups();
  const report = engine.buildReport({ at: Date.now(), hostname: 'h', available: false,
    missingTools: [], note: '', defaultPrinter: null, printers: [], jobs: [], summary: {} });
  assert.equal(report.version, '1.1.1');
  for (const f of ['README.md', 'GUIDE.md', 'guide.js', 'CHANGELOG.md', 'RELEASE_NOTES.md']) {
    assert.ok(read(f).includes('1.1.1'), f);
  }
});

test('A.R.J icons in menu and fixed bottom bar, copyright without year, no By line', () => {
  const html = read('index.html');
  assert.equal((html.match(/class="arj-links"/g) || []).length, 2);
  assert.equal((html.match(/© A\.R\.J/g) || []).length, 2);
  assert.ok(!/© A\.R\.J \d{4}/.test(html));
  assert.ok(!/by A\.R\.J/i.test(html + read('app.js') + read('main.js')));
  const css = read('style.css');
  assert.match(css, /\.arj-footer\{position:fixed/);
  assert.match(css, /body\.drawer-open \.arj-footer\{display:none\}/);
});
