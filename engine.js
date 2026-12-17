'use strict';
/* PrinterForge engine by A.R.J. All system access for the main process.
   CUPS commands run through spawn with fixed argument arrays: never a
   shell, never string-built commands. Every child process is tracked,
   time-bounded, output-capped, and killed on quit. Mutating actions
   (cancel job, set default, enable, disable, test page) require a
   single-use plan token created from an exact preview, plus explicit
   confirmation, and the target is re-checked against a fresh snapshot
   immediately before anything runs. If the CUPS tools are missing the
   engine fails closed: no snapshot data is invented and no action runs. */
const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const core = require('./core');

const OUTPUT_CAP = 2_000_000;
const PLAN_TTL_MS = 120_000;
const TOOL_CANDIDATES = {
  lpstat: ['/usr/bin/lpstat', '/bin/lpstat'],
  lpoptions: ['/usr/bin/lpoptions', '/bin/lpoptions'],
  lp: ['/usr/bin/lp', '/bin/lp'],
  cancel: ['/usr/bin/cancel', '/bin/cancel'],
  cupsenable: ['/usr/sbin/cupsenable', '/usr/bin/cupsenable', '/sbin/cupsenable'],
  cupsdisable: ['/usr/sbin/cupsdisable', '/usr/bin/cupsdisable', '/sbin/cupsdisable'],
};

function defaultWhich(candidates) {
  for (const c of candidates) { try { fs.accessSync(c, fs.constants.X_OK); return c; } catch {} }
  return null;
}

function createEngine(deps = {}) {
  const children = new Set();
  const plans = new Map(); // token -> {action, printer, jobId, expiresAt}
  let mutating = false; // main-process single-active-job claim
  const whichFn = deps.which || defaultWhich;
  const nowFn = deps.now || (() => Date.now());
  const tmpBase = deps.tmpBase || os.tmpdir();

  /* Kill the child's whole process group (spawned detached, so it leads
     its own group): killing only the direct child would leave
     grandchildren orphaned and holding the output pipes. */
  function killGroup(child, signal) {
    if (!child || child.pid == null) return;
    try { process.kill(-child.pid, signal); return; } catch { /* no group */ }
    try { child.kill(signal); } catch { /* already gone */ }
  }

  /* Settles on 'exit' (with a short drain grace), not only on 'close': a
     grandchild inheriting the pipes must not hang the wrapper after the
     direct child is gone. Timeout terminates the whole process group
     (SIGTERM, then SIGKILL, then a hard settle); the timeout timer is
     never unref'd, so it cannot be skipped while work is pending. */
  function run(cmd, args, { timeoutMs = 15000 } = {}) {
    if (deps.run) return deps.run(cmd, args, { timeoutMs });
    return new Promise(resolve => {
      let done = false, timedOut = false, child = null, overflow = false;
      let out = '', err = '';
      let timer = null, killTimer = null, hardTimer = null, drainTimer = null;
      const finish = code => {
        if (done) return; done = true;
        clearTimeout(timer); clearTimeout(killTimer);
        clearTimeout(hardTimer); clearTimeout(drainTimer);
        if (child) {
          children.delete(child);
          killGroup(child, 'SIGKILL'); // no orphaned grandchildren
          try { child.stdout.destroy(); } catch { /* gone */ }
          try { child.stderr.destroy(); } catch { /* gone */ }
        }
        resolve({ code, out: out.slice(0, OUTPUT_CAP),
          err: (overflow && !err ? 'Command output exceeded the safety limit.' : err)
            .slice(0, 100_000), timedOut });
      };
      const terminate = () => {
        killGroup(child, 'SIGTERM');
        clearTimeout(killTimer); clearTimeout(hardTimer);
        killTimer = setTimeout(() => killGroup(child, 'SIGKILL'), 800);
        hardTimer = setTimeout(() => finish(-1), 2000);
      };
      try {
        child = spawn(cmd, args, {
          stdio: ['ignore', 'pipe', 'pipe'], shell: false, detached: true,
          env: { ...process.env, LC_ALL: 'C', LANG: 'C' },
        });
      } catch (e) {
        return resolve({ code: -1, out: '', err: String(e && e.message || e), timedOut: false });
      }
      children.add(child);
      timer = setTimeout(() => { timedOut = true; terminate(); }, timeoutMs);
      child.stdout.on('data', d => {
        if (out.length < OUTPUT_CAP) out += d;
        if (out.length > OUTPUT_CAP) {
          out = out.slice(0, OUTPUT_CAP);
          if (!overflow) { overflow = true; terminate(); }
        }
      });
      child.stderr.on('data', d => { if (err.length < 100_000) err += d; });
      child.on('error', e => { err = String(e && e.message || e); finish(-1); });
      child.on('exit', code => {
        killGroup(child, 'SIGKILL'); // leader gone: reap pipe-holding grandchildren
        drainTimer = setTimeout(() => finish(code == null ? -1 : code), 75);
      });
      child.on('close', code => finish(code == null ? -1 : code));
    });
  }

  function toolPaths() {
    const paths = {};
    for (const [name, candidates] of Object.entries(TOOL_CANDIDATES)) {
      paths[name] = whichFn(candidates);
    }
    return paths;
  }
  function missingTools(paths) {
    return Object.entries(paths).filter(([, p]) => !p).map(([name]) => name);
  }

  async function snapshot() {
    const paths = toolPaths();
    const missing = missingTools(paths);
    const base = { at: nowFn(), hostname: os.hostname(), tools: paths,
      missingTools: missing };
    if (!paths.lpstat) {
      return { ...base, available: false, printers: [], jobs: [], skippedJobLines: 0,
        defaultPrinter: null, summary: core.summarize([], []),
        note: 'The CUPS client tools are not installed on this device (lpstat was not found), ' +
          'so PrinterForge cannot list printers or jobs. Install the cups-client package, ' +
          'then refresh. PrinterForge never installs software for you and never invents printer data.' };
    }
    const [pRes, aRes, dRes, vRes, oRes] = await Promise.all([
      run(paths.lpstat, ['-p'], { timeoutMs: 8000 }),
      run(paths.lpstat, ['-a'], { timeoutMs: 8000 }),
      run(paths.lpstat, ['-d'], { timeoutMs: 8000 }),
      run(paths.lpstat, ['-v'], { timeoutMs: 8000 }),
      run(paths.lpstat, ['-o'], { timeoutMs: 8000 }),
    ]);
    const serverDown = [pRes, aRes, dRes, vRes, oRes].some(r =>
      r.code !== 0 && /server-error|not running|failed to connect|connection refused|no such file/i.test(r.err || ''));
    if (pRes.code !== 0 && !pRes.out.trim()) {
      return { ...base, available: false, printers: [], jobs: [], skippedJobLines: 0,
        defaultPrinter: null, summary: core.summarize([], []),
        note: serverDown
          ? 'The CUPS printing service does not appear to be running on this device, so no printers can be listed. ' +
            'Start the printing service (for example: sudo systemctl start cups), then refresh.'
          : `lpstat could not list printers: ${core.cleanText(pRes.err, 300) || 'unknown error'}` };
    }
    const accepting = core.parseAccepting(aRes.out);
    const devices = core.parseDevices(vRes.out);
    const defaultPrinter = core.parseDefaultDestination(dRes.out);
    const parsedPrinters = core.parseLpstatPrinters(pRes.out);
    const printers = parsedPrinters.map(p => ({
      ...p,
      accepting: accepting.has(p.name) ? accepting.get(p.name) : null,
      deviceUri: devices.get(p.name) || null,
      isDefault: defaultPrinter !== null && p.name === defaultPrinter,
      driver: null, info: null, location: null, shared: null,
      stateReasons: null, copies: null, media: null,
    }));
    // Driver/model details per printer, valid names only, bounded count.
    if (paths.lpoptions) {
      const valid = printers.filter(p => p.valid).slice(0, 64);
      await Promise.all(valid.map(async p => {
        const r = await run(paths.lpoptions, ['-p', p.name], { timeoutMs: 8000 });
        if (r.code === 0 && r.out.trim()) {
          const d = core.parseLpoptions(r.out);
          p.driver = d.driver; p.info = d.info; p.location = d.location;
          p.shared = d.shared; p.stateReasons = d.stateReasons;
          p.copies = d.copies; p.media = d.media;
          if (!p.deviceUri && d.deviceUri) p.deviceUri = d.deviceUri;
          if (p.accepting === null && d.accepting !== null) p.accepting = d.accepting;
        }
      }));
    }
    printers.sort((a, b) => Number(b.isDefault) - Number(a.isDefault) ||
      a.name.localeCompare(b.name));
    const { jobs, skipped, truncated: jobsTruncated, total: jobsTotal } = core.parseJobs(oRes.out);
    const detailsTruncated = printers.filter(p => p.valid).length > 64;
    const truncatedNotes = [
      parsedPrinters.truncated ? `printer list truncated: showing first ${printers.length} of ${parsedPrinters.total}` : '',
      jobsTruncated ? `job list truncated: showing first ${jobs.length} of ${jobsTotal}` : '',
      detailsTruncated ? 'driver details shown for the first 64 valid printers only' : '',
    ].filter(Boolean);
    return { ...base, available: true, printers, jobs, skippedJobLines: skipped,
      printersTruncated: parsedPrinters.truncated === true, printersTotal: parsedPrinters.total || printers.length,
      jobsTruncated: jobsTruncated === true, jobsTotal: jobsTotal || jobs.length,
      detailsTruncated,
      defaultPrinter, summary: core.summarize(printers, jobs),
      note: [missing.length
        ? `Some CUPS tools are missing (${missing.join(', ')}); actions that need them are refused.` : '',
        truncatedNotes.length ? `List truncated (${truncatedNotes.join('; ')}).` : '']
        .filter(Boolean).join(' ') };
  }

  function prunePlans() {
    const now = nowFn();
    for (const [token, plan] of plans) if (plan.expiresAt <= now) plans.delete(token);
  }

  /* State gate shared by plan creation and execution, so a target that
     changed between preview and confirmation is refused, not acted on. */
  function checkTarget(snap, req) {
    if (!snap.available) {
      return { ok: false, error: snap.note || 'CUPS tools are not available on this device.' };
    }
    const paths = snap.tools;
    const needed = { 'cancel-job': 'cancel', 'set-default': 'lpoptions',
      enable: 'cupsenable', disable: 'cupsdisable', 'test-page': 'lp' }[req.action];
    if (!paths[needed]) {
      return { ok: false, error: `The ${needed} program is not installed on this device, so this action cannot run.` };
    }
    if (req.action === 'cancel-job') {
      const job = snap.jobs.find(j => j.jobId === req.jobId);
      if (!job) return { ok: false, error: `Job ${req.jobId} is no longer in the queue. Refresh and try again.` };
      return { ok: true, job };
    }
    const printer = snap.printers.find(p => p.name === req.printer);
    if (!printer) return { ok: false, error: `Printer ${req.printer} was not found. Refresh and try again.` };
    if (!printer.valid) {
      return { ok: false, error: 'That printer name contains characters PrinterForge does not allow in commands, so no action can be taken on it.' };
    }
    if (req.action === 'set-default' && printer.isDefault) {
      return { ok: false, error: `${req.printer} is already your default printer.` };
    }
    if (req.action === 'enable' && printer.enabled) {
      return { ok: false, error: `${req.printer} is already enabled.` };
    }
    if (req.action === 'disable' && !printer.enabled) {
      return { ok: false, error: `${req.printer} is already disabled.` };
    }
    if (req.action === 'test-page') {
      if (!printer.enabled) {
        return { ok: false, error: `${req.printer} is disabled, so a test page would only wait in the queue. Enable it first.` };
      }
      if (printer.accepting === false) {
        return { ok: false, error: `${req.printer} is not accepting requests, so a test page cannot be sent to it.` };
      }
    }
    return { ok: true, printer };
  }

  async function createPlan(input) {
    prunePlans();
    const req = core.validateActionRequest(input);
    if (!req.ok) return { ok: false, error: req.error };
    const snap = await snapshot();
    const gate = checkTarget(snap, req);
    if (!gate.ok) return gate;
    const token = crypto.randomBytes(24).toString('hex');
    const plan = { action: req.action, printer: req.printer,
      jobId: req.jobId || null, expiresAt: nowFn() + PLAN_TTL_MS };
    plans.set(token, plan);
    return { ok: true, token, expiresAt: plan.expiresAt,
      preview: core.planPreview(req.action, req) };
  }

  async function executePlan(input) {
    // Claim synchronously before consuming the token: busy refusal keeps
    // the preview usable; concurrent executes cannot both pass the gate.
    if (mutating) return { ok: false, busy: true,
      error: 'Another printer action is in progress. Wait for it to finish, then confirm again (your preview is kept).' };
    mutating = true;
    try { return await executePlanInner(input); }
    finally { mutating = false; }
  }
  async function executePlanInner(input) {
    const token = input && input.token;
    if (!core.isPlanToken(token)) return { ok: false, error: 'Invalid confirmation token. Start the action again.' };
    if (!input || input.confirm !== true) {
      return { ok: false, error: 'Explicit confirmation is required. Nothing was done.' };
    }
    prunePlans();
    const plan = plans.get(token);
    if (!plan) {
      return { ok: false, error: 'This confirmation has expired or was already used. Start the action again. Nothing was done.' };
    }
    plans.delete(token); // single use, even if execution then fails
    const req = { action: plan.action, printer: plan.printer, jobId: plan.jobId };
    const snap = await snapshot();
    const gate = checkTarget(snap, req);
    if (!gate.ok) return { ok: false, error: gate.error };
    const paths = snap.tools;
    let result;
    if (plan.action === 'cancel-job') {
      result = await run(paths.cancel, [plan.jobId], { timeoutMs: 15000 });
    } else if (plan.action === 'set-default') {
      result = await run(paths.lpoptions, ['-d', plan.printer], { timeoutMs: 15000 });
    } else if (plan.action === 'enable') {
      result = await run(paths.cupsenable, [plan.printer], { timeoutMs: 15000 });
    } else if (plan.action === 'disable') {
      result = await run(paths.cupsdisable, [plan.printer], { timeoutMs: 15000 });
    } else { // test-page: generated plain-text file, removed afterwards
      let dir = null;
      try {
        dir = await fsp.mkdtemp(path.join(tmpBase, 'printerforge-test-'));
        const file = path.join(dir, 'test-page.txt');
        await fsp.writeFile(file,
          core.testPageText(plan.printer, new Date(nowFn()).toISOString()),
          { mode: 0o600 });
        result = await run(paths.lp,
          ['-d', plan.printer, '-t', 'PrinterForge test page', '--', file],
          { timeoutMs: 30000 });
      } catch (e) {
        return { ok: false, error: `Could not prepare the test page file: ${core.cleanText(e && e.message, 200)}` };
      } finally {
        if (dir) { try { await fsp.rm(dir, { recursive: true, force: true }); } catch {} }
      }
    }
    if (result.timedOut) {
      return { ok: false, error: 'The CUPS command timed out. Refresh to see the current state before trying again.' };
    }
    if (result.code !== 0) {
      const detail = core.cleanText(result.err, 400) || `exit code ${result.code}`;
      const hint = /permission|not authorized|forbidden/i.test(detail)
        ? ' The printing service refused this change for your user account; an administrator may need to allow it.'
        : '';
      return { ok: false, error: `The action did not complete: ${detail}${hint}` };
    }
    const messages = {
      'cancel-job': `Job ${plan.jobId} cancelled.`,
      'set-default': `${plan.printer} is now your default printer.`,
      enable: `${plan.printer} enabled. Queued jobs may now print.`,
      disable: `${plan.printer} disabled. Queued jobs will wait.`,
      'test-page': `Test page sent to ${plan.printer}.`,
    };
    const out = { ok: true, action: plan.action, message: messages[plan.action] };
    if (plan.action === 'test-page') {
      out.jobId = core.parseLpRequestId(result.out);
      if (!out.jobId) {
        return { ok: false, verified: false, action: plan.action,
          error: 'lp reported success but returned no request id, so the test page could not be verified. Check the job queue.' };
      }
      out.verified = true;
      return out;
    }
    // Read-back completeness: exit code 0 alone is not verification.
    const after = await snapshot();
    const printerAfter = after.printers.find(p => p.name === plan.printer);
    const verified = plan.action === 'cancel-job'
      ? !after.jobs.some(j => j.jobId === plan.jobId)
      : plan.action === 'set-default' ? after.defaultPrinter === plan.printer
      : plan.action === 'enable' ? !!(printerAfter && printerAfter.enabled)
      : plan.action === 'disable' ? !!(printerAfter && !printerAfter.enabled)
      : false;
    if (!verified) {
      return { ok: false, verified: false, action: plan.action,
        error: 'The CUPS command reported success but read-back did not confirm the new state. Refresh and check before trying again.' };
    }
    out.verified = true;
    return out;
  }

  function buildReport(snap) {
    return { app: 'PrinterForge', owner: 'A.R.J', brand: 'FORGE', version: '1.0.1',
      generatedAt: new Date(snap.at).toISOString(), hostname: snap.hostname,
      available: snap.available, missingTools: snap.missingTools, note: snap.note,
      defaultPrinter: snap.defaultPrinter, printers: snap.printers,
      jobs: snap.jobs, summary: snap.summary,
      note2: 'Generated locally by PrinterForge. Device URIs are shown without credentials. No data was sent over the network to create this report.' };
  }

  function killAllChildren() {
    for (const c of children) killGroup(c, 'SIGKILL');
    children.clear(); plans.clear();
  }

  return { run, snapshot, createPlan, executePlan, buildReport,
    killAllChildren, activeChildCount: () => children.size,
    pendingPlanCount: () => plans.size, toolPaths, PLAN_TTL_MS };
}

const engine = createEngine();
module.exports = { createEngine, TOOL_CANDIDATES, ...engine };
