# Rust Assessment — PrinterForge

Owner: A.R.J. Rule: Rust only where a measured benefit exists, with a safe fallback.

## Hot path assessed

Job-queue parsing: turning `lpstat -o` output into validated job rows with counts, total bytes, and a checksum. The other candidate paths are not hot: `lpstat -p/-a/-d/-v` output is a handful of lines per printer, `lpoptions` output is one line per printer, and a snapshot is dominated by spawning the CUPS client tools themselves (five `lpstat` calls plus one `lpoptions` per printer), which no parser helper can remove.

## Measurement

`cargo build --release --manifest-path rust/Cargo.toml`, then `node tools/bench.mjs`. Identical input for both implementations, identical output required (the benchmark fails on any mismatch, including the shared 4,096-row safety cap). Rust timing includes process spawn and stdin transfer, because that is how a helper would actually be used. The build machine was under shared load from parallel work, so absolute times are pessimistic; the comparison is what matters.

| Workload | JavaScript | Rust helper (incl. spawn) | Speedup |
|---|---|---|---|
| Realistic busy queue, 40 jobs | 0.924 ms | 30.004 ms | 0.03x |
| Large queue, 1,000 jobs | 23.977 ms | 50.5 ms | 0.47x |
| Synthetic huge queue, 100,000 jobs (capped at 4,096 rows) | 203.281 ms | 259.49 ms | 0.78x |

All three outputs were identical between JavaScript and Rust.

## Decision

Defer Rust; do not ship a helper. At every realistic queue size the helper's process spawn alone costs far more than the entire JavaScript parse, and even on a synthetic 100,000-job queue that the safety cap truncates, spawn plus stdin transfer still makes Rust slower end to end. Real CUPS queues hold tens of jobs, not thousands. The JavaScript parsers in `core.js` are therefore the shipped path, with row caps, output caps, and timeouts as their safety bounds.

The benchmark source is kept in `rust/` so the decision can be re-measured if the refresh model changes. Revisit only if a future feature parses sustained high-volume print data where a long-lived Rust process could amortise spawn cost.
