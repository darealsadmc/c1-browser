//! What C1 shows of a VM. A line names the two files of a trace as in whole.rs, and has under `asked` the questions of
//! test/whole-views.js: `["step", 5]`, `["changes", 5, "here"]`. Each answer is a line of its own.

use crate::whole::files_of;
use crate::{read_to, Told, DEEPEST};
use c1_core::explain::explain;
use c1_core::formula::Formulas;
use c1_core::ir::json::Json;
use c1_core::view::held::{Against, Shown, View};
use c1_core::view::out::{Out, Record};
use c1_core::walk::whole::Whole;
use std::collections::HashMap;
use std::rc::Rc;

fn answer(all: &mut Formulas, view: &mut View, asked: &[Json]) -> Told<Out> {
    let text = |n: usize| asked.get(n).and_then(Json::text).ok_or_else(|| format!("{n} is no text"));
    let count = |n: usize| asked.get(n).and_then(Json::count).map(|n| n as usize);
    let need = |n: usize| count(n).ok_or_else(|| format!("{n} is no number"));
    Ok(match text(0)? {
        "meta" => view.meta(),
        "step" => {
            let open = asked.get(2).and_then(Json::list).unwrap_or(&[]).iter().filter_map(Json::count);
            let open = open.map(|id| id as u32).collect();
            let cells = count(4).unwrap_or(Shown::default().cells);
            view.step(all, need(1)?, &Shown { open, after: count(3).unwrap_or(0), cells })
        }
        "changes" => {
            let against = match (text(2), count(2)) {
                (Ok("last"), _) => Against::Last,
                (Ok("here"), _) => Against::Here,
                (_, Some(n)) => Against::Step(n),
                _ => return Err("nothing to compare with".into()),
            };
            view.changes(all, need(1)?, &against)
        }
        "near" => view.near(all, need(1)?, need(2)?),
        "going on" => {
            let all = asked.get(1).and_then(Json::list).unwrap_or(&[]).iter().filter_map(Json::count);
            Out::list(all.map(|at| view.going_on(at as f64)))
        }
        "address" => view.address(need(1)?).into(),
        "ran in" => {
            let steps = asked.get(1).and_then(Json::list).unwrap_or(&[]).iter().filter_map(Json::count);
            view.ran_in(&steps.map(|at| at as f64).collect::<Vec<_>>())
        }
        "value" => view.value(all, text(1)?, need(2)?, count(3).unwrap_or(0), count(4).unwrap_or(100))?,
        "origin" => view.origin(all, text(1)?, need(2)?)?,
        "uses" => view.uses(all, text(1)?, need(2)?)?,
        what => return Err(format!("nobody knows {what}")),
    })
}
pub fn told_all(_: &mut Formulas, line: &str) -> Told<()> {
    let line = read_to(line, DEEPEST)?;
    let (question, steps) = files_of(&line)?;
    let host = &steps.as_slice();
    let found = Whole::of(&question, host).and_then(|mut whole| whole.lift(1)).map_err(|why| why.to_string())?;
    let Some((mut all, lifted)) = found else { return Ok(println!("null")) };
    let explained = explain(&mut all, &lifted);
    let mut choices = HashMap::new();
    for pair in line.get("choices").and_then(Json::list).unwrap_or(&[]) {
        if let Some([slot, role]) = pair.list() {
            choices.extend(slot.text().zip(role.text()).map(|(slot, role)| (slot.to_owned(), role.to_owned())));
        }
    }
    let view = View::new(&mut all, Rc::new(lifted), Rc::new(explained), &choices);
    let mut view = view.ok_or("nobody wrote down what the VM held")?;
    for asked in line.get("asked").and_then(Json::list).unwrap_or(&[]) {
        let asked = asked.list().ok_or("a question is a list")?;
        let out = answer(&mut all, &mut view, asked);
        println!("{}", out.unwrap_or_else(|why| Record::default().with("fault", why).into()).json());
    }
    Ok(())
}
