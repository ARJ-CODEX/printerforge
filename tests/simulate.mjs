// PrinterForge mock simulation by A.R.J.
// A full mock CUPS state machine (printers, queue, default, enable state)
// driven through the real engine plan-token flow. No real printer is ever
// printed to and no real job is ever cancelled: every command goes to the
// injected fake runner. Run: node tests/simulate.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require_ = createRequire(import.meta.url);
const core = require_('../core.js');
const { createEngine } = require_('../engine.js');
const realEngine = require_('../engine.js');

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
};
const t0 = Date.now();

/* Mock CUPS: 6 printers (one disabled, one hostile-named, one printing),
   40 queued jobs, mutable state, full call log. */
function makeMock() {
  const state = {
    printers: [
      { name: 'OfficeJet', status: 'idle', enabled: true, accepting: true, device: 'ipp://user:secret@192.168.1.50/ipp', driver: 'Example OfficeJet 9000' },
      { name: 'LaserPro', status: 'printing', enabled: true, accepting: true, device: 'usb://Example/LaserPro', driver: 'Example LaserPro 4000' },
      { name: 'PhotoPrinter', status: 'idle', enabled: true, accepting: true, device: 'dnssd://PhotoPrinter._ipp._tcp.local/', driver: 'Example Photo 200' },
      { name: 'LabelPrinter', status: 'idle', enabled: true, accepting: false, device: 'socket://192.168.1.20:9100', driver: 'Example Label 50' },
      { name: 'OldPrinter', status: 'disabled', enabled: false, accepting: false, device: 'socket://192.168.1.9:9100', driver: 'Example Old 100' },
      { name: '<script>alert(1)</script>', status: 'idle', enabled: true, accepting: true, device: 'ipp://10.0.0.9/ipp', driver: 'Hostile' },
    ],
    defaultPrinter: 'OfficeJet',
    jobs: [],
    nextJob: 500,
    calls: [],
    lpContents: [],
  };
  for (let i = 0; i < 40; i++) {
    const printer = ['OfficeJet', 'LaserPro', 'PhotoPrinter'][i % 3];
    state.jobs.push({ jobId: `${printer}-${100 + i}`, user: `user${i % 5}`, size: 1024 * (i + 1) });
  }
  const run = async (cmd, args) => {
    const tool = path.basename(cmd);
    state.calls.push([tool, ...args]);
    const ok = out => ({ code: 0, out, err: '', timedOut: false });
    if (tool === 'lpstat' && args[0] === '-p') return ok(state.printers.map(p =>
      p.status === 'disabled' ? `printer ${p.name} disabled since Sun 30 Nov 2025 08:00:00 PM CET -`
        : p.status === 'printing' ? `printer ${p.name} now printing ${p.name}-101.  enabled since Mon 01 Dec 2025 09:01:00 AM CET`
        : `printer ${p.name} is idle.  enabled since Mon 01 Dec 2025 09:00:00 AM CET`).join('\n') + '\n');
    if (tool === 'lpstat' && args[0] === '-a') return ok(state.printers.map(p =>
      `${p.name} ${p.accepting ? '' : 'not '}accepting requests since Mon 01 Dec 2025`).join('\n') + '\n');
    if (tool === 'lpstat' && args[0] === '-d') return ok(
      state.defaultPrinter ? `system default destination: ${state.defaultPrinter}\n` : 'no system default destination\n');
    if (tool === 'lpstat' && args[0] === '-v') return ok(state.printers.map(p =>
      `device for ${p.name}: ${p.device}`).join('\n') + '\n');
    if (tool === 'lpstat' && args[0] === '-o') return ok(state.jobs.map(j =>
      `${j.jobId}  ${j.user}  ${j.size}  Mon 01 Dec 2025 09:01:02 AM CET`).join('\n') + '\n');
    if (tool === 'lpoptions' && args[0] === '-p') {
      const p = state.printers.find(x => x.name === args[1]);
      if (!p) return { code: 1, out: '', err: 'Unknown printer' };
      return ok(`device-uri='${p.device}' printer-is-accepting-jobs=${p.accepting} ` +
        `printer-is-shared=false printer-make-and-model='${p.driver}' ` +
        `printer-state=${p.status === 'printing' ? 4 : p.enabled ? 3 : 5} printer-state-reasons=none`);
    }
    if (tool === 'lpoptions' && args[0] === '-d') { state.defaultPrinter = args[1]; return ok(''); }
    if (tool === 'cancel') {
      const i = state.jobs.findIndex(j => j.jobId === args[0]);
      if (i < 0) return { code: 1, out: '', err: 'cancel: Unknown job' };
      state.jobs.splice(i, 1); return ok('');
    }
    if (tool === 'cupsenable' || tool === 'cupsdisable') {
      const p = state.printers.find(x => x.name === args[0]);
      if (!p) return { code: 1, out: '', err: 'Unknown printer' };
      p.enabled = tool === 'cupsenable';
      p.status = p.enabled ? 'idle' : 'disabled';
      return ok('');
    }
    if (tool === 'lp') {
      const printer = args[args.indexOf('-d') + 1];
      state.lpContents.push(fs.readFileSync(args[args.length - 1], 'utf8'));
      const jobId = `${printer}-${state.nextJob++}`;
      state.jobs.push({ jobId, user: 'tester', size: 512 });
      return ok(`request id is ${jobId} (1 file(s))\n`);
    }
    return { code: 1, out: '', err: `unexpected ${tool}` };
  };
  return { state, run, which: c => '/usr/bin/' + path.basename(c[0]) };
}
const mutations = s => s.calls.filter(c =>
  ['cancel', 'cupsenable', 'cupsdisable', 'lp'].includes(c[0]) ||
  (c[0] === 'lpoptions' && c[1] === '-d'));

const mock = makeMock();
const engine = createEngine({ run: mock.run, which: mock.which,
  tmpBase: fs.mkdtempSync(path.join(os.tmpdir(), 'pf-sim-')) });

/* 1) Snapshot: queue, statuses, hostile name, credential stripping. */
let snap = await engine.snapshot();
check('snapshot lists 6 printers incl. hostile name flagged invalid',
  snap.printers.length === 6 &&
  snap.printers.find(p => p.name.includes('<script>')).valid === false,
  snap.printers.map(p => `${p.name}:${p.status}`).join(', '));
check('queue lists 40 jobs with users and sizes',
  snap.jobs.length === 40 && snap.summary.queuedBytes > 0,
  `jobs=${snap.jobs.length} bytes=${snap.summary.queuedBytes}`);
check('default, disabled, not-accepting states correct',
  snap.defaultPrinter === 'OfficeJet' && snap.summary.disabled === 1 &&
  snap.summary.notAccepting === 2);
check('device URI credentials stripped everywhere',
  !JSON.stringify(snap).includes('secret') &&
  snap.printers.find(p => p.name === 'OfficeJet').deviceUri === 'ipp://192.168.1.50/ipp');
check('drivers read via lpoptions',
  snap.printers.find(p => p.name === 'LaserPro').driver === 'Example LaserPro 4000');

/* 2) Snapshot cost over a monitoring session. */
const times = [];
for (let i = 0; i < 20; i++) {
  const s0 = performance.now();
  snap = await engine.snapshot();
  times.push(performance.now() - s0);
}
const avg = times.reduce((a, b) => a + b, 0) / times.length;
check('20 snapshot session completed', snap.jobs.length === 40,
  `avg=${avg.toFixed(1)}ms max=${Math.max(...times).toFixed(1)}ms`);

/* 3) Cancel flow: preview only, then confirm, queue shrinks by one. */
let plan = await engine.createPlan({ action: 'cancel-job', jobId: 'OfficeJet-100' });
check('cancel preview exact, nothing run yet',
  plan.ok && plan.preview.command === 'cancel OfficeJet-100' && mutations(mock.state).length === 0);
let r = await engine.executePlan({ token: plan.token, confirm: true });
check('cancel confirmed removes exactly that job',
  r.ok && mock.state.jobs.length === 39 &&
  !mock.state.jobs.some(j => j.jobId === 'OfficeJet-100'));
r = await engine.executePlan({ token: plan.token, confirm: true });
check('cancel token cannot be replayed', r.ok === false && mutations(mock.state).length === 1);

/* 4) Set default + enable/disable round trip. */
plan = await engine.createPlan({ action: 'set-default', printer: 'PhotoPrinter' });
r = await engine.executePlan({ token: plan.token, confirm: true });
snap = await engine.snapshot();
check('default printer changed and reflected',
  r.ok && snap.defaultPrinter === 'PhotoPrinter' &&
  snap.printers.find(p => p.name === 'PhotoPrinter').isDefault);
plan = await engine.createPlan({ action: 'enable', printer: 'OldPrinter' });
r = await engine.executePlan({ token: plan.token, confirm: true });
check('enable disabled printer', r.ok &&
  mock.state.printers.find(p => p.name === 'OldPrinter').enabled === true);
plan = await engine.createPlan({ action: 'disable', printer: 'OldPrinter' });
r = await engine.executePlan({ token: plan.token, confirm: true });
check('disable it again', r.ok &&
  mock.state.printers.find(p => p.name === 'OldPrinter').enabled === false);

/* 5) Test page: refused where unsafe, printed (mock) where safe,
      then its job cancelled through the same flow. */
check('test page refused on disabled printer',
  (await engine.createPlan({ action: 'test-page', printer: 'OldPrinter' })).ok === false);
check('test page refused on not-accepting printer',
  (await engine.createPlan({ action: 'test-page', printer: 'LabelPrinter' })).ok === false);
const beforeMutations = mutations(mock.state).length;
plan = await engine.createPlan({ action: 'test-page', printer: 'OfficeJet' });
check('test page preview warns about real paper, nothing sent yet',
  plan.ok && /real paper/.test(plan.preview.warning) &&
  mutations(mock.state).length === beforeMutations);
r = await engine.executePlan({ token: plan.token, confirm: false });
check('test page without explicit confirm sends nothing',
  r.ok === false && mutations(mock.state).length === beforeMutations);
r = await engine.executePlan({ token: plan.token, confirm: true });
check('test page sent after confirm with generated content',
  r.ok && r.jobId === 'OfficeJet-500' &&
  mock.state.lpContents.length === 1 &&
  /PrinterForge test page/.test(mock.state.lpContents[0]) &&
  /Printer: OfficeJet/.test(mock.state.lpContents[0]));
plan = await engine.createPlan({ action: 'cancel-job', jobId: 'OfficeJet-500' });
r = await engine.executePlan({ token: plan.token, confirm: true });
check('test-page job cancelled through queue flow',
  r.ok && !mock.state.jobs.some(j => j.jobId === 'OfficeJet-500'));

/* 6) Hostile inputs and hostile printer: no mutation ever runs. */
const hostile = [
  { action: 'enable', printer: '<script>alert(1)</script>' },
  { action: 'disable', printer: 'OfficeJet; rm -rf /' },
  { action: 'set-default', printer: '$(reboot)' },
  { action: 'test-page', printer: 'OfficeJet -o raw' },
  { action: 'test-page', printer: '--help' },
  { action: 'cancel-job', jobId: 'OfficeJet-103; id' },
  { action: 'cancel-job', jobId: '-a' },
  { action: 'cancel-job', jobId: 'all' },
  { action: 'cancel-job', jobId: 'OfficeJet-999999' },
  { action: 'enable', printer: 'GhostPrinter' },
];
const mutBefore = mutations(mock.state).length;
let hostileRefused = 0;
for (const req of hostile) {
  if (!(await engine.createPlan(req)).ok) hostileRefused++;
}
check('all hostile/unknown requests refused at plan time',
  hostileRefused === hostile.length, `${hostileRefused}/${hostile.length}`);
check('no mutation ran for hostile requests', mutations(mock.state).length === mutBefore);
check('every recorded call used a fixed safe argument array',
  mock.state.calls.every(c => !/[;|&$`]/.test(c.join(' '))));

/* 7) Missing tools fail closed; real engine on this machine is honest. */
const noTools = createEngine({ which: () => null,
  run: async () => { throw new Error('must not run'); } });
const noSnap = await noTools.snapshot();
check('missing CUPS tools: unavailable, empty, explained',
  noSnap.available === false && noSnap.printers.length === 0 &&
  /cups-client/.test(noSnap.note));
check('missing CUPS tools: actions refused',
  (await noTools.createPlan({ action: 'enable', printer: 'OfficeJet' })).ok === false);
const realSnap = await realEngine.snapshot();
check('real engine snapshot is honest on this machine',
  typeof realSnap.available === 'boolean' &&
  (realSnap.available || /not installed|does not appear/.test(realSnap.note)),
  realSnap.available ? `${realSnap.printers.length} real printer(s)`
    : `unavailable: ${realSnap.missingTools.join(',') || 'server down'}`);
check('no child processes remain', realEngine.activeChildCount() === 0);

/* 8) Report export content from mock state. */
const report = engine.buildReport(await engine.snapshot());
const text = core.buildReportText(report);
check('report text/JSON complete and credential-free',
  /PrinterForge report/.test(text) && /PhotoPrinter \(default\)/.test(text) &&
  !text.includes('secret') && JSON.parse(JSON.stringify(report)).owner === 'A.R.J',
  `text=${text.length}B json=${JSON.stringify(report).length}B`);

console.log(JSON.stringify({ durationSec: +((Date.now() - t0) / 1000).toFixed(1),
  checks: results.length, avgSnapshotMs: +avg.toFixed(1),
  mutations: mutations(mock.state).map(c => c.join(' ')) }, null, 2));
const failed = results.filter(x => !x.ok);
console.log(failed.length ? `SIMULATION FAILED: ${failed.map(f => f.name).join('; ')}` : 'SIMULATION ALL PASS');
process.exit(failed.length ? 1 : 0);
