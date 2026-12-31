//! c1-core TABLES STEPS INDEX [goes-on]: reads the first two files and writes the third. Prints how many microseconds
//! that took, without the files.

use std::{env, fs, process::ExitCode, time::Instant};

fn run() -> Result<(), String> {
    let given: Vec<String> = env::args().skip(1).collect();
    let (tables, steps, out, goes_on) = match given.as_slice() {
        [tables, steps, out] => (tables, steps, out, false),
        [tables, steps, out, word] if word == "goes-on" => (tables, steps, out, true),
        _ => return Err("c1-core TABLES STEPS INDEX [goes-on]".into()),
    };
    let read = |path: &String| fs::read(path).map_err(|fault| format!("{path}: {fault}"));
    let (tables, steps) = (read(tables)?, read(steps)?);
    let begun = Instant::now();
    let index = c1_core::index(&tables, &steps, goes_on).map_err(|fault| fault.to_string())?;
    println!("{}", begun.elapsed().as_micros());
    fs::write(out, index).map_err(|fault| format!("{out}: {fault}"))
}
fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(fault) => {
            eprintln!("{fault}");
            ExitCode::FAILURE
        }
    }
}
