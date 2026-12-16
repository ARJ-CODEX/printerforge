# Research Notes — PrinterForge

Owner: A.R.J.

## Pattern reused

PrinterForge follows the established FORGE Linux pattern from the earlier Ubuntu apps (SystemForge, MonitorForge, PackageForge, PrivacyForge, BackupForge, NetworkForge): Electron shell, pure `core.js` parsers and validators with no I/O, a separate engine layer for system access, sandboxed renderer with context isolation and no Node integration, narrow validated IPC, hamburger navigation with reduced-motion support, in-app guide mirroring `GUIDE.md`, AppImage and Debian packages only, proprietary A.R.J license, and Pro/sponsor as architecture placeholder only. Structure was reused; content is specific to printing.

## Data sources and commands chosen

- Printers and status: `lpstat -p` (idle/printing/disabled, enabled state, current job), `lpstat -a` (accepting requests), `lpstat -d` (default destination), `lpstat -v` (device URI per printer).
- Job queue: `lpstat -o` (job id, user, size, submission time). Only active jobs are listed; completed-job history is deliberately not shown.
- Details: `lpoptions -p <printer>` for driver/model (`printer-make-and-model`), description, location, sharing, state reasons, media, and a fallback device URI.
- Actions: `cancel <job-id>`, `lpoptions -d <printer>` (per-user default; no administrator rights, unlike the system-wide default), `cupsenable <printer>`, `cupsdisable <printer>`, and `lp -d <printer> -t <title> -- <generated file>` for the test page.
- All commands run with `LC_ALL=C`/`LANG=C` so output parsing does not depend on the user's locale, through `execFile` argument arrays with `shell: false`, tracked, time-bounded, and output-capped.

## Security decisions

- Mutations are two-step: `createPlan` validates the request, checks the target against a fresh snapshot, and returns an exact preview plus a single-use random plan token (two-minute expiry). `executePlan` requires explicit `confirm: true`, consumes the token even on failure, re-snapshots, and re-checks the target before running anything. A job that finished, a printer that was disabled, or any other state change between preview and confirmation refuses the action.
- Printer names must match a conservative subset (letters, digits, `.`, `-`, `_`; no leading dash, no `..`); job ids must be `<printer>-<number>`. Validated identifiers can never be read as command options or shell syntax. Hostile names from CUPS output are displayed escaped with actions disabled.
- Device URIs are sanitized before display or export: userinfo credentials and query strings are always stripped.
- Fail closed: if `lpstat` is missing, the snapshot is unavailable with an explanation and no data; if the CUPS service is down, that is reported plainly; actions whose tool is missing are refused. Nothing is invented and no software is installed for the user.
- Test page is refused while a printer is disabled or not accepting requests, because the page would only wait in the queue; the generated file lives in a private temporary directory and is deleted after sending.
- Renderer CSP is `connect-src 'none'`; the app talks only to the local CUPS service through its client tools and sends no network traffic of its own.
- Report export is generated in the main process from fresh system data, never from renderer-supplied content.

## Testing approach

The build environment has no CUPS tools and no printers, and real jobs must never be printed or cancelled in tests. The engine therefore takes an injected runner: unit tests and the simulation drive a mock CUPS state machine (printers, queue, default, enable state) through the real plan-token flow, asserting exact argument arrays, single-use tokens, expiry, hostile-input refusal, and test-page file content and cleanup. The real engine is also exercised on the build machine to verify honest fail-closed behaviour. The UI smoke seeds hostile printer names and job users through a stub bridge.

## Rust decision

Measured and deferred; see `docs/RUST_ASSESSMENT.md`. Helper process spawn costs more than the JavaScript parse it would replace at every realistic queue size.
