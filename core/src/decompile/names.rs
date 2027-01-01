//! What the places of a program are called in its code. The same as namesFor(), ownName() and needsOf() in
//! src/decompile.js, and NamedFunctions in src/named-functions.js.

use crate::formula::builtin::{is_reserved, is_standard};
use crate::formula::kind::Kind;
use crate::formula::{Formulas, Item, F};
use crate::instructions::fixed::id_of;
use crate::lifted::{is_it, Id, Lifted};
use crate::value::{text_of_number, Val};
use std::collections::{HashMap, HashSet};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Is {
    /// A list whose entries are variables of the code: `r3`
    Own,
    List,
    Variable,
    /// A function of the script that the code declares
    Function,
}
#[derive(Clone, Debug)]
pub struct Name {
    pub name: String,
    pub is: Is,
    pub f: F,
    /// Only one entry of it is used, so its name needs no number.
    pub is_one: bool,
    /// How many names of the function are older
    pub nth: usize,
}
/// Formula -> what it is called
pub type Names = HashMap<F, Name>;

/// What is the same in all functions of a program
#[derive(Default)]
pub struct Naming {
    /// The names of lists and variables in all functions
    pub taken: HashSet<String>,
    /// The variables that all functions share
    pub common: HashMap<Id, String>,
    /// Functions of the script that the program hands to others -> what the code calls them
    functions: HashMap<Id, String>,
    /// The same in the order in which they were found
    pub declared: Vec<Declared>,
}
/// A function of the script that the code has to declare
pub struct Declared {
    pub name: String,
    /// Where it stands: `function:4:120` or `maker:4:120`
    pub place: Id,
}
/// Which function it is and where its text begins, `("function", "120")`
fn place_in(text: &str) -> Option<(&str, &str)> {
    let mut parts = text.split(':');
    let (what, script, start) = (parts.next()?, parts.next()?, parts.next()?);
    let is_number = |text: &str| text.bytes().all(|b| b.is_ascii_digit());
    let is_place = matches!(what, "function" | "maker") && is_number(script) && is_number(start);
    (is_place && !start.is_empty() && parts.next().is_none()).then_some((what, start))
}
impl Naming {
    /// What the code calls the function that has this name in the formulas. One that an instruction only keeps, such as
    /// `me.fn ??= function () {}`, is an object like any other.
    fn function(&mut self, all: &mut Formulas, lifted: &Lifted, about: Id) -> Option<String> {
        if let Some(name) = self.functions.get(&about) {
            return Some(name.clone());
        }
        let mut place = about;
        if place_in(&all.written(about)).is_none() {
            let kept = lifted.runs.iter().find_map(|run| run.things.get(about)).and_then(id_of)?;
            let kind = lifted.kinds.get(&kept)?;
            let (what, about) = (all.written(kind.what), all.written(kind.about));
            place = all.word(&format!("{what}:{about}"));
        }
        let text = all.written(place);
        let (what, start) = place_in(&text).filter(|(what, _)| place == about || *what == "function")?;
        let first = format!("{}{start}", if what == "maker" { "make" } else { "fn" });
        let mut name = first.clone();
        let mut n = 2;
        while self.taken.contains(&name) {
            name = format!("{first}_{n}");
            n += 1;
        }
        self.taken.insert(name.clone());
        self.functions.insert(about, name.clone());
        self.declared.push(Declared { name: name.clone(), place });
        Some(name)
    }
}

/// What the names of one function hang on
pub struct About<'a> {
    /// Lists that only the interpreter has
    pub own: &'a HashSet<F>,
    /// Variables that other functions use too
    pub shared: &'a HashSet<Id>,
    /// The places that it writes to
    pub written: &'a HashSet<F>,
    /// The list that holds the program
    pub program: Val,
    /// The tops of stacks that are the same number each time
    pub fixed: &'a [F],
    /// Variable of the interpreter -> what its script calls it
    pub variables: &'a HashMap<Id, Id>,
    /// Name of a scope that is a register -> its number, and which of the scopes there it is
    pub registers: &'a HashMap<Id, (Option<f64>, u32)>,
    pub lifted: &'a Lifted,
}

/// Names that a variable would hide or that strict code refuses: those the written code calls by itself, such as
/// stopped(), and what V8 lists beside the variables of a function.
const NOT_FREE: [&str; 10] =
    ["arguments", "error", "eval", "inherited", "missing", "run", "stopped", "undefined", "unexplained", "vm"];

fn is_word(letter: char) -> bool {
    letter.is_ascii_alphanumeric() || letter == '_' || letter == '$'
}
fn split_digits(text: &str) -> (&str, &str) {
    let end = text.trim_end_matches(|letter: char| letter.is_ascii_digit()).len();
    text.split_at(end)
}
/// Whether a name looks like one of ours: `r3`, `mem2`, `q_1`, `code2_1`
fn is_like_ours(name: &str) -> bool {
    let is_ours = |name: &str| {
        let (head, _) = split_digits(name);
        let head = head.strip_suffix('_').unwrap_or(head);
        head == "mem" || head == "code" || (head.len() == 1 && head.as_bytes()[0].is_ascii_lowercase())
    };
    let (head, number) = split_digits(name);
    is_ours(name) || (!number.is_empty() && head.strip_suffix('_').is_some_and(is_ours))
}
/// A name that the script gave, unless it was made short or looks like one of ours
fn original(all: &mut Formulas, about: &About, name: Id) -> Option<String> {
    let given = all.written(*about.variables.get(&name)?);
    let is_long = given.len() > 1 && given.chars().all(is_word);
    let is_taken = is_standard(&given) || is_reserved(&given) || NOT_FREE.contains(&given.as_str());
    (is_long && !is_like_ours(&given) && !is_taken).then_some(given)
}
/// Whether it is a variable that the decompiler made, `t3`
fn is_helper(name: &str) -> bool {
    name.strip_prefix('t').is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
}
/// Whether an object is named by its number, `o12`, or by where it was met, `o#3`
fn is_numbered(name: &str) -> bool {
    let number = name.strip_prefix('o').map(|rest| rest.strip_prefix('#').unwrap_or(rest));
    number.is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
}
fn name_in(all: &Formulas, f: F) -> Option<Id> {
    if let Some(Item::Value(Val::Text(name))) = all.item(f, 0) {
        Some(name)
    } else {
        None
    }
}

/// `value`: what a formula stood for when the program began
pub fn names_for(
    all: &mut Formulas,
    formulas: &[F],
    naming: &mut Naming,
    about: &About,
    mut value: impl FnMut(&mut Formulas, F) -> Option<Val>,
) -> Names {
    let mut names = Names::new();
    let mut mine: HashSet<String> = HashSet::new(); // Registers are local, so each function may call them r
    let free = |taken: &HashSet<String>, mine: &HashSet<String>, wish: &str| {
        let mut name = wish.to_owned();
        let mut n = 2;
        while taken.contains(&name) || mine.contains(&name) {
            name = format!("{wish}{n}");
            n += 1;
        }
        name
    };
    let (mut seen, mut order) = (HashSet::new(), Vec::new());
    for f in formulas {
        order.extend(all.walk(*f).into_iter().filter(|g| seen.insert(*g)));
    }
    let cells: Vec<(F, F)> = order.iter().filter_map(|g| all.cell(*g)).collect();
    let stacks: HashSet<F> = about.fixed.iter().filter_map(|p| all.cell(*p)).map(|(list, _)| list).collect();
    let mut known = HashSet::new();
    let mut holders: Vec<F> = cells.iter().map(|(list, _)| *list).filter(|list| known.insert(*list)).collect();
    let register = |all: &Formulas, f: F| about.registers.get(&name_in(all, f)?).copied();
    // A closure that is a register is called like one, `r3`, so no list of registers can be `r`.
    if holders.iter().any(|f| about.own.contains(f) && register(all, *f).is_some()) {
        mine.insert("r".into());
    }
    // The registers are what the program writes to. A list that it only reads out of gets its name after them.
    let targets: HashSet<F> = about.written.iter().filter_map(|f| all.cell(*f)).map(|(list, _)| list).collect();
    holders.sort_by_key(|list| !targets.contains(list));
    for f in holders {
        let own = about.own.contains(&f);
        let Some(name) = name_in(all, f).filter(|_| matches!(all.kind(f), Kind::VAR | Kind::OBJECT)) else { continue };
        if is_helper(&all.written(name)) && !own {
            continue;
        }
        if let Some((number, level)) = register(all, f).filter(|_| own) {
            let slots: HashSet<F> = cells.iter().filter(|(list, _)| *list == f).map(|(_, key)| *key).collect();
            let number = number.map(text_of_number);
            let wish = number.map_or("v".into(), |n| format!("r{n}{}", if level > 0 { "_outer" } else { "" }));
            let name = free(&naming.taken, &mine, &wish);
            mine.insert(name.clone());
            names.insert(f, Name { nth: names.len(), name, is: Is::Own, f, is_one: slots.len() == 1 });
            continue;
        }
        let (name, is) = if own {
            let wish = if stacks.contains(&f) {
                "s_"
            } else if mine.contains("r") {
                "q"
            } else {
                "r"
            };
            let name = free(&naming.taken, &mine, wish);
            mine.insert(name.clone());
            (name, Is::Own)
        } else {
            let is_program = value(all, f).is_some_and(|v| is_it(v, about.program));
            let wish = original(all, about, name).unwrap_or(if is_program { "code" } else { "mem" }.into());
            let name = free(&naming.taken, &mine, &wish);
            naming.taken.insert(name.clone());
            (name, Is::List)
        };
        names.insert(f, Name { nth: names.len(), name, is, f, is_one: false });
    }
    for g in order {
        if names.contains_key(&g) {
            continue;
        }
        let Some(about_it) = name_in(all, g) else { continue };
        if all.is(g, Kind::OBJECT) {
            if let Some(name) = naming.function(all, about.lifted, about_it) {
                names.insert(g, Name { nth: names.len(), name, is: Is::Function, f: g, is_one: false });
            } else if is_numbered(&all.written(about_it)) {
                // An object that is only handed on, such as `this.scope`, is one that the program takes like any list.
                let name = free(&naming.taken, &mine, "mem");
                naming.taken.insert(name.clone());
                names.insert(g, Name { nth: names.len(), name, is: Is::List, f: g, is_one: false });
            }
        }
        if !all.is(g, Kind::VAR) {
            continue;
        }
        let text = all.written(about_it);
        let name = if is_helper(&text) {
            text
        } else if let Some(name) = naming.common.get(&about_it) {
            name.clone()
        } else {
            let wish = original(all, about, about_it).unwrap_or("v".into());
            let name = free(&naming.taken, &mine, &wish);
            naming.taken.insert(name.clone());
            name
        };
        if about.shared.contains(&about_it) {
            naming.common.insert(about_it, name.clone());
        }
        names.insert(g, Name { nth: names.len(), name, is: Is::Variable, f: g, is_one: false });
    }
    names
}

/// The variable for one place of a list that only the interpreter has. `q2` and 2 is not `q` and 22.
pub fn own_name(name: &Name, place: f64) -> String {
    if name.is_one {
        return name.name.clone();
    }
    let is_apart = name.name.ends_with(|letter: char| letter.is_ascii_digit());
    format!("{}{}{}", name.name, if is_apart { "_" } else { "" }, text_of_number(place))
}

/// A place that a function finds something in when it begins
#[derive(Clone, Debug)]
pub struct Need {
    pub name: String,
    pub f: F,
    pub is_list: bool,
    /// It is read before it is written.
    pub is_live: bool,
}
/// The places a function finds something in when it begins. A variable for a list that the program sets each time before
/// it reads it is none of them.
pub fn needs_of(all: &Formulas, formulas: &[F], names: &Names, live: &HashSet<F>, written: &HashSet<F>) -> Vec<Need> {
    let (mut seen, mut done) = (HashSet::new(), HashSet::new());
    let mut needs: Vec<Need> = Vec::new();
    let mut add = |name: String, f: F, is_list: bool, is_live: bool| {
        if done.insert(name.clone()) {
            needs.push(Need { name, f, is_list, is_live });
        }
    };
    for f in formulas {
        for g in all.walk(*f) {
            if !seen.insert(g) {
                continue;
            }
            let cell = all.cell(g);
            let Some(known) = names.get(&cell.map_or(g, |(list, _)| list)) else { continue };
            match (known.is, cell) {
                (Is::Own, Some((_, key))) => {
                    let place = all.as_number(key).unwrap_or(f64::NAN);
                    add(own_name(known, place), g, false, live.contains(&g));
                }
                (Is::Variable, _) => add(known.name.clone(), g, false, live.contains(&g)),
                (Is::List, _) => {
                    let is_live = live.contains(&known.f) || !written.contains(&known.f);
                    add(known.name.clone(), known.f, true, is_live);
                }
                _ => {}
            }
        }
    }
    needs
}

#[cfg(test)]
mod tests {
    use super::{is_helper, is_like_ours};

    #[test]
    fn names_like_ours() {
        for name in ["r", "r3", "mem", "mem2", "code_1", "q2_1", "q_1_2", "x_"] {
            assert!(is_like_ours(name), "{name}");
        }
        for name in ["registers", "memory", "R3", "mem_a", "r3a", "$r", "code_1_"] {
            assert!(!is_like_ours(name), "{name}");
        }
        assert!(is_helper("t12") && !is_helper("t") && !is_helper("t1a"));
    }
}
