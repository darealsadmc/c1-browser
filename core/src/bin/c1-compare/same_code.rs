//! What c1-compare says of functions that are the same: test/core-same-code.test.js writes the tables of two recordings
//! in each line, byte by byte.

use crate::{read_to, Told, DEEPEST};
use c1_core::formula::Formulas;
use c1_core::ir::json::Json;
use c1_core::table::Bytes;
use c1_core::value::Texts;
use c1_core::walk::code::{read, Code};
use c1_core::walk::same_code::{content_of, join_copies, number_like, pair_codes, work_of, Recorded};

fn tables(json: &Json, name: &str) -> Told<(Code, Texts)> {
    let bytes = json.get(name).and_then(Json::list).ok_or("a recording is missing")?;
    let bytes: Vec<u8> = bytes.iter().filter_map(|n| Some(n.count()? as u8)).collect();
    let mut texts = Texts::new();
    let code = read(&mut Bytes::new(&bytes), &mut texts).map_err(|e| format!("{e:?}"))?;
    Ok((code, texts))
}
fn numbers(code: &Code) -> Vec<u32> {
    code.functions.iter().map(|of| of.number).collect()
}
/// For each the first one that is equal
fn first_of(all: Vec<Vec<u8>>) -> Vec<Option<usize>> {
    all.iter().map(|one| all.iter().position(|other| other == one)).collect()
}
fn list(all: Vec<Option<usize>>) -> String {
    let all: Vec<String> = all.iter().map(|n| n.map_or("null".into(), |n| n.to_string())).collect();
    format!("[{}]", all.join(","))
}
pub fn told_all(_: &mut Formulas, line: &str) -> Told<()> {
    let json = read_to(line, DEEPEST)?;
    let ((mut code, mut texts), (mut known, mut known_texts)) = (tables(&json, "code")?, tables(&json, "known")?);
    let of = |code: &Code, texts: &mut Texts| {
        let contents = code.functions.iter().map(|of| content_of(code, texts, of)).collect();
        let works = (0..code.functions.len()).map(|n| work_of(code, texts, n)).collect();
        format!("{},{}", list(first_of(contents)), list(first_of(works)))
    };
    let same = of(&code, &mut texts);
    let mut other = Recorded { code: &known, texts: &mut known_texts };
    let pairs = pair_codes(&mut Recorded { code: &code, texts: &mut texts }, &mut other);
    let but = json.get("but").and_then(Json::count).map(|n| n as u32);
    join_copies(&mut known, &mut known_texts, but);
    number_like(&mut code, &mut texts, &mut Recorded { code: &known, texts: &mut known_texts });
    let like = numbers(&code);
    join_copies(&mut code, &mut texts, but);
    println!("[{same},{},{:?},{like:?},{:?}]", list(pairs), numbers(&known), numbers(&code));
    Ok(())
}
