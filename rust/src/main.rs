// PrinterForge Rust benchmark helper by A.R.J.
// Parses `lpstat -o` job lines from stdin and prints counts, total bytes,
// and a checksum as JSON. Mirrors core.parseJobs including the 4096-row
// safety cap, so the benchmark compares identical work and output.
use std::io::Read;

fn valid_printer(s: &str) -> bool {
    if s.is_empty() || s.len() > 128 || s.contains("..") || s.ends_with('.') || s.ends_with('-') {
        return false;
    }
    let mut chars = s.chars();
    match chars.next() {
        Some(c) if c.is_ascii_alphanumeric() => {}
        _ => return false,
    }
    s.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-')
}

fn parse_job_id(s: &str) -> Option<(String, u64)> {
    let (printer, number) = s.rsplit_once('-')?;
    if !valid_printer(printer) || number.is_empty() || number.len() > 10 {
        return None;
    }
    if !number.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let n: u64 = number.parse().ok()?;
    if n < 1 {
        return None;
    }
    Some((printer.to_string(), n))
}

fn main() {
    let mut input = String::new();
    let _ = std::io::stdin().read_to_string(&mut input);
    let mut jobs: u64 = 0;
    let mut skipped: u64 = 0;
    let mut bytes: u64 = 0;
    let mut checksum: u64 = 0;
    for line in input.lines() {
        if line.trim().is_empty() {
            continue;
        }
        let fields: Vec<&str> = line.split_whitespace().collect();
        let parsed = if fields.len() >= 4 {
            match (parse_job_id(fields[0]), fields[2].parse::<u64>()) {
                (Some((_, number)), Ok(size)) => Some((number, size)),
                _ => None,
            }
        } else {
            None
        };
        match parsed {
            Some((number, size)) => {
                jobs += 1;
                bytes += size;
                checksum = checksum.wrapping_add(number.wrapping_mul(1_000_003) ^ size);
                if jobs >= 4096 {
                    break;
                }
            }
            None => skipped += 1,
        }
    }
    println!("{{\"jobs\":{},\"skipped\":{},\"bytes\":{},\"checksum\":{}}}",
        jobs, skipped, bytes, checksum);
}
