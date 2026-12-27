# PrinterForge

FORGE brand. Owner and author: A.R.J. Official GitHub: https://github.com/ARJ-CODEX — repository: https://github.com/ARJ-CODEX/printerforge

PrinterForge is a native Ubuntu/Linux printer manager (owner: A.R.J, FORGE brand). It manages the local CUPS printing service: every printer with status, default and accepting state, the job queue and completed-job history, print-a-file with copies/duplex/paper/orientation/page ranges, and confirmed actions to cancel or move jobs, cancel all jobs on a printer, set your default printer and its default options, enable or disable a printer, accept or reject new jobs, and print a test page with a right-to-left text check.

## Install

Downloadable native packages only (no web/PWA release):

- **AppImage:** make executable (`chmod +x PrinterForge-*.AppImage`) and run it.
- **Debian package:** `sudo apt install ./PrinterForge-*.deb`

Verify downloads against `SHA256SUMS` in the release folder: `sha256sum -c SHA256SUMS`. Packages are unsigned; the checksums are the integrity check. PrinterForge needs the CUPS client tools (the `cups-client` package, a dependency of the Debian package) and a running CUPS service; without them it says so plainly and shows no invented data.

## Features

- Overview cards: printer counts by state, default printer, queued jobs and size, accepting count — unknown state is shown as unknown, never as zero; evidence-based diagnostics; text/JSON/CSV report export generated locally
- Printers: status (idle/printing/disabled), enabled and accepting state, default marker, driver/model, sanitized device address (credentials always stripped), search, detail panel with location, sharing, state reasons, media, sides, and supply levels when the driver reports them (unknown levels are never shown as 0%)
- Job queue: job id, printer, user, size, submission time, search, printer filter, sorting; completed-job history loaded on request
- Print a file: system file dialog (path stays in the main process), copies 1–99, single/duplex, paper size, orientation, page ranges; the chosen file is pinned by size/mtime/inode so a swapped file is refused
- Confirmed actions with exact preview and single-use plan token: cancel job, move job to another printer, cancel all jobs on a printer, set default and default paper/sides options (your user settings only), enable, disable, accept/reject new jobs, and test page (explicit confirmation, real-paper warning, generated page with Persian/Arabic right-to-left check lines, temporary file deleted after sending)
- Targets are re-checked against fresh CUPS state immediately before any action runs; expired, replayed, or changed targets are refused and nothing runs
- Fail-closed when CUPS tools are missing or the service is down: honest explanation, no invented printers, no actions
- Strict printer/job identifier validation; hostile names are displayed escaped with actions disabled
- Hamburger navigation with Back and Close, keyboard access, visible focus, reduced-motion support, readable type
- No telemetry; settings stored locally only; PrinterForge talks to the CUPS service configured on this device
- No administrator rights requested; refusals by the printing service are reported plainly
- No orphaned timers or helper processes on close

## How it talks to printing

Fixed CUPS client commands only (`lpstat`, `lpoptions`, `lp`, `cancel`, `cupsenable`, `cupsdisable`, `cupsaccept`, `cupsreject`, `lpmove`) run through `spawn` with validated argument arrays and no shell, under `LC_ALL=C` so parsing is locale-independent. The renderer is sandboxed with context isolation, no Node integration, a narrow IPC bridge, and CSP `connect-src 'none'`.

## Documentation

See `GUIDE.md` for the full user guide (also available inside the app), `docs/RUST_ASSESSMENT.md` for the measured Rust decision, `docs/LESSONS.md` for engineering lessons, and `RELEASE_NOTES.md` for release details.

## Pro and sponsorship

A Pro tier and sponsorship path are planned architecture only in this release. There is no checkout and no wallet address. Do not send payment to any address claiming to represent PrinterForge unless A.R.J publishes it in the official repository.

## Contributors

Verified bug reporters may opt in to be credited by name and GitHub profile as development contributors (see `CONTRIBUTORS.md`). A.R.J remains the owner. No credit is added without verification and explicit consent.

## License

Proprietary A.R.J License. See `LICENSE`. Copyright (c) A.R.J. All rights reserved.

## Download

PrinterForge 1.1.1 for Linux x86-64 (AppImage and `.deb`, unsigned) is released from
A.R.J at https://github.com/ARJ-CODEX/printerforge/releases — download the
`PrinterForge-1.1.1-linux-x86_64.AppImage` or `PrinterForge-1.1.1-linux-amd64.deb` asset
and verify it against the release `SHA256SUMS` file before running.

## Closing the app

Closing the PrinterForge window always asks first: choose **Stay** to keep using
the app, or **Exit** to close it. Stay is the safe default. If unsaved data
or a running operation could be affected, the dialog says exactly what will
happen before you decide, and cleanup runs only after you confirm Exit, so
no helper processes or timers are left behind.
