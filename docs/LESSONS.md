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
