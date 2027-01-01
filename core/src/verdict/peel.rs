//! The program of a VM as a script that runs by itself, with what it found in the recording. Whoever asked runs it, and
//! the core reads what it said.

use super::comparison::{literal, typed_kind};
use crate::formula::builtin::is_standard;
use crate::formula::text::quoted;
use crate::formula::Formulas;
use crate::lifted::{Key, Lifted, Place};
use crate::value::{text_of_number, Val};
use std::collections::{HashMap, HashSet};

const MOST: usize = 200_000; // Entries of one list
const MOST_TYPED: f64 = (1 << 24) as f64; // The same for one of a typed list, most of which nobody may have read
const DEEPEST: usize = 2000; // Lists in lists. Each is a call of its own here
/// How a script says that it called a function that the recording does not hold
pub const NEEDS: &str = "needs ";
/// What such a program says when it reached the end that `with_turns` sets
pub const TURNS: &str = "went round more often than";
/// What the variable `unseen` of a script begins with if it asked for the names of an object
pub const NAMES_OF: &str = "the names of ";

/// A list that says which entry was asked for first although the recording does not hold it
const WATCHED: &str = r#"let unseen = null;
function watched(list, name, length, known = null) {
  const look = (key) => {
    if (typeof key !== 'string' || !/^\d+$/.test(key) || key >= Math.min(length, list.length)) return;
    if (known ? known.has(Number(key)) : key in list) return;
    unseen ??= name + '[' + key + ']';
  };
  return new Proxy(list, {
    get(target, key) { look(key); return target[key]; },
    has(target, key) { look(key); return key in target; },
  });
}
// Which names an object has is in no recording, only those that somebody read.
function watchedNames(object, name) {
  return new Proxy(object, { ownKeys(target) { unseen ??= "the names of " + name; return Reflect.ownKeys(target); } });
}"#;
/// A list or an object that stops the program where it asks for something that the recording does not hold
const HELD: &str = r#"function held(list, name, isInput = false, known = new Set()) {
  const isList = Array.isArray(list);
  const own = isList ? Array.prototype : Object.getPrototypeOf(list);
  const isIndex = (key) => typeof key === 'string' && /^\d+$/.test(key);
  const isKnown = (key) => typeof key === 'symbol' || key === 'length' || known.has(key) ||
    (isInput && isList && isIndex(key) && key >= list.length);
  const look = (key) => { if (!isKnown(key)) stopped('not in the recording: ' + name + '[' + key + ']'); };
  const whole = () => {
    if (!isList && !ArrayBuffer.isView(list)) stopped('not in the recording: all that ' + name + ' holds');
    for (let n = 0; n < list.length; n++) look(String(n));
  };
  return new Proxy(list, {
    get(target, key) {
      if (!isIndex(key) && !known.has(key) && key in own) {
        const value = target[key];
        if (isList || typeof value !== 'function') return value;
        if (!ArrayBuffer.isView(target)) return value;
        whole();
        return value.bind(target);
      }
      look(key);
      return target[key];
    },
    has(target, key) { if (key in target) return true; look(key); return false; },
    set(target, key, value) { known.add(key); target[key] = value; return true; },
    defineProperty(target, key, how) { known.add(key); return Reflect.defineProperty(target, key, how); },
    deleteProperty(target, key) { known.add(key); return delete target[key]; },
    ownKeys(target) { whole(); return Reflect.ownKeys(target); },
  });
}"#;

/// What a program is run with
pub struct Program<'a> {
    /// JavaScript of a function `vm` that is given each of its parameters
    pub code: &'a str,
    pub params: &'a [(String, Val)],
    /// What lay in each place when it began, in the order in which the interpreter read it
    pub cells: &'a [(Place, Val)],
}
/// What a script does where it asks for something that is not in the recording
#[derive(Clone, Copy)]
pub enum Asked<'a> {
    /// It gets `undefined`, as from a list without that entry.
    Unseen,
    /// The same, and the variable `unseen` of the script says what it was.
    Told,
    /// It stops. What lies behind the end of these lists is known, since they came in as a whole.
    Stops(&'a HashSet<u32>),
}
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Peeled {
    /// The script without the call that starts it
    pub lines: Vec<String>,
    pub call: String,
    pub args: Vec<String>,
    /// Values that the recording does not hold
    pub unknown: Vec<String>,
    /// Lists of numbers that a function of the language worked on, and nobody read how long they are
    pub unsized_lists: Vec<String>,
    /// Length of texts of which it holds only the beginning, and how much of them
    pub cut_texts: Vec<(f64, usize)>,
    /// What the script calls an object
    pub names: HashMap<u32, String>,
    /// Functions of the script. Most programs only hold them or pass them on, so it stops only if one is called.
    pub missing: Vec<String>,
    /// A Map and its like, which are empty here. What was put into them before nobody can tell.
    pub collections: Vec<String>,
}

struct Peel<'a> {
    lifted: &'a Lifted,
    asked: Asked<'a>,
    contents: HashMap<u32, Vec<(Key, Val)>>,
    deep: usize,
    out: Peeled,
}
fn in_quotes(text: &str) -> String {
    quoted(&text.encode_utf16().collect::<Vec<_>>())
}
fn is_index(name: &str) -> bool {
    name == "0" || (!name.is_empty() && !name.starts_with('0') && name.bytes().all(|c| c.is_ascii_digit()))
}
/// How a key stands between brackets
fn written(all: &mut Formulas, key: Key) -> String {
    match key {
        Key::Index(n) => n.to_string(),
        Key::Name(name) => {
            let text = all.written(name);
            if is_index(&text) {
                text
            } else {
                quoted(all.texts.units(name))
            }
        }
    }
}
fn said(all: &mut Formulas, key: Key) -> String {
    match key {
        Key::Index(n) => n.to_string(),
        Key::Name(name) => all.written(name),
    }
}
fn is_scope_key(name: &str) -> bool {
    let level = name.strip_prefix("<scope ").and_then(|rest| rest.strip_suffix('>'));
    level.is_some_and(|level| !level.is_empty() && level.bytes().all(|c| c.is_ascii_digit()))
}
impl Peel<'_> {
    fn names_it(&mut self, id: u32) -> String {
        let name = format!("o{}", self.out.names.len() + 1);
        self.out.names.insert(id, name.clone());
        name
    }
    fn unknown(&mut self, what: &str) -> String {
        self.out.unknown.push(what.into());
        "undefined".into()
    }
    fn contents_of(&self, id: u32) -> Vec<(Key, Val)> {
        self.contents.get(&id).cloned().unwrap_or_default()
    }
    fn text_of(&mut self, all: &mut Formulas, v: Val, about: &str) -> String {
        if let Some(text) = literal(all, v) {
            return text;
        }
        let id = match v {
            Val::Object(id) => id,
            Val::Cut(id) => {
                let cut = self.lifted.cuts.iter().find(|cut| cut.id == u64::from(id));
                let Some((length, beginning)) = cut.map(|cut| (cut.length, cut.beginning)) else {
                    return self.unknown(about);
                };
                self.out.cut_texts.push((length as f64, all.texts.units(beginning).len()));
                let beginning = all.written(beginning);
                return self.unknown(format!("{about}: a text {beginning}").trim());
            }
            _ => return self.unknown(about),
        };
        let global = self.lifted.globals.get(&id).map(|name| all.written(*name));
        if let Some(name) = global.filter(|name| is_standard(name)) {
            return name;
        }
        if let Some(name) = self.out.names.get(&id) {
            return name.clone();
        }
        let kind = self.lifted.kinds.get(&id).copied();
        let [what, kind] =
            kind.map_or([String::new(), String::new()], |kind| [kind.what, kind.about].map(|n| all.written(n)));
        if self.deep >= DEEPEST {
            return self.unknown(&format!("{about}: a {what} in too many others"));
        }
        self.deep += 1;
        let text = match what.as_str() {
            "function" => self.function(all, id, &kind, about),
            "typed" if typed_kind(&kind).is_some() => self.typed(all, id, &kind, about),
            "Array" | "object" | "copied scope" => {
                self.holder(all, id, (what == "Array").then_some(kind.as_str()), about)
            }
            _ => self.unknown(format!("{about}: a {what} {kind}").trim()),
        };
        self.deep -= 1;
        text
    }
    fn function(&mut self, all: &mut Formulas, id: u32, kind: &str, about: &str) -> String {
        let what = format!("{about}: a function {kind}").trim().to_owned();
        let made = format!("missing({})", in_quotes(&what));
        self.out.missing.push(what);
        let mut scopes = self.contents_of(id);
        scopes.retain(|(key, _)| matches!(key, Key::Name(name) if is_scope_key(&all.written(*name))));
        if scopes.is_empty() {
            return made;
        }
        // The program looks into its scopes, see src/scope-copies.js. They can hold the function itself.
        let name = self.names_it(id);
        self.out.lines.push(format!("const {name} = {made};"));
        for (key, v) in scopes {
            let about = format!("{about}.{}", said(all, key));
            let v = self.text_of(all, v, &about);
            self.out.lines.push(format!("{name}[{}] = {v};", written(all, key)));
        }
        name
    }
    /// How long a list of numbers is, if anybody ever read that, since it always stays as long. And how long it is at
    /// least: behind its end there is no number, whatever was written there.
    fn length_of(&self, all: &Formulas, id: u32) -> (Option<f64>, f64) {
        let (mut told, mut end) = (None, 0.0_f64);
        let mut saw = |key: Key, v: Val| match (key, v) {
            (Key::Index(n), Val::Number(_) | Val::BigInt(_)) => end = end.max(f64::from(n) + 1.0),
            (Key::Name(name), Val::Number(n)) if all.is_word(name, "length") => told = Some(n),
            _ => {}
        };
        for one in self.lifted.steps.iter().flat_map(|step| &step.stretches) {
            for (place, v) in &one.reads {
                match *place {
                    Place::Entry(of, key) if of == id => saw(key, *v),
                    _ => {}
                }
            }
            // A read behind a call that wrote into it
            for call in one.calls().filter(|call| call.given.contains(&u64::from(id))) {
                match call.key {
                    Some(Val::Number(n)) if n >= 0.0 && n < MOST_TYPED => saw(Key::Index(n as u32), call.v),
                    Some(Val::Text(name)) => saw(Key::Name(name), call.v),
                    _ => {}
                }
            }
        }
        (told, end)
    }
    /// Whether a call got it, or is one of its methods
    fn is_handed(&self, id: u32) -> bool {
        let mut stretches = self.lifted.steps.iter().flat_map(|step| &step.stretches);
        stretches.any(|one| one.calls().any(|call| call.given.contains(&u64::from(id))))
    }
    // A list of numbers of one size. An entry that was never read is a zero in it, which `Told` tells apart.
    fn typed(&mut self, all: &mut Formulas, id: u32, kind: &str, about: &str) -> String {
        let mut own = self.contents_of(id);
        own.retain(|(_, v)| matches!(v, Val::Number(_) | Val::BigInt(_)));
        let told = own.iter().find(|(key, _)| matches!(key, Key::Name(name) if all.is_word(*name, "length")));
        let told = told.and_then(|(_, v)| if let Val::Number(n) = v { Some(*n) } else { None });
        let (told, read) = told.map_or_else(|| self.length_of(all, id), |n| (Some(n), 0.0));
        let mut entries = Vec::new();
        for (key, v) in own {
            if let Key::Index(n) = key {
                entries.push((n, v));
            }
        }
        let end = entries.iter().map(|(n, _)| f64::from(*n) + 1.0).fold(0.0, f64::max);
        let length = told.unwrap_or(end.max(read));
        if told.is_none() && self.is_handed(id) {
            self.out.unsized_lists.push(format!("how long {about} is"));
        }
        let count = text_of_number(length);
        if entries.len() > MOST || length > MOST_TYPED {
            return self.unknown(&format!("{about}: a list of {count} numbers"));
        }
        let name = self.names_it(id);
        let of = typed_kind(kind).unwrap_or_default();
        self.out.lines.push(format!("const {name}s = new {of}({count});"));
        for (n, v) in &entries {
            let v = literal(all, *v).unwrap_or_default();
            self.out.lines.push(format!("{name}s[{n}] = {v};"));
        }
        let list = |mark: &str| entries.iter().map(|(n, _)| format!("{mark}{n}{mark}")).collect::<Vec<_>>().join(",");
        let made = match self.asked {
            Asked::Unseen => format!("{name}s"),
            Asked::Told => format!("watched({name}s, \"{name}\", {count}, new Set([{}]))", list("")),
            Asked::Stops(_) => format!("held({name}s, \"{name}\", false, new Set([{}]))", list("\"")),
        };
        self.out.lines.push(format!("const {name} = {made};"));
        name
    }
    /// `length`: that of a list when it was first seen
    fn holder(&mut self, all: &mut Formulas, id: u32, length: Option<&str>, about: &str) -> String {
        let name = self.names_it(id);
        if let Some(kind) = self.lifted.collections.get(&id) {
            self.out.collections.push(about.into());
            self.out.lines.push(format!("const {name} = new {}();", all.written(*kind)));
            return name;
        }
        let is_list = length.is_some();
        let mut all_in = self.contents_of(id);
        let is_length = |key: &Key| matches!(key, Key::Name(name) if all.is_word(*name, "length"));
        // It can have changed before the program began.
        let told = all_in.iter().find(|(key, _)| is_list && is_length(key)).map(|(_, v)| *v);
        let length = match told {
            Some(Val::Number(n)) => n,
            _ => length.and_then(|length| length.parse::<f64>().ok()).unwrap_or(0.0),
        };
        all_in.truncate(MOST);
        let count = text_of_number(length);
        let empty = if is_list { "[]" } else { "{}" };
        let made = match self.asked {
            Asked::Unseen => empty.into(),
            Asked::Told if is_list => format!("watched([], \"{name}\", {count})"),
            Asked::Told => format!("watchedNames({{}}, \"{name}\")"),
            Asked::Stops(whole) => format!("held({empty}, \"{name}\", {})", whole.contains(&id)),
        };
        self.out.lines.push(format!("const {name} = {made};"));
        if is_list {
            self.out.lines.push(format!("{name}.length = {count};"));
        }
        let (mut own, mut behind) = (Vec::new(), Vec::new());
        for (key, v) in all_in {
            if is_list && matches!(key, Key::Name(name) if all.is_word(name, "length"))
                || self.is_built_in(all, is_list, key, v)
            {
                continue;
            }
            // A read behind the end of a list found nothing. Written down as an entry it would make the list longer.
            let is_behind = |n: u32| is_list && matches!(v, Val::Undefined) && f64::from(n) >= length;
            match key {
                Key::Index(n) if is_behind(n) => behind.push(n),
                _ => own.push((key, v)),
            }
        }
        let mut entries = Vec::new();
        for (key, v) in own {
            let about = format!("{about}.{}", said(all, key));
            let v = self.text_of(all, v, &about);
            entries.push(format!("{name}[{}] = {v};", written(all, key)));
        }
        self.out.lines.extend(entries);
        if matches!(self.asked, Asked::Stops(_)) {
            self.out.lines.extend(behind.iter().map(|n| format!("delete {name}[\"{n}\"];")));
        }
        name
    }
    // Methods such as push are there without being written down.
    fn is_built_in(&self, all: &mut Formulas, is_list: bool, key: Key, v: Val) -> bool {
        let (Key::Name(key), Val::Object(id)) = (key, v) else { return false };
        let is_native = self.lifted.kinds.get(&id).is_some_and(|kind| all.is_word(kind.what, "native"));
        is_native && super::comparison::has_method(&all.written(key), is_list)
    }
}
/// The script of a program, see `Peeled`
pub fn peeled(all: &mut Formulas, lifted: &Lifted, program: &Program, asked: Asked) -> Peeled {
    let mut contents: HashMap<u32, Vec<(Key, Val)>> = HashMap::new();
    for (place, v) in program.cells {
        if let Place::Entry(id, key) = *place {
            contents.entry(id).or_default().push((key, *v));
        }
    }
    let mut peel = Peel { lifted, asked, contents, deep: 0, out: Peeled::default() };
    let args: Vec<String> = program.params.iter().map(|(name, v)| peel.text_of(all, *v, name)).collect();
    let mut out = peel.out;
    let mut lines = vec![
        "function stopped(why) { throw Object.assign(new Error(why), { isStop: true }); }".to_owned(),
        "function unexplained(opcode, address) { stopped(`not explained: ${opcode} at ${address}`); }".into(),
    ];
    if !out.missing.is_empty() {
        lines.push(format!("function missing(what) {{ return () => stopped({} + what); }}", in_quotes(NEEDS)));
    }
    match asked {
        Asked::Unseen => {}
        Asked::Told => lines.push(WATCHED.into()),
        Asked::Stops(_) => lines.push(HELD.into()),
    }
    lines.push(program.code.into());
    lines.append(&mut out.lines);
    Peeled { lines, call: format!("vm({})", args.join(", ")), args, ..out }
}

// Where a line that begins a function of the program ends its heading: `const f = (a, b) => {`. A comment can follow.
fn heading_of(line: &str) -> Option<usize> {
    let rest = line.trim_start().strip_prefix("const ")?;
    let (name, rest) = rest.split_once(" = ")?;
    if name.is_empty() || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
        return None;
    }
    let (rest, end) = match rest.strip_prefix("function (") {
        Some(rest) => (rest, ") {"),
        None => (rest.strip_prefix('(')?, ") => {"),
    };
    let at = line.len() - rest.len();
    rest.find(end).map(|n| at + n + end.len())
}
fn is_loop(line: &str) -> bool {
    let rest = line.trim_start();
    let is_name = |name: &str| !name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
    let rest = rest.split_once(": ").filter(|(name, _)| is_name(name)).map_or(rest, |(_, rest)| rest);
    rest == "do {" || ((rest.starts_with("while (") || rest.starts_with("for (")) && rest.ends_with(") {"))
}
/// A program that stops after so many rounds of its loops and calls of its functions. Counted in rounds and not on the
/// clock, so a computer that is busy with other things does not change the answer.
pub fn with_turns(code: &str, most: usize) -> String {
    let turn = " $turn();";
    let lines = code.split('\n').map(|line| match heading_of(line) {
        Some(at) => format!("{}{turn}{}", &line[..at], &line[at..]),
        None if is_loop(line) => format!("{line}{turn}"),
        None => line.into(),
    });
    let lines: Vec<String> = lines.collect();
    let stop = format!("function $turn() {{ if (++$turns > {most}) throw new Error('{TURNS} {most} times'); }}");
    format!("let $turns = 0;\n{stop}\n{}", lines.join("\n"))
}
