//! Questions to a view as whoever shows it asks them: `["step", 5]`, `["changes", 5, "here"]`. An answer is JSON.

use super::held::{Against, Shown, View};
use super::out::Out;
use super::timeline::Columns;
use crate::formula::Formulas;
use crate::ir::json::Json;

/// `asked`: what is wanted, and the rest in the order in which the view takes it
pub fn answer(all: &mut Formulas, view: &mut View, asked: &[Json]) -> Result<Out, String> {
    let text = |n: usize| asked.get(n).and_then(Json::text).ok_or_else(|| format!("{n} is no text"));
    let count = |n: usize| asked.get(n).and_then(Json::count).map(|n| n as usize);
    let steps = view.steps();
    let is_there = |n: usize| if n < steps { Ok(n) } else { Err(format!("There are steps 0 to {}", steps.max(1) - 1)) };
    let need = |n: usize| count(n).ok_or_else(|| format!("{n} is no number"));
    let step = |n: usize| need(n).and_then(is_there);
    Ok(match text(0)? {
        "meta" => view.meta(),
        "step" => {
            let open = asked.get(2).and_then(Json::list).unwrap_or(&[]).iter().filter_map(Json::count);
            let open = open.map(|id| id as u32).collect();
            let cells = count(4).unwrap_or(Shown::default().cells);
            view.step(all, step(1)?, &Shown { open, after: count(3).unwrap_or(0), cells })
        }
        "changes" => {
            let against = match (text(2), count(2)) {
                (Ok("last"), _) => Against::Last,
                (Ok("here"), _) => Against::Here,
                (_, Some(n)) => Against::Step(is_there(n)?),
                _ => return Err("nothing to compare with".into()),
            };
            view.changes(all, step(1)?, &against)
        }
        "near" => view.near(all, need(1)?, need(2)?),
        "going on" => {
            let all = asked.get(1).and_then(Json::list).unwrap_or(&[]).iter().filter_map(Json::count);
            Out::list(all.map(|at| view.going_on(at as f64)))
        }
        "ran in" => {
            let steps = asked.get(1).and_then(Json::list).unwrap_or(&[]).iter().filter_map(Json::count);
            view.ran_in(&steps.map(|at| at as f64).collect::<Vec<_>>())
        }
        "address" => view.address(step(1)?).into(),
        "value" => view.value(all, text(1)?, step(2)?, count(3).unwrap_or(0), count(4).unwrap_or(100))?,
        "origin" => view.origin(all, text(1)?, step(2)?)?,
        "uses" => view.uses(all, text(1)?, step(2)?)?,
        "course" => view.course(&columns(asked, 1)?),
        "cells" => view.cells(all, text(1)?, need(2)?, &columns(asked, 3)?),
        "next at" => view.next_at(number(asked, 1)?, step(2)?).into(),
        "around" => view.around(need(1)?).ok_or("there is no such step")?,
        what => return Err(format!("nobody knows {what}")),
    })
}
fn number(asked: &[Json], n: usize) -> Result<f64, String> {
    match asked.get(n) {
        Some(Json::Number(x)) => Ok(*x),
        _ => Err(format!("{n} is no number")),
    }
}
/// How many columns, and the steps in them
fn columns(asked: &[Json], first: usize) -> Result<Columns, String> {
    let count = |n: usize| asked.get(n).and_then(Json::count).map(|n| n as usize).ok_or("that is no range of steps");
    Ok(Columns { wide: count(first)?, from: count(first + 1)?, to: count(first + 2)? })
}
