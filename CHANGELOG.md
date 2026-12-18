# Changelog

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
