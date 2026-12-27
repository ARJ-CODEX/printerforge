'use strict';
/* PrinterForge renderer — A.R.J. No Node access; narrow preload bridge
   only. All system-supplied strings are escaped before insertion.
   Mutations go through the plan-token confirmation modal: nothing runs
   from a single click. */
const $ = id => document.getElementById(id);
const api = window.printerForge;
let settings = { intervalMs: 5000, reducedMotion: false, showDisabled: true };
let timer = null, paused = false, busy = false;
let lastSnap = null, selectedPrinter = null;
let currentView = 'overview';
const viewStack = [];
let pendingPlan = null; // {token, preview}
let planBusy = false, planCancelled = false, exportBusy = false;
let refreshSeq = 0, refreshing = false, refreshAgain = false;
let confirmOpener = null;
const moveTargets = new Map(); // jobId -> chosen destination, survives refresh
let historyLoaded = false;

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function fmtBytes(n) {
  if (!Number.isFinite(n) || n < 0) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']; let v = n, i = 0;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v >= 100 || i === 0 ? v.toFixed(0) : v.toFixed(1)} ${u[i]}`;
}
let toastTimer = null;
function toast(msg) {
  const t = $('toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 5200);
}

/* ---------- Navigation: hamburger drawer, Back stack, Close ---------- */
function showView(name, push = true) {
  if (push && name !== currentView) viewStack.push(currentView);
  currentView = name;
  document.querySelectorAll('.view').forEach(v => { v.hidden = v.id !== 'view-' + name; });
  document.querySelectorAll('.nav-item').forEach(b =>
    b.classList.toggle('active', b.dataset.view === name));
  $('backBtn').disabled = viewStack.length === 0;
  closeDrawer();
  if (name === 'queue' && !historyLoaded && typeof loadHistory === 'function') loadHistory();
}
function openDrawer() {
  $('drawer').hidden = false; $('scrim').hidden = false;
  document.body.classList.add('drawer-open');
  $('hamburger').setAttribute('aria-expanded', 'true');
  const active = document.querySelector('.nav-item.active') || document.querySelector('.nav-item');
  if (active) active.focus();
}
function closeDrawer() {
  $('drawer').hidden = true; $('scrim').hidden = true;
  document.body.classList.remove('drawer-open');
  $('hamburger').setAttribute('aria-expanded', 'false');
}
$('hamburger').addEventListener('click', () => $('drawer').hidden ? openDrawer() : closeDrawer());
$('drawerClose').addEventListener('click', () => { closeDrawer(); $('hamburger').focus(); });
$('scrim').addEventListener('click', () => { closeDrawer(); $('hamburger').focus(); });
$('backBtn').addEventListener('click', () => {
  if (!$('confirmWrap').hidden) { closeConfirm(); toast('Cancelled. Nothing was done.'); return; }
  if (!$('drawer').hidden) { closeDrawer(); return; }
  const prev = viewStack.pop();
  if (prev) showView(prev, false);
});
document.querySelectorAll('.nav-item').forEach(b =>
  b.addEventListener('click', () => showView(b.dataset.view)));
document.querySelectorAll('[data-goto]').forEach(b =>
  b.addEventListener('click', () => showView(b.dataset.goto)));
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    if (planBusy) planCancelled = true;
    if (!$('drawer').hidden) { closeDrawer(); $('hamburger').focus(); }
    if (!$('confirmWrap').hidden) { closeConfirm(); toast('Cancelled. Nothing was done.'); }
  }
  if (e.key === 'Tab' && !$('confirmWrap').hidden) {
    const btns = [$('confirmCancel'), $('confirmOk')];
    const i = btns.indexOf(document.activeElement);
    e.preventDefault();
    btns[(i + (e.shiftKey ? btns.length - 1 : 1)) % btns.length].focus();
  }
});

document.querySelectorAll('.arj-links a').forEach(a =>
  a.addEventListener('click', e => {
    e.preventDefault();
    if (api.openLink) api.openLink(a.href).catch(() => toast('That link could not be opened.'));
  }));

/* ---------- Confirmation modal (plan token flow) ---------- */
async function startAction(request) {
  if (busy || planBusy || pendingPlan) return;
  planBusy = true; planCancelled = false;
  confirmOpener = document.activeElement;
  let plan;
  try { plan = await api.plan(request); }
  catch (e) { planBusy = false; toast('Could not prepare that action. Nothing was done.'); return; }
  planBusy = false;
  if (planCancelled) {
    // Destroy the just-created token too, or cancelled previews pile
    // up against the outstanding-plan cap (same as print-a-file).
    if (plan && plan.ok && api.cancelPlan) api.cancelPlan(plan.token).catch(() => {});
    toast('Cancelled. Nothing was done.'); return;
  }
  if (!plan || !plan.ok) {
    toast((plan && plan.error) || 'That action cannot run. Nothing was done.');
    refresh();
    return;
  }
  showPlan(plan);
}
function showPlan(plan) {
  pendingPlan = plan;
  $('confirmTitle').textContent = plan.preview.title;
  $('confirmBody').textContent = plan.preview.description;
  $('confirmCommand').textContent = plan.preview.command;
  const warn = $('confirmWarning');
  warn.textContent = plan.preview.warning || '';
  warn.hidden = !plan.preview.warning;
  $('confirmWrap').hidden = false;
  $('confirmCancel').focus();
}
function closeConfirm(cancelToken = true) {
  $('confirmWrap').hidden = true;
  // Cancelling the preview also destroys its single-use token in the
  // main process, so cancelled previews cannot pile up or be replayed.
  if (cancelToken && pendingPlan && api.cancelPlan) {
    api.cancelPlan(pendingPlan.token).catch(() => {});
  }
  pendingPlan = null;
  if (confirmOpener && document.contains(confirmOpener)) confirmOpener.focus();
  confirmOpener = null;
}
$('confirmCancel').addEventListener('click', () => {
  closeConfirm();
  toast('Cancelled. Nothing was done.');
});
$('confirmWrap').addEventListener('click', e => {
  if (e.target === $('confirmWrap')) { closeConfirm(); toast('Cancelled. Nothing was done.'); }
});
$('confirmOk').addEventListener('click', async () => {
  if (!pendingPlan || busy) return;
  const token = pendingPlan.token;
  closeConfirm(false);
  busy = true;
  try {
    const r = await api.execute(token, true);
    if (r && r.ok) toast(r.jobId ? `${r.message} Job ${r.jobId}.` : r.message);
    else toast((r && r.error) || 'The action did not complete.');
  } catch (e) {
    toast('The action did not complete. Refresh to see the current state.');
  } finally {
    busy = false;
    refresh();
  }
});

/* ---------- Rendering ---------- */
function card(label, value, sub) {
  return `<div class="card"><div class="label">${esc(label)}</div><div class="value">${esc(value)}</div>` +
    `<div class="sub">${esc(sub)}</div></div>`;
}
function statusPill(p) {
  const cls = p.status === 'idle' ? 'up' : p.status === 'printing' ? 'mine' : 'down';
  return `<span class="pill ${cls}">${esc(p.status)}</span>`;
}
function acceptingText(p) {
  return p.accepting === true ? 'accepting requests'
    : p.accepting === false ? 'not accepting requests' : 'accepting state not reported';
}
function visiblePrinters(s) {
  return (s.printers || []).filter(p => settings.showDisabled || p.enabled);
}
function printerRow(p) {
  return `<div class="list-row"><div class="grow"><strong>${esc(p.name)}</strong>` +
    `${p.isDefault ? ' <span class="pill mine">default</span>' : ''} ${statusPill(p)}` +
    `<div class="muted small">${esc(p.driver || 'driver/model not reported')} · ${esc(acceptingText(p))}</div></div>` +
    `<span class="muted small">${p.enabled ? 'enabled' : 'disabled'}</span></div>`;
}
function jobRowSummary(j) {
  return `<div class="list-row"><div class="grow"><strong>${esc(j.jobId)}</strong>` +
    `<div class="muted small">user ${esc(j.user)} · ${esc(fmtBytes(j.sizeBytes))} · ${esc(j.submitted)}</div></div></div>`;
}

function renderSnap(s) {
  lastSnap = s;
  const ae = document.activeElement;
  const focusKey = ae && ae.dataset
    ? (ae.dataset.printer ? `[data-printer="${CSS.escape(ae.dataset.printer)}"]`
      : ae.dataset.cancelJob ? `[data-cancel-job="${CSS.escape(ae.dataset.cancelJob)}"]`
      : ae.dataset.moveTarget ? `[data-move-target="${CSS.escape(ae.dataset.moveTarget)}"]`
      : ae.dataset.moveJob ? `[data-move-job="${CSS.escape(ae.dataset.moveJob)}"]`
      : ae.id && ['actTest', 'actDefault', 'actEnable', 'actDisable', 'actQueue', 'detailClose', 'actAccept', 'actReject', 'actCancelAll', 'actOptions', 'optMedia', 'optSides'].includes(ae.id)
        ? '#' + ae.id : null)
    : null;
  $('subtitle').textContent = `${s.hostname} · printer manager`;
  $('sourceNote').textContent = s.available ? 'CUPS client tools' : 'CUPS tools unavailable';
  const banner = $('alertBanner');
  if (!s.available) {
    banner.textContent = s.note || 'CUPS printing tools are not available on this device.';
    banner.hidden = false;
  } else if (s.note) {
    banner.textContent = s.note;
    banner.hidden = false;
  } else banner.hidden = true;

  const sum = s.summary || {};
  const q = s.queryOk || {};
  // Unknown is shown as unknown, never as a fake zero.
  $('statCards').innerHTML = !s.available ? [
    card('Printers', '—', 'CUPS unavailable'),
    card('Default printer', '—', 'CUPS unavailable'),
    card('Queued jobs', '—', 'CUPS unavailable'),
    card('Accepting', '—', 'CUPS unavailable'),
  ].join('') : [
    card('Printers', q.printers === false ? '—' : String(sum.printers || 0),
      q.printers === false ? 'printer list could not be read'
        : `${sum.idle || 0} idle · ${sum.printing || 0} printing · ${sum.disabled || 0} disabled`),
    card('Default printer', q.default === false ? '—' : (s.defaultPrinter || '—'),
      q.default === false ? 'default could not be read'
        : s.defaultPrinter ? 'your default destination' : 'no default reported'),
    card('Queued jobs', q.jobs === false ? '—' : String(sum.jobs || 0),
      q.jobs === false ? 'queue could not be read' : `${fmtBytes(sum.queuedBytes || 0)} waiting`),
    card('Accepting', q.accepting === false ? '—' : `${sum.accepting || 0} / ${sum.printers || 0}`,
      q.accepting === false ? 'accepting state could not be read'
        : `${sum.notAccepting || 0} not accepting requests`),
  ].join('');
  renderDiagnostics(s);

  $('overviewBody').innerHTML = !s.available
    ? `<p>${esc(s.note || 'CUPS tools are not available.')}</p>` +
      ((s.missingTools || []).length
        ? `<p class="muted">Missing tools: ${esc(s.missingTools.join(', '))}. ` +
          'Install the cups-client package and make sure the CUPS service is running, then refresh. ' +
          'PrinterForge never installs software for you.</p>' : '')
    : (s.printers.length
      ? `<p>${q.printers === false ? 'Printer count unknown' : `${esc(String(sum.printers))} printer(s)`}, ` +
        `${q.jobs === false ? 'queued jobs unknown (queue could not be read)' : `${esc(String(sum.jobs))} queued job(s)`}. ` +
        `Default: <strong>${q.default === false ? 'could not be read' : esc(s.defaultPrinter || 'none reported')}</strong>. ` +
        'Open Printers for details and actions, or Job Queue to manage waiting jobs. ' +
        'Every action asks for confirmation with an exact preview first.</p>'
      : '<p>No printers are configured in CUPS on this device yet. Add one in your system ' +
        'printing settings, then refresh. PrinterForge lists and manages printers; it does not add them.</p>');

  const vis = visiblePrinters(s);
  $('printerSummary').innerHTML = !s.available
    ? '<p class="muted">Printers cannot be listed until the CUPS tools are available.</p>'
    : vis.length
    ? vis.slice(0, 5).map(printerRow).join('') +
      (vis.length > 5 ? `<p class="muted small">Showing 5 of ${vis.length} printers.</p>` : '')
    : '<p class="muted">No printers to show.</p>';
  $('queueSummary').innerHTML = !s.available || q.jobs === false
    ? '<p class="muted">The queue could not be read, so waiting jobs are unknown.</p>'
    : (s.jobs || []).length
    ? s.jobs.slice(0, 5).map(jobRowSummary).join('') +
      (s.jobs.length > 5 ? `<p class="muted small">Showing 5 of ${s.jobs.length} jobs.</p>` : '')
    : '<p class="muted">The queue is empty. No jobs are waiting.</p>';
  syncPrinterSelects(s);
  $('sysLine').textContent = s.available
    ? `Updated ${new Date(s.at).toLocaleTimeString('en-US')} · CUPS service configured on this device · no telemetry`
    : `Updated ${new Date(s.at).toLocaleTimeString('en-US')} · CUPS unavailable on this device`;

  // Skip rebuilding the interactive lists when nothing they show has
  // changed: a rebuild every refresh would close open dropdowns, drop
  // focus, and reset scroll inside the detail panel.
  const listSig = JSON.stringify([s.available, s.queryOk, s.printers, s.jobs,
    settings.showDisabled, selectedPrinter]);
  if (listSig !== renderSnap.lastListSig) {
    renderSnap.lastListSig = listSig;
    renderPrinters(s);
    renderQueue(s);
    if (selectedPrinter) renderDetail(s);
  }
  if (focusKey && document.activeElement === document.body) {
    const el = document.querySelector(focusKey);
    if (el && !el.disabled) el.focus();
  }
}

function renderDiagnostics(s) {
  const box = $('diagnostics'); if (!box) return;
  if (!s.available) {
    box.innerHTML = '<div class="diag-row"><span class="pill down">check</span>' +
      '<span>Printing cannot be checked: the CUPS tools or service are unavailable on this device.</span></div>';
    return;
  }
  const q = s.queryOk || {}; const issues = [];
  if (q.jobs === false) issues.push(['check', 'The job queue could not be read, so queued jobs are unknown (not zero).']);
  if (q.accepting === false) issues.push(['check', 'Accepting-requests state could not be read.']);
  if (q.default === false) issues.push(['check', 'The default printer could not be read.']);
  const byPrinter = new Map();
  for (const j of s.jobs || []) byPrinter.set(j.printer, (byPrinter.get(j.printer) || 0) + 1);
  if (!s.defaultPrinter && q.default !== false && (s.printers || []).length) {
    issues.push(['info', 'No default printer is reported. Set one so apps print to the right place.']);
  }
  if (s.defaultPrinter && q.printers !== false && !s.printersTruncated &&
      (s.printers || []).length &&
      !(s.printers || []).some(p => p.name === s.defaultPrinter)) {
    issues.push(['check', `The reported default printer ${s.defaultPrinter} is not in the printer list; apps may fail to print until a listed printer is made default.`]);
  }
  for (const p of s.printers || []) {
    const queued = byPrinter.get(p.name) || 0;
    if (p.isDefault && !p.enabled) issues.push(['check', `Your default printer ${p.name} is disabled; its jobs will wait.`]);
    if (p.isDefault && p.accepting === false) issues.push(['check', `Your default printer ${p.name} is not accepting new jobs.`]);
    if (!p.enabled && queued) issues.push(['check', `${p.name} is disabled with ${queued} job(s) waiting. Enable it, or move or cancel those jobs.`]);
    if (p.accepting === false && queued) issues.push(['info', `${p.name} is not accepting new jobs (${queued} already queued).`]);
    if (p.stateReasons) issues.push(['check', `${p.name} reports: ${p.stateReasons}.`]);
    if (!p.valid) issues.push(['info', `${p.name} has characters outside the safe set, so PrinterForge cannot act on it.`]);
    for (const sup of p.supplies || []) {
      if (sup.level !== null && sup.level <= 15) issues.push(['check', `${p.name} supply "${sup.name}" is low (${sup.level}%).`]);
    }
    if (queued >= 20) issues.push(['info', `${p.name} has a long queue (${queued} jobs).`]);
  }
  box.innerHTML = (issues.length ? issues.slice(0, 50)
    : [['info', 'No printer problems detected in the current CUPS state.']])
    .map(([level, text]) => `<div class="diag-row"><span class="pill ${level === 'check' ? 'down' : 'mine'}">${level}</span><span>${esc(text)}</span></div>`).join('');
}
const selectSigs = new Map();
function syncPrinterSelects(s) {
  // Rebuilding a <select> on every refresh closes an open dropdown and
  // drops focus; only rebuild when the option list actually changed.
  const valid = (s.printers || []).filter(p => p.valid);
  const pf = $('pfPrinter');
  if (pf) {
    const sig = valid.map(p => p.name + (p.isDefault ? '*' : '')).join('\n');
    if (selectSigs.get('pfPrinter') !== sig) {
      selectSigs.set('pfPrinter', sig);
      const cur = pf.value;
      pf.innerHTML = valid.length
        ? valid.map(p => `<option value="${esc(p.name)}">${esc(p.name)}${p.isDefault ? ' (default)' : ''}</option>`).join('')
        : '<option value="">No printers available</option>';
      pf.value = valid.some(p => p.name === cur) ? cur
        : (valid.find(p => p.isDefault) || valid[0] || {}).name || '';
    }
  }
  const filter = $('jobPrinterFilter');
  if (filter) {
    const names = [...new Set((s.printers || []).map(p => p.name))];
    const sig = names.join('\n');
    if (selectSigs.get('jobPrinterFilter') !== sig) {
      selectSigs.set('jobPrinterFilter', sig);
      const cur = filter.value;
      filter.innerHTML = '<option value="">All printers</option>' +
        names.map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
      filter.value = names.includes(cur) ? cur : '';
    }
  }
}

function renderPrinters(s) {
  const q = $('printerSearch').value.trim().toLowerCase();
  let list = visiblePrinters(s);
  if (q) {
    list = list.filter(p => p.name.toLowerCase().includes(q) ||
      String(p.driver || '').toLowerCase().includes(q) ||
      String(p.status || '').includes(q) ||
      String(p.deviceUri || '').toLowerCase().includes(q));
  }
  $('printerCount').textContent = !s.available ? ''
    : (s.queryOk && s.queryOk.printers === false)
      ? 'printer list could not be read completely'
      : `${list.length} of ${(s.printers || []).length} printer(s)`;
  $('printerList').innerHTML = !s.available
    ? '<p class="muted">Printers cannot be listed until the CUPS tools are available.</p>'
    : list.length ? list.map(p => `
      <button class="iface-card" data-printer="${esc(p.name)}" aria-label="Printer ${esc(p.name)} details">
        <span class="head"><span class="name">${esc(p.name)}</span>
        <span>${p.isDefault ? '<span class="pill mine">default</span> ' : ''}${statusPill(p)}
        <span class="pill ${p.enabled ? 'up' : 'down'}">${p.enabled ? 'enabled' : 'disabled'}</span></span></span>
        <span class="muted small">${esc(p.driver || 'driver/model not reported')} · ${esc(acceptingText(p))}` +
        `${p.currentJob ? ` · now printing ${esc(p.currentJob)}` : ''}` +
        `${p.valid ? '' : ' · actions disabled: name outside the safe character set'}</span>
        ${p.deviceUri ? `<span class="addr">${esc(p.deviceUri)}</span>` : ''}
      </button>`).join('')
    : '<p class="muted">No printers match. Clear the search or add a printer in your system printing settings.</p>';
  document.querySelectorAll('[data-printer]').forEach(b =>
    b.addEventListener('click', () => {
      selectedPrinter = b.dataset.printer;
      renderDetail(lastSnap);
      $('printerDetail').scrollIntoView({ block: 'nearest' });
    }));
}

function renderDetail(s) {
  const box = $('printerDetail');
  const prevMedia = $('optMedia') ? $('optMedia').value : '';
  const prevSides = $('optSides') ? $('optSides').value : '';
  const p = s && (s.printers || []).find(x => x.name === selectedPrinter);
  if (!p) { box.hidden = true; selectedPrinter = null; return; }
  const jobsHere = (s.jobs || []).filter(j => j.printer === p.name);
  const dis = p.valid ? '' : 'disabled';
  box.innerHTML = `
    <div class="detail-head"><h2>${esc(p.name)}</h2>
      <button class="btn ghost small" id="detailClose">Close</button></div>
    <dl class="kv">
      <dt>Status</dt><dd>${esc(p.status)}${p.currentJob ? ` (job ${esc(p.currentJob)})` : ''}</dd>
      <dt>Enabled</dt><dd>${p.enabled ? 'yes' : 'no'}</dd>
      <dt>Accepting requests</dt><dd>${p.accepting === null ? 'not reported' : p.accepting ? 'yes' : 'no'}</dd>
      <dt>Default printer</dt><dd>${p.isDefault ? 'yes — your default destination' : 'no'}</dd>
      <dt>Driver / model</dt><dd>${esc(p.driver || 'not reported')}</dd>
      <dt>Device address</dt><dd class="addr">${esc(p.deviceUri || 'not reported')}</dd>
      ${p.info ? `<dt>Description</dt><dd>${esc(p.info)}</dd>` : ''}
      ${p.location ? `<dt>Location</dt><dd>${esc(p.location)}</dd>` : ''}
      ${p.shared !== null && p.shared !== undefined ? `<dt>Shared</dt><dd>${p.shared ? 'yes' : 'no'}</dd>` : ''}
      ${p.stateReasons ? `<dt>State reasons</dt><dd>${esc(p.stateReasons)}</dd>` : ''}
      ${p.media ? `<dt>Media</dt><dd>${esc(p.media)}</dd>` : ''}
      ${p.sides ? `<dt>Sides</dt><dd>${esc(p.sides)}</dd>` : ''}
      ${(p.supplies || []).length ? `<dt>Supplies</dt><dd>${p.supplies.map(sup =>
        `<span class="supply-row"><span>${esc(sup.name)}</span>` +
        (sup.level === null ? '<span class="muted">level not reported</span>'
          : `<span class="supply-bar${sup.level <= 15 ? ' low' : ''}"><i data-level="${sup.level}"></i></span><span>${sup.level}%</span>`) +
        '</span>').join('')}</dd>` : ''}
      <dt>Queued jobs here</dt><dd>${s.queryOk && s.queryOk.jobs === false ? 'unknown (queue could not be read)' : jobsHere.length}</dd>
      ${p.valid ? '' : '<dt>Actions</dt><dd>Disabled: this name contains characters outside the safe set PrinterForge allows in commands.</dd>'}
    </dl>
    <div class="row-gap wrap">
      <button class="btn primary" id="actTest" ${dis}>Print test page…</button>
      <button class="btn ghost" id="actDefault" ${dis || p.isDefault ? 'disabled' : ''}>Make default…</button>
      ${p.enabled
        ? `<button class="btn danger" id="actDisable" ${dis}>Disable printer…</button>`
        : `<button class="btn primary" id="actEnable" ${dis}>Enable printer…</button>`}
      <button class="btn ghost" id="actQueue">View queue</button>
      ${p.accepting === false
        ? `<button class="btn ghost" id="actAccept" ${dis}>Accept new jobs…</button>`
        : `<button class="btn ghost" id="actReject" ${dis}>Reject new jobs…</button>`}
      ${jobsHere.length ? `<button class="btn danger" id="actCancelAll" ${dis}>Cancel all ${jobsHere.length} job(s) here…</button>` : ''}
    </div>
    <div class="row-gap wrap">
      <label>Default paper <select id="optMedia" aria-label="Default paper size">
        <option value="">Keep current</option><option>A4</option><option>A5</option>
        <option>Letter</option><option>Legal</option><option>Executive</option></select></label>
      <label>Default sides <select id="optSides" aria-label="Default sides">
        <option value="">Keep current</option><option value="one-sided">Single-sided</option>
        <option value="two-sided-long-edge">Duplex, long edge</option>
        <option value="two-sided-short-edge">Duplex, short edge</option></select></label>
      <button class="btn ghost" id="actOptions" ${dis}>Save default options…</button>
    </div>
    <p class="muted small">Buttons marked … open an exact preview first. Nothing runs until you confirm.</p>`;
  box.hidden = false;
  box.querySelectorAll('.supply-bar > i').forEach(el => { el.style.width = el.dataset.level + '%'; });
  if ($('optMedia')) $('optMedia').value = prevMedia;
  if ($('optSides')) $('optSides').value = prevSides;
  $('detailClose').addEventListener('click', () => {
    box.hidden = true; selectedPrinter = null;
  });
  const on = (id, fn) => { const el = $(id); if (el) el.addEventListener('click', fn); };
  on('actTest', () => startAction({ action: 'test-page', printer: p.name }));
  on('actDefault', () => startAction({ action: 'set-default', printer: p.name }));
  on('actEnable', () => startAction({ action: 'enable', printer: p.name }));
  on('actDisable', () => startAction({ action: 'disable', printer: p.name }));
  on('actQueue', () => showView('queue'));
  on('actAccept', () => startAction({ action: 'accept', printer: p.name }));
  on('actReject', () => startAction({ action: 'reject', printer: p.name }));
  on('actCancelAll', () => startAction({ action: 'cancel-all', printer: p.name }));
  on('actOptions', () => {
    const media = $('optMedia').value; const sides = $('optSides').value;
    if (!media && !sides) { toast('Choose a paper size and/or a sides setting first.'); return; }
    startAction({ action: 'set-options', printer: p.name, media, sides });
  });
}

function renderQueue(s) {
  const q = $('jobSearch').value.trim().toLowerCase();
  let list = (s.jobs || []).slice();
  const onlyPrinter = $('jobPrinterFilter') ? $('jobPrinterFilter').value : '';
  if (onlyPrinter) list = list.filter(j => j.printer === onlyPrinter);
  if (q) {
    list = list.filter(j => j.jobId.toLowerCase().includes(q) ||
      j.printer.toLowerCase().includes(q) || String(j.user || '').toLowerCase().includes(q));
  }
  const sortMode = $('jobSort') ? $('jobSort').value : 'printer';
  if (sortMode === 'size-desc') list.sort((a, b) => b.sizeBytes - a.sizeBytes || a.jobId.localeCompare(b.jobId));
  else if (sortMode === 'size-asc') list.sort((a, b) => a.sizeBytes - b.sizeBytes || a.jobId.localeCompare(b.jobId));
  else if (sortMode === 'user') list.sort((a, b) => String(a.user).localeCompare(String(b.user)) || a.jobId.localeCompare(b.jobId));
  const destinations = (s.printers || []).filter(p => p.valid);
  $('queueCount').textContent = !s.available ? ''
    : (s.queryOk && s.queryOk.jobs === false)
      ? 'queue could not be read'
      : `${list.length} of ${(s.jobs || []).length} job(s)`;
  $('jobBody').innerHTML = !s.available || (s.queryOk && s.queryOk.jobs === false)
    ? '<tr><td colspan="6" class="muted">The queue could not be read, so waiting jobs are unknown (not zero).</td></tr>'
    : list.length ? list.map(j => `<tr>
        <td class="name"><strong>${esc(j.jobId)}</strong></td>
        <td class="name">${esc(j.printer)}</td>
        <td class="name">${esc(j.user)}</td>
        <td>${esc(fmtBytes(j.sizeBytes))}</td>
        <td class="name">${esc(j.submitted)}</td>
        <td><div class="move-cell">
          <button class="btn danger small" data-cancel-job="${esc(j.jobId)}">Cancel job…</button>
          ${destinations.some(p => p.name !== j.printer) ? `<select id="move-${esc(j.jobId)}" data-move-target="${esc(j.jobId)}" aria-label="Move ${esc(j.jobId)} to printer">
            ${destinations.filter(p => p.name !== j.printer).map(p =>
              `<option value="${esc(p.name)}"${moveTargets.get(j.jobId) === p.name ? ' selected' : ''}>${esc(p.name)}</option>`).join('')}
          </select>
          <button class="btn ghost small" data-move-job="${esc(j.jobId)}">Move…</button>` : ''}
        </div></td>
      </tr>`).join('')
    : '<tr><td colspan="6" class="muted">No jobs match. The queue is empty or the search is too narrow.</td></tr>';
  document.querySelectorAll('[data-cancel-job]').forEach(b =>
    b.addEventListener('click', () =>
      startAction({ action: 'cancel-job', jobId: b.dataset.cancelJob })));
  document.querySelectorAll('[data-move-target]').forEach(sel =>
    sel.addEventListener('change', () => moveTargets.set(sel.dataset.moveTarget, sel.value)));
  document.querySelectorAll('[data-move-job]').forEach(b =>
    b.addEventListener('click', () => {
      const sel = document.querySelector(`[data-move-target="${CSS.escape(b.dataset.moveJob)}"]`);
      if (!sel || !sel.value) { toast('Choose a destination printer first.'); return; }
      startAction({ action: 'move-job', jobId: b.dataset.moveJob, targetPrinter: sel.value });
    }));
}

/* ---------- Refresh loop (single-flight, no stacked timers) ---------- */
async function refresh() {
  if (busy && lastSnap) return;
  if (refreshing) { refreshAgain = true; return; }
  refreshing = true;
  const seq = ++refreshSeq;
  try {
    const s = await api.snapshot();
    if (seq === refreshSeq) renderSnap(s);
  } catch (e) {
    if (seq === refreshSeq) {
      $('overviewBody').innerHTML = '<p class="muted">Printer data could not be read. Refresh to try again.</p>';
    }
  } finally {
    refreshing = false;
    if (refreshAgain) { refreshAgain = false; refresh(); }
  }
}
function schedule() {
  clearTimeout(timer);
  if (paused) return;
  timer = setTimeout(async () => { await refresh(); schedule(); }, settings.intervalMs);
}
$('pauseBtn').addEventListener('click', () => {
  paused = !paused;
  $('pauseBtn').textContent = paused ? 'Resume' : 'Pause';
  $('pauseBtn').setAttribute('aria-pressed', String(paused));
  $('liveDot').classList.toggle('paused', paused);
  if (paused) clearTimeout(timer); else { refresh(); schedule(); }
});
$('refreshBtn').addEventListener('click', refresh);
$('refreshQueue').addEventListener('click', refresh);
$('interval').addEventListener('change', async () => {
  const next = { ...settings, intervalMs: Number($('interval').value) };
  try { settings = await api.settingsSet(next); }
  catch {
    $('interval').value = String(settings.intervalMs);
    toast('Refresh interval could not be saved.');
  }
  schedule();
});
$('printerSearch').addEventListener('input', () => { if (lastSnap) renderPrinters(lastSnap); });
$('jobSearch').addEventListener('input', () => { if (lastSnap) renderQueue(lastSnap); });
$('jobSort').addEventListener('change', () => { if (lastSnap) renderQueue(lastSnap); });
$('jobPrinterFilter').addEventListener('change', () => { if (lastSnap) renderQueue(lastSnap); });

async function exportReport(kind) {
  if (exportBusy) return;
  exportBusy = true;
  try {
    const r = await api.exportReport(kind);
    if (r && r.ok) toast(`Report saved to ${r.filePath}`);
    else if (r && !r.canceled) toast(r.error || 'Export failed.');
  } catch { toast('Export failed.'); }
  finally { exportBusy = false; }
}
$('exportText').addEventListener('click', () => exportReport('text'));
$('exportJson').addEventListener('click', () => exportReport('json'));
$('exportCsv').addEventListener('click', () => exportReport('csv'));
$('githubBtn').addEventListener('click', () =>
  (api.openLink ? api.openLink('https://github.com/ARJ-CODEX') : api.openGithub())
    .catch(() => toast('That link could not be opened.')));

/* ---------- Print a file + completed-job history ---------- */
$('printFileBtn').addEventListener('click', async () => {
  if (busy || planBusy || pendingPlan) return;
  const printer = $('pfPrinter').value;
  if (!printer) { toast('No printer is available to print to.'); return; }
  planBusy = true; planCancelled = false;
  confirmOpener = document.activeElement;
  let plan;
  try {
    plan = await api.printFilePlan({ printer,
      copies: Number($('pfCopies').value), sides: $('pfSides').value,
      media: $('pfMedia').value, orientation: $('pfOrientation').value,
      pageRanges: $('pfPages').value.trim() });
  } catch { planBusy = false; toast('Could not prepare printing. Nothing was printed.'); return; }
  planBusy = false;
  if (planCancelled) {
    if (plan && plan.ok && api.cancelPlan) api.cancelPlan(plan.token).catch(() => {});
    toast('Cancelled. Nothing was printed.'); return;
  }
  if (!plan || !plan.ok) {
    if (!plan || !plan.canceled) toast((plan && plan.error) || 'That file cannot be printed. Nothing was printed.');
    return;
  }
  showPlan(plan);
});
let historySeq = 0;
async function loadHistory() {
  const box = $('historyBody');
  const seq = ++historySeq;
  box.innerHTML = '<p class="muted">Loading completed jobs…</p>';
  try {
    const h = await api.history();
    if (seq !== historySeq) return; // a newer load superseded this one
    if (!h || !h.ok) {
      // Not marked loaded: opening the queue again retries instead of
      // caching a failure forever.
      box.innerHTML = `<p class="muted">${esc((h && h.error) || 'Completed jobs could not be read.')}</p>`;
      return;
    }
    historyLoaded = true;
    box.innerHTML = h.jobs.length
      ? h.jobs.slice(0, 50).map(jobRowSummary).join('') +
        `<p class="muted small">Showing ${Math.min(50, h.jobs.length)} of ${h.total} completed job(s)` +
        `${h.truncated ? ' (list truncated)' : ''}. History is read from the printing service on request.</p>`
      : '<p class="muted">No completed jobs are reported by the printing service.</p>';
  } catch {
    if (seq === historySeq) {
      box.innerHTML = '<p class="muted">Completed jobs could not be read.</p>';
    }
  }
}
$('historyBtn').addEventListener('click', loadHistory);

/* ---------- Settings and guide ---------- */
function applySettings() {
  document.body.classList.toggle('reduced-motion', settings.reducedMotion);
  $('optMotion').checked = settings.reducedMotion;
  $('optDisabled').checked = settings.showDisabled;
  $('interval').value = String(settings.intervalMs);
}
$('saveSettings').addEventListener('click', async () => {
  const next = { ...settings, reducedMotion: $('optMotion').checked,
    showDisabled: $('optDisabled').checked };
  try {
    settings = await api.settingsSet(next);
    applySettings();
    if (lastSnap) renderSnap(lastSnap);
    $('settingsMsg').textContent = 'Settings saved on this device.';
  } catch {
    applySettings(); // roll the controls back to the saved values
    $('settingsMsg').textContent = 'Settings could not be saved.';
  }
});
$('guideBody').innerHTML = (window.PRINTERFORGE_GUIDE || []).map(([title, body]) =>
  `<div class="guide-item"><h3>${esc(title)}</h3><p>${esc(body)}</p></div>`).join('');

(async () => {
  try { settings = await api.settingsGet(); } catch {}
  applySettings();
  showView('overview', false);
  await refresh();
  schedule();
})();
window.addEventListener('beforeunload', () => clearTimeout(timer));

/* Back/close law (2026-12-17): report unsaved/running state to the
   main process, which asks Stay/Exit before the window closes. */
window.__arjCloseState = () => {
  const details = [];
  if (busy) details.push('A printer action is still running and will be stopped.');
  if (planBusy) details.push('An action preview (or the file chooser) is still being prepared; exiting cancels it and changes nothing.');
  if (exportBusy) details.push('A report export is still in progress and will be interrupted.');
  if (pendingPlan || !$('confirmWrap').hidden)
    details.push('A previewed printer action has not been confirmed; exiting cancels it and changes nothing.');
  if ($('optMotion').checked !== !!settings.reducedMotion ||
      $('optDisabled').checked !== !!settings.showDisabled)
    details.push('Settings changes have not been saved.');
  const pfDirty = Number($('pfCopies').value) !== 1 || $('pfSides').value ||
    $('pfMedia').value || $('pfOrientation').value || $('pfPages').value.trim();
  if (pfDirty) details.push('Print-a-file options have been entered but not used yet.');
  const optDirty = ($('optMedia') && $('optMedia').value) ||
    ($('optSides') && $('optSides').value);
  if (optDirty) details.push('Default paper/sides choices have not been saved.');
  const running = busy || planBusy || exportBusy;
  return { dirty: details.length > 0 && !running, running, detail: details.join(' ') };
};
