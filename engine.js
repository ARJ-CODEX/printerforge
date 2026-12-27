'use strict';
/* PrinterForge engine — A.R.J. All system access for the main process.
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
const { StringDecoder } = require('string_decoder');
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
  cupsaccept: ['/usr/sbin/cupsaccept', '/usr/bin/cupsaccept', '/sbin/cupsaccept'],
  cupsreject: ['/usr/sbin/cupsreject', '/usr/bin/cupsreject', '/sbin/cupsreject'],
  lpmove: ['/usr/sbin/lpmove', '/usr/bin/lpmove', '/sbin/lpmove'],
};

/* A CUPS helper is trusted only at a fixed system path whose realpath is
   a root-owned, non-group/world-writable regular executable: a planted
   symlink or user-writable replacement must never be run. */
function isTrustedToolPath(candidate) {
  try {
    const real = fs.realpathSync(candidate);
    const st = fs.statSync(real);
    if (!st.isFile() || st.uid !== 0 || (st.mode & 0o022) !== 0 ||
        (st.mode & 0o111) === 0) return false;
    const dir = fs.statSync(path.dirname(real));
    return dir.isDirectory() && dir.uid === 0 && (dir.mode & 0o022) === 0;
  } catch { return false; }
}
function defaultWhich(candidates) {
  for (const c of candidates) if (isTrustedToolPath(c)) return c;
  return null;
}
/* Child environment: fixed PATH and no dynamic-loader injection variables
   may leak from the launching session into CUPS helpers. */
function childEnv() {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(LD_|DYLD_|_RLD)/.test(k)) continue;
    if (/(TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|PRIVATE_?KEY|CREDENTIAL)/i.test(k)) continue;
    env[k] = v;
  }
  env.PATH = '/usr/sbin:/usr/bin:/sbin:/bin';
  env.LC_ALL = 'C'; env.LANG = 'C';
  return env;
}

/* CUPS may report a saved media under its PWG name (iso_a4_210x297mm)
   instead of the short name the user picked (A4). */
const MEDIA_ALIASES = { A4: ['a4', 'iso_a4_210x297mm'], A5: ['a5', 'iso_a5_148x210mm'],
  Letter: ['letter', 'na_letter_8.5x11in'], Legal: ['legal', 'na_legal_8.5x14in'],
  Executive: ['executive', 'na_executive_7.25x10.5in'] };
function mediaMatches(reported, wanted) {
  if (!reported || !wanted) return false;
  return (MEDIA_ALIASES[wanted] || [wanted.toLowerCase()]).includes(String(reported).toLowerCase());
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
      let out = '', err = '', outBytes = 0, errBytes = 0;
      const outDec = new StringDecoder('utf8');
      const errDec = new StringDecoder('utf8');
      let timer = null, killTimer = null, hardTimer = null, drainTimer = null;
      const finish = code => {
        if (done) return; done = true;
        clearTimeout(timer); clearTimeout(killTimer);
        clearTimeout(hardTimer); clearTimeout(drainTimer);
        out += outDec.end(); err += errDec.end();
        if (child) {
          children.delete(child);
          killGroup(child, 'SIGKILL'); // no orphaned grandchildren
          try { child.stdout.destroy(); } catch { /* gone */ }
          try { child.stderr.destroy(); } catch { /* gone */ }
        }
        resolve({ code, out: out.slice(0, OUTPUT_CAP), truncated: overflow,
          err: err.slice(0, 100_000), timedOut });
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
          env: childEnv(),
        });
      } catch (e) {
        return resolve({ code: -1, out: '', err: String(e && e.message || e), timedOut: false });
      }
      children.add(child);
      timer = setTimeout(() => { timedOut = true; terminate(); }, timeoutMs);
      child.stdout.on('data', d => {
        // Keep the first OUTPUT_CAP bytes and drain the rest: killing the
        // helper would lose the whole (capped, disclosed) listing, while
        // not draining would block it on a full pipe.
        outBytes += d.length;
        if (outBytes <= OUTPUT_CAP) out += outDec.write(d);
        else overflow = true;
      });
      child.stderr.on('data', d => {
        errBytes += d.length;
        if (errBytes <= 100_000) err += errDec.write(d);
      });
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
        queryOk: { printers: false, accepting: false, default: false, devices: false, jobs: false },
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
        queryOk: { printers: false, accepting: false, default: false, devices: false, jobs: false },
        defaultPrinter: null, summary: core.summarize([], []),
        note: serverDown
          ? 'The CUPS printing service does not appear to be running on this device, so no printers can be listed. ' +
            'Start the printing service (for example: sudo systemctl start cups), then refresh.'
          : `lpstat could not list printers: ${core.cleanText(pRes.err, 300) || 'unknown error'}` };
    }
    // A failed sub-query is disclosed and gates actions/read-back: its
    // empty result must never be read as "no jobs" / "no default".
    const queryOk = { printers: pRes.code === 0, accepting: aRes.code === 0,
      default: dRes.code === 0, devices: vRes.code === 0, jobs: oRes.code === 0 };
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
      stateReasons: null, copies: null, media: null, sides: null, supplies: [],
    }));
    // Driver/model details per printer, valid names only, bounded count.
    let detailsFailed = 0;
    if (paths.lpoptions) {
      // The default printer's details come first, so the 64-printer cap
      // can never starve the printer the user most likely acts on.
      const valid = printers.filter(p => p.valid)
        .sort((a, b) => Number(b.isDefault) - Number(a.isDefault)).slice(0, 64);
      // Bounded concurrency: 64 simultaneous helpers every refresh would
      // punish low-end hardware; 8 at a time is plenty for lpoptions.
      let cursor = 0;
      const detailOne = async p => {
        const r = await run(paths.lpoptions, ['-p', p.name], { timeoutMs: 8000 });
        if (r.code !== 0 || !r.out.trim()) detailsFailed++;
        if (r.code === 0 && r.out.trim()) {
          const d = core.parseLpoptions(r.out);
          p.driver = d.driver; p.info = d.info; p.location = d.location;
          p.shared = d.shared; p.stateReasons = d.stateReasons;
          p.copies = d.copies; p.media = d.media;
          if (!p.deviceUri && d.deviceUri) p.deviceUri = d.deviceUri;
          if (p.accepting === null && d.accepting !== null) p.accepting = d.accepting;
          p.sides = d.sides; p.supplies = d.supplies || [];
        }
      };
      await Promise.all(Array.from({ length: Math.min(8, valid.length) }, async () => {
        while (cursor < valid.length) { const p = valid[cursor++]; await detailOne(p); }
      }));
    }
    printers.sort((a, b) => Number(b.isDefault) - Number(a.isDefault) ||
      a.name.localeCompare(b.name));
    const { jobs, skipped, truncated: jobsTruncated, total: jobsTotal } = core.parseJobs(oRes.out);
    const detailsTruncated = printers.filter(p => p.valid).length > 64;
    const partialNotes = [
      !queryOk.printers ? 'printer list query failed part-way; the list may be incomplete' : '',
      !queryOk.accepting ? 'accepting-state query failed' : '',
      !queryOk.default ? 'default-printer query failed' : '',
      !queryOk.devices ? 'device-address query failed' : '',
      !queryOk.jobs ? 'job-queue query failed; the queue shown may be incomplete' : '',
      detailsFailed ? `driver details could not be read for ${detailsFailed} printer(s)` : '',
    ].filter(Boolean);
    const truncatedNotes = [
      parsedPrinters.truncated ? `printer list truncated: showing first ${printers.length} of ${parsedPrinters.total}` : '',
      jobsTruncated ? `job list truncated: showing first ${jobs.length} of ${jobsTotal}` : '',
      detailsTruncated ? 'driver details shown for the first 64 valid printers only' : '',
      [pRes, aRes, dRes, vRes, oRes].some(r => r.truncated)
        ? 'a CUPS listing exceeded the safety limit and was truncated' : '',
    ].filter(Boolean);
    return { ...base, available: true, printers, jobs, skippedJobLines: skipped,
      queryOk, detailsFailed,
      outputTruncated: [pRes, aRes, dRes, vRes, oRes].some(r => r.truncated),
      jobsOutputTruncated: oRes.truncated === true,
      printersTruncated: parsedPrinters.truncated === true, printersTotal: parsedPrinters.total || printers.length,
      jobsTruncated: jobsTruncated === true, jobsTotal: jobsTotal || jobs.length,
      detailsTruncated,
      defaultPrinter, summary: core.summarize(printers, jobs),
      note: [missing.length
        ? `Some CUPS tools are missing (${missing.join(', ')}); actions that need them are refused.` : '',
        partialNotes.length ? `Partial data: ${partialNotes.join('; ')}.` : '',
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
      enable: 'cupsenable', disable: 'cupsdisable', 'test-page': 'lp',
      accept: 'cupsaccept', reject: 'cupsreject', 'cancel-all': 'cancel',
      'move-job': 'lpmove', 'set-options': 'lpoptions', 'print-file': 'lp' }[req.action];
    if (!paths[needed]) {
      return { ok: false, error: `The ${needed} program is not installed on this device, so this action cannot run.` };
    }
    const q = snap.queryOk || {};
    if (req.action === 'cancel-job' || req.action === 'move-job') {
      if (!q.jobs) return { ok: false, error: 'The job queue could not be read just now, so no job was cancelled. Refresh and try again.' };
      const job = snap.jobs.find(j => j.jobId === req.jobId);
      if (!job) return { ok: false, error: `Job ${req.jobId} is no longer in the queue. Refresh and try again.` };
      if (req.pin && (job.user !== req.pin.user ||
          job.sizeBytes !== req.pin.sizeBytes || job.submitted !== req.pin.submitted)) {
        return { ok: false, error: `Job ${req.jobId} changed since the preview (a different job now has this id). Nothing was done. Refresh and try again.` };
      }
      if (req.action === 'move-job') {
        if (!q.printers) return { ok: false, error: 'The printer list could not be read completely just now, so nothing was moved. Refresh and try again.' };
        const target = snap.printers.find(x => x.name === req.targetPrinter);
        if (!target) return { ok: false, error: `Printer ${req.targetPrinter} was not found. Refresh and try again.` };
        if (!target.valid) return { ok: false, error: 'That destination name contains characters PrinterForge does not allow in commands.' };
        if (target.accepting === false) return { ok: false, error: `${req.targetPrinter} is not accepting requests, so the job cannot move there.` };
        if (req.pin && req.pin.targetDeviceUri && target.deviceUri &&
            target.deviceUri !== req.pin.targetDeviceUri) {
          return { ok: false, error: `Printer ${req.targetPrinter} now points at a different device than in the preview. Nothing was done.` };
        }
        return { ok: true, job, printer: target };
      }
      return { ok: true, job };
    }
    if (!q.printers) {
      return { ok: false, error: 'The printer list could not be read completely just now, so nothing was done. Refresh and try again.' };
    }
    if (req.action === 'set-default' && !q.default) {
      return { ok: false, error: 'The current default printer could not be read just now, so nothing was changed. Refresh and try again.' };
    }
    const printer = snap.printers.find(p => p.name === req.printer);
    if (!printer) return { ok: false, error: `Printer ${req.printer} was not found. Refresh and try again.` };
    if (!printer.valid) {
      return { ok: false, error: 'That printer name contains characters PrinterForge does not allow in commands, so no action can be taken on it.' };
    }
    if (req.pin && req.pin.deviceUri && printer.deviceUri &&
        printer.deviceUri !== req.pin.deviceUri) {
      return { ok: false, error: `Printer ${req.printer} now points at a different device than in the preview. Nothing was done. Refresh and try again.` };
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
    if (req.action === 'accept' || req.action === 'reject') {
      if (!q.accepting) return { ok: false, error: 'Accepting-requests state could not be read just now, so nothing was changed. Refresh and try again.' };
      if (req.action === 'accept' && printer.accepting === true) return { ok: false, error: `${req.printer} is already accepting requests.` };
      if (req.action === 'reject' && printer.accepting === false) return { ok: false, error: `${req.printer} is already not accepting requests.` };
    }
    if (req.action === 'cancel-all') {
      if (!q.jobs) return { ok: false, error: 'The job queue could not be read just now, so no jobs were cancelled. Refresh and try again.' };
      // cancel -a removes EVERY job on the printer, including any the
      // capped/truncated listing never showed: refuse unless the queue
      // listing is known complete, so the preview count is exact.
      if (snap.jobsTruncated || snap.jobsOutputTruncated) {
        return { ok: false, error: 'The job queue is too large to list completely, so cancelling all jobs could remove jobs that were not shown in the preview. Nothing was done. Cancel jobs individually instead.' };
      }
      const mine = snap.jobs.filter(j => j.printer === req.printer);
      if (!mine.length) return { ok: false, error: `There are no queued jobs on ${req.printer}.` };
      if (req.pin && Array.isArray(req.pin.jobIds)) {
        // Exact set equality: a job that arrived after the preview was
        // never shown to the user and must not be cancelled unseen.
        const nowIds = new Set(mine.map(j => j.jobId));
        if (nowIds.size !== req.pin.jobIds.length ||
            req.pin.jobIds.some(id => !nowIds.has(id))) {
          return { ok: false, error: 'The queue on that printer changed since the preview. Nothing was done. Refresh and try again.' };
        }
      }
      return { ok: true, printer, jobs: mine };
    }
    if (req.action === 'set-options') {
      const mediaSame = !req.media || mediaMatches(printer.media, req.media);
      const sidesSame = !req.sides || printer.sides === req.sides;
      if (mediaSame && sidesSame && (printer.media || printer.sides)) {
        return { ok: false, error: `${req.printer} already uses those default options.` };
      }
    }
    if (req.action === 'test-page' || req.action === 'print-file') {
      if (!printer.enabled) {
        return { ok: false, error: `${req.printer} is disabled, so printing would only wait in the queue. Enable it first.` };
      }
      if (printer.accepting === false) {
        return { ok: false, error: `${req.printer} is not accepting requests, so nothing can be sent to it.` };
      }
    }
    return { ok: true, printer };
  }

  async function createPlan(input) {
    prunePlans();
    if (plans.size >= 32) {
      return { ok: false, error: 'Too many unconfirmed previews are outstanding. Confirm or cancel one, or wait for them to expire.' };
    }
    const req = core.validateActionRequest(input);
    if (!req.ok) return { ok: false, error: req.error };
    const snap = await snapshot();
    const gate = checkTarget(snap, req);
    if (!gate.ok) return gate;
    const token = crypto.randomBytes(24).toString('hex');
    const pin = req.action === 'cancel-job'
      ? { user: gate.job.user, sizeBytes: gate.job.sizeBytes, submitted: gate.job.submitted }
      : req.action === 'move-job'
        ? { user: gate.job.user, sizeBytes: gate.job.sizeBytes, submitted: gate.job.submitted,
            targetDeviceUri: gate.printer.deviceUri || null }
      : req.action === 'cancel-all'
        ? { deviceUri: gate.printer.deviceUri || null, jobIds: gate.jobs.map(j => j.jobId) }
        : { deviceUri: gate.printer.deviceUri || null };
    const plan = { action: req.action, printer: req.printer,
      jobId: req.jobId || null, targetPrinter: req.targetPrinter || null,
      media: req.media || '', sides: req.sides || '', pin,
      expiresAt: nowFn() + PLAN_TTL_MS };
    plans.set(token, plan);
    return { ok: true, token, expiresAt: plan.expiresAt,
      preview: core.planPreview(req.action,
        { ...req, jobCount: gate.jobs ? gate.jobs.length : undefined }) };
  }

  /* The file is chosen in the main-process dialog; the renderer never
     supplies a path. The plan pins size/mtime/inode so a file swapped
     between preview and confirmation is refused, not printed. */
  async function createPrintFilePlan(input, file) {
    prunePlans();
    if (plans.size >= 32) {
      return { ok: false, error: 'Too many unconfirmed previews are outstanding. Confirm or cancel one, or wait for them to expire.' };
    }
    const req = core.validateActionRequest({ ...(input || {}), action: 'print-file' });
    if (!req.ok) return { ok: false, error: req.error };
    if (!file || typeof file.path !== 'string' || !path.isAbsolute(file.path) ||
        !Number.isFinite(file.size) || file.size < 1 || file.size > 100_000_000) {
      return { ok: false, error: 'Choose a non-empty file up to 100 MB to print.' };
    }
    const snap = await snapshot();
    const gate = checkTarget(snap, req);
    if (!gate.ok) return gate;
    const token = crypto.randomBytes(24).toString('hex');
    const plan = { action: 'print-file', printer: req.printer, jobId: null,
      options: req.options,
      file: { path: file.path, name: core.cleanText(file.name || path.basename(file.path), 200),
        size: file.size, mtimeMs: file.mtimeMs, dev: file.dev, ino: file.ino },
      pin: { deviceUri: gate.printer.deviceUri || null },
      expiresAt: nowFn() + PLAN_TTL_MS };
    plans.set(token, plan);
    return { ok: true, token, expiresAt: plan.expiresAt,
      preview: core.planPreview('print-file',
        { printer: req.printer, options: req.options,
          fileName: plan.file.name, fileSize: plan.file.size }) };
  }
  function cancelPlan(token) {
    if (!core.isPlanToken(token)) return { ok: false };
    return { ok: true, removed: plans.delete(token) };
  }
  async function history() {
    const paths = toolPaths();
    if (!paths.lpstat) {
      return { ok: false, available: false, jobs: [],
        error: 'The CUPS client tools are not installed on this device, so job history cannot be read.' };
    }
    const r = await run(paths.lpstat, ['-W', 'completed', '-o'], { timeoutMs: 8000 });
    if (r.code !== 0) {
      return { ok: false, available: false, jobs: [],
        error: `Completed jobs could not be read: ${core.cleanText(r.err, 300) || 'unknown error'}` };
    }
    const parsed = core.parseJobs(r.out);
    // Most recent first: job numbers grow over time, so descending
    // number is the closest honest proxy for recency. (Slicing the
    // ascending list would show the OLDEST jobs as "recent history".)
    const recent = parsed.jobs.slice()
      .sort((a, b) => b.number - a.number || a.printer.localeCompare(b.printer));
    return { ok: true, available: true, jobs: recent.slice(0, 500),
      total: parsed.total,
      truncated: parsed.truncated || parsed.total > 500 || r.truncated === true,
      skipped: parsed.skipped };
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
    const req = { action: plan.action, printer: plan.printer, jobId: plan.jobId,
      targetPrinter: plan.targetPrinter, media: plan.media, sides: plan.sides, pin: plan.pin };
    const snap = await snapshot();
    const gate = checkTarget(snap, req);
    if (!gate.ok) return { ok: false, error: gate.error };
    // The fresh-state check itself takes time; a preview that expired
    // while it ran must not execute on stale consent.
    if (plan.expiresAt <= nowFn()) {
      return { ok: false, error: 'This confirmation expired while the printer state was being re-checked. Start the action again. Nothing was done.' };
    }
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
    } else if (plan.action === 'accept') {
      result = await run(paths.cupsaccept, [plan.printer], { timeoutMs: 15000 });
    } else if (plan.action === 'reject') {
      result = await run(paths.cupsreject, [plan.printer], { timeoutMs: 15000 });
    } else if (plan.action === 'cancel-all') {
      result = await run(paths.cancel, ['-a', plan.printer], { timeoutMs: 15000 });
    } else if (plan.action === 'move-job') {
      result = await run(paths.lpmove, [plan.jobId, plan.targetPrinter], { timeoutMs: 15000 });
    } else if (plan.action === 'set-options') {
      const args = ['-p', plan.printer];
      if (plan.media) args.push('-o', `media=${plan.media}`);
      if (plan.sides) args.push('-o', `sides=${plan.sides}`);
      result = await run(paths.lpoptions, args, { timeoutMs: 15000 });
    } else if (plan.action === 'print-file') {
      let st = null;
      try { st = await fsp.stat(plan.file.path); } catch { /* gone */ }
      if (!st || !st.isFile() || st.size !== plan.file.size ||
          st.mtimeMs !== plan.file.mtimeMs || st.dev !== plan.file.dev ||
          st.ino !== plan.file.ino) {
        return { ok: false, error: 'That file changed or disappeared since the preview. Nothing was printed. Choose it again.' };
      }
      result = await run(paths.lp,
        ['-d', plan.printer, '-t', 'PrinterForge print job',
          ...core.printOptionArgs(plan.options), '--', plan.file.path],
        { timeoutMs: 60000 });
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
      accept: `${plan.printer} is accepting new jobs.`,
      reject: `${plan.printer} is not accepting new jobs.`,
      'cancel-all': `All queued jobs on ${plan.printer} cancelled.`,
      'move-job': `Job ${plan.jobId} moved to ${plan.targetPrinter}.`,
      'set-options': `Default options saved for ${plan.printer}.`,
      'print-file': `${plan.file ? plan.file.name : 'File'} sent to ${plan.printer}.`,
    };
    const out = { ok: true, action: plan.action, message: messages[plan.action] };
    if (plan.action === 'test-page' || plan.action === 'print-file') {
      out.jobId = core.parseLpRequestId(result.out);
      const idParsed = out.jobId ? core.parseJobId(out.jobId) : null;
      if (!idParsed || idParsed.printer !== plan.printer) {
        return { ok: false, verified: false, action: plan.action,
          error: 'lp reported success but returned no request id for this printer, so printing could not be verified. Check the job queue.' };
      }
      out.verified = true;
      return out;
    }
    // Read-back completeness: exit code 0 alone is not verification.
    const after = await snapshot();
    const printerAfter = after.printers.find(p => p.name === plan.printer);
    const aq = after.queryOk || {};
    const verified = !after.available ? false
      : plan.action === 'cancel-job'
        ? aq.jobs === true && !after.jobs.some(j => j.jobId === plan.jobId)
      : plan.action === 'set-default'
        ? aq.default === true && after.defaultPrinter === plan.printer
      : plan.action === 'enable'
        ? aq.printers === true && !!(printerAfter && printerAfter.enabled)
      : plan.action === 'disable'
        ? aq.printers === true && !!(printerAfter && !printerAfter.enabled)
      : plan.action === 'accept'
        ? aq.accepting === true && !!(printerAfter && printerAfter.accepting === true)
      : plan.action === 'reject'
        ? aq.accepting === true && !!(printerAfter && printerAfter.accepting === false)
      : plan.action === 'cancel-all'
        ? aq.jobs === true && !(plan.pin.jobIds || []).some(id => after.jobs.some(j => j.jobId === id))
      : plan.action === 'move-job'
        ? aq.jobs === true && !after.jobs.some(j => j.jobId === plan.jobId)
      : plan.action === 'set-options'
        ? aq.printers === true && !!printerAfter &&
          (!plan.media || mediaMatches(printerAfter.media, plan.media)) &&
          (!plan.sides || printerAfter.sides === plan.sides)
      : false;
    if (!verified) {
      return { ok: false, verified: false, action: plan.action,
        error: 'The CUPS command reported success but read-back did not confirm the new state. Refresh and check before trying again.' };
    }
    out.verified = true;
    return out;
  }

  function buildReport(snap) {
    return { app: 'PrinterForge', owner: 'A.R.J', brand: 'FORGE', version: '1.1.1',
      generatedAt: new Date(snap.at).toISOString(), hostname: snap.hostname,
      available: snap.available, missingTools: snap.missingTools, note: snap.note,
      defaultPrinter: snap.defaultPrinter, printers: snap.printers,
      jobs: snap.jobs, summary: snap.summary,
      printersTruncated: snap.printersTruncated === true,
      printersTotal: snap.printersTotal || (snap.printers || []).length,
      jobsTruncated: snap.jobsTruncated === true,
      jobsTotal: snap.jobsTotal || (snap.jobs || []).length,
      detailsTruncated: snap.detailsTruncated === true,
      detailsFailed: snap.detailsFailed || 0,
      skippedJobLines: snap.skippedJobLines || 0,
      outputTruncated: snap.outputTruncated === true,
      queryOk: snap.queryOk || null,
      completedJobs: snap.completedJobs || [],
      completedTotal: snap.completedTotal || (snap.completedJobs || []).length,
      completedTruncated: snap.completedTruncated === true,
      completedSkipped: snap.completedSkipped || 0,
      historyError: snap.historyError || null,
      diagnostics: core.diagnose(snap),
      note2: 'Generated locally by PrinterForge from the CUPS service configured on this device. Device URIs are shown without credentials.' };
  }

  function killAllChildren() {
    for (const c of children) killGroup(c, 'SIGKILL');
    children.clear(); plans.clear();
  }

  return { run, snapshot, createPlan, createPrintFilePlan, cancelPlan, history,
    executePlan, buildReport,
    killAllChildren, activeChildCount: () => children.size,
    pendingPlanCount: () => plans.size, toolPaths, PLAN_TTL_MS };
}

const engine = createEngine();
module.exports = { createEngine, TOOL_CANDIDATES, isTrustedToolPath, childEnv, ...engine };
