//! Who put the values into objects that a VM found there. A line names the two files of a trace as in whole.rs. With
//! `asked` it has questions of its own, `[object, name, from, to, value]`, where `{"object": 3}` is an object and
//! `{"cut": 3}` a text that is not known whole. Without it the questions are those of the VM in the trace. The answer is
//! a list of `[object, name, step, answer]`.

use crate::whole::files_of;
use crate::{read_to, value, Told, DEEPEST};
use c1_core::formula::text::quoted;
use c1_core::formula::Formulas;
use c1_core::ir::json::Json;
use c1_core::walk::who_put::{questions, who_put, Answer, Asked, Cell, Found};
use c1_core::walk::whole::Whole;

fn asked_in(all: &mut Formulas, one: &Json) -> Told<(Cell, Asked)> {
    let Some([object, name, from, to, v]) = one.list() else { return Err("a question has five parts".into()) };
    let number = |v: &Json| v.count().ok_or("this is no number");
    let object = number(object)? as u32;
    let name: std::rc::Rc<[u16]> = name.text().ok_or("a name is a text")?.encode_utf16().collect();
    let id = |what: &str| v.get(what).and_then(Json::count).map(|id| id as u32);
    let v = match id("cut").map(Found::Cut).or_else(|| id("object").map(Found::Object)) {
        Some(found) => found,
        None => {
            let v = value(all, v)?;
            Found::of(&mut all.texts, v)
        }
    };
    Ok(((object, name.clone(), 0), Asked { object, name, from: number(from)?, to: number(to)?, v }))
}
fn told(answer: &Answer) -> String {
    let units = |text: &String| quoted(&text.encode_utf16().collect::<Vec<_>>());
    let code = answer.code.map_or("null".into(), |code| code.to_string());
    let why = answer.why.as_ref().map_or(String::new(), |why| format!(",\"why\":{}", units(why)));
    format!("{{\"code\":{code},\"isCertain\":{}{why}}}", answer.is_certain)
}
pub fn told_all(all: &mut Formulas, line: &str) -> Told<()> {
    let line = read_to(line, DEEPEST)?;
    let (question, steps) = files_of(&line)?;
    let host = &steps.as_slice();
    let found = match line.get("asked").and_then(Json::list) {
        Some(asked) => asked.iter().map(|one| asked_in(all, one)).collect::<Told<Vec<_>>>()?,
        None => {
            let lifted =
                Whole::of(&question, host).and_then(|mut whole| whole.lift(1)).map_err(|why| why.to_string())?;
            let Some((mut all, lifted)) = lifted else { return Ok(println!("null")) };
            questions(&mut all, lifted.states.as_ref().ok_or("nobody wrote down what the VM held")?)
        }
    };
    let (cells, asked): (Vec<Cell>, Vec<Asked>) = found.into_iter().unzip();
    let started = std::time::Instant::now();
    let answers = who_put(&question, host, &asked).map_err(|why| why.to_string())?;
    if line.get("time").is_some() {
        eprintln!("{} questions in {:?}", asked.len(), started.elapsed());
    }
    let one = |((object, name, step), answer): (&Cell, &Option<Answer>)| {
        format!("[{object},{},{step},{}]", quoted(name), answer.as_ref().map_or("null".into(), told))
    };
    println!("[{}]", cells.iter().zip(&answers).map(one).collect::<Vec<_>>().join(","));
    Ok(())
}
