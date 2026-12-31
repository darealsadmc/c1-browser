//! c1-ir FILE: reads a file of the IR and says which rules of docs/IR.md it breaks. c1-ir FILE print: writes it as
//! JavaScript that does the same.

use c1_core::ir::{check::check, print::print, program::program, program::Limits};
use std::{env, fs::File, io::BufReader, process::ExitCode};

fn main() -> ExitCode {
    let given: Vec<String> = env::args().skip(1).collect();
    let (path, prints) = match given.as_slice() {
        [path] => (path, false),
        [path, word] if word == "print" => (path, true),
        _ => {
            eprintln!("c1-ir FILE [print]");
            return ExitCode::FAILURE;
        }
    };
    let file = match File::open(path) {
        Ok(file) => BufReader::new(file),
        Err(why) => {
            eprintln!("{path}: {why}");
            return ExitCode::FAILURE;
        }
    };
    let (faults, program) = match program(file, &Limits::default()) {
        Ok(program) => (check(&program), Some(program)),
        Err(fault) => (vec![fault], None),
    };
    for fault in &faults {
        println!("line {}, rule {}: {}", fault.line, fault.rule, fault.what);
    }
    if let Some(program) = program.filter(|_| faults.is_empty()) {
        if prints {
            return match print(&program) {
                Ok(code) => {
                    println!("{code}");
                    ExitCode::SUCCESS
                }
                Err(why) => {
                    eprintln!("{why}");
                    ExitCode::FAILURE
                }
            };
        }
        let blocks: usize = program.functions.values().map(|one| one.blocks.len()).sum();
        println!("right: {} functions, {blocks} blocks", program.functions.len());
        program.missing.iter().for_each(|what| println!("not whole: {what}"));
        return ExitCode::SUCCESS;
    }
    ExitCode::FAILURE
}
