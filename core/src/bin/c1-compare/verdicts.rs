//! Whether a lift is one of a VM, for test/core-verdict.test.js. A line has a lift, and `other` with the one of another
//! input.

use crate::whole::{place as place_text, value};
use crate::{lifts, read_to, Told, DEEPEST};

use c1_core::formula::text::quoted;
use c1_core::formula::Formulas;
use c1_core::ir::json::Json;
use c1_core::value::text_of_number;
use c1_core::verdict::after::After;
use c1_core::verdict::comparison::{recorded, HELPERS};
use c1_core::verdict::{against, elsewhere_text, signs_of, tie_of, Signs, Tie};

use std::collections::HashMap;

fn text(one: &str) -> String {
    quoted(&one.encode_utf16().collect::<Vec<_>>())
}
fn maybe(one: Option<String>) -> String {
    one.map_or("null".into(), |one| text(&one))
}
fn told(one: &Signs) -> String {
    let why: Vec<String> = one.why.iter().map(|line| text(line)).collect();
    let flags = [one.has_operands, one.is_text, one.is_loose, one.is_one_by_one].map(|is| is.to_string());
    let same = one.same.map_or("null".into(), text_of_number);
    let (verdict, why) = (text(one.verdict.name()), why.join(","));
    format!("[{verdict},[{why}],{same},{},{},{}]", one.back, flags.join(","), one.programs)
}
pub fn told_all(all: &mut Formulas, line: &str) -> Told<()> {
    let json = read_to(line, DEEPEST)?;
    let lifted = lifts::lifted(all, &json)?;
    let other = json.get("other").map(|json| lifts::lifted(all, json)).transpose()?;
    let tie = match tie_of(all, &lifted) {
        Tie::Nothing => "nothing",
        Tie::OneValue => "one value",
        Tie::More => "more",
    };
    let compared = other.map_or("null".into(), |other| told(&signs_of(all, &lifted, Some(&other))));
    let one = against(all, &lifted, lifted.picker.count);
    let shares = [one.work, one.share].map(text_of_number).join(",");
    let words = [one.missing, one.kind.map(str::to_owned), elsewhere_text(one.work)].map(maybe).join(",");
    println!("[{},{compared},{},{shares},{words}]", text(tie), told(&one.signs));
    Ok(())
}
/// What each run left behind, and how it is compared with a program. `names`: what that calls the objects.
pub fn told_left(all: &mut Formulas, line: &str) -> Told<()> {
    let json = read_to(line, DEEPEST)?;
    let lifted = lifts::lifted(all, &json)?;
    let mut names = HashMap::new();
    for pair in json.get("called").and_then(Json::list).unwrap_or(&[]) {
        if let Some([id, name]) = pair.list() {
            names.insert(id.count().ok_or("no number")? as u32, name.text().ok_or("no name")?.to_owned());
        }
    }
    let list = |all: &[String]| format!("[{}]", all.iter().map(|one| text(one)).collect::<Vec<_>>().join(","));
    let mut out = Vec::new();
    for (n, run) in lifted.runs.iter().enumerate() {
        let after = After::of(all, &lifted, run);
        let mut cells = Vec::new();
        for at in &after.order {
            let v = after.get(*at).ok_or("a place without a value")?;
            let (is_seen, is_gone) = (after.seen.contains(at), after.gone.contains(at));
            cells.push(format!("[{},{},{is_seen},{is_gone}]", place_text(all, *at), value(all, v)));
        }
        let mut changed: Vec<u32> = after.changed.iter().copied().collect();
        changed.sort_unstable();
        let mut since: Vec<(u32, usize)> = after.since.iter().map(|(id, later)| (*id, later.len())).collect();
        since.sort_unstable();
        let since: Vec<String> = since.into_iter().map(|(id, count)| format!("[{id},{count}]")).collect();
        let found = recorded(all, &lifted, n, &after, &names).map_or("null".into(), |found| {
            let lists = [&found.checks, &found.more, &found.gaps].map(|all| list(all)).join(",");
            format!("[{lists},{},{}]", text(&found.text), text(found.compared))
        });
        out.push(format!("[[{}],{changed:?},[{}],{found}]", cells.join(","), since.join(",")));
    }
    println!("[{},{}]", text(HELPERS), out.join(","));
    Ok(())
}
