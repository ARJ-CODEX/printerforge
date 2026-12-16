// PrinterForge Rust benchmark by A.R.J: lpstat -o job parsing in
// JavaScript (core.parseJobs, the shipped path) vs a Rust helper process
// (including spawn and stdin transfer, as a helper would really be used).
// Identical input and identical output required, including the row cap.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
const core = createRequire(import.meta.url)('../core.js');
const root = path.dirname(new URL(import.meta.url).pathname) + '/..';
const rustBin = path.join(root, 'rust/target/release/printerforge-lpstat');
if (!fs.existsSync(rustBin)) {
  console.error('Build first: cargo build --release --manifest-path rust/Cargo.toml');
  process.exit(1);
}
function jsParse(text) {
  const { jobs, skipped } = core.parseJobs(text);
  let bytes = 0, checksum = 0n;
  for (const j of jobs) {
    bytes += j.sizeBytes;
    checksum = (checksum + ((BigInt(j.number) * 1000003n) ^ BigInt(j.sizeBytes))) & ((1n << 64n) - 1n);
  }
  return { jobs: jobs.length, skipped, bytes, checksum: Number(checksum) };
}
function rustParse(text) {
  const out = execFileSync(rustBin, [], { input: text, encoding: 'utf8' });
  return JSON.parse(out.trim());
}
function synthetic(n) {
  const lines = [];
  for (let i = 0; i < n; i++) {
    const printer = ['OfficeJet', 'LaserPro', 'PhotoPrinter'][i % 3];
    lines.push(`${printer}-${100 + i}  user${i % 5}  ${1024 * ((i % 997) + 1)}  Mon 01 Dec 2025 09:01:02 AM CET`);
  }
  return lines.join('\n') + '\n';
}
function bench(label, text, runs) {
  const jsOut = jsParse(text), rustOut = rustParse(text);
  const identical = JSON.stringify(jsOut) === JSON.stringify(rustOut);
  let t = performance.now();
  for (let i = 0; i < runs; i++) jsParse(text);
  const jsMs = (performance.now() - t) / runs;
  t = performance.now();
  for (let i = 0; i < runs; i++) rustParse(text);
  const rustMs = (performance.now() - t) / runs;
  const result = { label, lines: text.split('\n').length - 1, runs, identical,
    jsMsPerParse: +jsMs.toFixed(3), rustMsPerParseInclSpawn: +rustMs.toFixed(3),
    speedupInclSpawn: +(jsMs / rustMs).toFixed(2), output: jsOut };
  console.log(JSON.stringify(result, null, 2));
  return result;
}
const results = [];
results.push(bench('realistic busy queue (40 jobs)', synthetic(40), 200));
results.push(bench('large queue (1000 jobs)', synthetic(1000), 200));
results.push(bench('synthetic huge queue (100000 jobs, capped at 4096)', synthetic(100000), 20));
if (results.some(r => !r.identical)) { console.error('OUTPUT MISMATCH'); process.exit(1); }
console.log('All outputs identical between JavaScript and Rust.');
