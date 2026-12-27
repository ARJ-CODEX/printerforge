// PrinterForge 1.1.0 paid-feature upgrade + self-hunt regression tests — A.R.J.
// Mock CUPS only: no real printer, job, or CUPS command is ever touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require_ = createRequire(import.meta.url);
const core = require_('../core.js');
const { createEngine, childEnv } = require_('../engine.js');
const root = path.join(path.dirname(new URL(import.meta.url).pathname), '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

function mockCups() {
  const state = {
    printers: [
      { name: 'OfficeJet', status: 'idle', enabled: true, accepting: true,
        device: 'ipp://user:secret@192.168.1.50/ipp', driver: 'Example OfficeJet',
        media: 'iso_a4_210x297mm', sides: 'one-sided', supplies: "marker-names='Black,Color' marker-levels=12,-1" },
      { name: 'LaserPro', status: 'idle', enabled: true, accepting: true,
        device: 'usb://Example/LaserPro', driver: 'Example LaserPro', media: null, sides: null, supplies: '' },
      { name: 'OldPrinter', status: 'disabled', enabled: false, accepting: false,
        device: 'socket://192.168.1.9:9100', driver: 'Example Old', media: null, sides: null, supplies: '' },
    ],
    defaultPrinter: 'OfficeJet',
    jobs: [
      { jobId: 'OfficeJet-7', user: 'bob', size: 2048 },
      { jobId: 'OfficeJet-8', user: 'alice', size: 4096 },
      { jobId: 'LaserPro-42', user: 'alice', size: 123456 },
    ],
    completed: [{ jobId: 'OfficeJet-3', user: 'alice', size: 1024 }],
    nextJob: 100, calls: [], lpArgs: [],
  };
  const run = async (cmd, args) => {
    const tool = path.basename(cmd);
    state.calls.push([tool, ...args]);
    if (tool === 'lpstat' && args[0] === '-W') {
      return { code: 0, err: '', out: state.completed.map(j =>
        `${j.jobId}  ${j.user}  ${j.size}  Sun 30 Nov 2025 08:00:00 PM CET`).join('\n') + '\n' };
    }
    if (tool === 'lpstat' && args[0] === '-p') return { code: 0, err: '', out: state.printers.map(p =>
      p.enabled ? `printer ${p.name} is idle.  enabled since Mon 01 Dec 2025`
        : `printer ${p.name} disabled since Sun 30 Nov 2025 -`).join('\n') + '\n' };
    if (tool === 'lpstat' && args[0] === '-a') return { code: 0, err: '', out: state.printers.map(p =>
      `${p.name} ${p.accepting ? '' : 'not '}accepting requests since Mon 01 Dec 2025`).join('\n') + '\n' };
    if (tool === 'lpstat' && args[0] === '-d') return { code: 0, err: '', out: `system default destination: ${state.defaultPrinter}\n` };
    if (tool === 'lpstat' && args[0] === '-v') return { code: 0, err: '', out: state.printers.map(p =>
      `device for ${p.name}: ${p.device}`).join('\n') + '\n' };
    if (tool === 'lpstat' && args[0] === '-o') return { code: 0, err: '', out: state.jobs.map(j =>
      `${j.jobId}  ${j.user}  ${j.size}  Mon 01 Dec 2025 09:01:02 AM CET`).join('\n') + (state.jobs.length ? '\n' : '') };
    if (tool === 'lpoptions' && args[0] === '-p' && args.length === 2) {
      const p = state.printers.find(x => x.name === args[1]);
      if (!p) return { code: 1, out: '', err: 'Unknown printer' };
      return { code: 0, err: '', out: `device-uri='${p.device}' printer-is-accepting-jobs=${p.accepting} ` +
        `printer-make-and-model='${p.driver}' printer-state=${p.enabled ? 3 : 5} printer-state-reasons=none` +
        (p.media ? ` media=${p.media}` : '') + (p.sides ? ` sides=${p.sides}` : '') +
        (p.supplies ? ` ${p.supplies}` : '') };
    }
    if (tool === 'lpoptions' && args[0] === '-p') { // set options
      const p = state.printers.find(x => x.name === args[1]);
      for (let i = 2; i < args.length; i++) {
        if (args[i] === '-o' && args[i + 1].startsWith('media=')) p.media = args[i + 1].slice(6);
        if (args[i] === '-o' && args[i + 1].startsWith('sides=')) p.sides = args[i + 1].slice(6);
      }
      return { code: 0, out: '', err: '' };
    }
    if (tool === 'lpoptions' && args[0] === '-d') { state.defaultPrinter = args[1]; return { code: 0, out: '', err: '' }; }
    if (tool === 'cupsaccept' || tool === 'cupsreject') {
      const p = state.printers.find(x => x.name === args[0]);
      p.accepting = tool === 'cupsaccept'; return { code: 0, out: '', err: '' };
    }
    if (tool === 'cancel' && args[0] === '-a') {
      state.jobs = state.jobs.filter(j => !j.jobId.startsWith(args[1] + '-'));
      return { code: 0, out: '', err: '' };
    }
    if (tool === 'cancel') {
      const i = state.jobs.findIndex(j => j.jobId === args[0]);
      if (i < 0) return { code: 1, out: '', err: 'Unknown job' };
      state.jobs.splice(i, 1); return { code: 0, out: '', err: '' };
    }
    if (tool === 'lpmove') {
      const i = state.jobs.findIndex(j => j.jobId === args[0]);
      if (i < 0) return { code: 1, out: '', err: 'Unknown job' };
      const [job] = state.jobs.splice(i, 1);
      state.jobs.push({ ...job, jobId: `${args[1]}-${state.nextJob++}` });
      return { code: 0, out: '', err: '' };
    }
    if (tool === 'lp') {
      state.lpArgs.push(args);
      const printer = args[args.indexOf('-d') + 1];
      const jobId = `${printer}-${state.nextJob++}`;
      state.jobs.push({ jobId, user: 'tester', size: 512 });
      return { code: 0, err: '', out: `request id is ${jobId} (1 file(s))\n` };
    }
    return { code: 1, out: '', err: `unexpected mock command ${tool} ${args.join(' ')}` };
  };
  const which = candidates => '/usr/bin/' + path.basename(candidates[0]);
  return { state, run, which };
}
const engineFor = mock => createEngine({ run: mock.run, which: mock.which,
  tmpBase: fs.mkdtempSync(path.join(os.tmpdir(), 'pf-paid-')) });
const mutations = mock => mock.state.calls.filter(c =>
  ['cancel', 'cupsenable', 'cupsdisable', 'lp', 'cupsaccept', 'cupsreject', 'lpmove'].includes(c[0]) ||
  (c[0] === 'lpoptions' && c.length > 3));

test('print options validation boundaries (ISTQB boundary values)', () => {
  assert.equal(core.validatePrintOptions({ copies: 1 }).ok, true);
  assert.equal(core.validatePrintOptions({ copies: 99 }).ok, true);
  for (const bad of [{ copies: 0 }, { copies: 100 }, { copies: 1.5 }, { copies: 'x' },
    { sides: 'both' }, { media: 'A3;id' }, { orientation: 'sideways' },
    { pageRanges: '3-1' }, { pageRanges: '0' }, { pageRanges: '1-' },
    { pageRanges: '1;id' }, { pageRanges: '100000' }, { pageRanges: '1,,2' }]) {
    assert.equal(core.validatePrintOptions(bad).ok, false, JSON.stringify(bad));
  }
  assert.equal(core.validatePrintOptions({ pageRanges: '1-3,5,99999' }).ok, true);
  assert.deepEqual(core.printOptionArgs({ copies: 2, sides: 'two-sided-long-edge',
    media: 'A4', orientation: 'landscape', pageRanges: '1-3' }),
    ['-n', '2', '-o', 'sides=two-sided-long-edge', '-o', 'media=A4',
     '-o', 'orientation-requested=4', '-o', 'page-ranges=1-3']);
});

test('supplies: unknown level is null, never fake zero', async () => {
  const mock = mockCups();
  const snap = await engineFor(mock).snapshot();
  const oj = snap.printers.find(p => p.name === 'OfficeJet');
  assert.deepEqual(oj.supplies, [{ name: 'Black', level: 12 }, { name: 'Color', level: null }]);
  assert.equal(oj.sides, 'one-sided');
  const d = core.parseLpoptions("marker-names='A,B,C' marker-levels=0,100,101");
  assert.deepEqual(d.supplies.map(x => x.level), [0, 100, null]);
});

test('diagnostics name evidence; unavailable is not healthy', () => {
  const issues = core.diagnose({ available: true, queryOk: { jobs: true, accepting: true, default: true },
    defaultPrinter: 'OldPrinter',
    printers: [{ name: 'OldPrinter', isDefault: true, enabled: false, accepting: false, valid: true, supplies: [] },
      { name: 'OfficeJet', isDefault: false, enabled: true, accepting: true, valid: true,
        supplies: [{ name: 'Black', level: 5 }] }],
    jobs: [{ jobId: 'OldPrinter-1', printer: 'OldPrinter' }] });
  assert.ok(issues.some(i => /default printer OldPrinter is disabled/.test(i.text)));
  assert.ok(issues.some(i => /low \(5%\)/.test(i.text)));
  assert.match(core.diagnose({ available: false })[0].text, /cannot be checked/);
  assert.match(core.diagnose({ available: true, queryOk: { jobs: false }, printers: [], jobs: [] })[0].text,
    /unknown \(not zero\)/);
});

test('accept/reject with gates and read-back', async () => {
  const mock = mockCups(); const engine = engineFor(mock);
  assert.equal((await engine.createPlan({ action: 'accept', printer: 'OfficeJet' })).ok, false, 'already accepting');
  assert.equal((await engine.createPlan({ action: 'reject', printer: 'OldPrinter' })).ok, false, 'already rejecting');
  let plan = await engine.createPlan({ action: 'reject', printer: 'OfficeJet' });
  assert.equal(plan.preview.command, 'cupsreject OfficeJet');
  assert.equal(mutations(mock).length, 0);
  assert.equal((await engine.executePlan({ token: plan.token, confirm: true })).ok, true);
  assert.equal(mock.state.printers[0].accepting, false);
  plan = await engine.createPlan({ action: 'accept', printer: 'OfficeJet' });
  assert.equal((await engine.executePlan({ token: plan.token, confirm: true })).ok, true);
  assert.equal(mock.state.printers[0].accepting, true);
});

test('cancel-all pins job ids; changed queue refused', async () => {
  const mock = mockCups(); const engine = engineFor(mock);
  assert.equal((await engine.createPlan({ action: 'cancel-all', printer: 'OldPrinter' })).ok, false, 'no jobs');
  let plan = await engine.createPlan({ action: 'cancel-all', printer: 'OfficeJet' });
  assert.equal(plan.preview.command, 'cancel -a OfficeJet');
  assert.match(plan.preview.description, /All 2 queued/);
  mock.state.jobs = mock.state.jobs.filter(j => j.jobId !== 'OfficeJet-8');
  const refused = await engine.executePlan({ token: plan.token, confirm: true });
  assert.equal(refused.ok, false); assert.match(refused.error, /changed since the preview/);
  assert.equal(mutations(mock).length, 0);
  plan = await engine.createPlan({ action: 'cancel-all', printer: 'OfficeJet' });
  assert.equal((await engine.executePlan({ token: plan.token, confirm: true })).ok, true);
  assert.deepEqual(mock.state.jobs.map(j => j.jobId), ['LaserPro-42'], 'other printers untouched');
});

test('move-job gates and read-back; hostile target refused', async () => {
  const mock = mockCups(); const engine = engineFor(mock);
  for (const bad of [
    { action: 'move-job', jobId: 'OfficeJet-7', targetPrinter: 'OfficeJet' },
    { action: 'move-job', jobId: 'OfficeJet-7', targetPrinter: 'OldPrinter' },
    { action: 'move-job', jobId: 'OfficeJet-7', targetPrinter: 'LaserPro;id' },
    { action: 'move-job', jobId: 'OfficeJet-7', targetPrinter: 'Nope' },
  ]) assert.equal((await engine.createPlan(bad)).ok, false, JSON.stringify(bad));
  const plan = await engine.createPlan({ action: 'move-job', jobId: 'OfficeJet-7', targetPrinter: 'LaserPro' });
  assert.equal(plan.preview.command, 'lpmove OfficeJet-7 LaserPro');
  assert.equal((await engine.executePlan({ token: plan.token, confirm: true })).ok, true);
  assert.ok(!mock.state.jobs.some(j => j.jobId === 'OfficeJet-7'));
  assert.ok(mock.state.jobs.some(j => j.jobId.startsWith('LaserPro-1')));
});

test('set-options saves user defaults, media alias read-back', async () => {
  const mock = mockCups(); const engine = engineFor(mock);
  assert.equal((await engine.createPlan({ action: 'set-options', printer: 'OfficeJet', media: 'A4', sides: 'one-sided' })).ok,
    false, 'already those options (iso_a4 alias)');
  assert.equal((await engine.createPlan({ action: 'set-options', printer: 'OfficeJet' })).ok, false, 'nothing chosen');
  assert.equal((await engine.createPlan({ action: 'set-options', printer: 'OfficeJet', media: 'A3' })).ok, false);
  const plan = await engine.createPlan({ action: 'set-options', printer: 'LaserPro', media: 'Letter', sides: 'two-sided-long-edge' });
  assert.equal(plan.preview.command, 'lpoptions -p LaserPro -o media=Letter -o sides=two-sided-long-edge');
  assert.equal((await engine.executePlan({ token: plan.token, confirm: true })).ok, true);
  const lp = mock.state.printers.find(p => p.name === 'LaserPro');
  assert.equal(lp.media, 'Letter'); assert.equal(lp.sides, 'two-sided-long-edge');
});

test('print-file: preview, pinned file, options reach lp exactly', async () => {
  const mock = mockCups(); const engine = engineFor(mock);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-file-'));
  const file = path.join(dir, 'report.pdf');
  fs.writeFileSync(file, '%PDF-fake');
  const st = fs.statSync(file);
  const info = { path: file, name: 'report.pdf', size: st.size, mtimeMs: st.mtimeMs, dev: st.dev, ino: st.ino };
  assert.equal((await engine.createPrintFilePlan({ printer: 'OldPrinter' }, info)).ok, false, 'disabled');
  assert.equal((await engine.createPrintFilePlan({ printer: 'OfficeJet', copies: 100 }, info)).ok, false);
  assert.equal((await engine.createPrintFilePlan({ printer: 'OfficeJet' }, { ...info, size: 0 })).ok, false);
  assert.equal((await engine.createPrintFilePlan({ printer: 'OfficeJet' }, { ...info, path: 'relative.pdf' })).ok, false);
  const plan = await engine.createPrintFilePlan(
    { printer: 'OfficeJet', copies: 2, sides: 'two-sided-long-edge', media: 'A4', pageRanges: '1-3' }, info);
  assert.equal(plan.ok, true);
  assert.match(plan.preview.command, /-n 2 -o sides=two-sided-long-edge -o media=A4 -o page-ranges=1-3 -- <chosen file>/);
  assert.ok(!plan.preview.command.includes(dir), 'path not leaked to preview');
  assert.equal(mutations(mock).length, 0, 'nothing prints before confirm');
  const done = await engine.executePlan({ token: plan.token, confirm: true });
  assert.equal(done.ok, true); assert.ok(done.jobId.startsWith('OfficeJet-'));
  assert.deepEqual(mock.state.lpArgs[0],
    ['-d', 'OfficeJet', '-t', 'PrinterForge print job', '-n', '2',
     '-o', 'sides=two-sided-long-edge', '-o', 'media=A4', '-o', 'page-ranges=1-3', '--', file]);
  // Swapped/changed file after preview is refused.
  const plan2 = await engine.createPrintFilePlan({ printer: 'OfficeJet' }, info);
  fs.appendFileSync(file, 'changed');
  const refused = await engine.executePlan({ token: plan2.token, confirm: true });
  assert.equal(refused.ok, false); assert.match(refused.error, /changed or disappeared/);
  assert.equal(mock.state.lpArgs.length, 1);
});

test('history: completed jobs, failure disclosed', async () => {
  const mock = mockCups(); const engine = engineFor(mock);
  const h = await engine.history();
  assert.equal(h.ok, true); assert.equal(h.jobs[0].jobId, 'OfficeJet-3'); assert.equal(h.total, 1);
  const down = createEngine({ which: c => '/usr/bin/' + path.basename(c[0]),
    run: async () => ({ code: 1, out: '', err: 'lpstat: Connection refused' }) });
  const bad = await down.history();
  assert.equal(bad.ok, false); assert.match(bad.error, /could not be read/);
});

test('cancelPlan destroys token; duplicate job lines skipped', async () => {
  const mock = mockCups(); const engine = engineFor(mock);
  const plan = await engine.createPlan({ action: 'reject', printer: 'OfficeJet' });
  assert.equal(engine.cancelPlan(plan.token).removed, true);
  assert.equal((await engine.executePlan({ token: plan.token, confirm: true })).ok, false);
  assert.equal(mutations(mock).length, 0);
  const parsed = core.parseJobs('A-1 u 10 Mon\nA-1 u 10 Mon\nA-2 u 10 Mon');
  assert.equal(parsed.jobs.length, 2); assert.equal(parsed.skipped, 1);
});

test('CSV export escapes formulas and quotes; sortJobs modes', () => {
  const csv = core.buildReportCsv({
    printers: [{ name: '=cmd', status: 'idle', enabled: true, accepting: true, driver: 'a"b', supplies: [] }],
    jobs: [{ jobId: 'A-1', printer: 'A', user: '@eve', sizeBytes: 10, submitted: 'Mon' }],
    completedJobs: [{ jobId: 'A-2', printer: 'A', user: 'bob', sizeBytes: 5, submitted: 'Sun' }] });
  assert.match(csv, /"'=cmd"/); assert.match(csv, /"a""b"/); assert.match(csv, /"'@eve"/);
  assert.match(csv, /completed-job/);
  const jobs = [{ jobId: 'B-2', printer: 'B', number: 2, user: 'z', sizeBytes: 5 },
    { jobId: 'A-1', printer: 'A', number: 1, user: 'a', sizeBytes: 50 }];
  assert.equal(core.sortJobs(jobs, 'size-desc')[0].jobId, 'A-1');
  assert.equal(core.sortJobs(jobs, 'user')[0].jobId, 'A-1');
  assert.equal(core.sortJobs(jobs, 'printer')[0].jobId, 'A-1');
});

test('childEnv strips secrets and loader injection', () => {
  process.env.PF_TEST_TOKEN = 'x'; process.env.LD_PRELOAD = '/tmp/evil.so';
  try {
    const env = childEnv();
    assert.equal(env.PF_TEST_TOKEN, undefined);
    assert.equal(env.LD_PRELOAD, undefined);
    assert.equal(env.LC_ALL, 'C');
  } finally { delete process.env.PF_TEST_TOKEN; delete process.env.LD_PRELOAD; }
});

test('A.R.J links: two sets in markup, one visible, allowlisted, packaged', () => {
  const html = read('index.html'); const css = read('style.css');
  const main = read('main.js'); const pkg = JSON.parse(read('package.json'));
  assert.equal((html.match(/class="arj-links"/g) || []).length, 2);
  for (const url of ['https://github.com/ARJ-CODEX', 'https://arj-apps.pages.dev', 'https://arj-donate.pages.dev']) {
    assert.equal(html.split(url).length - 1, 2, url);
    assert.ok(main.includes(url), `allowlist ${url}`);
  }
  assert.match(html, /class="arj-footer"/);
  assert.equal((html.match(/© A\.R\.J/g) || []).length, 2);
  assert.ok(!/© A\.R\.J \d/.test(html), 'no year');
  assert.match(css, /body\.drawer-open \.arj-footer\{display:none\}/);
  assert.match(css, /\.arj-footer\{position:fixed/);
  assert.ok(pkg.build.files.includes('arj-home.webp'));
  assert.ok(pkg.build.files.includes('arj-donate.webp'));
  assert.ok(fs.existsSync(path.join(root, 'arj-home.webp')));
  assert.ok(fs.existsSync(path.join(root, 'arj-donate.webp')));
  for (const f of ['index.html', 'app.js', 'README.md', 'GUIDE.md', 'guide.js', 'package.json']) {
    assert.ok(!/by A\.R\.J/i.test(read(f)), `no By A.R.J in ${f}`);
  }
});

test('renderer: fake-zero guard, no inline styles, new controls wired', () => {
  const app = read('app.js'); const html = read('index.html');
  assert.match(app, /CUPS unavailable/);
  assert.match(app, /queue could not be read/);
  assert.ok(!/style="/.test(app), 'CSP: no inline style attributes');
  for (const id of ['exportCsv', 'diagnostics', 'jobSort', 'jobPrinterFilter',
    'pfPrinter', 'pfCopies', 'printFileBtn', 'historyBtn', 'historyBody']) {
    assert.ok(html.includes(`id="${id}"`), id);
    assert.ok(app.includes(id), `wired ${id}`);
  }
  assert.match(app, /cancelPlan\(pendingPlan\.token\)/);
  assert.match(read('preload.js'), /printFilePlan/);
  assert.match(read('main.js'), /showOpenDialog/);
});
