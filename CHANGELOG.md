# Changelog

## 1.1.1 — December 27, 2026

- Cancel-all safety: a job that arrives after the preview is no longer cancelled unseen (exact queue match required), and cancel-all is refused when the queue listing is truncated so the preview count is always exact.
- Device-address sanitizing can no longer leak part of an embedded password when the address is malformed; duplicate CUPS state lines keep the first report.
- Completed-job history now shows the most recent jobs first; report exports (text, JSON, and CSV) disclose partial data, truncation, and history-read failures instead of looking complete, and the report is generated after the save dialog so it is never stale.
- A print submission is verified only when the returned request id belongs to the chosen printer; a preview that expires during the fresh-state re-check no longer executes.
- The A.R.J apps and support icons open again (the link allowlist now matches the browser-normalized address); Escape-cancelled previews destroy their plan token; closing warns about in-progress previews, exports, and unsaved print options.
- Unknown printer/queue state is shown as unknown in every count; a reported default printer missing from the list is diagnosed; refresh no longer rebuilds unchanged lists or dropdowns, so focus and open menus survive.

## 1.1.0 — December 27, 2026

- Free feature upgrade: print a file with copies/duplex/paper/orientation/page ranges (file chosen in a system dialog, pinned against swapping), move a job to another printer, cancel all jobs on a printer, accept/reject new jobs, save per-printer default paper/sides options, completed-job history, queue filter/sort, supply levels when reported, evidence-based diagnostics, CSV report export, and Persian/Arabic right-to-left check lines on the test page.
- Unknown CUPS state is shown as unknown instead of zero; cancelled previews now destroy their plan token; CUPS helper output truncation is drained and disclosed instead of losing the listing; per-printer detail queries are concurrency-bounded for low-end hardware; secret-like environment variables no longer reach CUPS helpers.
- A.R.J link icons (GitHub, apps home, support) in the menu and in a fixed bottom bar above © A.R.J, exactly one set visible at a time.

## 1.0.2 — December 18, 2026

- Scrollability audit fix (2026-12-18): the navigation drawer now scrolls internally (`overflow-y: auto`), so menu items below the window height are reachable at short window heights and larger font sizes. The confirmation modal now caps its height at 88vh and scrolls internally, so a tall dialog can no longer clip its buttons off-screen.
- Guide and version references updated. Native Linux AppImage and `.deb` rebuilt, unsigned, with SHA256SUMS. Real Ubuntu desktop hardware testing is still pending.

## 1.0.1 — December 17, 2026

- Back/close law: closing the window now asks Stay/Exit first (Stay is the default), with stronger wording naming anything unsaved or still running (a printer action that is still running). Cleanup runs only after Exit is confirmed, leaving no zombie or orphaned processes.
- Internal navigation stays immediate unless unsaved data or a running operation would be affected.
- Hardening in this build: CUPS commands now run in their own process group and are terminated as a group on timeout or exit, so no helper process can hang or outlive the app; the settings file write can no longer be redirected through a planted symlink.
- Permanent-test audit: printer actions now run one at a time in the main process and are verified by read-back, and printer/job/detail caps report truncation.
- Guide updated in the app and in GUIDE.md. Native Linux AppImage and `.deb` rebuilt, unsigned, with SHA256SUMS.


## 1.0.0

- First release: CUPS printers with status, default and accepting state, driver/model and sanitized device address; job queue; confirmed cancel job, set default, enable, disable, and test page actions with exact preview and single-use plan tokens; printer details; text and JSON report export; fail-closed behaviour without CUPS tools.
- Native Ubuntu/Linux packages only: AppImage and Debian package (unsigned, with SHA-256 checksums).
