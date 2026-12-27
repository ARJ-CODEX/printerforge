'use strict';
/* PrinterForge UI smoke — A.R.J: renders every view at desktop/tablet/
   phone sizes with hostile seeded data, checks horizontal overflow
   (including at large font size), navigation with Back/Close, the
   plan-token confirmation modal (confirm and cancel paths), search,
   XSS escaping, reduced motion, and animation frame budget.
   Run: xvfb-run -a npx electron tools/ui-smoke.js */
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');

const sleep = ms => new Promise(r => setTimeout(r, ms));
let failures = 0, checks = 0;
function check(name, cond, detail = '') {
  checks++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
  if (!cond) failures++;
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1180, height: 840, show: true,
    webPreferences: {
      preload: path.join(__dirname, 'ui-stub-preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true,
    },
  });
  await win.loadFile(path.join(__dirname, '..', 'index.html'));
  const js = code => win.webContents.executeJavaScript(code);
  // xvfb window-size race: poll until the renderer really has the width.
  const waitInnerWidth = async w => {
    for (let i = 0; i < 24; i++) {
      await sleep(150);
      if (await js('innerWidth') >= w - 2) return;
    }
  };
  // Poll until the first snapshot renders (slow under shared load).
  for (let i = 0; i < 40; i++) {
    await sleep(250);
    if (await js(`document.body.innerText.includes('QUEUED JOBS')`)) break;
  }

  check('overview renders printers, default, queue',
    await js(`document.body.innerText.includes('OfficeJet') &&
      document.body.innerText.includes('QUEUED JOBS') &&
      document.body.innerText.includes('LaserPro-42')`));
  check('no script injection from hostile printer name/driver/user',
    await js(`!document.querySelector('main script') && !document.querySelector('main img[src="x"]') &&
      document.body.innerText.includes('<script>alert(1)</script>')`));

  const sizes = [[1180, 840], [860, 900], [700, 900], [420, 850], [360, 740]];
  const views = ['overview', 'printers', 'queue', 'guide', 'settings', 'pro'];
  for (const [w, h] of sizes) {
    win.setSize(w, h); await waitInnerWidth(w);
    for (const v of views) {
      await js(`document.querySelector('[data-view="${v}"]')?.click()`);
      await sleep(130);
      const overflow = await js(
        `Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - document.documentElement.clientWidth`);
      check(`no horizontal overflow ${v} @${w}px`, overflow <= 1, `overflow ${overflow}px`);
    }
  }
  win.setSize(420, 850); await waitInnerWidth(420);
  await js(`document.documentElement.style.fontSize = '22px'`);
  for (const v of views) {
    await js(`document.querySelector('[data-view="${v}"]')?.click()`);
    await sleep(130);
    const overflow = await js(
      `Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - document.documentElement.clientWidth`);
    check(`no horizontal overflow ${v} @420px large font`, overflow <= 1, `overflow ${overflow}px`);
  }
  await js(`document.documentElement.style.fontSize = ''`);

  // --- Overflow audit (2026-12-17): 800x600 / 1024x768 / 1280x800, each at
  // default root font and root font-size 22px, every view, hostile stub data.
  // Asserts doc scrollWidth<=clientWidth+1, no visible bbox beyond viewport
  // horizontally (scroll/ellipsis wrappers allowed), text containers not
  // overflowing, and big numbers/gauges inside their cards.
  // Failure screenshots: ~/workspace/desktop-overflow-audit-2026-12-17-shots/<app>/
  {
    const auditJs = `(() => {
      const vw = innerWidth, viol = [];
      const docOver = Math.max(document.documentElement.scrollWidth,
        document.body.scrollWidth) - document.documentElement.clientWidth;
      if (docOver > 1) viol.push('doc-overflow ' + docOver + 'px vw=' + vw);
      const clipped = el => {
        for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
          const o = getComputedStyle(a).overflowX;
          if (o === 'auto' || o === 'scroll' || o === 'hidden') {
            const r = a.getBoundingClientRect();
            if (r.left >= -1 && r.right <= vw + 1) return true;
          }
        } return false;
      };
      const desc = el => {
        const r = el.getBoundingClientRect();
        const id = el.id ? '#' + el.id : '';
        const cls = (typeof el.className === 'string' && el.className)
          ? '.' + el.className.trim().split(/\\s+/).join('.') : '';
        const txt = (el.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 48);
        return el.tagName.toLowerCase() + id + cls + ' [' +
          Math.round(r.left) + '..' + Math.round(r.right) + 'x' +
          Math.round(r.width) + '] "' + txt + '"';
      };
      for (const el of document.querySelectorAll('body *')) {
        if (el.closest('[hidden]')) continue;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        const r = el.getBoundingClientRect();
        if (r.width <= 2 || r.height <= 2) continue; // sr-only / collapsed
        if ((r.left < -1 || r.right > vw + 1) && !clipped(el))
          viol.push('bbox-out ' + desc(el));
        const direct = [...el.childNodes].some(
          n => n.nodeType === 3 && n.textContent.trim());
        if (direct && cs.display !== 'inline' &&
            el.scrollWidth > el.clientWidth + 2 &&
            cs.textOverflow !== 'ellipsis' &&
            !['auto', 'scroll', 'hidden'].includes(cs.overflowX) && !clipped(el))
          viol.push('text-overflow sw=' + el.scrollWidth + ' cw=' +
            el.clientWidth + ' ' + desc(el));
        const big = (direct && parseFloat(cs.fontSize) >= 28) ||
          el.matches('svg,canvas,progress,meter,.bar,[class*="gauge"],[class*="meter"]');
        if (big) {
          const card = el.closest('.card,.panel,.tip,[class*="card"]');
          if (card && card !== el) {
            const cr = card.getBoundingClientRect();
            if (r.left < cr.left - 2 || r.right > cr.right + 2)
              viol.push('big-outside-card ' + desc(el) +
                ' card[' + Math.round(cr.left) + '..' + Math.round(cr.right) + ']');
          }
        }
        if (viol.length >= 14) break;
      }
      return viol;
    })()`;
    const appName = path.basename(path.join(__dirname, '..'));
    const shotDir = process.env.OVERFLOW_SHOT_DIR ||
      path.join(__dirname, '..', '..',
        'desktop-overflow-audit-2026-12-17-shots', appName);
    for (const rootFont of ['', '22px']) {
      await js("document.documentElement.style.fontSize = '" + rootFont + "'");
      for (const [w, h] of [[800, 600], [1024, 768], [1280, 800]]) {
        win.setSize(w, h); await waitInnerWidth(w);
        for (const v of views) {
          await js(`document.querySelector('[data-view="${v}"]')?.click()`);
          await sleep(170);
          const viol = await js(auditJs);
          check(`overflow-audit ${v} @${w}x${h}${rootFont ? ' root22px' : ''}`,
            viol.length === 0, viol.join(' | '));
          if (viol.length) {
            try {
              fs.mkdirSync(shotDir, { recursive: true });
              const img = await win.capturePage();
              fs.writeFileSync(path.join(shotDir,
                `${v}-${w}x${h}${rootFont ? '-root22px' : ''}.png`), img.toPNG());
            } catch (e) { console.log('screenshot failed: ' + e.message); }
          }
        }
      }
    }
    await js(`document.documentElement.style.fontSize = ''`);
  }

  // Printers: search, detail, actions.
  win.setSize(1180, 840); await sleep(250);
  await js(`document.querySelector('[data-view="printers"]').click()`);
  await sleep(250);
  check('printer cards render status/default/driver',
    await js(`document.body.innerText.includes('Example OfficeJet 9000') &&
      document.body.innerText.includes('default') &&
      document.body.innerText.includes('not accepting requests')`));
  await js(`const s=document.querySelector('#printerSearch'); s.value='laser';
    s.dispatchEvent(new Event('input',{bubbles:true}))`);
  await sleep(200);
  check('printer search filters',
    await js(`document.querySelectorAll('[data-printer]').length === 1`));
  await js(`const s2=document.querySelector('#printerSearch'); s2.value='';
    s2.dispatchEvent(new Event('input',{bubbles:true}))`);
  await sleep(200);
  await js(`document.querySelector('[data-printer="OfficeJet"]').click()`);
  await sleep(200);
  check('printer detail opens with device and actions',
    await js(`!document.querySelector('#printerDetail').hidden &&
      document.querySelector('#printerDetail').innerText.includes('ipp://192.168.1.50/ipp') &&
      !!document.querySelector('#actTest')`));

  // Test page: modal preview, cancel path does nothing.
  await js(`document.querySelector('#actTest').click()`);
  await sleep(300);
  check('test-page modal shows exact preview and warning',
    await js(`!document.querySelector('#confirmWrap').hidden &&
      document.querySelector('#confirmCommand').innerText.includes('lp -d OfficeJet') &&
      document.querySelector('#confirmWarning').innerText.includes('real paper')`));
  await js(`document.querySelector('#confirmCancel').click()`);
  await sleep(200);
  check('modal cancel executes nothing',
    await js(`document.querySelector('#confirmWrap').hidden &&
      window.__pfGetCalls().filter(c => c[0] === 'execute').length === 0 &&
      document.body.innerText.includes('Nothing was done')`));

  // Test page again: confirm path executes with token + confirm true.
  await js(`document.querySelector('#actTest').click()`);
  await sleep(300);
  await js(`document.querySelector('#confirmOk').click()`);
  await sleep(400);
  check('modal confirm executes once with token',
    await js(`window.__pfGetCalls().filter(c => c[0] === 'execute').length === 1 &&
      window.__pfGetCalls().find(c => c[0] === 'execute')[2] === true`));
  await js(`document.querySelector('#detailClose').click()`);
  await sleep(150);
  check('printer detail closes', await js(`document.querySelector('#printerDetail').hidden`));

  // Disabled printer detail offers Enable.
  await js(`document.querySelector('[data-printer="OldPrinter"]').click()`);
  await sleep(200);
  check('disabled printer offers Enable, not Disable',
    await js(`!!document.querySelector('#actEnable') && !document.querySelector('#actDisable')`));
  await js(`document.querySelector('#detailClose').click()`);

  // Queue: rows, search, cancel modal.
  await js(`document.querySelector('[data-view="queue"]').click()`);
  await sleep(250);
  check('queue renders jobs with escaped user',
    await js(`document.querySelectorAll('#jobBody tr').length === 2 &&
      document.body.innerText.includes('<b>bob</b>')`));
  await js(`const q=document.querySelector('#jobSearch'); q.value='alice';
    q.dispatchEvent(new Event('input',{bubbles:true}))`);
  await sleep(200);
  check('job search filters',
    await js(`document.querySelectorAll('#jobBody tr').length === 1`));
  await js(`const q2=document.querySelector('#jobSearch'); q2.value='';
    q2.dispatchEvent(new Event('input',{bubbles:true}))`);
  await sleep(200);
  await js(`document.querySelector('[data-cancel-job="OfficeJet-7"]').click()`);
  await sleep(300);
  check('cancel-job modal shows exact command',
    await js(`document.querySelector('#confirmCommand').innerText.trim() === 'cancel OfficeJet-7'`));
  await js(`document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true}))`);
  await sleep(200);
  check('Escape closes modal without executing',
    await js(`document.querySelector('#confirmWrap').hidden &&
      window.__pfGetCalls().filter(c => c[0] === 'execute').length === 1`));

  // Export buttons reach the bridge.
  await js(`document.querySelector('[data-view="overview"]').click()`);
  await sleep(200);
  await js(`document.querySelector('#exportText').click()`);
  await sleep(300);
  check('export reaches bridge',
    await js(`window.__pfGetCalls().some(c => c[0] === 'export' && c[1] === 'text')`));

  // Hamburger, drawer Close, Back at phone size.
  win.setSize(380, 800); await sleep(280);
  await js(`document.querySelector('#hamburger').click()`);
  await sleep(300);
  check('drawer opens', await js(`!document.querySelector('#drawer').hidden`));
  await js(`document.querySelector('#drawerClose').click()`);
  await sleep(200);
  check('drawer Close button closes', await js(`document.querySelector('#drawer').hidden`));
  await js(`document.querySelector('#hamburger').click()`);
  await sleep(250);
  await js(`document.querySelector('[data-view="guide"]').click()`);
  await sleep(250);
  check('drawer closes after navigation, guide renders',
    await js(`document.querySelector('#drawer').hidden &&
      document.body.innerText.includes('Data safety') &&
      document.body.innerText.includes('Test page')`));
  await js(`document.querySelector('#backBtn').click()`);
  await sleep(250);
  check('Back returns to previous view',
    await js(`!document.querySelector('#view-overview').hidden`));

  // Rapid view switching + frame budget.
  win.setSize(1180, 840); await sleep(250);
  const frames = await js(`new Promise(resolve => {
    const times = []; let last = performance.now();
    function tick(now) { times.push(now - last); last = now;
      if (times.length < 60) requestAnimationFrame(tick); else resolve(times); }
    requestAnimationFrame(tick);
    const views = ['printers','queue','guide','settings','overview','queue','printers','overview'];
    views.forEach((v, i) => setTimeout(() =>
      document.querySelector('[data-view="' + v + '"]')?.click(), i * 90));
  })`);
  const idle = await js(`new Promise(resolve => {
    const times = []; let last = performance.now();
    function tick(now) { times.push(now - last); last = now;
      if (times.length < 60) requestAnimationFrame(tick); else resolve(times); }
    requestAnimationFrame(tick);
  })`);
  const p95 = a => [...a].sort((x, y) => x - y)[Math.floor(a.length * 0.95)];
  console.log(`      idle frame p95 ${p95(idle).toFixed(1)}ms (headless baseline)`);
  check('rapid view-switch frames within 2.5x idle baseline',
    p95(frames) < Math.max(50, p95(idle) * 2.5),
    `p95 ${p95(frames).toFixed(1)}ms vs idle ${p95(idle).toFixed(1)}ms, max ${Math.max(...frames).toFixed(1)}ms`);

  // Pause/resume and reduced motion.
  await js(`document.querySelector('#pauseBtn').click()`);
  await sleep(150);
  check('pause toggles', await js(`document.querySelector('#pauseBtn').textContent === 'Resume'`));
  await js(`document.querySelector('#pauseBtn').click()`);
  await js(`document.querySelector('[data-view="settings"]').click()`);
  await sleep(200);
  await js(`document.querySelector('#optMotion').click(); document.querySelector('#saveSettings').click()`);
  await sleep(300);
  check('reduced-motion class applied and saved',
    await js(`document.body.classList.contains('reduced-motion') &&
      document.querySelector('#settingsMsg').textContent.includes('saved')`));
  // A.R.J links: exactly one visible set; footer hides while drawer open.
  await js(`document.querySelector('[data-view="overview"]').click()`);
  await sleep(200);
  check('footer A.R.J links visible, drawer set hidden',
    await js(`(() => { const f = document.querySelector('.arj-footer');
      const vis = el => !!el && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().height > 0;
      return vis(f) && f.querySelectorAll('.arj-links a').length === 3 &&
        f.innerText.includes('© A.R.J') && document.querySelector('#drawer').hidden; })()`));
  await js(`document.querySelector('#hamburger').click()`);
  await sleep(250);
  check('drawer open hides footer (one visible link set)',
    await js(`!document.querySelector('#drawer').hidden &&
      getComputedStyle(document.querySelector('.arj-footer')).display === 'none' &&
      document.querySelectorAll('#drawer .arj-links a').length === 3`));
  await js(`document.querySelector('#drawerClose').click()`);
  await sleep(200);
  check('diagnostics panel renders evidence-based issues',
    await js(`document.querySelector('#diagnostics').innerText.length > 10`));
  // Print-a-file preview + history in queue view.
  await js(`document.querySelector('[data-view="queue"]').click()`);
  await sleep(400);
  check('completed-job history loads', await js(
    `document.querySelector('#historyBody').innerText.includes('OfficeJet-3')`));
  await js(`document.querySelector('#printFileBtn').click()`);
  await sleep(300);
  check('print-file modal shows exact preview',
    await js(`!document.querySelector('#confirmWrap').hidden &&
      document.querySelector('#confirmCommand').innerText.includes('lp -d OfficeJet')`));
  await js(`document.querySelector('#confirmCancel').click()`);
  await sleep(200);
  check('print-file cancel destroys plan token',
    await js(`window.__pfGetCalls().some(c => c[0] === 'cancel-plan')`));
  check('pro view is placeholder only',
    await js(`document.querySelector('[data-view="pro"]').click();
      document.body.innerText.includes('no checkout')`));

  win.setSize(1180, 840);
  await js(`document.querySelector('[data-view="overview"]').click()`);
  await sleep(1200);
  const img = await win.capturePage();
  const shot = path.join(__dirname, '..', 'ui-smoke-overview.png');
  fs.writeFileSync(shot, img.toPNG());
  console.log(`screenshot: ${shot}`);

  console.log(failures ? `\nUI smoke: ${failures}/${checks} FAILURES` : `\nUI smoke: all ${checks} checks passed`);
  app.exit(failures ? 1 : 0);
});
