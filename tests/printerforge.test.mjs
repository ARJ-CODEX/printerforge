// PrinterForge unit tests — A.R.J. Pure parsers/validators plus the
// plan-token engine against a mock CUPS runner. No real printer, job, or
// CUPS command is ever touched: every engine here uses injected fakes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require_ = createRequire(import.meta.url);
const core = require_('../core.js');
const { createEngine } = require_('../engine.js');

/* ---------------- validation ---------------- */
test('valid printer names accepted', () => {
  for (const n of ['OfficeJet', 'HP_LaserJet-4000', 'a', 'Printer.2', 'PDF']) {
    assert.equal(core.isPrinterName(n), true, n);
    assert.equal(core.validatePrinterName(n).ok, true, n);
  }
});
test('hostile printer names rejected', () => {
  const bad = ['', ' ', '-OfficeJet', '--help', 'a b', 'a;b', 'a|b', '$(id)', '`id`',
    'a/b', '../etc', 'a..b', 'a.', 'a-', '.a', 'a#b', 'a@b', "a'b", 'a"b', 'a<b>',
    '<script>alert(1)</script>', 'a\nb', 'a\tb', 'x'.repeat(129), null, 42, {}, []];
  for (const n of bad) {
    assert.equal(core.isPrinterName(n), false, JSON.stringify(n));
    assert.equal(core.validatePrinterName(n).ok, false, JSON.stringify(n));
  }
});
test('job id parsing strict', () => {
  assert.deepEqual(core.parseJobId('OfficeJet-42'),
    { jobId: 'OfficeJet-42', printer: 'OfficeJet', number: 42 });
  assert.equal(core.parseJobId('HP_LaserJet-4000-7').printer, 'HP_LaserJet-4000');
  for (const bad of ['OfficeJet', 'OfficeJet-', 'OfficeJet-0', 'OfficeJet-abc',
    '-42', 'a b-1', 'a;b-1', '$(id)-1', 'OfficeJet-12345678901', '', null, 7]) {
    assert.equal(core.parseJobId(bad), null, JSON.stringify(bad));
  }
  assert.equal(core.validateJobId({ jobId: 'OfficeJet-3' }).ok, true);
  assert.equal(core.validateJobId({ jobId: 'x;id-3' }).ok, false);
  assert.equal(core.validateJobId(null).ok, false);
});
test('action request validation', () => {
  assert.equal(core.validateActionRequest({ action: 'cancel-job', jobId: 'P-1' }).ok, true);
  assert.equal(core.validateActionRequest({ action: 'test-page', printer: 'P' }).ok, true);
  for (const bad of [null, {}, { action: 'rm' }, { action: 'enable' },
    { action: 'enable', printer: '-x' }, { action: 'cancel-job', jobId: 'P' },
    { action: 'cancel-job', printer: 'P' }, { action: 'ENABLE', printer: 'P' }]) {
    assert.equal(core.validateActionRequest(bad).ok, false, JSON.stringify(bad));
  }
});
test('plan previews show exact commands', () => {
  assert.equal(core.planPreview('cancel-job', { printer: 'P', jobId: 'P-9' }).command, 'cancel P-9');
  assert.equal(core.planPreview('set-default', { printer: 'P' }).command, 'lpoptions -d P');
  assert.equal(core.planPreview('enable', { printer: 'P' }).command, 'cupsenable P');
  assert.equal(core.planPreview('disable', { printer: 'P' }).command, 'cupsdisable P');
  assert.match(core.planPreview('test-page', { printer: 'P' }).command, /^lp -d P -t /);
  assert.match(core.planPreview('test-page', { printer: 'P' }).warning, /real paper/);
  assert.equal(core.planPreview('nope', {}), null);
});
test('test page text is plain and complete', () => {
  const t = core.testPageText('OfficeJet', '2026-12-16T00:00:00.000Z');
  assert.match(t, /PrinterForge test page/);
  assert.match(t, /Printer: OfficeJet/);
  assert.match(t, /A\.R\.J/);
  assert.match(t, /Right-to-left text check/);
  assert.ok(/[\u0600-\u06ff]/.test(t), 'Persian/Arabic RTL sample present');
});
test('plan token format', () => {
  assert.equal(core.isPlanToken('a'.repeat(48)), true);
  assert.equal(core.isPlanToken('A'.repeat(48)), false);
  assert.equal(core.isPlanToken('a'.repeat(47)), false);
  assert.equal(core.isPlanToken(null), false);
});

/* ---------------- parsers ---------------- */
const LPSTAT_P = [
  'printer OfficeJet is idle.  enabled since Mon 01 Dec 2025 09:00:00 AM CET',
  'printer LaserPro now printing LaserPro-42.  enabled since Mon 01 Dec 2025 09:01:00 AM CET',
  'printer OldPrinter disabled since Sun 30 Nov 2025 08:00:00 PM CET -',
  'printer <script>alert(1)</script> is idle.  enabled since Mon 01 Dec 2025 09:02:00 AM CET',
  'garbage line that must be ignored',
  '',
].join('\n');
test('lpstat -p parsing incl. hostile name kept invalid', () => {
  const rows = core.parseLpstatPrinters(LPSTAT_P);
  assert.equal(rows.length, 4);
  assert.deepEqual(rows.map(r => [r.name, r.status, r.enabled, r.valid]), [
    ['OfficeJet', 'idle', true, true],
    ['LaserPro', 'printing', true, true],
    ['OldPrinter', 'disabled', false, true],
    ['<script>alert(1)</script>', 'idle', true, false],
  ]);
  assert.equal(rows[1].currentJob, 'LaserPro-42');
});
test('lpstat -a / -d / -v parsing', () => {
  const acc = core.parseAccepting(
    'OfficeJet accepting requests since Mon 01 Dec 2025\n' +
    'OldPrinter not accepting requests since Sun 30 Nov 2025\n');
  assert.equal(acc.get('OfficeJet'), true);
  assert.equal(acc.get('OldPrinter'), false);
  assert.equal(core.parseDefaultDestination('system default destination: OfficeJet\n'), 'OfficeJet');
  assert.equal(core.parseDefaultDestination('no system default destination\n'), null);
  const dev = core.parseDevices(
    'device for OfficeJet: ipp://user:secret@192.168.1.50:631/ipp/print?token=abc\n' +
    'device for LaserPro: usb://Example/LaserPro?serial=1234\n');
  assert.equal(dev.get('OfficeJet'), 'ipp://192.168.1.50:631/ipp/print');
  assert.ok(!dev.get('LaserPro').includes('serial'));
});
test('URI sanitizer strips credentials and query', () => {
  assert.equal(core.sanitizeUri('ipp://admin:hunter2@printer.local/ipp'), 'ipp://printer.local/ipp');
  assert.equal(core.sanitizeUri('socket://192.168.1.9:9100'), 'socket://192.168.1.9:9100');
  assert.equal(core.sanitizeUri('dnssd://OfficeJet._ipp._tcp.local/?uuid=x'),
    'dnssd://OfficeJet._ipp._tcp.local');
  assert.equal(core.sanitizeUri(''), null);
  assert.equal(core.sanitizeUri(null), null);
  assert.ok(!String(core.sanitizeUri('https://u:p@h/x?y=1')).includes('p@'));
});
test('lpstat -o job parsing, hostile lines skipped', () => {
  const { jobs, skipped } = core.parseJobs([
    'LaserPro-42  alice  123456  Mon 01 Dec 2025 09:01:02 AM CET',
    'OfficeJet-7  bob  2048  Mon 01 Dec 2025 09:03:00 AM CET',
    '$(id)-1  eve  10  Mon 01 Dec 2025',
    'not-a-job line',
    '',
  ].join('\n'));
  assert.equal(jobs.length, 2);
  assert.equal(skipped, 2);
  assert.equal(jobs[0].jobId, 'LaserPro-42');
  assert.equal(jobs[0].user, 'alice');
  assert.equal(jobs[0].sizeBytes, 123456);
});
test('lpoptions parsing with quoted model and credentials', () => {
  const d = core.parseLpoptions(
    "copies=1 device-uri='ipp://user:pass@10.0.0.5/ipp' media=iso_a4_210x297mm " +
    "printer-info='Front office' printer-is-accepting-jobs=true printer-is-shared=false " +
    "printer-location='Room 2' printer-make-and-model='Example LaserPro 4000' " +
    'printer-state=4 printer-state-reasons=none');
  assert.equal(d.driver, 'Example LaserPro 4000');
  assert.equal(d.deviceUri, 'ipp://10.0.0.5/ipp');
  assert.equal(d.accepting, true);
  assert.equal(d.shared, false);
  assert.equal(d.state, 'printing');
  assert.equal(d.stateReasons, null);
  assert.equal(d.location, 'Room 2');
});
test('lp request id parsing', () => {
  assert.equal(core.parseLpRequestId('request id is OfficeJet-43 (1 file(s))'), 'OfficeJet-43');
  assert.equal(core.parseLpRequestId('lp: error'), null);
});
test('summarize and filters', () => {
  const printers = core.parseLpstatPrinters(LPSTAT_P).map(p => ({ ...p, accepting: true }));
  const { jobs } = core.parseJobs('LaserPro-42 alice 100 Mon\nOfficeJet-7 bob 50 Mon');
  const s = core.summarize(printers, jobs);
  assert.equal(s.printers, 4); assert.equal(s.disabled, 1);
  assert.equal(s.invalidNames, 1); assert.equal(s.jobs, 2); assert.equal(s.queuedBytes, 150);
  assert.equal(core.filterPrinters(printers, 'laser').length, 1);
  assert.equal(core.filterJobs(jobs, 'alice').length, 1);
  assert.equal(core.filterJobs(jobs, '').length, 2);
});
test('settings validation', () => {
  assert.deepEqual(core.validateSettings(null),
    { intervalMs: 5000, reducedMotion: false, showDisabled: true });
  assert.equal(core.validateSettings({ intervalMs: 123 }).intervalMs, 5000);
  assert.equal(core.validateSettings({ intervalMs: 2000 }).intervalMs, 2000);
  assert.equal(core.validateSettings({ showDisabled: false }).showDisabled, false);
  assert.equal(core.validateSettings('x').intervalMs, 5000);
});
test('report text: available and unavailable', () => {
  const ok = core.buildReportText({ generatedAt: 'T', hostname: 'h', available: true,
    defaultPrinter: 'OfficeJet',
    printers: [{ name: 'OfficeJet', isDefault: true, status: 'idle', enabled: true,
      accepting: true, driver: 'Example', deviceUri: 'ipp://10.0.0.5/ipp', valid: true }],
    jobs: [{ jobId: 'OfficeJet-7', user: 'bob', sizeBytes: 2048, submitted: 'Mon' }] });
  assert.match(ok, /PrinterForge report/);
  assert.match(ok, /OfficeJet \(default\)/);
  assert.match(ok, /OfficeJet-7/);
  assert.ok(!ok.includes('pass'));
  const no = core.buildReportText({ available: false, missingTools: ['lpstat'], note: 'missing' });
  assert.match(no, /not available/);
  assert.match(no, /lpstat/);
});

/* ---------------- engine with mock CUPS ---------------- */
function mockCups(overrides = {}) {
  const state = {
    printers: [
      { name: 'OfficeJet', status: 'idle', enabled: true, accepting: true,
        device: 'ipp://user:secret@192.168.1.50/ipp', driver: 'Example OfficeJet 9000' },
      { name: 'LaserPro', status: 'printing', enabled: true, accepting: true,
        device: 'usb://Example/LaserPro', driver: 'Example LaserPro 4000' },
      { name: 'OldPrinter', status: 'disabled', enabled: false, accepting: false,
        device: 'socket://192.168.1.9:9100', driver: 'Example Old 100' },
    ],
    defaultPrinter: 'OfficeJet',
    jobs: [
      { jobId: 'LaserPro-42', user: 'alice', size: 123456 },
      { jobId: 'OfficeJet-7', user: 'bob', size: 2048 },
    ],
    nextJob: 100,
    calls: [],
    lpFiles: [],
    failNext: null,
    ...overrides,
  };
  const run = async (cmd, args) => {
    const tool = path.basename(cmd);
    state.calls.push([tool, ...args]);
    if (state.failNext && state.failNext.tool === tool) {
      const f = state.failNext; state.failNext = null;
      return { code: f.code ?? 1, out: '', err: f.err || 'mock failure', timedOut: false };
    }
    if (tool === 'lpstat' && args[0] === '-p') {
      return { code: 0, err: '', out: state.printers.map(p =>
        p.status === 'disabled'
          ? `printer ${p.name} disabled since Sun 30 Nov 2025 08:00:00 PM CET -`
          : p.status === 'printing'
            ? `printer ${p.name} now printing ${p.name}-42.  enabled since Mon 01 Dec 2025 09:01:00 AM CET`
            : `printer ${p.name} is idle.  enabled since Mon 01 Dec 2025 09:00:00 AM CET`
      ).join('\n') + '\n' };
    }
    if (tool === 'lpstat' && args[0] === '-a') {
      return { code: 0, err: '', out: state.printers.map(p =>
        `${p.name} ${p.accepting ? '' : 'not '}accepting requests since Mon 01 Dec 2025`).join('\n') + '\n' };
    }
    if (tool === 'lpstat' && args[0] === '-d') {
      return { code: 0, err: '', out: state.defaultPrinter
        ? `system default destination: ${state.defaultPrinter}\n` : 'no system default destination\n' };
    }
    if (tool === 'lpstat' && args[0] === '-v') {
      return { code: 0, err: '', out: state.printers.map(p =>
        `device for ${p.name}: ${p.device}`).join('\n') + '\n' };
    }
    if (tool === 'lpstat' && args[0] === '-o') {
      return { code: 0, err: '', out: state.jobs.map(j =>
        `${j.jobId}  ${j.user}  ${j.size}  Mon 01 Dec 2025 09:01:02 AM CET`).join('\n') +
        (state.jobs.length ? '\n' : '') };
    }
    if (tool === 'lpoptions' && args[0] === '-p') {
      const p = state.printers.find(x => x.name === args[1]);
      if (!p) return { code: 1, out: '', err: 'Unknown printer' };
      return { code: 0, err: '', out:
        `device-uri='${p.device}' printer-is-accepting-jobs=${p.accepting} ` +
        `printer-is-shared=false printer-make-and-model='${p.driver}' ` +
        `printer-state=${p.status === 'printing' ? 4 : p.enabled ? 3 : 5} printer-state-reasons=none` };
    }
    if (tool === 'lpoptions' && args[0] === '-d') {
      state.defaultPrinter = args[1];
      return { code: 0, out: '', err: '' };
    }
    if (tool === 'cancel') {
      const i = state.jobs.findIndex(j => j.jobId === args[0]);
      if (i < 0) return { code: 1, out: '', err: 'cancel: Unknown job' };
      state.jobs.splice(i, 1);
      return { code: 0, out: '', err: '' };
    }
    if (tool === 'cupsenable' || tool === 'cupsdisable') {
      const p = state.printers.find(x => x.name === args[0]);
      if (!p) return { code: 1, out: '', err: 'Unknown printer' };
      p.enabled = tool === 'cupsenable';
      p.status = p.enabled ? 'idle' : 'disabled';
      return { code: 0, out: '', err: '' };
    }
    if (tool === 'lp') {
      const printer = args[args.indexOf('-d') + 1];
      const file = args[args.length - 1];
      state.lpFiles.push({ printer, file, content: fs.readFileSync(file, 'utf8') });
      const jobId = `${printer}-${state.nextJob++}`;
      state.jobs.push({ jobId, user: 'tester', size: 512 });
      return { code: 0, err: '', out: `request id is ${jobId} (1 file(s))\n` };
    }
    return { code: 1, out: '', err: `unexpected mock command ${tool} ${args.join(' ')}` };
  };
  const which = candidates => '/usr/bin/' + path.basename(candidates[0]);
  return { state, run, which };
}
function mockEngine(mock, extra = {}) {
  return createEngine({ run: mock.run, which: mock.which,
    tmpBase: fs.mkdtempSync(path.join(os.tmpdir(), 'pf-test-')), ...extra });
}
const mutations = mock => mock.state.calls.filter(c =>
  ['cancel', 'cupsenable', 'cupsdisable', 'lp'].includes(c[0]) ||
  (c[0] === 'lpoptions' && c[1] === '-d'));

test('snapshot merges printers, jobs, default, sanitized URI, driver', async () => {
  const mock = mockCups();
  const snap = await mockEngine(mock).snapshot();
  assert.equal(snap.available, true);
  assert.equal(snap.printers.length, 3);
  assert.equal(snap.defaultPrinter, 'OfficeJet');
  const oj = snap.printers.find(p => p.name === 'OfficeJet');
  assert.equal(oj.isDefault, true);
  assert.equal(oj.driver, 'Example OfficeJet 9000');
  assert.equal(oj.deviceUri, 'ipp://192.168.1.50/ipp');
  assert.ok(!JSON.stringify(snap).includes('secret'));
  assert.equal(snap.jobs.length, 2);
  assert.equal(snap.summary.disabled, 1);
});

test('missing CUPS tools fail closed', async () => {
  const engine = createEngine({ which: () => null,
    run: async () => { throw new Error('must not run'); } });
  const snap = await engine.snapshot();
  assert.equal(snap.available, false);
  assert.ok(snap.missingTools.includes('lpstat'));
  assert.equal(snap.printers.length, 0);
  const plan = await engine.createPlan({ action: 'test-page', printer: 'OfficeJet' });
  assert.equal(plan.ok, false);
});

test('CUPS server down reported honestly', async () => {
  const engine = createEngine({ which: c => '/usr/bin/' + path.basename(c[0]),
    run: async () => ({ code: 1, out: '', err: 'lpstat: Unable to connect to server: Connection refused' }) });
  const snap = await engine.snapshot();
  assert.equal(snap.available, false);
  assert.match(snap.note, /does not appear to be running/);
});

test('cancel job: preview, confirm, single-use token', async () => {
  const mock = mockCups();
  const engine = mockEngine(mock);
  const plan = await engine.createPlan({ action: 'cancel-job', jobId: 'OfficeJet-7' });
  assert.equal(plan.ok, true);
  assert.equal(plan.preview.command, 'cancel OfficeJet-7');
  assert.equal(mutations(mock).length, 0, 'nothing runs before confirm');
  const noConfirm = await engine.executePlan({ token: plan.token, confirm: false });
  assert.equal(noConfirm.ok, false);
  assert.equal(mutations(mock).length, 0);
  // Token survived the unconfirmed attempt? No: execute without confirm
  // must not consume it, so the user can still confirm deliberately.
  const done = await engine.executePlan({ token: plan.token, confirm: true });
  assert.equal(done.ok, true);
  assert.deepEqual(mutations(mock), [['cancel', 'OfficeJet-7']]);
  assert.equal(mock.state.jobs.length, 1);
  const replay = await engine.executePlan({ token: plan.token, confirm: true });
  assert.equal(replay.ok, false, 'token is single-use');
  assert.equal(mutations(mock).length, 1);
});

test('expired and forged tokens refused', async () => {
  const mock = mockCups();
  let now = 1_000_000;
  const engine = mockEngine(mock, { now: () => now });
  const plan = await engine.createPlan({ action: 'set-default', printer: 'LaserPro' });
  assert.equal(plan.ok, true);
  now += engine.PLAN_TTL_MS + 1;
  const expired = await engine.executePlan({ token: plan.token, confirm: true });
  assert.equal(expired.ok, false);
  assert.match(expired.error, /expired/);
  const forged = await engine.executePlan({ token: 'f'.repeat(48), confirm: true });
  assert.equal(forged.ok, false);
  const junk = await engine.executePlan({ token: 'x;id', confirm: true });
  assert.equal(junk.ok, false);
  assert.equal(mutations(mock).length, 0);
  assert.equal(mock.state.defaultPrinter, 'OfficeJet');
});

test('set default, enable, disable flows with state gates', async () => {
  const mock = mockCups();
  const engine = mockEngine(mock);
  // Redundant actions refused at plan time.
  assert.equal((await engine.createPlan({ action: 'set-default', printer: 'OfficeJet' })).ok, false);
  assert.equal((await engine.createPlan({ action: 'enable', printer: 'OfficeJet' })).ok, false);
  assert.equal((await engine.createPlan({ action: 'disable', printer: 'OldPrinter' })).ok, false);
  assert.equal((await engine.createPlan({ action: 'enable', printer: 'Nope' })).ok, false);

  let plan = await engine.createPlan({ action: 'set-default', printer: 'LaserPro' });
  assert.equal((await engine.executePlan({ token: plan.token, confirm: true })).ok, true);
  assert.equal(mock.state.defaultPrinter, 'LaserPro');

  plan = await engine.createPlan({ action: 'enable', printer: 'OldPrinter' });
  assert.match(plan.preview.warning, /may start printing/);
  assert.equal((await engine.executePlan({ token: plan.token, confirm: true })).ok, true);
  assert.equal(mock.state.printers.find(p => p.name === 'OldPrinter').enabled, true);

  plan = await engine.createPlan({ action: 'disable', printer: 'LaserPro' });
  assert.equal((await engine.executePlan({ token: plan.token, confirm: true })).ok, true);
  assert.equal(mock.state.printers.find(p => p.name === 'LaserPro').enabled, false);
  assert.deepEqual(mutations(mock).map(c => c.join(' ')), [
    'lpoptions -d LaserPro', 'cupsenable OldPrinter', 'cupsdisable LaserPro']);
});

test('test page: explicit confirm, generated file, cleanup', async () => {
  const mock = mockCups();
  const engine = mockEngine(mock);
  // Disabled / not-accepting printer refused.
  assert.equal((await engine.createPlan({ action: 'test-page', printer: 'OldPrinter' })).ok, false);
  const plan = await engine.createPlan({ action: 'test-page', printer: 'OfficeJet' });
  assert.equal(plan.ok, true);
  assert.match(plan.preview.warning, /real paper/);
  assert.equal(mutations(mock).length, 0, 'no page before confirm');
  const done = await engine.executePlan({ token: plan.token, confirm: true });
  assert.equal(done.ok, true);
  assert.equal(done.jobId, 'OfficeJet-100');
  assert.equal(mock.state.lpFiles.length, 1);
  assert.match(mock.state.lpFiles[0].content, /PrinterForge test page/);
  assert.equal(fs.existsSync(mock.state.lpFiles[0].file), false, 'temp file deleted');
  const lpCall = mutations(mock)[0];
  assert.deepEqual(lpCall.slice(0, 6),
    ['lp', '-d', 'OfficeJet', '-t', 'PrinterForge test page', '--']);
});

test('target changed between preview and confirm is refused', async () => {
  const mock = mockCups();
  const engine = mockEngine(mock);
  const plan = await engine.createPlan({ action: 'cancel-job', jobId: 'LaserPro-42' });
  mock.state.jobs = mock.state.jobs.filter(j => j.jobId !== 'LaserPro-42'); // finished meanwhile
  const r = await engine.executePlan({ token: plan.token, confirm: true });
  assert.equal(r.ok, false);
  assert.match(r.error, /no longer in the queue/);
  assert.equal(mutations(mock).length, 0);
});

test('hostile requests never reach a command', async () => {
  const mock = mockCups();
  const engine = mockEngine(mock);
  for (const req of [
    { action: 'enable', printer: 'OfficeJet; id' },
    { action: 'disable', printer: '$(id)' },
    { action: 'set-default', printer: '-d' },
    { action: 'test-page', printer: 'OfficeJet -o raw' },
    { action: 'cancel-job', jobId: 'OfficeJet-7; id' },
    { action: 'cancel-job', jobId: '-a' },
    { action: 'cancel-job', jobId: 'all' },
  ]) {
    assert.equal((await engine.createPlan(req)).ok, false, JSON.stringify(req));
  }
  assert.equal(mutations(mock).length, 0);
  // Even read-only calls only ever used fixed argument arrays.
  for (const c of mock.state.calls) {
    assert.ok(!c.join(' ').includes(';') && !c.join(' ').includes('$('), c.join(' '));
  }
});

test('command failure and permission refusal reported honestly', async () => {
  const mock = mockCups();
  const engine = mockEngine(mock);
  let plan = await engine.createPlan({ action: 'disable', printer: 'OfficeJet' });
  mock.state.failNext = { tool: 'cupsdisable', err: 'cupsdisable: Forbidden' };
  let r = await engine.executePlan({ token: plan.token, confirm: true });
  assert.equal(r.ok, false);
  assert.match(r.error, /administrator may need to allow/);
  plan = await engine.createPlan({ action: 'cancel-job', jobId: 'OfficeJet-7' });
  mock.state.failNext = { tool: 'cancel', err: 'cancel: Permission denied' };
  r = await engine.executePlan({ token: plan.token, confirm: true });
  assert.equal(r.ok, false);
  assert.equal(mock.state.jobs.length, 2, 'job remains after refused cancel');
});

test('report built from snapshot without credentials', async () => {
  const mock = mockCups();
  const engine = mockEngine(mock);
  const report = engine.buildReport(await engine.snapshot());
  assert.equal(report.owner, 'A.R.J');
  assert.equal(report.brand, 'FORGE');
  assert.ok(!JSON.stringify(report).includes('secret'));
  assert.match(core.buildReportText(report), /LaserPro-42/);
});
