# PrinterForge 1.0.2 — Release Notes

Release date: December 18, 2026
Owner and author: A.R.J

Scrollability audit fix: the navigation drawer now scrolls internally (`overflow-y: auto`), so menu items below the window height are reachable at short window heights and larger font sizes. The confirmation modal now caps its height at 88vh and scrolls internally, so a tall dialog can no longer clip its buttons off-screen. No other behaviour changed in this release.

Assets: `PrinterForge-1.0.2-linux-x86_64.AppImage`, `PrinterForge-1.0.2-linux-amd64.deb`, and `SHA256SUMS`. Builds are **unsigned**; verify the checksums before running. Existing settings and user data are preserved.

Honest limits: this build was tested with the automated test suite and packaged-build verification in the build environment; real Ubuntu desktop hardware testing is still pending.

---

# PrinterForge 1.0.1 — Release Notes

Release date: December 17, 2026
Owner and author: A.R.J

Back/close law update: closing the window now asks Stay/Exit first (Stay is the default), with stronger wording naming anything unsaved or still running (a printer action that is still running). Cleanup runs only after Exit is confirmed, so no zombie or orphaned processes are left behind. Internal navigation stays immediate unless unsaved data or a running operation would be affected.

Hardening in this build: CUPS commands now run in their own process group and are terminated as a group on timeout or exit, so no helper process can hang or outlive the app; the settings file write can no longer be redirected through a planted symlink.

Permanent-test audit: printer actions now run one at a time in the main process and are verified by read-back, and printer/job/detail caps report truncation.

Assets: `PrinterForge-1.0.1-linux-x86_64.AppImage`, `PrinterForge-1.0.1-linux-amd64.deb`, and `SHA256SUMS`. Builds are **unsigned**; verify the checksums before running. Existing settings and user data are preserved.

---

# PrinterForge 1.0.0 — Release Notes

Owner: A.R.J · Brand: FORGE · Platform: Ubuntu/Linux (x64), native installable packages only.

## Downloads
- `PrinterForge-1.0.0-linux-x86_64.AppImage` — `chmod +x` and run.
- `PrinterForge-1.0.0-linux-amd64.deb` — `sudo apt install ./PrinterForge-1.0.0-linux-amd64.deb`.
- Verify with `sha256sum -c SHA256SUMS.txt`.

## Included
- CUPS printers with status (idle/printing/disabled), enabled and accepting-requests state, default marker, driver/model, and device address with credentials always stripped; search and a detail panel (location, sharing, state reasons, media, queued jobs per printer).
- Job queue with job id, printer, user, size, and submission time; search.
- Confirmed actions, each with an exact command preview, a single-use two-minute plan token, and a fresh-state re-check before running: cancel job, set default (user setting only, no administrator rights), enable printer, disable printer, and print a generated plain-text test page (explicit confirmation with a real-paper warning; refused while disabled or not accepting; temporary file deleted after sending).
- Fail-closed behaviour when the CUPS client tools are missing or the printing service is down: plain explanation, no invented data, no actions.
- Strict printer/job identifier validation; hostile names shown escaped with actions disabled.
- Overview cards, local text/JSON report export, hamburger navigation with Back and Close, keyboard access, visible focus, reduced-motion support, full in-app guide and `GUIDE.md`.
- Sandboxed renderer, context isolation, no Node integration, narrow validated IPC, `execFile` argument arrays with no shell, CSP `connect-src 'none'`, no telemetry, settings stored locally, single instance, no orphaned timers or helper processes on close.
- Rust assessed and deferred on measured evidence (see `docs/RUST_ASSESSMENT.md`); the JavaScript path is the shipped path.

## Honest limitations
- Packages are unsigned; verify the SHA-256 checksums.
- Requires the CUPS client tools (`cups-client`) and a running CUPS service. The Debian package depends on `cups-client`; AppImage users need it installed separately.
- Enable/disable and cancelling other users' jobs may be refused by the printing service for your account; PrinterForge reports the refusal and never requests administrator rights.
- PrinterForge manages existing printers; adding or removing printers and editing driver options stay in your system printing settings.
- Printer names outside the safe character set (letters, digits, `.`, `-`, `_`) are listed but cannot be acted on.
- Pro/sponsor is architecture placeholder only: no checkout, no wallet address.

## License
Proprietary A.R.J License (see `LICENSE`). Not MIT.
