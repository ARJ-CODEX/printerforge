# Lessons — PrinterForge

Owner: A.R.J. Mistakes found while building and testing, with their fixes, recorded so they are not repeated.

## 1. contextBridge clones exposed arrays; mutations are invisible

The UI smoke stub exposed its call log as an array via `contextBridge.exposeInMainWorld`. The modal flows worked, but every smoke check reading the log failed: contextBridge deep-clones exposed values, so pushes in the preload world never appear in the page world's copy. Fix: expose a getter function (`__pfGetCalls()`) that returns a fresh copy on each call. Lesson: bridge-exposed state must be read through functions, never shared mutable objects; a failing assertion about a log is a harness bug until proven otherwise.

## 2. CSS text-transform changes innerText

The overview smoke check searched `innerText` for "Queued jobs" and failed while the screenshot clearly showed the card: the label style uses `text-transform: uppercase`, and `innerText` returns the transformed text ("QUEUED JOBS"). The same mismatch made the initial render poll wait its full timeout. Fix: match the transformed casing. Lesson: when asserting on rendered text, account for text-transform, or assert on a non-transformed string.

## 3. Unconfirmed execute must not consume the plan token

The first engine draft deleted the plan token before checking `confirm === true`, so a stray unconfirmed call would burn the user's confirmation and force them to start over. Fix: validate token format and explicit confirmation first; only a confirmed attempt consumes the token (and then it is consumed even if execution fails, so it can never be replayed). Lesson: order the gates so that "nothing was done" paths leave the user's deliberate next step intact, while every real attempt is single-use.

## 4. Device URIs carry credentials

CUPS device URIs can embed userinfo and query secrets (`ipp://user:pass@host/ipp?token=...`). Displaying `lpstat -v` or `lpoptions` output raw would leak them into the UI and exported reports. Fix: `sanitizeUri` rebuilds the URI from scheme, host, port, and path only, with a regex fallback for non-URL forms, applied at the parser boundary so no downstream code ever sees the raw value. Tests assert the secret appears nowhere in snapshots or reports. Lesson: sanitize at parse time, not at each display site.

## 5. Locale-dependent command output

`lpstat` output wording ("is idle", "accepting requests") is localized; parsing it under a non-English locale would silently produce zero printers. Fix: every CUPS command runs with `LC_ALL=C` and `LANG=C` in its environment. Lesson: any human-readable system output you parse must be pinned to a known locale at spawn time.

## 6. Missing tools are product behaviour, not an error path

The build machine has no CUPS client tools at all. Rather than treating that as a test failure, the engine fails closed: unavailable snapshot, plain explanation naming the missing tools and the `cups-client` package, actions refused, and the simulation asserts exactly that against the real engine. Lesson: design the unavailable state as a first-class, tested path whenever a feature depends on host tools.

## 7. Inherited lessons applied

From NetworkForge: icon gloss must be alpha-composited, never pasted with a mask (paste replaces frame alpha and erases the fill); launcher icons inset to about 75% of frame with mask/small-size checks; Debian packaging needs a disk-backed `TMPDIR` because `/tmp` here is a small tmpfs; benchmark output must include the shared safety cap or "identical output" is meaningless. All four were applied from the start in PrinterForge and verified by the icon checks and benchmark.

## Back/close law (2026-12-17, 1.0.1)

- Root window close previously exited silently. The main process now intercepts `close` (`preventDefault`), asks the renderer for unsaved/running state via `window.__arjCloseState()`, merges main-process state, and shows a native Stay/Exit dialog with Stay as default/cancel. At-risk state for PrinterForge: a printer action that is still running.
- Cleanup (child processes, timers, auto-revert/restore where applicable) runs only after Exit is confirmed; a second close attempt while the dialog is open is ignored, and a renderer that does not answer within 1.5 s still gets the plain Stay/Exit prompt.
- Lesson: never let `before-quit` cleanup double as the exit prompt — by then the window is already gone and the user had no choice. Prompt first, clean up second.

## Similar-bugs audit (2026-12-17, GameBoostForge MiniMax patterns)

- Spawn wrapper: the `execFile` callback only fires when the stdio pipes
  close, so a grandchild inheriting the pipes could hang a CUPS command
  after the tool itself exited; the timeout killed only the direct child
  and its timer was `unref()`'d. Fix: `spawn` detached in its own
  process group, settle on `exit` with a short drain grace, terminate
  the whole group (SIGTERM, SIGKILL, hard settle) on timeout/quit, reap
  leftover group members on exit, and never `unref()` the timeout. Real
  grandchild-pipe, stubborn-timeout, and kill-all tests added.
- CSP: no inline style attributes and no width bars existed; a regression
  test now bans inline style attributes under `style-src 'self'`.
- Atomic settings write used a fixed `.tmp` path that a planted symlink
  could redirect; it now uses a unique tmp name opened with `wx`. The
  test-page file already used a fresh `mkdtemp` directory.
- Checked and absent: no crash-recovery journal exists to overwrite
  (plans are in-memory, single-use, expiring, rechecked against a fresh
  snapshot); no auto-restore/revert timer (refresh reschedules itself);
  no renderer-supplied file path (export is dialog-only, kind is an
  enum; CUPS tools are fixed absolute candidates); no first-item-only
  read-back (driver details are read for every valid printer, bounded
  at 64).

- **Overflow audit 2026-12-17:** `.muted.small` driver/status lines in printer cards had no `overflow-wrap`, so a long unbroken driver/current-job token overflowed the printers view at 800px and below. Fix: appended overflow guard to
  `style.css` (`overflow-wrap:anywhere` on headings/card values/muted text/kv
  labels, `word-break:normal` on card values, wrapping pills, `min-width:0`
  / `min-width:min(220px,100%)` on flex/grid children, `max-width:100%` on
  gauge name/media/controls). Regression: `tools/ui-smoke.js` now audits every
  view at 800x600, 1024x768 and 1280x800 at default root font and root
  font-size 22px with hostile long unbroken names/numbers in
  `tools/ui-stub-preload.js`, asserting document scrollWidth, visible element
  bounding boxes inside the viewport, text containers not overflowing
  (ellipsis/scroll wrappers allowed), and big numbers/gauges inside their
  cards; failures save screenshots to
  `~/workspace/desktop-overflow-audit-2026-12-17-shots/<app>/`. Also: xvfb
  `setSize` races (renderer briefly at innerWidth 0) caused false overflow
  failures; the smoke now polls `innerWidth` before measuring.

- **Permanent-test audit group D 2026-12-17:** no main-process claim,
  exit code 0 trusted without read-back, printer (256) / job (4096) /
  driver-detail (64) caps silent. Fix: claim before token consumption,
  read-back via fresh snapshot (default/enabled/job-gone; test page needs
  a request id), truncated flags + note. Regression:
  `tests/permanent-audit.test.mjs`. Real CUPS/printer untested.
