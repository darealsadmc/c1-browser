//! Where a function of the program finds its values when it begins: what it is called with, what it makes for itself
//! and what it shares with others. A rule counts only if it holds in every run of the function.

use crate::formula::text::quoted;
use crate::formula::{Formulas, F};
use crate::instructions::beginning::Beginning;
use crate::instructions::fixed::id_of;
use crate::instructions::guests::AllGuests;
use crate::instructions::ways::{entry_of, way_to};
use crate::lifted::{is_it, Key, Lifted, Place};
use crate::value::{number_of_text, text_of_number, Val};
use std::collections::{BTreeMap, HashMap};

/// What one run found somewhere
#[derive(Clone, Copy, Debug)]
pub struct Found {
    /// The number of its beginning
    pub start: usize,
    pub run: usize,
    pub v: Val,
    /// Where it lay, if that is known
    pub place: Option<Place>,
}
/// What the functions around this one call the same thing
pub type Around<'a> = Box<dyn FnMut(&mut Formulas, &[Found]) -> Option<String> + 'a>;

/// What else is known about a place that is asked for
#[derive(Default)]
pub struct Asked<'a> {
    /// Which entry of its list it is
    pub at: Option<f64>,
    /// Where it lay in each run
    pub places: &'a [Option<Place>],
}
/// Where a text is written to: `mem.box`
#[derive(Clone, Copy)]
struct To<'a> {
    path: &'a str,
    /// Whether it is a name and no entry of something
    is_named: bool,
}
pub struct CalledWith<'a> {
    lifted: &'a Lifted,
    starts: &'a [Beginning],
    guests: &'a AllGuests<'a>,
    around: Around<'a>,
    /// Which argument -> its name in the code
    pub taken: BTreeMap<usize, String>,
    /// Names of what may be an argument, or something else that was the same as it each time
    pub guessed: Vec<String>,
    /// Lists that can be the arguments of the call or some of them by name, as no recorded call says which, and how many
    /// arguments each call brought, if that is known
    pub unsure: Vec<(String, Option<usize>)>,
    /// Names of the lists that the last answer speaks of
    pub uses: Vec<String>,
    /// `mem.me = mem;`: what can only be written when all of the function's objects are there
    pub later: Vec<String>,
    /// Name of a list -> the names that its text speaks of
    made: HashMap<String, Vec<String>>,
    /// The objects with a name in this function
    names: Vec<(String, Ids)>,
    /// The same for those that are being written down, with the place that each of them gets. The first one is the
    /// outermost.
    open: Vec<(String, Ids)>,
    /// A run and the number of an object in it -> where it lies
    places: HashMap<(usize, u32), Option<Place>>,
}
/// The number of an object in each run
type Ids = HashMap<usize, u32>;
/// The entries of an object when a run began, by the names that it has there
struct Content {
    start: usize,
    run: usize,
    id: u32,
    /// Its length was read behind a write that can have made it longer.
    is_grown: bool,
    order: Vec<Key>,
    entries: HashMap<Key, Val>,
}

fn quote(text: &str) -> String {
    quoted(&text.encode_utf16().collect::<Vec<_>>())
}
fn ids_of(values: impl IntoIterator<Item = Option<Val>>) -> Option<Vec<u32>> {
    values.into_iter().map(|v| v.and_then(id_of)).collect()
}
/// Whether this is the object that the runs found
fn is_it_in(ids: &Ids, known: &[Found]) -> bool {
    known.iter().all(|one| id_of(one.v).is_some_and(|id| ids.get(&one.run) == Some(&id)))
}
fn is_same(all: &mut Formulas, a: Val, b: Val) -> bool {
    is_it(all.settled(a), all.settled(b))
}
fn add(all: &mut Vec<String>, name: &str) {
    if !all.iter().any(|one| one == name) {
        all.push(name.to_owned());
    }
}
fn is_number(key: &str) -> bool {
    !key.is_empty() && key.bytes().all(|c| c.is_ascii_digit())
}

impl<'a> CalledWith<'a> {
    /// `lists`: those that have a name in this function
    pub fn new(
        all: &mut Formulas,
        lifted: &'a Lifted,
        starts: &'a [Beginning],
        guests: &'a AllGuests<'a>,
        around: Around<'a>,
        lists: &[(String, F)],
    ) -> Self {
        let mut one = Self {
            lifted,
            starts,
            guests,
            around,
            taken: BTreeMap::new(),
            guessed: Vec::new(),
            unsure: Vec::new(),
            uses: Vec::new(),
            later: Vec::new(),
            made: HashMap::new(),
            names: Vec::new(),
            open: Vec::new(),
            places: HashMap::new(),
        };
        for (name, f) in lists {
            if let Some(ids) = ids_of(one.values_of(all, *f)) {
                let ids: Ids = starts.iter().map(|start| start.run).zip(ids).collect();
                if one.names.iter().all(|(_, other)| *other != ids) {
                    one.names.push((name.clone(), ids));
                }
            }
        }
        one
    }
    pub fn values_of(&self, all: &mut Formulas, f: F) -> Vec<Option<Val>> {
        self.starts.iter().map(|start| start.value(all, self.lifted, f)).collect()
    }
    pub fn places_of(&self, all: &mut Formulas, f: F) -> Vec<Option<Place>> {
        self.starts.iter().map(|start| start.place(all, self.lifted, f)).collect()
    }
    /// The text of what stands for these values, one for each run, where a place of the function has the name `name`
    pub fn found(&mut self, all: &mut Formulas, values: &[Option<Val>], name: &str, asked: &Asked) -> Option<String> {
        self.uses.clear();
        let text = self.find(all, values, name, asked, To { path: name, is_named: true });
        self.made.insert(name.to_owned(), self.uses.clone());
        text
    }
    /// Whether what has this name cannot be made before what has the other one
    fn needs(&self, name: &str, other: &str) -> bool {
        let mut names = vec![name];
        let mut next = 0;
        while let Some(one) = names.get(next).copied() {
            next += 1;
            if one == other {
                return true;
            }
            let more = self.made.get(one).into_iter().flatten().map(String::as_str);
            let more: Vec<&str> = more.filter(|one| !names.contains(one)).collect();
            names.extend(more);
        }
        false
    }
    /// `name`: what an argument would be called
    fn find(
        &mut self,
        all: &mut Formulas,
        values: &[Option<Val>],
        name: &str,
        asked: &Asked,
        to: To,
    ) -> Option<String> {
        let one = |(start, v): (usize, &Option<Val>)| {
            let place = asked.places.get(start).copied().flatten();
            Some(Found { start, run: self.starts[start].run, v: (*v)?, place })
        };
        let known: Vec<Found> = values.iter().enumerate().filter_map(one).collect();
        if known.is_empty() {
            return Some("undefined".into());
        }
        let is_this = known.iter().all(|one| {
            let this = self.given(one.run).first().copied().and_then(id_of);
            this.is_some() && id_of(one.v) == this
        });
        if !is_this && self.guests.is_set_up(all, &known.iter().map(|one| (one.run, one.v)).collect::<Vec<_>>()) {
            if let Some(list) = self.own_list(all, &known, to, true) {
                return Some(list);
            }
        }
        let outside = self.argument(all, &known, name, asked.at).or_else(|| match self.constant(all, &known) {
            Some((text, true)) => Some(text),
            // Where it lies says more than that it was the same each time.
            Some((text, false)) => self.entry(all, &known).or_else(|| Some(format!("{text} /* assumed */"))),
            None => self.count_of(all, &known, name).or_else(|| self.outside(all, &known)),
        });
        outside.or_else(|| if is_this { Some("this".into()) } else { self.own_list(all, &known, to, false) })
    }
    /// What the call gave that started a run, `this` first
    fn given(&self, run: usize) -> &'a [Val] {
        self.lifted.runs[run].values.as_deref().unwrap_or(&[])
    }
    fn argument(&mut self, all: &mut Formulas, known: &[Found], name: &str, at: Option<f64>) -> Option<String> {
        // For `[a, b]` V8 itself says that `b` is undefined when a call left it out.
        let is_left_out = |one: &Found| {
            let is_in_list =
                matches!(one.place, Some(Place::Entry(id, Key::Index(_))) if self.lifted.arrays.contains(&id));
            is_in_list && matches!(one.v, Val::Undefined)
        };
        let is_left_out = crate::repairs::are_on() && known.iter().all(is_left_out);
        // A number of the interpreter's own code is no argument, even if it was the same each time.
        if !is_left_out && known.iter().all(|one| one.place.is_some_and(|place| self.guests.is_own_number(place))) {
            return None;
        }
        let most = known.iter().map(|one| self.given(one.run).len()).max()?;
        // A call can leave an argument out. That none was there each time says nothing.
        let can_lack = crate::repairs::are_on() && known.iter().any(|one| !matches!(one.v, Val::Undefined));
        let mut fitting = Vec::new();
        for k in 1..most {
            let mut is_it = |one: &Found| match self.given(one.run).get(k) {
                Some(v) => is_same(all, *v, one.v),
                None => can_lack && matches!(one.v, Val::Undefined),
            };
            if known.iter().all(&mut is_it) {
                fitting.push(k);
            }
        }
        // The entry of a list of arguments is that argument; elsewhere it has to be clear which one it is.
        #[allow(clippy::float_cmp, reason = "it is a number of an argument")]
        let own = fitting.iter().copied().find(|k| at.is_some_and(|at| at + 1.0 == *k as f64));
        let k = own.or(if let [one] = fitting[..] { Some(one) } else { None })?;
        // An object is no coincidence, and two values that both fit are none either, unless the interpreter was seen to
        // calculate one: a counter can be the same as an argument in each recorded call.
        let first = known[0].v;
        let is_worked_out = |one: &Found| one.place.is_some_and(|place| self.guests.is_worked_out(place));
        let is_chance = known.iter().all(|one| is_same(all, one.v, first)) || known.iter().any(is_worked_out);
        if !first.is_ref() && is_chance {
            add(&mut self.guessed, name);
        }
        Some(self.taken.entry(k).or_insert_with(|| name.to_owned()).clone())
    }
    /// A plain value that was the same each time, and whether something says why
    fn constant(&self, all: &mut Formulas, known: &[Found]) -> Option<(String, bool)> {
        let v = all.settled(known[0].v);
        if v.is_ref() || v.is_other() || !known.iter().all(|one| is_same(all, one.v, v)) {
            return None;
        }
        let is_said = |one: &Found| {
            let set_up = &self.lifted.runs[one.run].set_up;
            set_up.iter().any(|(place, held)| Some(*place) == one.place && held.is_said)
        };
        // `let acc = 0` in front of the first instruction
        let is_in_code = |one: &Found| {
            let said = &self.lifted.runs[one.run].said;
            crate::repairs::are_on() && one.place.is_some_and(|place| said.contains(&place))
        };
        let is_said = matches!(v, Val::Undefined) || known.iter().all(|one| is_said(one) || is_in_code(one));
        let text = match v {
            Val::Number(n) => text_of_number(n),
            Val::Text(text) => quoted(all.texts.units(text)),
            Val::Bool(is) => is.to_string(),
            Val::Null => "null".into(),
            _ => "undefined".into(),
        };
        Some((text, is_said))
    }
    /// `this.up.args[0]`: an entry of an object that was there before and that has a way to it
    fn entry(&mut self, all: &mut Formulas, known: &[Found]) -> Option<String> {
        let Some(Place::Entry(_, key)) = known[0].place else { return None };
        let mut holders = Vec::new();
        for one in known {
            let id = match one.place {
                Some(Place::Entry(id, name)) if name == key => id,
                _ => return None,
            };
            // One that only a variable holds is not looked for, as in JavaScript.
            let cells = self.starts[one.start].initial.places.iter();
            let cells = cells.filter(|(place, _)| !matches!(place, Place::Variable(_))).map(|(_, v)| v);
            let v = self.given(one.run).iter().chain(cells).copied().find(|v| id_of(*v) == Some(id));
            holders.push(v.map(|v| Found { v, place: None, ..*one }));
        }
        let holders: Vec<Found> = holders.into_iter().collect::<Option<_>>()?;
        if self.guests.is_set_up(all, &holders.iter().map(|one| (one.run, one.v)).collect::<Vec<_>>()) {
            return None;
        }
        Some(self.outside(all, &holders)? + &entry_of(all, key))
    }
    /// Something that a function around this one has a name for
    fn outside(&mut self, all: &mut Formulas, known: &[Found]) -> Option<String> {
        if !known.iter().all(|one| one.v.is_ref()) {
            return None;
        }
        if let Some(guest) = self.guests.closure(known[0].v) {
            if known.iter().all(|one| self.guests.closure(one.v) == Some(guest)) {
                return Some(self.guests.all[guest].name.clone());
            }
        }
        (self.around)(all, known).or_else(|| self.of_this(all, known))
    }
    /// `this.stack`, where the interpreter runs as a function of its own memory
    fn of_this(&self, all: &mut Formulas, known: &[Found]) -> Option<String> {
        let mut ways = known.iter().map(|one| {
            let this = id_of(*self.given(one.run).first()?)?;
            let cells = &self.starts[one.start].initial.places;
            Some(way_to(all, id_of(one.v)?, &[("this".into(), this)], cells)?.text)
        });
        let first = ways.next()??;
        ways.all(|way| way.as_ref() == Some(&first)).then_some(first)
    }
    fn content(&self, one: &Found) -> Option<Content> {
        let id = id_of(one.v)?;
        let start = &self.starts[one.start];
        let is_grown = crate::repairs::are_on() && start.grown.contains(&id);
        let (order, entries) = (Vec::new(), HashMap::new());
        let mut content = Content { start: one.start, run: one.run, id, is_grown, order, entries };
        // Entries that no instruction read, but that a call was seen to put there, or `[a, b, c]` had no first one
        let put = self.lifted.runs[one.run].set_up.iter().map(|(place, held)| (*place, held.v));
        let read = start.order.iter().filter_map(|place| Some((*place, *start.initial.places.get(place)?)));
        for (place, v) in put.filter(|_| self.lifted.arrays.contains(&id)).chain(read) {
            if let Place::Entry(holder, key) = place {
                if holder == id && content.entries.insert(key, v).is_none() {
                    content.order.push(key);
                }
            }
        }
        Some(content)
    }
    /// How many arguments stand in front of those that these lists hold, if all of them hold what the call brought
    fn arguments_behind(&self, all: &mut Formulas, contents: &[Content]) -> Option<usize> {
        if contents.iter().all(|one| one.order.is_empty()) {
            return None;
        }
        // `(a, ...rest)` is as long as the call makes it, and `[b, c]` is not.
        let length = Key::Name(all.word("length"));
        let lengths: Vec<Val> = contents.iter().filter_map(|one| one.entries.get(&length).copied()).collect();
        let is_fixed = lengths.iter().all(|v| is_same(all, *v, lengths[0]));
        // With `[a, b]` a call that left `b` out looks as if it had brought undefined, if nobody saw it. And a list that
        // a write can have made as long as there are parameters is rather that one.
        let has_gap = |one: &Content| {
            let given = self.given(one.run);
            let count = Val::Number(given.len().saturating_sub(1) as f64);
            match self.lifted.runs[one.run].brought {
                Some(n) => n + 1 < given.len() && one.entries.get(&length).is_some_and(|v| is_it(*v, count)),
                None => matches!(given, [_, .., Val::Undefined]),
            }
        };
        let is_literal = is_fixed && !lengths.is_empty() && crate::repairs::are_on() && contents.iter().any(has_gap);
        if !is_literal && contents.iter().all(|one| self.is_arguments(all, one, 0)) {
            return Some(0);
        }
        if is_fixed || !crate::repairs::are_on() {
            return None;
        }
        let most = contents.iter().map(|one| self.given(one.run).len()).max()?;
        (1..most).find(|n| contents.iter().all(|one| self.is_arguments(all, one, *n)))
    }
    /// Whether a list that became longer can also be one that has the same length in each call, like `[a, b]`
    fn can_be_fixed(&self, all: &mut Formulas, contents: &[Content], left_out: usize) -> bool {
        let length = Key::Name(all.word("length"));
        let lengths: Vec<_> = contents.iter().filter_map(|one| Some((one, *one.entries.get(&length)?))).collect();
        let is_longer = |(one, v): &(&Content, Val)| one.is_grown && !self.is_count(one.run, left_out, *v);
        lengths.iter().all(|(_, v)| is_same(all, *v, lengths[0].1)) && lengths.iter().any(is_longer)
    }
    /// Whether one of the runs writes an entry of an object that is no list
    fn is_plain_written(&self, contents: &[Content]) -> bool {
        let is_written = |one: &Content| {
            let mut places = self.starts[one.start].written.iter();
            places.any(|place| matches!(place, Place::Entry(id, Key::Index(_)) if *id == one.id))
        };
        crate::repairs::are_on() && contents.iter().any(|one| !self.lifted.arrays.contains(&one.id) && is_written(one))
    }
    /// How many arguments each call brought, if `[a, b]` and `[...arguments]` both fit all of them: with another number
    /// the two are not the same. `behind`: what `arguments_behind` says
    fn same_count(&self, all: &mut Formulas, contents: &[Content], behind: Option<usize>) -> Option<Option<usize>> {
        // Nobody has to choose where the function made the list of its own `arguments`.
        if contents.iter().all(|one| self.lifted.runs[one.run].brought_in.contains(&one.id)) {
            return None;
        }
        let counts: Vec<_> = contents.iter().map(|one| self.lifted.runs[one.run].brought).collect();
        let known = counts.iter().flatten().next();
        if counts.iter().flatten().any(|count| Some(count) != known) {
            return None;
        }
        let length = Key::Name(all.word("length"));
        let lengths: Vec<Val> = contents.iter().filter_map(|one| one.entries.get(&length).copied()).collect();
        if !lengths.iter().all(|v| is_same(all, *v, lengths[0])) {
            return None;
        }
        // Without an argument in it nothing says that it is made of them.
        let has_one = |one: &Content| {
            one.order.iter().any(|key| matches!(key, Key::Index(_)) && !matches!(one.entries[key], Val::Undefined))
        };
        let most = contents.iter().map(|one| self.given(one.run).len()).max()?;
        let is_either = behind.is_some()
            || contents.iter().any(has_one)
                && (0..most).any(|n| contents.iter().all(|one| self.is_arguments(all, one, n)));
        is_either.then(|| known.copied().filter(|_| counts.iter().all(Option::is_some)))
    }
    /// Whether the run was called with so many arguments behind the first `left_out`. V8 gives undefined for each
    /// parameter that the call left out. Where the call does not show their number, the last ones of these need not have
    /// been there.
    fn is_count(&self, run: usize, left_out: usize, v: Val) -> bool {
        if let Some(count) = self.lifted.runs[run].brought {
            return is_it(v, Val::Number(count.saturating_sub(left_out) as f64));
        }
        let given = self.given(run).get(left_out + 1..).unwrap_or(&[]);
        let Val::Number(v) = v else { return false };
        let left = given.iter().enumerate().filter(|(n, _)| *n as f64 >= v).map(|(_, v)| v);
        let is_gap = |v: &Val| crate::repairs::are_on() && matches!(v, Val::Undefined);
        v >= 0.0 && v.fract() == 0.0 && v <= given.len() as f64 && { left }.all(is_gap)
    }
    /// How many arguments the call brought, or how many behind the first ones
    fn count_of(&mut self, all: &mut Formulas, known: &[Found], name: &str) -> Option<String> {
        if !crate::repairs::are_on() || known.iter().all(|one| is_same(all, one.v, known[0].v)) {
            return None;
        }
        let most = known.iter().map(|one| self.given(one.run).len()).max()?;
        let n = (0..most).find(|n| known.iter().all(|one| self.is_count(one.run, *n, one.v)))?;
        if known.iter().any(|one| one.place.is_some_and(|place| self.guests.is_worked_out(place))) {
            add(&mut self.guessed, name);
        }
        Some(if n == 0 { "arguments.length".into() } else { format!("Math.max(arguments.length - {n}, 0)") })
    }
    /// Whether a list holds the arguments of its run behind the first `left_out`
    fn is_arguments(&self, all: &mut Formulas, one: &Content, left_out: usize) -> bool {
        let given = self.given(one.run);
        let given = given.get(left_out..).unwrap_or(&[]);
        one.order.iter().all(|key| {
            let v = one.entries[key];
            let text = key_text(all, *key);
            if text == "length" {
                let count = self.lifted.runs[one.run].brought.map(|count| count.saturating_sub(left_out));
                let count = count.unwrap_or(given.len().saturating_sub(1)) as f64;
                let has_grown = one.is_grown && matches!(v, Val::Number(v) if count < v);
                return has_grown || self.is_count(one.run, left_out, v);
            }
            let n = number_of_text(&text) + 1.0;
            let is_index = n >= 0.0 && n.fract() == 0.0 && n < given.len() as f64;
            is_same(all, v, if is_index { given[n as usize] } else { Val::Undefined })
        })
    }
    /// A list or object that did not exist before the call, or that was set up as if it did not
    fn own_list(&mut self, all: &mut Formulas, known: &[Found], to: To, is_set_up: bool) -> Option<String> {
        // `arguments` that changes with the parameters is no copy of them.
        let is_shared = |one: &Found| {
            let id = id_of(one.v);
            id.is_some_and(|id| self.lifted.beside.shared_arguments.contains_key(&id))
        };
        if known.iter().any(is_shared) {
            return None;
        }
        let is_new = |one: &Found| {
            let newest = self.lifted.runs[one.run].newest;
            id_of(one.v).zip(newest).is_some_and(|(id, newest)| id > newest)
        };
        if !is_set_up && !known.iter().all(is_new) {
            return None;
        }
        // The same object is not written down twice.
        let ids = ids_of(known.iter().map(|one| Some(one.v)))?;
        let is_on = crate::repairs::are_on(); // #620
        let fits = |ids: &Ids| is_it_in(ids, known) && (is_on || ids.len() == known.len());
        let mut names = self.names.iter().filter(|(_, ids)| fits(ids)).map(|(name, _)| name.clone());
        let name = names.next().filter(|_| names.next().is_none());
        // One that lies in itself gets that entry when it is there.
        let around = self.open.iter().find(|(_, ids)| is_it_in(ids, known)).map(|(path, _)| path.clone());
        let is_needed = |name: &String| self.open.first().is_some_and(|(top, _)| self.needs(name, top));
        if let Some(whole) = around.or_else(|| name.clone().filter(is_needed)).filter(|_| is_on) {
            self.later.push(format!("{} = {whole};", to.path));
            return Some("undefined".into());
        }
        if let Some(name) = name.filter(|name| !to.is_named || name != to.path) {
            add(&mut self.uses, &name);
            return Some(name);
        }
        // One that is being written down lies in itself in some of the runs only.
        let is_open = |one: &Found| self.open.iter().any(|(_, ids)| ids.get(&one.run).copied() == id_of(one.v));
        if known.iter().any(is_open) {
            return None;
        }
        // Not in one run either: there it would be two objects then.
        let places = || known.iter().zip(&ids).map(|(one, id)| ((one.run, *id), one.place));
        if places().any(|(object, place)| self.places.get(&object).is_some_and(|other| *other != place)) {
            return None;
        }
        self.places.extend(places());
        let later = self.later.len();
        self.open.push((to.path.to_owned(), known.iter().map(|one| one.run).zip(ids.iter().copied()).collect()));
        let text = self.content_of(all, known, to.path);
        self.open.pop();
        if text.is_none() {
            self.later.truncate(later);
        }
        text
    }
    fn content_of(&mut self, all: &mut Formulas, known: &[Found], path: &str) -> Option<String> {
        let contents: Vec<Content> = known.iter().map(|one| self.content(one)).collect::<Option<_>>()?;
        let behind = self.arguments_behind(all, &contents);
        if behind.is_some_and(|n| self.can_be_fixed(all, &contents, n)) {
            add(&mut self.guessed, path);
        }
        if let Some(count) = self.same_count(all, &contents, behind) {
            let one = (path.to_owned(), count);
            if !self.unsure.contains(&one) {
                self.unsure.push(one);
            }
        }
        match behind {
            // The length of what is no list stays as it is when an entry is written.
            Some(0) if self.is_plain_written(&contents) => {
                return Some("{ ...arguments, length: arguments.length }".into())
            }
            Some(0) => return Some("[...arguments]".into()),
            Some(n) if !self.is_plain_written(&contents) => return Some(format!("[...arguments].slice({n})")),
            _ => (),
        }
        let length = Key::Name(all.word("length"));
        let mut keys: Vec<Key> = Vec::new();
        // What is no list has a length like any other entry.
        let is_plain = crate::repairs::are_on() && contents.iter().all(|one| self.lifted.plain.contains(&one.id));
        for key in contents.iter().flat_map(|one| &one.order).filter(|key| is_plain || **key != length) {
            if !keys.contains(key) {
                keys.push(*key);
            }
        }
        if id_of(known[0].v).is_some_and(|id| self.lifted.arrays.contains(&id)) {
            // `list.pop` is there in every list.
            let is_method = |all: &mut Formulas, key: Key, v: Val| {
                let kind = id_of(v).and_then(|id| self.lifted.kinds.get(&id));
                kind.is_some_and(|one| all.is_word(one.what, "native") && all.written(one.about) == key_text(all, key))
            };
            let mut put = Vec::new();
            for key in keys {
                let mut there = contents.iter().filter_map(|one| one.entries.get(&key));
                if there.any(|v| !is_method(all, key, *v)) {
                    put.push(key);
                }
            }
            let count = Val::Number(put.len() as f64);
            let mut fits = |one: &Content| one.entries.get(&length).is_none_or(|v| is_same(all, *v, count));
            if crate::repairs::are_on() && !contents.iter().all(&mut fits) {
                return None; // Entries that nobody read, or another number of them in each run
            }
            let mut list = Vec::new();
            for n in 0..put.len() {
                let key = Key::Index(n as u32);
                list.push(if put.contains(&key) { self.entry_at(all, &contents, key, path) } else { None });
            }
            return Some(format!("[{}]", list.into_iter().collect::<Option<Vec<_>>>()?.join(", ")));
        }
        // What the interpreter put into a new memory before the program began. Its handlers are not the program's:
        // calls of a handler were followed.
        let is_handler = |v: &Val| id_of(*v).is_some_and(|id| self.lifted.handlers.contains(&id));
        keys.retain(|key| !contents.iter().filter_map(|one| one.entries.get(key)).all(is_handler));
        let mut entries = Vec::new();
        for key in keys {
            let text = key_text(all, key);
            let entry = self.entry_at(all, &contents, key, path);
            entries.push(entry.map(|entry| format!("{}: {entry}", if is_number(&text) { text } else { quote(&text) })));
        }
        let entries = entries.into_iter().collect::<Option<Vec<_>>>()?;
        Some(if entries.is_empty() { "{}".into() } else { format!("{{ {} }}", entries.join(", ")) })
    }
    fn entry_at(&mut self, all: &mut Formulas, contents: &[Content], key: Key, path: &str) -> Option<String> {
        let (mut values, mut places) = (vec![None; self.starts.len()], vec![None; self.starts.len()]);
        for one in contents {
            values[one.start] = one.entries.get(&key).copied();
            places[one.start] = Some(Place::Entry(one.id, key));
        }
        let text = key_text(all, key);
        let name = if is_number(&text) { format!("a{text}") } else { "a".into() };
        let path = path.to_owned() + &entry_of(all, key);
        self.find(all, &values, &name, &Asked { at: None, places: &places }, To { path: &path, is_named: false })
    }
    /// How many arguments the function has
    pub fn count(&self) -> usize {
        self.taken.keys().next_back().copied().unwrap_or(0)
    }
}
fn key_text(all: &mut Formulas, key: Key) -> String {
    match key {
        Key::Index(n) => n.to_string(),
        Key::Name(name) => all.written(name),
    }
}
