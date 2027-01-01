//! What C1 shows of a VM. A line names the two files of a trace as in whole.rs, and has under `asked` the questions of
//! test/whole-views.js: `["step", 5]`, `["changes", 5, "here"]`. Each answer is a line of its own.

use crate::whole::files_of;
use crate::{read_to, Told, DEEPEST};
use c1_core::explain::explain;
use c1_core::formula::Formulas;
use c1_core::ir::json::Json;
use c1_core::view::asked::answer;
use c1_core::view::held::View;
use c1_core::view::out::Record;
use c1_core::walk::whole::Whole;
use std::collections::HashMap;
use std::rc::Rc;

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
