//! c1-core walk: reads the size of a question, eight bytes, and the question from its standard input, and writes the
//! answer to its standard output in the same way. For the tests: C1 itself has the core as WASM, see core/wasm.

use std::io::{stdin, stdout, Read, Write};
use std::{env, process::ExitCode, time::Instant};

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
fn main() -> ExitCode {
    let run = if env::args().skip(1).eq(["walk"]) { walk() } else { Err("c1-core walk".into()) };
    match run {
        Ok(()) => ExitCode::SUCCESS,
        Err(fault) => {
            eprintln!("{fault}");
            ExitCode::FAILURE
        }
    }
}
