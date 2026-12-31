//! A whole trace: the question that test/core-follow.test.js wrote into a file.

use crate::Told;

pub fn told(file: &str) -> Told<String> {
    let question = std::fs::read(file).map_err(|fault| format!("{file}: {fault}"))?;
    let answer = c1_core::deep(|| c1_core::taint::follow::follow(&question)).map_err(|fault| fault.to_string())?;
    answer.map_err(|fault| fault.to_string())
}
