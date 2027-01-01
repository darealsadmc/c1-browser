//! What a script read most by number, in a sentence for a person: the same as `mostReadText` of src/most-read.js.

use crate::fault::Fault;
use crate::formula::text::quoted;
use crate::walk::most_read::{Read, Thing};
use crate::walk::whole::Whole;

fn name_of(of: &Thing) -> String {
    match of {
        Thing::Text { length, beginning } => format!("a text of {length} characters ({})", quoted(beginning)),
        Thing::List(id) => format!("the list #{id}"),
        Thing::Typed(id, about) => format!("the {about} #{id}"),
    }
}
/// Goes through the trace once more. `ended`: why a part of the trace was not looked through for a dispatcher, if somebody ended that
pub fn told(whole: &mut Whole, ended: Option<&str>) -> Result<String, Fault> {
    let all = whole.most_read()?;
    if all.is_empty() {
        return Ok("Nothing was read by number often enough to be a program.".into());
    }
    let each =
        |Read { of, reads, addresses }: &Read| format!("{} read {reads} times at {addresses} addresses", name_of(of));
    let each: Vec<String> = all.iter().map(each).collect();
    let ended = ended.map_or(String::new(), |why| format!(", and not all was looked through. {why}"));
    Ok(format!("Read by number most: {}. None of it was seen to pick code{ended}.", each.join("; ")))
}
