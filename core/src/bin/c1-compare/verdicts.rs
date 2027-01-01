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
use c1_core::verdict::peel::{peeled, with_turns, Asked, Peeled, Program};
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

fn told_peeled(one: &Peeled) -> String {
    let list = |all: &[String]| format!("[{}]", all.iter().map(|one| text(one)).collect::<Vec<_>>().join(","));
    let mut names: Vec<(&u32, &String)> = one.names.iter().collect();
    names.sort_unstable();
    let names: Vec<String> = names.into_iter().map(|(id, name)| format!("[{id},{}]", text(name))).collect();
    let cut: Vec<String> =
        one.cut_texts.iter().map(|(all, known)| format!("[{},{known}]", text_of_number(*all))).collect();
    format!(
        "[{},{},{},{},[{}],[{}],{},{}]",
        list(&one.lines),
        text(&one.call),
        list(&one.args),
        list(&one.unknown),
        cut.join(","),
        names.join(","),
        list(&one.missing),
        list(&one.collections),
    )
}
/// The script of a program in all three ways, and the program with an end for its loops. `program`: its code, its
/// parameters, what lay in each place, and the lists that came in as a whole.
pub fn told_scripts(all: &mut Formulas, line: &str) -> Told<()> {
    let json = read_to(line, DEEPEST)?;
    let lifted = lifts::lifted(all, &json)?;
    let Some([code, params, cells, whole, most]) = json.get("program").and_then(Json::list) else {
        return Err("no program".into());
    };
    let code = code.text().ok_or("no code")?;
    let mut given = Vec::new();
    for one in params.list().unwrap_or(&[]) {
        let Some([name, v]) = one.list() else { return Err("no parameter".into()) };
        given.push((name.text().ok_or("no name")?.to_owned(), lifts::thing(all, v)?));
    }
    let mut places = Vec::new();
    for one in cells.list().unwrap_or(&[]) {
        let Some([at, v]) = one.list() else { return Err("no place".into()) };
        places.push((lifts::place(all, at, lifts::is_global(at))?, lifts::thing(all, v)?));
    }
    let whole = whole.list().unwrap_or(&[]).iter().filter_map(|id| Some(id.count()? as u32)).collect();
    let program = Program { code, params: &given, cells: &places };
    let mut found = Vec::new();
    for asked in [Asked::Unseen, Asked::Told, Asked::Stops(&whole)] {
        found.push(told_peeled(&peeled(all, &lifted, &program, asked)));
    }
    found.push(text(&with_turns(code, most.count().ok_or("no number")? as usize)));
    println!("[{}]", found.join(","));
    Ok(())
}
