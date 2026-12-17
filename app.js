'use strict';
/* PrinterForge renderer by A.R.J. No Node access; narrow preload bridge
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
}
function openDrawer() {
  $('drawer').hidden = false; $('scrim').hidden = false;
  $('hamburger').setAttribute('aria-expanded', 'true');
  const active = document.querySelector('.nav-item.active') || document.querySelector('.nav-item');
  if (active) active.focus();
}
function closeDrawer() {
  $('drawer').hidden = true; $('scrim').hidden = true;
  $('hamburger').setAttribute('aria-expanded', 'false');
}
$('hamburger').addEventListener('click', () => $('drawer').hidden ? openDrawer() : closeDrawer());
$('drawerClose').addEventListener('click', () => { closeDrawer(); $('hamburger').focus(); });
$('scrim').addEventListener('click', closeDrawer);
$('backBtn').addEventListener('click', () => {
  const prev = viewStack.pop();
  if (prev) showView(prev, false);
});
document.querySelectorAll('.nav-item').forEach(b =>
  b.addEventListener('click', () => showView(b.dataset.view)));
document.querySelectorAll('[data-goto]').forEach(b =>
  b.addEventListener('click', () => showView(b.dataset.goto)));
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') { closeDrawer(); closeConfirm(); }
});

/* ---------- Confirmation modal (plan token flow) ---------- */
async function startAction(request) {
  if (busy) return;
  let plan;
  try { plan = await api.plan(request); }
  catch (e) { toast('Could not prepare that action. Nothing was done.'); return; }
  if (!plan || !plan.ok) {
    toast((plan && plan.error) || 'That action cannot run. Nothing was done.');
    refresh();
    return;
  }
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
function closeConfirm() {
  $('confirmWrap').hidden = true;
  pendingPlan = null;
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
  closeConfirm();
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
  $('statCards').innerHTML = [
    card('Printers', String(sum.printers || 0),
      `${sum.idle || 0} idle · ${sum.printing || 0} printing · ${sum.disabled || 0} disabled`),
    card('Default printer', s.defaultPrinter || '—',
      s.defaultPrinter ? 'your default destination' : 'no default reported'),
    card('Queued jobs', String(sum.jobs || 0), `${fmtBytes(sum.queuedBytes || 0)} waiting`),
    card('Accepting', `${sum.accepting || 0} / ${sum.printers || 0}`,
      `${sum.notAccepting || 0} not accepting requests`),
  ].join('');

  $('overviewBody').innerHTML = !s.available
    ? `<p>${esc(s.note || 'CUPS tools are not available.')}</p>` +
      ((s.missingTools || []).length
        ? `<p class="muted">Missing tools: ${esc(s.missingTools.join(', '))}. ` +
          'Install the cups-client package and make sure the CUPS service is running, then refresh. ' +
          'PrinterForge never installs software for you.</p>' : '')
    : (s.printers.length
      ? `<p>${esc(String(sum.printers))} printer(s), ${esc(String(sum.jobs))} queued job(s). ` +
        `Default: <strong>${esc(s.defaultPrinter || 'none reported')}</strong>. ` +
        'Open Printers for details and actions, or Job Queue to manage waiting jobs. ' +
        'Every action asks for confirmation with an exact preview first.</p>'
      : '<p>No printers are configured in CUPS on this device yet. Add one in your system ' +
        'printing settings, then refresh. PrinterForge lists and manages printers; it does not add them.</p>');

  const vis = visiblePrinters(s);
  $('printerSummary').innerHTML = vis.length
    ? vis.slice(0, 5).map(printerRow).join('')
    : '<p class="muted">No printers to show.</p>';
  $('queueSummary').innerHTML = (s.jobs || []).length
    ? s.jobs.slice(0, 5).map(jobRowSummary).join('')
    : '<p class="muted">The queue is empty. No jobs are waiting.</p>';
  $('sysLine').textContent = s.available
    ? `Updated ${new Date(s.at).toLocaleTimeString('en-US')} · local CUPS service only · no network traffic`
    : `Updated ${new Date(s.at).toLocaleTimeString('en-US')} · CUPS unavailable on this device`;

  renderPrinters(s);
  renderQueue(s);
  if (selectedPrinter) renderDetail(s);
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
  $('printerCount').textContent = s.available
    ? `${list.length} of ${(s.printers || []).length} printer(s)` : '';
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
      <dt>Queued jobs here</dt><dd>${jobsHere.length}</dd>
      ${p.valid ? '' : '<dt>Actions</dt><dd>Disabled: this name contains characters outside the safe set PrinterForge allows in commands.</dd>'}
    </dl>
    <div class="row-gap wrap">
      <button class="btn primary" id="actTest" ${dis}>Print test page…</button>
      <button class="btn ghost" id="actDefault" ${dis || p.isDefault ? 'disabled' : ''}>Make default…</button>
      ${p.enabled
        ? `<button class="btn danger" id="actDisable" ${dis}>Disable printer…</button>`
        : `<button class="btn primary" id="actEnable" ${dis}>Enable printer…</button>`}
      <button class="btn ghost" id="actQueue">View queue</button>
    </div>
    <p class="muted small">Buttons marked … open an exact preview first. Nothing runs until you confirm.</p>`;
  box.hidden = false;
  $('detailClose').addEventListener('click', () => {
    box.hidden = true; selectedPrinter = null;
  });
  const on = (id, fn) => { const el = $(id); if (el) el.addEventListener('click', fn); };
  on('actTest', () => startAction({ action: 'test-page', printer: p.name }));
  on('actDefault', () => startAction({ action: 'set-default', printer: p.name }));
  on('actEnable', () => startAction({ action: 'enable', printer: p.name }));
  on('actDisable', () => startAction({ action: 'disable', printer: p.name }));
  on('actQueue', () => showView('queue'));
}

function renderQueue(s) {
  const q = $('jobSearch').value.trim().toLowerCase();
  let list = s.jobs || [];
  if (q) {
    list = list.filter(j => j.jobId.toLowerCase().includes(q) ||
      j.printer.toLowerCase().includes(q) || String(j.user || '').toLowerCase().includes(q));
  }
  $('queueCount').textContent = s.available
    ? `${list.length} of ${(s.jobs || []).length} job(s)` : '';
  $('jobBody').innerHTML = !s.available
    ? '<tr><td colspan="6" class="muted">The queue cannot be read until the CUPS tools are available.</td></tr>'
    : list.length ? list.map(j => `<tr>
        <td class="name"><strong>${esc(j.jobId)}</strong></td>
        <td class="name">${esc(j.printer)}</td>
        <td>${esc(j.user)}</td>
        <td>${esc(fmtBytes(j.sizeBytes))}</td>
        <td class="name">${esc(j.submitted)}</td>
        <td><button class="btn danger small" data-cancel-job="${esc(j.jobId)}">Cancel job…</button></td>
      </tr>`).join('')
    : '<tr><td colspan="6" class="muted">No jobs match. The queue is empty or the search is too narrow.</td></tr>';
  document.querySelectorAll('[data-cancel-job]').forEach(b =>
    b.addEventListener('click', () =>
      startAction({ action: 'cancel-job', jobId: b.dataset.cancelJob })));
}

/* ---------- Refresh loop (single-flight, no stacked timers) ---------- */
async function refresh() {
  if (busy && lastSnap) return;
  try {
    const s = await api.snapshot();
    renderSnap(s);
  } catch (e) {
    $('overviewBody').innerHTML = '<p class="muted">Printer data could not be read. Refresh to try again.</p>';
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
  settings.intervalMs = Number($('interval').value);
  try { settings = await api.settingsSet(settings); } catch {}
  schedule();
});
$('printerSearch').addEventListener('input', () => { if (lastSnap) renderPrinters(lastSnap); });
$('jobSearch').addEventListener('input', () => { if (lastSnap) renderQueue(lastSnap); });

async function exportReport(kind) {
  try {
    const r = await api.exportReport(kind);
    if (r && r.ok) toast(`Report saved to ${r.filePath}`);
    else if (r && !r.canceled) toast(r.error || 'Export failed.');
  } catch { toast('Export failed.'); }
}
$('exportText').addEventListener('click', () => exportReport('text'));
$('exportJson').addEventListener('click', () => exportReport('json'));
$('githubBtn').addEventListener('click', () => api.openGithub());

/* ---------- Settings and guide ---------- */
function applySettings() {
  document.body.classList.toggle('reduced-motion', settings.reducedMotion);
  $('optMotion').checked = settings.reducedMotion;
  $('optDisabled').checked = settings.showDisabled;
  $('interval').value = String(settings.intervalMs);
}
$('saveSettings').addEventListener('click', async () => {
  settings.reducedMotion = $('optMotion').checked;
  settings.showDisabled = $('optDisabled').checked;
  try {
    settings = await api.settingsSet(settings);
    applySettings();
    if (lastSnap) renderSnap(lastSnap);
    $('settingsMsg').textContent = 'Settings saved on this device.';
  } catch {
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
  if (pendingPlan || !$('confirmWrap').hidden)
    details.push('A previewed printer action has not been confirmed; exiting cancels it and changes nothing.');
  if ($('optMotion').checked !== !!settings.reducedMotion ||
      $('optDisabled').checked !== !!settings.showDisabled)
    details.push('Settings changes have not been saved.');
  return { dirty: details.length > 0 && !busy, running: busy, detail: details.join(' ') };
};
