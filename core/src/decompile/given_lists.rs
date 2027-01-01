//! Lists that a function of the script gave, where its text cannot stand in the code because it uses more than what it
//! is given: `base64ToBytes(s)` with a decoder of the browser in it. What it gave for the same in the recording is
//! written down in its place, and for anything else the code stops.

use crate::formula::Formulas;
use crate::lifted::{GivenList, Id, Key, Lifted, Place};
use crate::value::Val;
use crate::verdict::comparison::{literal, typed_kind};
use std::collections::{HashMap, HashSet};

/// Units of all that one function gave. What is longer hides the program.
const MOST_TEXT: usize = 20_000;

/// What the recording says of some lists: each entry that was read, and the length
struct Seen {
    entries: HashMap<u32, HashMap<u32, Val>>,
    lengths: HashMap<u32, f64>,
    /// Somebody wrote into them, so nothing says what was in there at first.
    changed: HashSet<u32>,
}
impl Seen {
    fn of(all: &Formulas, lifted: &Lifted, lists: &HashSet<u32>) -> Self {
        let mut seen = Seen { entries: HashMap::new(), lengths: HashMap::new(), changed: HashSet::new() };
        for x in lifted.steps.iter().flat_map(|step| &step.stretches) {
            for (place, v) in &x.reads {
                let Place::Entry(id, key) = place else { continue };
                match (key, v) {
                    _ if !lists.contains(id) => {}
                    (Key::Index(n), v) => _ = seen.entries.entry(*id).or_default().insert(*n, *v),
                    (Key::Name(name), Val::Number(n)) if all.is_word(*name, "length") => {
                        _ = seen.lengths.insert(*id, *n)
                    }
                    _ => {}
                }
            }
            let written = x.effects().map(|e| e.place).chain(x.aside.iter().map(|(place, _)| *place));
            seen.changed.extend(written.filter_map(|place| match place {
                Place::Entry(id, _) => Some(id),
                _ => None,
            }));
            let given = x.calls().flat_map(|call| call.given.iter().filter_map(|id| u32::try_from(*id).ok()));
            seen.changed.extend(given);
        }
        seen
    }
    /// The list as JavaScript, if all of it was read
    fn text(&self, all: &mut Formulas, lifted: &Lifted, id: u32) -> Option<String> {
        let length = *self.lengths.get(&id).filter(|_| !self.changed.contains(&id))?;
        let entries = self.entries.get(&id);
        let count = entries.map_or(0, HashMap::len);
        #[allow(clippy::cast_precision_loss, reason = "no list has so many entries")]
        if count as f64 != length {
            return None;
        }
        let texts: Option<Vec<String>> =
            (0..).take(count).map(|n| entries?.get(&n).and_then(|v| literal(all, *v))).collect();
        let text = texts?.join(", ");
        let kind = lifted.kinds.get(&id)?;
        if all.is_word(kind.what, "Array") {
            return Some(format!("[{text}]"));
        }
        let name = typed_kind(&all.written(kind.about)).filter(|_| all.is_word(kind.what, "typed"))?;
        Some(format!("{name}.of({text})"))
    }
}

/// The lines of a function with this name that gives what the one at `place` gave. Nothing if not all of that is known.
pub fn answers_of(all: &mut Formulas, lifted: &Lifted, place: Id, name: &str) -> Option<Vec<String>> {
    let own: Vec<&GivenList> = lifted.beside.given_lists.iter().filter(|one| one.place == place).collect();
    if own.is_empty() {
        return None;
    }
    let seen = Seen::of(all, lifted, &own.iter().map(|one| one.list).collect());
    let mut cases: Vec<(String, String)> = Vec::new();
    let mut length = 0;
    for one in own {
        let mut asked = vec![format!("given.length === {}", one.args.len())];
        for (n, v) in one.args.iter().enumerate() {
            let text = literal(all, *v)?;
            // `===` takes -0 for 0, and no NaN for another one.
            let is_exact = !matches!(v, Val::Number(x) if *x == 0.0 || x.is_nan());
            asked.push(if is_exact {
                format!("given[{n}] === {text}")
            } else {
                format!("Object.is(given[{n}], {text})")
            });
        }
        let case = asked.join(" && ");
        let list = seen.text(all, lifted, one.list)?;
        match cases.iter().find(|(known, _)| *known == case) {
            Some((_, known)) if *known != list => return None, // It does not hang on what it is given alone.
            Some(_) => {}
            None => {
                length += case.len() + list.len();
                if length > MOST_TEXT {
                    return None;
                }
                cases.push((case, list));
            }
        }
    }
    let mut lines =
        vec![format!("const {name} = (...given) => {{ // What a function of the script gave in the recording")];
    lines.extend(cases.into_iter().map(|(case, list)| format!("  if ({case}) return {list};")));
    lines.extend(["  return stopped(\"nobody recorded what it gives for this\");", "};"].map(String::from));
    Some(lines)
}
