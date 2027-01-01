//! c1-core TABLES STEPS INDEX [goes-on]: reads the first two files and writes the third. Prints how many microseconds
//! that took, without the files.
//! c1-core walk: reads the size of a question, eight bytes, and the question from its standard input, and writes the
//! answer to its standard output in the same way. For the tests: C1 itself has the core as WASM, see core/wasm.

use std::io::{stdin, stdout, Read, Write};
use std::{env, fs, process::ExitCode, time::Instant};

fn walk() -> Result<(), String> {
    c1_core::repairs::switch_off(); // It is only compared with the JavaScript.
    let begun = Instant::now();
    let told = |fault: std::io::Error| fault.to_string();
    let mut size = [0; 8];
    stdin().read_exact(&mut size).map_err(told)?;
    let size = u64::from_le_bytes(size);
    let mut question = Vec::new();
    stdin().take(size).read_to_end(&mut question).map_err(told)?;
    if question.len() as u64 != size {
        return Err("the question ends too early".into());
    }
    let answer = c1_core::walk(&question, &|| begun.elapsed().as_micros() as u64).map_err(|fault| fault.to_string())?;
    let mut out = stdout();
    let size = (answer.len() as u64).to_le_bytes();
    out.write_all(&size).and_then(|()| out.write_all(&answer)).and_then(|()| out.flush()).map_err(told)?;
    // It ends when nobody has anything to say to it any more, so that others can look how much memory it took.
    stdin().read_to_end(&mut question).map(|_| ()).map_err(told)
}
fn run() -> Result<(), String> {
    let given: Vec<String> = env::args().skip(1).collect();
    let (tables, steps, out, goes_on) = match given.as_slice() {
        [verb] if verb == "walk" => return walk(),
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
