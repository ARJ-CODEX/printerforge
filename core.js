'use strict';
/* PrinterForge core — A.R.J. Pure parsers, validators, and calculations.
   No I/O, no shell, no network access in this module. All CUPS output is
   treated as hostile until validated: printer and job identifiers must
   match strict patterns before they may be used in any command. */

function clamp(v, lo, hi) { v = Number(v); if (!Number.isFinite(v)) return lo; return Math.min(hi, Math.max(lo, v)); }
function cleanText(v, cap = 300) {
  let out = String(v == null ? '' : v).replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/\s+/g, ' ').trim().slice(0, cap);
  // Never leave a lone surrogate half at the cap boundary.
  if (out.length && /[\ud800-\udbff]/.test(out[out.length - 1])) out = out.slice(0, -1);
  return out;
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
const ACTIONS = ['cancel-job', 'set-default', 'enable', 'disable', 'test-page',
  'accept', 'reject', 'cancel-all', 'move-job', 'set-options', 'print-file'];
const MEDIA = ['', 'A4', 'A5', 'Letter', 'Legal', 'Executive'];
const SIDES = ['', 'one-sided', 'two-sided-long-edge', 'two-sided-short-edge'];
function validatePrintOptions(input) {
  const o = (input && typeof input === 'object' && !Array.isArray(input)) ? input : {};
  const copies = o.copies === undefined ? 1 : Number(o.copies);
  if (!Number.isInteger(copies) || copies < 1 || copies > 99) {
    return { ok: false, error: 'Copies must be a whole number from 1 to 99.' };
  }
  const sides = o.sides || ''; const media = o.media || '';
  const orientation = o.orientation || '';
  if (!SIDES.includes(sides)) return { ok: false, error: 'Unknown duplex (sides) option.' };
  if (!MEDIA.includes(media)) return { ok: false, error: 'Unknown paper size (media) option.' };
  if (!['', 'portrait', 'landscape'].includes(orientation)) {
    return { ok: false, error: 'Unknown orientation option.' };
  }
  let pageRanges = String(o.pageRanges || '').trim();
  if (pageRanges) {
    if (pageRanges.length > 100 || !/^\d{1,5}(-\d{1,5})?(,\d{1,5}(-\d{1,5})?)*$/.test(pageRanges)) {
      return { ok: false, error: 'Page ranges must look like 1-3,5 (pages 1 to 99999).' };
    }
    for (const part of pageRanges.split(',')) {
      const [a, b] = part.split('-').map(Number);
      if (a < 1 || (b !== undefined && (b < a || b > 99999))) {
        return { ok: false, error: 'Page ranges must look like 1-3,5 (pages 1 to 99999).' };
      }
    }
  }
  return { ok: true, options: { copies, sides, media, orientation, pageRanges } };
}
function validateActionRequest(input) {
  const action = input && input.action;
  if (!ACTIONS.includes(action)) return { ok: false, error: 'Unknown action.' };
  if (action === 'cancel-job') {
    const v = validateJobId(input);
    return v.ok ? { ok: true, action, jobId: v.jobId, printer: v.printer } : v;
  }
  if (action === 'move-job') {
    const v = validateJobId(input);
    if (!v.ok) return v;
    const t = validatePrinterName(input && input.targetPrinter);
    if (!t.ok) return { ok: false, error: 'Choose a valid destination printer for the move.' };
    if (t.name === v.printer) return { ok: false, error: 'That job is already on that printer.' };
    return { ok: true, action, jobId: v.jobId, printer: v.printer, targetPrinter: t.name };
  }
  const v = validatePrinterName(input && input.printer);
  if (!v.ok) return v;
  if (action === 'set-options') {
    const media = (input && input.media) || ''; const sides = (input && input.sides) || '';
    if (!MEDIA.includes(media) || !SIDES.includes(sides) || (!media && !sides)) {
      return { ok: false, error: 'Choose a paper size and/or a duplex setting to save.' };
    }
    return { ok: true, action, printer: v.name, media, sides };
  }
  if (action === 'print-file') {
    const o = validatePrintOptions(input);
    return o.ok ? { ok: true, action, printer: v.name, options: o.options } : o;
  }
  return { ok: true, action, printer: v.name };
}
/* lp option arguments for validated print options (fixed enum values only). */
function printOptionArgs(options) {
  const o = options || {}; const args = [];
  if (o.copies && o.copies !== 1) args.push('-n', String(o.copies));
  if (o.sides) args.push('-o', `sides=${o.sides}`);
  if (o.media) args.push('-o', `media=${o.media}`);
  if (o.orientation) args.push('-o', `orientation-requested=${o.orientation === 'landscape' ? 4 : 3}`);
  if (o.pageRanges) args.push('-o', `page-ranges=${o.pageRanges}`);
  return args;
}
function describePrintOptions(options) {
  const o = options || {}; const parts = [`${o.copies || 1} cop${(o.copies || 1) === 1 ? 'y' : 'ies'}`];
  if (o.sides) parts.push(o.sides === 'one-sided' ? 'single-sided' : `duplex (${o.sides})`);
  if (o.media) parts.push(`paper ${o.media}`);
  if (o.orientation) parts.push(o.orientation);
  if (o.pageRanges) parts.push(`pages ${o.pageRanges}`);
  return parts.join(', ');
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
    case 'accept': return {
      title: `Accept new jobs on ${p}`,
      description: `Printer ${p} starts accepting new print requests again. Jobs already queued are not changed.`,
      command: `cupsaccept ${p}`, warning: '',
    };
    case 'reject': return {
      title: `Reject new jobs on ${p}`,
      description: `Printer ${p} stops accepting new print requests. Jobs already queued stay queued and can still print if the printer is enabled.`,
      command: `cupsreject ${p}`,
      warning: 'New jobs sent to this printer will be refused until you accept jobs again.',
    };
    case 'cancel-all': return {
      title: `Cancel all jobs on ${p}`,
      description: `All ${target.jobCount} queued job(s) on printer ${p} will be cancelled and removed. ` +
        'Pages already printed cannot be taken back. Jobs on other printers are not touched.',
      command: `cancel -a ${p}`,
      warning: `This cancels ${target.jobCount} real print job(s). It cannot be undone.`,
    };
    case 'move-job': return {
      title: `Move job ${target.jobId} to ${target.targetPrinter}`,
      description: `Job ${target.jobId} moves from ${p} to ${target.targetPrinter} and gets a new job id there. ` +
        'It may print there as soon as that printer processes its queue.',
      command: `lpmove ${target.jobId} ${target.targetPrinter}`,
      warning: 'The job may start printing on the destination printer.',
    };
    case 'set-options': return {
      title: `Save default options for ${p}`,
      description: `Your personal default options for ${p} become: ` +
        `${[target.media ? `paper ${target.media}` : '', target.sides ? `sides ${target.sides}` : ''].filter(Boolean).join(', ')}. ` +
        'This changes your user setting only; other users and the system-wide defaults are not changed.',
      command: `lpoptions -p ${p}` +
        `${target.media ? ` -o media=${target.media}` : ''}${target.sides ? ` -o sides=${target.sides}` : ''}`,
      warning: '',
    };
    case 'print-file': return {
      title: `Print ${target.fileName} on ${p}`,
      description: `The file ${target.fileName} (${formatBytes(target.fileSize)}) is sent to ${p} ` +
        `with ${describePrintOptions(target.options)}. It uses real paper and ink or toner. ` +
        'Nothing is printed until you confirm.',
      command: `lp -d ${p} -t "PrinterForge print job" ${printOptionArgs(target.options).join(' ')}` +
        `${printOptionArgs(target.options).length ? ' ' : ''}-- <chosen file>`,
      warning: 'This prints a real document on real paper.',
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
    'Right-to-left text check (Persian / Arabic):',
    'سلام دنیا — چاپگر آماده است',
    'مرحبا بالعالم — الطابعة جاهزة',
    'If the two lines above are missing or garbled, this printer',
    'or its driver does not render right-to-left text correctly.',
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
  const rows = []; let total = 0; const seen = new Set();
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
    if (seen.has(name)) continue; // duplicate line: first report wins
    seen.add(name);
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
    // Duplicate line: first report wins (same rule as the printer list),
    // so a repeated hostile line cannot flip the reported state.
    if (m && !map.has(cleanText(m[1], 200))) map.set(cleanText(m[1], 200), !m[2]);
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
    if (m && !map.has(cleanText(m[1], 200))) {
      map.set(cleanText(m[1], 200), sanitizeUri(m[2]));
    }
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
    if (u.hostname) {
      const port = u.port ? `:${u.port}` : '';
      const path = cleanText(decodeURIComponent(u.pathname || ''), 300);
      s = `${u.protocol}//${u.hostname}${port}${path === '/' ? '' : path}`;
    } else {
      // No authority (for example hp:/usb/Name): keep the path as-is,
      // minus any query/fragment, instead of inventing a "//" authority.
      s = (u.protocol + decodeURIComponent(u.pathname || '')).split(/[?#]/)[0];
    }
  } catch {
    // Unparseable URI: strip userinfo up to the LAST '@' before the
    // first '/' after the scheme, so a password containing '@' cannot
    // leak its tail (user:p@ss@host must not become ss@host).
    s = s.split(/[?#]/)[0].replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/]*@/i, '$1');
  }
  return cleanText(s, 300) || null;
}
/* lpstat -o lines: "NAME-42  user  12345  Mon 01 Dec 2025 09:01:02 AM CET"
   Hostile or malformed lines are counted as skipped, never acted on. */
function parseJobs(text) {
  const jobs = []; const seenJobs = new Set();
  let skipped = 0, total = 0;
  for (const line of String(text || '').split('\n')) {
    if (!line.trim()) continue;
    const m = line.match(/^(\S+)\s+(\S+)\s+(\d{1,15})\s+(.+)$/);
    const parsed = m ? parseJobId(m[1]) : null;
    if (!parsed || seenJobs.has(parsed.jobId)) { skipped++; continue; }
    seenJobs.add(parsed.jobId);
    total++;
    if (jobs.length < 4096) jobs.push({ jobId: parsed.jobId, printer: parsed.printer, number: parsed.number,
      user: cleanText(m[2], 64), sizeBytes: Math.min(Number(m[3]), Number.MAX_SAFE_INTEGER),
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
    copies: Number(out.copies) > 0 && Number(out.copies) <= 9999 ? Number(out.copies) : null,
    media: out.media || null,
    sides: SIDES.includes(out.sides) && out.sides ? out.sides : null,
    supplies: parseSupplies(out),
  };
}
/* Supply (marker) levels, only when the driver reports them. A level
   outside 0-100 (CUPS uses -1 for unknown) becomes null, never a fake 0. */
function parseSupplies(out) {
  const levels = String(out['marker-levels'] || '').split(',').map(x => x.trim()).filter(x => x !== '');
  if (!levels.length) return [];
  const names = String(out['marker-names'] || '').split(',').map(x => cleanText(x, 60));
  return levels.slice(0, 16).map((raw, i) => {
    const n = Number(raw);
    return { name: names[i] || `Supply ${i + 1}`,
      level: Number.isInteger(n) && n >= 0 && n <= 100 ? n : null };
  });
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
    queuedBytes: (jobs || []).reduce((a, j) =>
      Math.min(a + (Number.isFinite(j.sizeBytes) ? j.sizeBytes : 0), Number.MAX_SAFE_INTEGER), 0),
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

function sortJobs(jobs, mode) {
  const list = (jobs || []).slice();
  if (mode === 'size-desc') list.sort((a, b) => b.sizeBytes - a.sizeBytes || a.jobId.localeCompare(b.jobId));
  else if (mode === 'size-asc') list.sort((a, b) => a.sizeBytes - b.sizeBytes || a.jobId.localeCompare(b.jobId));
  else if (mode === 'user') list.sort((a, b) => String(a.user).localeCompare(String(b.user)) || a.jobId.localeCompare(b.jobId));
  else list.sort((a, b) => a.printer.localeCompare(b.printer) || a.number - b.number);
  return list;
}
/* Plain-language diagnostics from real snapshot state only. Every issue
   names its evidence; unknown state is reported as unknown, not healthy. */
function diagnose(snap) {
  const s = snap || {}; const issues = [];
  if (!s.available) {
    issues.push({ level: 'warn', text: 'Printing cannot be checked: the CUPS tools or service are unavailable on this device.' });
    return issues;
  }
  const q = s.queryOk || {};
  if (q.jobs === false) issues.push({ level: 'warn', text: 'The job queue could not be read, so queued jobs are unknown (not zero).' });
  if (q.accepting === false) issues.push({ level: 'warn', text: 'Accepting-requests state could not be read for printers.' });
  if (q.default === false) issues.push({ level: 'warn', text: 'The default printer could not be read.' });
  const jobsByPrinter = new Map();
  for (const j of s.jobs || []) jobsByPrinter.set(j.printer, (jobsByPrinter.get(j.printer) || 0) + 1);
  if (!s.defaultPrinter && q.default !== false && (s.printers || []).length) {
    issues.push({ level: 'info', text: 'No default printer is reported. Set one so apps print to the right place.' });
  }
  if (s.defaultPrinter && q.printers !== false && !s.printersTruncated &&
      (s.printers || []).length &&
      !(s.printers || []).some(p => p.name === s.defaultPrinter)) {
    issues.push({ level: 'warn', text: `The reported default printer ${s.defaultPrinter} is not in the printer list; apps may fail to print until a listed printer is made default.` });
  }
  for (const p of s.printers || []) {
    const queued = jobsByPrinter.get(p.name) || 0;
    if (p.isDefault && !p.enabled) issues.push({ level: 'warn', text: `Your default printer ${p.name} is disabled; its jobs will wait.` });
    if (p.isDefault && p.accepting === false) issues.push({ level: 'warn', text: `Your default printer ${p.name} is not accepting new jobs.` });
    if (!p.enabled && queued) issues.push({ level: 'warn', text: `${p.name} is disabled with ${queued} job(s) waiting. Enable it or move/cancel those jobs.` });
    if (p.accepting === false && queued) issues.push({ level: 'info', text: `${p.name} is not accepting new jobs (${queued} already queued).` });
    if (p.stateReasons) issues.push({ level: 'warn', text: `${p.name} reports: ${p.stateReasons}.` });
    if (!p.valid) issues.push({ level: 'info', text: `${p.name} has characters outside the safe set, so PrinterForge cannot act on it.` });
    for (const sup of p.supplies || []) {
      if (sup.level !== null && sup.level <= 15) {
        issues.push({ level: 'warn', text: `${p.name} supply "${sup.name}" is low (${sup.level}%).` });
      }
    }
    if (queued >= 20) issues.push({ level: 'info', text: `${p.name} has a long queue (${queued} jobs).` });
  }
  if (!issues.length) issues.push({ level: 'info', text: 'No printer problems detected in the current CUPS state.' });
  return issues.slice(0, 50);
}
function csvCell(v) {
  let s = cleanText(v == null ? '' : v, 500);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // spreadsheet formula-injection guard
  return `"${s.replace(/"/g, '""')}"`;
}
function buildReportCsv(report) {
  const r = report || {}; const lines = [];
  lines.push(['section', 'name', 'status', 'enabled', 'accepting', 'default', 'driver_or_user', 'device_or_size', 'detail'].map(csvCell).join(','));
  // Honesty notes ride along in CSV too: a partial or truncated report
  // must never look complete just because it is a spreadsheet.
  const notes = [];
  if (r.note) notes.push(r.note);
  if (r.printersTruncated) notes.push(`Printer list truncated: showing ${(r.printers || []).length} of ${r.printersTotal}.`);
  if (r.jobsTruncated) notes.push(`Job list truncated: showing ${(r.jobs || []).length} of ${r.jobsTotal}.`);
  if (r.outputTruncated) notes.push('A CUPS listing exceeded the safety limit and was truncated.');
  if (r.detailsTruncated) notes.push('Driver details shown for the first 64 valid printers only.');
  if (r.detailsFailed) notes.push(`Driver details could not be read for ${r.detailsFailed} printer(s).`);
  if (r.skippedJobLines) notes.push(`${r.skippedJobLines} malformed job line(s) were skipped.`);
  if (r.historyError) notes.push(`Completed-job history could not be read: ${r.historyError}`);
  else if (r.completedTruncated) {
    notes.push(`Completed-job history truncated: showing ${(r.completedJobs || []).length} of ${r.completedTotal}.`);
  }
  for (const n of notes) {
    lines.push(['note', n, '', '', '', '', '', '', ''].map(csvCell).join(','));
  }
  for (const p of r.printers || []) {
    lines.push(['printer', p.name, p.status, p.enabled ? 'yes' : 'no',
      p.accepting === null || p.accepting === undefined ? 'not reported' : p.accepting ? 'yes' : 'no',
      p.isDefault ? 'yes' : 'no', p.driver || '', p.deviceUri || '',
      [p.location || '', p.stateReasons || '',
        (p.supplies || []).map(x => `${x.name}: ${x.level === null ? 'unknown' : x.level + '%'}`).join('; ')].filter(Boolean).join(' | ')].map(csvCell).join(','));
  }
  for (const j of r.jobs || []) {
    lines.push(['queued-job', j.jobId, j.printer, '', '', '', j.user, String(j.sizeBytes), j.submitted].map(csvCell).join(','));
  }
  for (const j of r.completedJobs || []) {
    lines.push(['completed-job', j.jobId, j.printer, '', '', '', j.user, String(j.sizeBytes), j.submitted].map(csvCell).join(','));
  }
  return lines.join('\r\n') + '\r\n';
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
    lines.push('', 'Generated locally by PrinterForge from the CUPS service configured on this device.');
    return lines.join('\n') + '\n';
  }
  lines.push(`Default printer: ${r.defaultPrinter || 'none reported'}`, '');
  if (r.printersTruncated) lines.push(`Note: printer list truncated: showing ${(r.printers || []).length} of ${r.printersTotal}.`);
  if (r.jobsTruncated) lines.push(`Note: job list truncated: showing ${(r.jobs || []).length} of ${r.jobsTotal}.`);
  if (r.detailsTruncated) lines.push('Note: driver details shown for the first 64 valid printers only.');
  if (r.detailsFailed) lines.push(`Note: driver details could not be read for ${r.detailsFailed} printer(s).`);
  if (r.skippedJobLines) lines.push(`Note: ${r.skippedJobLines} malformed job line(s) were skipped.`);
  if (r.outputTruncated) lines.push('Note: a CUPS listing exceeded the safety limit and was truncated.');
  if (r.historyError) lines.push(`Note: completed-job history could not be read: ${r.historyError}`);
  else if (r.completedTruncated) {
    lines.push(`Note: completed-job history truncated: showing ${(r.completedJobs || []).length} of ${r.completedTotal} (most recent first).`);
  }
  if (r.note) lines.push(`Note: ${r.note}`);
  lines.push(`Printers: ${(r.printers || []).length}`);
  for (const p of r.printers || []) {
    lines.push(`- ${p.name}${p.isDefault ? ' (default)' : ''}: ${p.status}, ` +
      `${p.enabled ? 'enabled' : 'disabled'}, ` +
      `${p.accepting === true ? 'accepting requests' : p.accepting === false ? 'not accepting requests' : 'accepting state not reported'}`);
    if (p.driver) lines.push(`    driver/model: ${p.driver}`);
    if (p.deviceUri) lines.push(`    device: ${p.deviceUri}`);
    if (p.location) lines.push(`    location: ${p.location}`);
    if (p.sides) lines.push(`    sides: ${p.sides}`);
    for (const sup of p.supplies || []) {
      lines.push(`    supply ${sup.name}: ${sup.level === null ? 'level not reported' : sup.level + '%'}`);
    }
    if (!p.valid) lines.push('    note: name contains characters PrinterForge will not use in commands; actions are disabled for it');
  }
  lines.push('', `Queued jobs: ${(r.jobs || []).length}`);
  for (const j of r.jobs || []) {
    lines.push(`- ${j.jobId}: user ${j.user}, ${formatBytes(j.sizeBytes)}, submitted ${j.submitted}`);
  }
  if ((r.completedJobs || []).length) {
    lines.push('', `Completed jobs (recent): ${r.completedJobs.length}`);
    for (const j of r.completedJobs) {
      lines.push(`- ${j.jobId}: user ${j.user}, ${formatBytes(j.sizeBytes)}, submitted ${j.submitted}`);
    }
  }
  if ((r.diagnostics || []).length) {
    lines.push('', 'Diagnostics:');
    for (const d of r.diagnostics) lines.push(`- ${d.text}`);
  }
  lines.push('', 'Generated locally by PrinterForge from the CUPS service configured on this device. ' +
    'Device URIs are shown without credentials.');
  return lines.join('\n') + '\n';
}

module.exports = { clamp, cleanText, formatBytes,
  isPrinterName, validatePrinterName, parseJobId, validateJobId,
  ACTIONS, validateActionRequest, isPlanToken, planPreview, testPageText,
  parseLpstatPrinters, parseAccepting, parseDefaultDestination, parseDevices,
  sanitizeUri, parseJobs, parseLpoptions, parseLpRequestId,
  summarize, filterPrinters, filterJobs, sortJobs, diagnose, buildReportCsv,
  validatePrintOptions, printOptionArgs, describePrintOptions, MEDIA, SIDES,
  DEFAULT_SETTINGS, validateSettings, buildReportText };
