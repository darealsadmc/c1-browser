//! c1-core TABLES STEPS INDEX: reads the first two files and writes the third.

use std::{env, fs, process::ExitCode, time::Instant};

fn run() -> Result<(), String> {
    let given: Vec<String> = env::args().skip(1).collect();
    let [tables, steps, out] = given.as_slice() else {
        return Err("c1-core TABLES STEPS INDEX".into());
    };
    let read = |path: &String| fs::read(path).map_err(|fault| format!("{path}: {fault}"));
    let (tables, steps) = (read(tables)?, read(steps)?);
    let begun = Instant::now();
    let index = c1_core::index(&tables, &steps)?;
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
