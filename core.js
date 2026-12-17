'use strict';
/* PrinterForge core by A.R.J. Pure parsers, validators, and calculations.
   No I/O, no shell, no network access in this module. All CUPS output is
   treated as hostile until validated: printer and job identifiers must
   match strict patterns before they may be used in any command. */

function clamp(v, lo, hi) { v = Number(v); if (!Number.isFinite(v)) return lo; return Math.min(hi, Math.max(lo, v)); }
function cleanText(v, cap = 300) {
  return String(v == null ? '' : v).replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, cap);
}
function formatBytes(n) {
  if (!Number.isFinite(n) || n < 0) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']; let v = n, i = 0;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v >= 100 || i === 0 ? v.toFixed(0) : v.toFixed(1)} ${u[i]}`;
}

/* ---------- Strict identifier validation ---------- */
/* CUPS destination names: letters, digits, '.', '-', '_' and no spaces,
   '/', '#', or leading '-'/'/'. PrinterForge accepts only a conservative
   subset, so a validated name can never be read as a command option,
   a path, or shell syntax. Names outside the subset are displayed
   (escaped) but every action on them is refused. */
const PRINTER_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
function isPrinterName(s) {
  return typeof s === 'string' && PRINTER_RE.test(s) &&
    !s.includes('..') && !s.endsWith('.') && !s.endsWith('-');
}
function validatePrinterName(input) {
  if (typeof input !== 'string' || !input.trim()) {
    return { ok: false, error: 'Choose a printer first.' };
  }
  const name = input.trim();
  if (!isPrinterName(name)) {
    return { ok: false, error: 'That printer name contains characters PrinterForge does not allow in commands, so no action can be taken on it.' };
  }
  return { ok: true, name };
}
/* A CUPS job id is "<printer>-<number>", for example "OfficeJet-42". */
function parseJobId(s) {
  if (typeof s !== 'string') return null;
  const m = s.trim().match(/^(.+)-(\d{1,10})$/);
  if (!m || !isPrinterName(m[1])) return null;
  const number = Number(m[2]);
  if (!Number.isInteger(number) || number < 1) return null;
  return { jobId: `${m[1]}-${number}`, printer: m[1], number };
}
function validateJobId(input) {
  const raw = input && typeof input === 'object' ? input.jobId : input;
  const parsed = parseJobId(typeof raw === 'string' ? raw.trim() : raw);
  if (!parsed) {
    return { ok: false, error: 'That job identifier is not a valid CUPS job id (expected a printer name, a dash, and a number).' };
  }
  return { ok: true, ...parsed };
}
const ACTIONS = ['cancel-job', 'set-default', 'enable', 'disable', 'test-page'];
function validateActionRequest(input) {
  const action = input && input.action;
  if (!ACTIONS.includes(action)) return { ok: false, error: 'Unknown action.' };
  if (action === 'cancel-job') {
    const v = validateJobId(input);
    return v.ok ? { ok: true, action, jobId: v.jobId, printer: v.printer } : v;
  }
  const v = validatePrinterName(input && input.printer);
  return v.ok ? { ok: true, action, printer: v.name } : v;
}
function isPlanToken(s) { return typeof s === 'string' && /^[a-f0-9]{48}$/.test(s); }

/* Exact preview of what will run. The command line shown to the user is
   built from the same validated values the engine passes as an argument
   array to spawn (never a shell). */
function planPreview(action, target) {
  const p = target.printer;
  switch (action) {
    case 'cancel-job': return {
      title: `Cancel job ${target.jobId}`,
      description: `The queued job ${target.jobId} on printer ${p} will be cancelled and removed from the queue. ` +
        'Pages already printed cannot be taken back. Other jobs are not touched.',
      command: `cancel ${target.jobId}`,
      warning: 'This cancels a real print job. It cannot be undone.',
    };
    case 'set-default': return {
      title: `Make ${p} your default printer`,
      description: `Your personal default destination becomes ${p}. This uses your user setting only; ` +
        'the system-wide default and other users are not changed, and no administrator rights are needed.',
      command: `lpoptions -d ${p}`,
      warning: '',
    };
    case 'enable': return {
      title: `Enable printer ${p}`,
      description: `Printer ${p} starts processing queued jobs again. Jobs already waiting in its queue may print immediately.`,
      command: `cupsenable ${p}`,
      warning: 'Queued jobs on this printer may start printing as soon as it is enabled.',
    };
    case 'disable': return {
      title: `Disable printer ${p}`,
      description: `Printer ${p} stops processing jobs. New jobs can still be queued (if it is accepting requests) ` +
        'and will wait until the printer is enabled again. A job printing right now may be interrupted.',
      command: `cupsdisable ${p}`,
      warning: 'Printing on this printer stops until you enable it again.',
    };
    case 'test-page': return {
      title: `Print a test page on ${p}`,
      description: `One plain-text test page generated by PrinterForge is sent to ${p}. It uses real paper and ink or toner. ` +
        'Nothing is printed until you confirm.',
      command: `lp -d ${p} -t "PrinterForge test page" -- <generated test file>`,
      warning: 'This prints a real page on real paper.',
    };
    default: return null;
  }
}
function testPageText(printer, generatedAtIso) {
  return [
    'PrinterForge test page',
    '======================',
    '',
    `Printer: ${cleanText(printer, 128)}`,
    `Generated: ${cleanText(generatedAtIso, 64)}`,
    'Owner: A.R.J (FORGE brand)',
    '',
    'If you can read this page, the printer accepted a job from',
    'PrinterForge and printed it. Check that the text is sharp,',
    'complete, and not cut off at the edges.',
    '',
    'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
    'abcdefghijklmnopqrstuvwxyz',
    '0123456789',
    '',
  ].join('\n');
}

/* ---------- CUPS output parsers (LC_ALL=C output) ---------- */
/* lpstat -p lines, for example:
   printer OfficeJet is idle.  enabled since Mon 01 Dec 2025 09:00:00 AM CET
   printer OfficeJet now printing OfficeJet-42.  enabled since ...
   printer OfficeJet disabled since ... -
   Names failing strict validation are kept for display with valid:false
   and can never be acted on. */
function parseLpstatPrinters(text) {
  const rows = []; let total = 0;
  for (const line of String(text || '').split('\n')) {
    const m = line.match(/^printer\s+(\S+)\s+(.*)$/);
    if (!m) continue;
    const name = cleanText(m[1], 200);
    const rest = m[2] || '';
    let status = 'unknown';
    if (/^is idle\b/.test(rest)) status = 'idle';
    else if (/^now printing\b/.test(rest)) status = 'printing';
    else if (/^disabled\b/.test(rest)) status = 'disabled';
    else if (/^is printing\b/.test(rest)) status = 'printing';
    const enabled = status === 'disabled' ? false
      : (/\benabled since\b/.test(rest) ? true : status !== 'unknown');
    const jobMatch = rest.match(/^now printing\s+(\S+?)\./);
    const currentJob = jobMatch && parseJobId(jobMatch[1]) ? parseJobId(jobMatch[1]).jobId : null;
    const since = rest.match(/\bsince\s+(.+?)(?:\s+-)?$/);
    total++;
    if (rows.length < 256) rows.push({ name, valid: isPrinterName(name), status, enabled,
      currentJob, since: since ? cleanText(since[1], 80) : null });
  }
  rows.truncated = total > rows.length; rows.total = total;
  return rows;
}
/* lpstat -a lines: "NAME accepting requests since ..." or
   "NAME not accepting requests since ..." */
function parseAccepting(text) {
  const map = new Map();
  for (const line of String(text || '').split('\n')) {
    const m = line.match(/^(\S+)\s+(not\s+)?accepting requests\b/);
    if (m) map.set(cleanText(m[1], 200), !m[2]);
  }
  return map;
}
/* lpstat -d: "system default destination: NAME" or
   "no system default destination" */
function parseDefaultDestination(text) {
  const s = String(text || '');
  const m = s.match(/system default destination:\s*(\S+)/);
  if (m) return cleanText(m[1], 200);
  return null;
}
/* lpstat -v lines: "device for NAME: URI" */
function parseDevices(text) {
  const map = new Map();
  for (const line of String(text || '').split('\n')) {
    const m = line.match(/^device for\s+(\S+):\s*(.+)$/);
    if (m) map.set(cleanText(m[1], 200), sanitizeUri(m[2]));
  }
  return map;
}
/* Device URIs can embed credentials (ipp://user:pass@host/...). Strip
   userinfo and query strings before display or export, always. */
function sanitizeUri(raw) {
  let s = cleanText(raw, 500);
  if (!s) return null;
  try {
    const u = new URL(s);
    const port = u.port ? `:${u.port}` : '';
    const path = cleanText(decodeURIComponent(u.pathname || ''), 300);
    s = `${u.protocol}//${u.hostname}${port}${path === '/' ? '' : path}`;
  } catch {
    s = s.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@\s]*@/i, '$1').split('?')[0];
  }
  return cleanText(s, 300) || null;
}
/* lpstat -o lines: "NAME-42  user  12345  Mon 01 Dec 2025 09:01:02 AM CET"
   Hostile or malformed lines are counted as skipped, never acted on. */
function parseJobs(text) {
  const jobs = [];
  let skipped = 0, total = 0;
  for (const line of String(text || '').split('\n')) {
    if (!line.trim()) continue;
    const m = line.match(/^(\S+)\s+(\S+)\s+(\d+)\s+(.+)$/);
    const parsed = m ? parseJobId(m[1]) : null;
    if (!parsed) { skipped++; continue; }
    total++;
    if (jobs.length < 4096) jobs.push({ jobId: parsed.jobId, printer: parsed.printer, number: parsed.number,
      user: cleanText(m[2], 64), sizeBytes: Number(m[3]),
      submitted: cleanText(m[4], 80) });
  }
  jobs.sort((a, b) => a.printer.localeCompare(b.printer) || a.number - b.number);
  return { jobs, skipped, truncated: total > jobs.length, total };
}
/* lpoptions -p NAME output: key=value pairs, values may be single-quoted
   and contain spaces: printer-make-and-model='Example Laser 4000' */
function parseLpoptions(text) {
  const out = {};
  const s = String(text || '');
  const re = /([A-Za-z0-9_-]+)=('[^']*'|\S+)/g;
  let m;
  while ((m = re.exec(s)) !== null) {
    let value = m[2];
    if (value.startsWith("'") && value.endsWith("'")) value = value.slice(1, -1);
    out[m[1]] = cleanText(value, 300);
    if (Object.keys(out).length >= 128) break;
  }
  const stateCode = Number(out['printer-state']);
  return {
    driver: out['printer-make-and-model'] || null,
    info: out['printer-info'] || null,
    location: out['printer-location'] || null,
    deviceUri: out['device-uri'] ? sanitizeUri(out['device-uri']) : null,
    accepting: out['printer-is-accepting-jobs'] === 'true' ? true
      : out['printer-is-accepting-jobs'] === 'false' ? false : null,
    shared: out['printer-is-shared'] === 'true' ? true
      : out['printer-is-shared'] === 'false' ? false : null,
    state: stateCode === 3 ? 'idle' : stateCode === 4 ? 'printing'
      : stateCode === 5 ? 'stopped' : null,
    stateReasons: out['printer-state-reasons'] && out['printer-state-reasons'] !== 'none'
      ? out['printer-state-reasons'] : null,
    copies: Number(out.copies) > 0 ? Number(out.copies) : null,
    media: out.media || null,
  };
}
/* lp output: "request id is OfficeJet-43 (1 file(s))" */
function parseLpRequestId(text) {
  const m = String(text || '').match(/request id is\s+(\S+)/);
  const parsed = m ? parseJobId(m[1]) : null;
  return parsed ? parsed.jobId : null;
}

function summarize(printers, jobs) {
  const list = printers || [];
  return {
    printers: list.length,
    idle: list.filter(p => p.status === 'idle').length,
    printing: list.filter(p => p.status === 'printing').length,
    disabled: list.filter(p => !p.enabled).length,
    accepting: list.filter(p => p.accepting === true).length,
    notAccepting: list.filter(p => p.accepting === false).length,
    invalidNames: list.filter(p => !p.valid).length,
    jobs: (jobs || []).length,
    queuedBytes: (jobs || []).reduce((a, j) => a + (Number(j.sizeBytes) || 0), 0),
  };
}
function filterPrinters(printers, query) {
  const q = String(query || '').trim().toLowerCase().slice(0, 100);
  if (!q) return (printers || []).slice();
  return (printers || []).filter(p =>
    p.name.toLowerCase().includes(q) || String(p.driver || '').toLowerCase().includes(q) ||
    String(p.status || '').includes(q) || String(p.deviceUri || '').toLowerCase().includes(q));
}
function filterJobs(jobs, query) {
  const q = String(query || '').trim().toLowerCase().slice(0, 100);
  if (!q) return (jobs || []).slice();
  return (jobs || []).filter(j =>
    j.jobId.toLowerCase().includes(q) || j.printer.toLowerCase().includes(q) ||
    String(j.user || '').toLowerCase().includes(q));
}

/* ---------- Settings and report ---------- */
const DEFAULT_SETTINGS = Object.freeze({ intervalMs: 5000, reducedMotion: false, showDisabled: true });
function validateSettings(input) {
  const s = (input && typeof input === 'object' && !Array.isArray(input)) ? input : {};
  const intervals = [2000, 5000, 10000, 30000, 60000];
  return { intervalMs: intervals.includes(Number(s.intervalMs)) ? Number(s.intervalMs) : 5000,
    reducedMotion: s.reducedMotion === true, showDisabled: s.showDisabled !== false };
}
function buildReportText(report) {
  const r = report || {}; const lines = [];
  lines.push('PrinterForge report', 'Owner: A.R.J', `Generated: ${r.generatedAt || ''}`,
    `Hostname: ${r.hostname || ''}`, '');
  if (!r.available) {
    lines.push('CUPS printing tools are not available on this device.');
    if ((r.missingTools || []).length) lines.push(`Missing tools: ${r.missingTools.join(', ')}`);
    if (r.note) lines.push(r.note);
    lines.push('', 'Generated locally by PrinterForge. No data was sent over the network to create this report.');
    return lines.join('\n') + '\n';
  }
  lines.push(`Default printer: ${r.defaultPrinter || 'none reported'}`, '');
  lines.push(`Printers: ${(r.printers || []).length}`);
  for (const p of r.printers || []) {
    lines.push(`- ${p.name}${p.isDefault ? ' (default)' : ''}: ${p.status}, ` +
      `${p.enabled ? 'enabled' : 'disabled'}, ` +
      `${p.accepting === true ? 'accepting requests' : p.accepting === false ? 'not accepting requests' : 'accepting state not reported'}`);
    if (p.driver) lines.push(`    driver/model: ${p.driver}`);
    if (p.deviceUri) lines.push(`    device: ${p.deviceUri}`);
    if (p.location) lines.push(`    location: ${p.location}`);
    if (!p.valid) lines.push('    note: name contains characters PrinterForge will not use in commands; actions are disabled for it');
  }
  lines.push('', `Queued jobs: ${(r.jobs || []).length}`);
  for (const j of r.jobs || []) {
    lines.push(`- ${j.jobId}: user ${j.user}, ${formatBytes(j.sizeBytes)}, submitted ${j.submitted}`);
  }
  lines.push('', 'Generated locally by PrinterForge. Device URIs are shown without credentials. ' +
    'No data was sent over the network to create this report.');
  return lines.join('\n') + '\n';
}

module.exports = { clamp, cleanText, formatBytes,
  isPrinterName, validatePrinterName, parseJobId, validateJobId,
  ACTIONS, validateActionRequest, isPlanToken, planPreview, testPageText,
  parseLpstatPrinters, parseAccepting, parseDefaultDestination, parseDevices,
  sanitizeUri, parseJobs, parseLpoptions, parseLpRequestId,
  summarize, filterPrinters, filterJobs,
  DEFAULT_SETTINGS, validateSettings, buildReportText };
