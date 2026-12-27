'use strict';
/* PrinterForge UI smoke stub — A.R.J. Seeded hostile data; records plan
   and execute calls on window.__pfCalls for the smoke script. */
const { contextBridge } = require('electron');
const LONG = 'X'.repeat(90); // overflow-audit hostile unbroken token

const printers = [
  { name: 'OfficeJet', valid: true, status: 'idle', enabled: true, accepting: true,
    isDefault: true, driver: 'Example OfficeJet 9000 ' + LONG, deviceUri: 'ipp://192.168.1.50/ipp/' + LONG,
    info: 'Front office ' + LONG, location: 'Room 2 ' + LONG, shared: false, stateReasons: null,
    media: 'iso_a4_210x297mm', sides: 'two-sided-long-edge', currentJob: null,
    supplies: [{ name: 'Black', level: 12 }, { name: 'Color', level: null }] },
  { name: 'LaserPro-' + LONG, valid: true, status: 'printing', enabled: true, accepting: true,
    isDefault: false, driver: 'Example LaserPro 4000', deviceUri: 'usb://Example/LaserPro',
    currentJob: 'LaserPro-123456789-' + LONG },
  { name: 'OldPrinter', valid: true, status: 'disabled', enabled: false, accepting: false,
    isDefault: false, driver: 'Example Old 100', deviceUri: 'socket://192.168.1.9:9100',
    currentJob: null },
  { name: '<script>alert(1)</script>', valid: false, status: 'idle', enabled: true,
    accepting: true, isDefault: false, driver: '<img src=x onerror=alert(2)>',
    deviceUri: 'ipp://10.0.0.9/ipp', currentJob: null },
];
const jobs = [
  { jobId: 'LaserPro-42', printer: 'LaserPro-' + LONG, number: 123456789, user: 'alice-' + LONG,
    sizeBytes: 123456789012, submitted: 'Mon 01 Dec 2025 09:01:02 AM CET' },
  { jobId: 'OfficeJet-7', printer: 'OfficeJet', number: 7, user: '<b>bob</b>',
    sizeBytes: 2048, submitted: 'Mon 01 Dec 2025 09:03:00 AM CET' },
];
let settings = { intervalMs: 60000, reducedMotion: false, showDisabled: true };
const calls = [];
/* contextBridge clones exposed arrays, so expose a getter instead. */
contextBridge.exposeInMainWorld('__pfGetCalls', () => calls.map(c => [...c]));
contextBridge.exposeInMainWorld('printerForge', {
  snapshot: async () => ({
    at: Date.now(), hostname: 'smoke-host-' + LONG, available: true, missingTools: [],
    note: '', printers, jobs, skippedJobLines: 0, defaultPrinter: 'OfficeJet',
    queryOk: { printers: true, accepting: true, default: true, devices: true, jobs: true },
    summary: { printers: 123456, idle: 2, printing: 1, disabled: 1, accepting: 3,
      notAccepting: 1, invalidNames: 1, jobs: 123456, queuedBytes: 123456789012 },
  }),
  settingsGet: async () => settings,
  settingsSet: async s => { settings = { ...settings, ...s }; return settings; },
  plan: async request => {
    calls.push(['plan', request]);
    const previews = {
      'cancel-job': { title: `Cancel job ${request.jobId}`,
        description: 'The queued job will be cancelled.',
        command: `cancel ${request.jobId}`, warning: 'This cancels a real print job.' },
      'test-page': { title: `Print a test page on ${request.printer}`,
        description: 'One plain-text test page will be sent.',
        command: `lp -d ${request.printer} -t "PrinterForge test page" -- <generated test file>`,
        warning: 'This prints a real page on real paper.' },
      'set-default': { title: `Make ${request.printer} your default printer`,
        description: 'Your personal default changes.',
        command: `lpoptions -d ${request.printer}`, warning: '' },
      enable: { title: `Enable printer ${request.printer}`,
        description: 'Queued jobs may print.', command: `cupsenable ${request.printer}`,
        warning: 'Queued jobs may start printing.' },
      disable: { title: `Disable printer ${request.printer}`,
        description: 'Printing stops.', command: `cupsdisable ${request.printer}`,
        warning: 'Printing stops until enabled again.' },
      accept: { title: `Accept new jobs on ${request.printer}`, description: 'Accepts again.',
        command: `cupsaccept ${request.printer}`, warning: '' },
      reject: { title: `Reject new jobs on ${request.printer}`, description: 'Rejects new jobs.',
        command: `cupsreject ${request.printer}`, warning: 'New jobs will be refused.' },
      'cancel-all': { title: `Cancel all jobs on ${request.printer}`, description: 'Cancels all.',
        command: `cancel -a ${request.printer}`, warning: 'Cannot be undone.' },
      'move-job': { title: `Move job ${request.jobId} to ${request.targetPrinter}`,
        description: 'Moves the job.', command: `lpmove ${request.jobId} ${request.targetPrinter}`,
        warning: 'May print there.' },
      'set-options': { title: `Save default options for ${request.printer}`,
        description: 'Saves options.', command: `lpoptions -p ${request.printer}`, warning: '' },
    };
    return { ok: true, token: 'a'.repeat(48), preview: previews[request.action] };
  },
  execute: async (token, confirm) => {
    calls.push(['execute', token, confirm]);
    return { ok: true, message: 'Done (smoke stub).' };
  },
  exportReport: async kind => { calls.push(['export', kind]);
    return { ok: true, filePath: `/tmp/printerforge-report.${kind === 'json' ? 'json' : 'txt'}` }; },
  cancelPlan: async token => { calls.push(['cancel-plan', token]); return { ok: true }; },
  history: async () => { calls.push(['history']);
    return { ok: true, total: 1, truncated: false, jobs: [
      { jobId: 'OfficeJet-3', printer: 'OfficeJet', number: 3, user: 'alice',
        sizeBytes: 1024, submitted: 'Sun 30 Nov 2025 08:00:00 PM CET' }] }; },
  printFilePlan: async request => { calls.push(['print-file-plan', request]);
    return { ok: true, token: 'b'.repeat(48), preview: {
      title: `Print report.pdf on ${request.printer}`,
      description: 'The file report.pdf will be sent.',
      command: `lp -d ${request.printer} -t "PrinterForge print job" -- <chosen file>`,
      warning: 'This prints a real document on real paper.' } }; },
  openLink: async url => { calls.push(['open-link', url]); },
  openGithub: async () => { calls.push(['github']); },
});
