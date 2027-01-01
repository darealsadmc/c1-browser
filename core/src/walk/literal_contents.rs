//! What V8 copies from the constants of a function when its code spells out a list or an object, as in
//! src/literal-contents.js: `{ kind: 1, at: x }` is made with `kind` in it, and only `at` is written by a bytecode. A
//! recording has the text of the script, so the rest is read there. V8 goes through a function in one order, so the
//! third bytecode that makes a literal belongs to the third literal, as long as there are as many of both and each one
//! writes what its literal leaves open. Where that does not hold, a literal is known by what the bytecodes behind it
//! write. If two of those hold different constants, or one entry cannot be told, nothing is said.

use super::code::{self, Code, Does, Function, Instruction, Kept, Slot};
use crate::source::scopes::is_function;
use crate::source::script::Script;
use crate::source::tree::{is, Field, Id, Kind, Tree, What, NONE};
use crate::trial::Plain;
use crate::value::{numbers, Sign, Texts, Val};
use std::collections::HashSet;
use std::rc::Rc;

const DEEPEST: u32 = 1000; // Literals in each other

#[derive(Clone, Debug)]
enum Key {
    Index(u32),
    Name(Rc<[u16]>),
    /// A name that is only known when it runs
    Open,
}
impl PartialEq for Key {
    fn eq(&self, other: &Self) -> bool {
        match (self, other) {
            (Key::Index(a), Key::Index(b)) => a == b,
            (Key::Name(a), Key::Name(b)) => a == b,
            _ => false,
        }
    }
}
/// What V8 does with an entry
#[derive(Clone, Debug)]
enum Entry {
    Plain(Plain),
    /// A list or an object of constants inside of a literal, `[1, 2]` in `[[1, 2], x]`
    Inner(Rc<[(Key, Entry)]>, bool),
    /// By a bytecode, each time
    Written,
    /// Its functions come when all other fields are there, but it stands here
    Accessor,
    /// A constant that is no plain value and is not read here, such as `5n`
    Held,
    Unsure,
}
type Entries = Vec<(Key, Entry)>;
impl Entry {
    fn is_written(&self) -> bool {
        matches!(self, Entry::Written)
    }
    fn is_same(&self, other: &Self) -> bool {
        match (self, other) {
            (Entry::Plain(a), Entry::Plain(b)) => a.is(b),
            (Entry::Inner(a, is_list), Entry::Inner(b, is_other)) => {
                let is_same = |(a, b): (&(Key, Entry), &(Key, Entry))| a.0 == b.0 && a.1.is_same(&b.1);
                is_list == is_other && a.len() == b.len() && a.iter().zip(b.iter()).all(is_same)
            }
            _ => false,
        }
    }
}
fn index_of(name: &[u16]) -> Option<u32> {
    let is_plain = name.len() <= 9 && (name.len() == 1 || name.first() != Some(&b'0'.into()));
    let digit = |unit: &u16| char::from_u32((*unit).into())?.to_digit(10);
    if !is_plain || name.is_empty() {
        return None;
    }
    name.iter().try_fold(0, |sum, unit| Some(sum * 10 + digit(unit)?))
}
fn entry_of(tree: &Tree, id: Id, depth: u32) -> Entry {
    if depth > DEEPEST {
        return Entry::Unsure;
    }
    let node = tree.node(id);
    let inner = |field| tree.get(id, field).map_or(Entry::Unsure, |part| entry_of(tree, part, depth + 1));
    match node.kind {
        Kind::Literal => match node.what {
            What::Number(x) => Entry::Plain(Plain::Number(x)),
            What::Text(word) => Entry::Plain(Plain::Text(tree.words.units(word).into())),
            What::Bool(is) => Entry::Plain(Plain::Bool(is)),
            What::Null => Entry::Plain(Plain::Null),
            What::BigInt(_) => Entry::Held,
            _ => Entry::Written,
        },
        Kind::TemplateLiteral if tree.all(id, Field::expressions).next().is_some() => Entry::Written,
        Kind::TemplateLiteral => match tree.get(id, Field::quasis).map(|part| tree.node(part).what) {
            Some(What::Template { cooked: Some(word), .. }) => Entry::Plain(Plain::Text(tree.words.units(word).into())),
            _ => Entry::Unsure,
        },
        Kind::UnaryExpression => {
            let What::Sign(sign) = node.what else { return Entry::Unsure };
            let of = if sign == "void" { Entry::Written } else { inner(Field::argument) };
            match (sign, of) {
                (_, Entry::Written) => Entry::Written,
                ("!", Entry::Inner(..)) => Entry::Plain(Plain::Bool(false)),
                ("!", Entry::Plain(v)) => Entry::Plain(Plain::Bool(!is_true(&v))),
                ("-", Entry::Plain(Plain::Number(x))) => Entry::Plain(Plain::Number(-x)),
                ("+", Entry::Plain(Plain::Number(x))) => Entry::Plain(Plain::Number(x)),
                ("~", Entry::Plain(Plain::Number(x))) => calculated(Sign::Xor, x, -1.0),
                _ => Entry::Unsure,
            }
        }
        Kind::BinaryExpression => match (inner(Field::left), inner(Field::right)) {
            (Entry::Written, _) | (_, Entry::Written) => Entry::Written,
            (Entry::Plain(Plain::Number(a)), Entry::Plain(Plain::Number(b))) => {
                let What::Sign(sign) = node.what else { return Entry::Unsure };
                let sign = match sign {
                    "+" => Sign::Add,
                    "-" => Sign::Subtract,
                    "*" => Sign::Multiply,
                    "/" => Sign::Divide,
                    "|" => Sign::Or,
                    "&" => Sign::And,
                    "^" => Sign::Xor,
                    "<<" => Sign::Left,
                    ">>" => Sign::Right,
                    ">>>" => Sign::Unsigned,
                    _ => return Entry::Unsure,
                };
                calculated(sign, a, b)
            }
            _ => Entry::Unsure,
        },
        Kind::ArrayExpression | Kind::ObjectExpression => {
            let Some(entries) = entries_of(tree, id, depth) else { return Entry::Unsure };
            let has = |is: fn(&Entry) -> bool| entries.iter().any(|(_, e)| is(e));
            if has(|e| matches!(e, Entry::Written | Entry::Accessor)) {
                Entry::Written
            } else if has(|e| matches!(e, Entry::Unsure)) {
                Entry::Unsure
            } else if has(|e| matches!(e, Entry::Held)) {
                Entry::Held
            } else {
                Entry::Inner(entries.into(), node.kind == Kind::ArrayExpression)
            }
        }
        Kind::ConditionalExpression | Kind::LogicalExpression | Kind::SequenceExpression => {
            let is_written = tree.below(id).any(|part| entry_of(tree, part, depth + 1).is_written());
            if is_written {
                Entry::Written
            } else {
                Entry::Unsure
            }
        }
        _ => Entry::Written, // It takes something from outside, or makes something
    }
}
fn is_true(v: &Plain) -> bool {
    match v {
        Plain::Bool(is) => *is,
        Plain::Number(x) => *x != 0.0 && !x.is_nan(),
        Plain::Text(text) => !text.is_empty(),
        _ => false,
    }
}
fn calculated(sign: Sign, a: f64, b: f64) -> Entry {
    match numbers(sign, a, b) {
        Val::Number(x) => Entry::Plain(Plain::Number(x)),
        _ => Entry::Unsure,
    }
}
fn is_spread(tree: &Tree, id: Id) -> bool {
    id != NONE && tree.is(id, Kind::SpreadElement)
}
/// What each entry of a literal is, or nothing for a literal with something in it that is not read here
fn entries_of(tree: &Tree, id: Id, depth: u32) -> Option<Entries> {
    if tree.is(id, Kind::ArrayExpression) {
        return listed(tree, &tree.all(id, Field::elements).collect::<Vec<_>>(), depth);
    }
    let mut entries = Entries::new();
    let mut is_behind = false; // A name that is worked out, or `...more`. From there on bytecodes write each entry
    for part in tree.all(id, Field::properties) {
        let is_computed = tree.has(part, is::COMPUTED);
        is_behind |= is_spread(tree, part) || is_computed;
        if is_spread(tree, part) {
            continue;
        }
        let name = tree.get(part, Field::key).and_then(|key| tree.key_text(key)).unwrap_or_default();
        let is_proto = name.iter().copied().eq("__proto__".encode_utf16());
        let key = index_of(&name).map_or_else(|| Key::Name(name.into()), Key::Index);
        let known = entries.iter().position(|(other, _)| *other == key);
        if tree.node(part).what != What::Sign("init") {
            match known {
                _ if is_behind => {}
                Some(n) if !matches!(entries[n].1, Entry::Accessor) => return None,
                Some(_) => {}
                None => entries.push((key, Entry::Accessor)),
            }
        } else if is_computed || (is_behind && !is_proto) {
            entries.push((Key::Open, Entry::Written));
        } else if is_proto || known.is_some() {
            return None;
        } else {
            entries.push((key, entry_of(tree, tree.get(part, Field::value)?, depth + 1)));
        }
    }
    Some(entries)
}
fn listed(tree: &Tree, elements: &[Id], depth: u32) -> Option<Entries> {
    if elements.iter().any(|e| *e == NONE || is_spread(tree, *e)) {
        return None;
    }
    Some(elements.iter().zip(0..).map(|(e, n)| (Key::Index(n), entry_of(tree, *e, depth + 1))).collect())
}

/// A literal of the text that a bytecode makes
struct Literal {
    is_list: bool,
    entries: Option<Entries>,
    /// How many entries bytecodes put behind those
    behind: usize,
}
impl Literal {
    fn is_unclear(&self) -> bool {
        self.entries.as_ref().is_none_or(|all| all.iter().any(|(_, e)| matches!(e, Entry::Unsure)))
    }
    /// Whether exactly what V8 does not hold as a constant is what the bytecodes write
    fn fits(&self, written: &Written) -> bool {
        let open = self.entries.iter().flatten().filter(|(_, e)| e.is_written()).map(|(key, _)| key);
        let (mut named, mut by_number) = (0, self.behind);
        for key in open {
            match key {
                Key::Name(name) if !written.names.contains(name) => return false,
                Key::Name(_) => named += 1,
                _ => by_number += 1,
            }
        }
        by_number == written.count && named == written.names.len()
    }
}
/// `[a, 1, ...more, 2]`, and the list that V8 makes of what `f(a, 1, ...more, 2)` passes on: it is made with what
/// stands in front of the first `...`, and bytecodes put all others behind it. Nothing if it begins with `...`, since
/// it is made out of that then.
fn until_spread(tree: &Tree, elements: &[Id]) -> Option<Literal> {
    let first = elements.iter().position(|e| is_spread(tree, *e));
    let (front, rest) = elements.split_at(first.unwrap_or(elements.len()));
    let behind = rest.iter().filter(|e| **e != NONE).count();
    (first != Some(0)).then(|| Literal { is_list: true, entries: listed(tree, front, 0), behind })
}
/// A part of the text that V8 makes code of
#[derive(Clone)]
enum Part {
    Node(Id),
    /// What a call with a `...` passes on
    Passed(Vec<Id>),
}
/// The parts of a node in the order in which V8 makes their code, where that is not the order of the text
fn in_turn(tree: &Tree, id: Id) -> Vec<Part> {
    let get = |field| tree.get(id, field);
    let those = |fields: &[Field]| fields.iter().filter_map(|field| get(*field)).collect::<Vec<Id>>();
    let node = tree.node(id);
    let parts = match node.kind {
        Kind::ForStatement => those(&[Field::init, Field::test, Field::body, Field::update]),
        Kind::ForOfStatement | Kind::ForInStatement => those(&[Field::right, Field::left, Field::body]),
        Kind::VariableDeclarator => those(&[Field::init, Field::id]),
        Kind::AssignmentPattern => those(&[Field::right, Field::left]),
        Kind::AssignmentExpression
            if get(Field::left)
                .is_some_and(|left| matches!(tree.node(left).kind, Kind::ObjectPattern | Kind::ArrayPattern)) =>
        {
            those(&[Field::right, Field::left])
        }
        Kind::SwitchStatement => {
            let cases: Vec<Id> = tree.all(id, Field::cases).collect();
            let tests = cases.iter().filter_map(|case| tree.get(*case, Field::test));
            let bodies = cases.iter().flat_map(|case| tree.all(*case, Field::consequent));
            get(Field::discriminant).into_iter().chain(tests).chain(bodies).collect()
        }
        // The value of a field of a class is made in a function of its own, and so is what stands in `static { }`.
        Kind::PropertyDefinition if tree.has(id, is::COMPUTED) => those(&[Field::key]),
        Kind::PropertyDefinition | Kind::StaticBlock => Vec::new(),
        Kind::CallExpression | Kind::NewExpression => {
            let passed: Vec<Id> = tree.all(id, Field::arguments).collect();
            if passed.split_last().is_some_and(|(_, front)| front.iter().any(|one| is_spread(tree, *one))) {
                return get(Field::callee).map(Part::Node).into_iter().chain([Part::Passed(passed)]).collect();
            }
            tree.below(id).collect()
        }
        _ => tree.below(id).collect(),
    };
    parts.into_iter().map(Part::Node).collect()
}
/// The parts of a literal that V8 can make together with it. Behind a name that is worked out bytecodes make each one.
fn inside_of(tree: &Tree, part: &Part) -> Vec<Id> {
    let (all, is_list): (Vec<Id>, bool) = match part {
        Part::Passed(all) => (all.clone(), true),
        Part::Node(id) if tree.is(*id, Kind::ArrayExpression) => (tree.all(*id, Field::elements).collect(), true),
        Part::Node(id) if tree.is(*id, Kind::ObjectExpression) => (tree.all(*id, Field::properties).collect(), false),
        Part::Node(_) => return Vec::new(),
    };
    let is_end = |id: &Id| is_spread(tree, *id) || (!is_list && tree.has(*id, is::COMPUTED));
    let those = all.into_iter().take_while(|id| !is_end(id)).filter(|id| *id != NONE);
    if is_list {
        those.collect()
    } else {
        those.filter_map(|id| tree.get(id, Field::value)).collect()
    }
}
/// All literals of a function that a bytecode makes, in the order of those
fn literals_in(tree: &Tree, roots: &[Id]) -> Vec<Literal> {
    let (mut found, mut made_with, mut left) =
        (Vec::new(), HashSet::new(), roots.iter().rev().map(|id| Part::Node(*id)).collect::<Vec<_>>());
    while let Some(part) = left.pop() {
        // A list of constants that lies in another literal is made with it, and by no bytecode of its own.
        if matches!(&part, Part::Node(id) if made_with.contains(id)) {
            continue;
        }
        let is_with = |id: &Id| !matches!(entry_of(tree, *id, 0), Entry::Written | Entry::Unsure);
        made_with.extend(inside_of(tree, &part).into_iter().filter(is_with));
        let parts = match &part {
            Part::Passed(all) => {
                found.extend(until_spread(tree, all));
                all.iter().map(|id| Part::Node(*id)).collect()
            }
            Part::Node(id) => {
                let elements: Vec<Id> = tree.all(*id, Field::elements).collect();
                if tree.is(*id, Kind::ArrayExpression) && !elements.is_empty() {
                    found.extend(until_spread(tree, &elements));
                }
                if tree.is(*id, Kind::ObjectExpression) && tree.all(*id, Field::properties).next().is_some() {
                    found.push(Literal { is_list: false, entries: entries_of(tree, *id, 0), behind: 0 });
                }
                in_turn(tree, *id)
            }
        };
        let is_inner = |part: &Part| matches!(part, Part::Node(id) if is_function(tree.node(*id).kind));
        left.extend(parts.into_iter().rev().filter(|part| !is_inner(part)));
    }
    found
}

/// What the bytecodes behind a literal write into it: the names, and how many entries by number
#[derive(Default)]
struct Written {
    names: HashSet<Rc<[u16]>>,
    count: usize,
}
fn written_behind(code: &Code, function: &Function, at: usize, texts: &mut Texts) -> Written {
    let mut written = Written::default();
    let register = |i: &Instruction| -> Option<Slot> {
        match i.does {
            Does::PutShort(slot) => Some(slot),
            Does::Store => function.register(i, 0).ok(),
            _ => None,
        }
    };
    let behind = &function.all[at + 1..];
    let Some(holder) = behind.first().and_then(register) else { return written };
    for i in &behind[1..] {
        if register(i) == Some(holder) {
            break;
        }
        let name = code.names[i.name as usize].text.as_str();
        let is_named = name.starts_with("DefineNamedOwn");
        let is_write = is_named || name.starts_with("DefineKeyedOwn") || name == "StaInArrayLiteral";
        if !is_write || function.register(i, 0).ok() != Some(holder) {
            continue;
        }
        match function.constant(i, 1) {
            Val::Text(n) if is_named => _ = written.names.insert(texts.units(n).into()),
            _ => written.count += 1,
        }
    }
    written
}

/// A constant of a literal, with the name of the field before it that a bytecode writes: the order of the fields shows,
/// for example in `JSON.stringify()`.
struct Own {
    key: Key,
    v: Entry,
    after: Option<Key>,
}
fn own_of(entries: &Entries) -> Vec<Own> {
    let (mut own, mut after) = (Vec::new(), None);
    let last = entries.iter().rposition(|(_, e)| e.is_written()).unwrap_or(0);
    for (n, (key, v)) in entries.iter().enumerate() {
        let v = match v {
            // Something else holds its place until then, if fields behind it are written before.
            Entry::Accessor if n < last => Entry::Plain(Plain::Undefined),
            Entry::Written if !matches!(key, Key::Name(_)) => continue,
            Entry::Accessor | Entry::Written => {
                after = Some(key.clone());
                continue;
            }
            _ => v.clone(),
        };
        own.push(Own { key: key.clone(), v, after: after.clone() });
    }
    own
}
fn is_same(a: &[Own], b: &[Own]) -> bool {
    let is_same = |(a, b): (&Own, &Own)| a.key == b.key && a.v.is_same(&b.v) && a.after == b.after;
    a.len() == b.len() && a.iter().zip(b).all(is_same)
}
/// For each number of entries what they are, or nothing if that is not sure
type Sizes = Vec<(u32, Option<Vec<Own>>)>;

fn contents(code: &Code, function: &Function, texts: &mut Texts, tree: &Tree, roots: &[Id]) -> Vec<(u32, Sizes)> {
    let makes = |i: &Instruction| match code.names[i.name as usize].text.as_str() {
        "CreateArrayLiteral" => Some(true),
        "CreateObjectLiteral" => Some(false),
        _ => None,
    };
    let all = function.all.iter().enumerate();
    let makings: Vec<(usize, bool)> = all.filter_map(|(at, i)| Some((at, makes(i)?))).collect();
    if makings.is_empty() {
        return Vec::new();
    }
    let literals = literals_in(tree, roots);
    let written: Vec<Written> = makings.iter().map(|(at, _)| written_behind(code, function, *at, texts)).collect();
    // Each belongs to one of these bytecodes, unless something speaks against it.
    let is_in_order = literals.len() == makings.len()
        && literals.iter().zip(&written).all(|(literal, written)| literal.is_unclear() || literal.fits(written));
    let mut found = Vec::new();
    for (n, ((at, is_list), written)) in makings.iter().zip(&written).enumerate() {
        let same: Vec<&Literal> = match is_in_order {
            true => vec![&literals[n]],
            false => literals.iter().filter(|literal| literal.is_list == *is_list).collect(),
        };
        if same.iter().any(|literal| literal.is_unclear()) {
            continue;
        }
        let mut sizes = Sizes::new();
        for entries in
            same.iter().filter(|literal| literal.fits(written)).filter_map(|literal| literal.entries.as_ref())
        {
            let is_held = entries.iter().any(|(_, e)| matches!(e, Entry::Held));
            let own = (!is_held).then(|| own_of(entries));
            let size = entries.len() as u32;
            match sizes.iter_mut().find(|(other, _)| *other == size) {
                None => sizes.push((size, own)),
                Some((_, Some(before))) if own.as_ref().is_some_and(|own| is_same(before, own)) => {}
                Some((_, before)) => *before = None,
            }
        }
        found.push((function.all[*at].offset, sizes));
    }
    found
}

/// Puts values where the walk looks for them.
struct Keeper<'a> {
    inners: &'a mut Vec<code::Inner>,
    texts: &'a mut Texts,
}
impl Keeper<'_> {
    fn plain(&mut self, v: &Plain) -> Val {
        match v {
            Plain::Undefined | Plain::BigInt(_) => Val::Undefined, // No entry holds a BigInt: see `Held`.
            Plain::Null => Val::Null,
            Plain::Bool(is) => Val::Bool(*is),
            Plain::Number(x) => Val::Number(*x),
            Plain::Text(text) => Val::Text(self.texts.add(text.to_vec())),
        }
    }
    fn key(&mut self, key: &Key) -> Val {
        match key {
            Key::Index(n) => Val::Number((*n).into()),
            Key::Name(name) => Val::Text(self.texts.add(name.to_vec())),
            Key::Open => Val::Undefined,
        }
    }
    fn kept(&mut self, v: &Entry) -> Kept {
        match v {
            Entry::Inner(entries, is_list) => {
                let entries = entries.iter().map(|(key, v)| self.entry(key, v, None)).collect();
                Kept::Inner(self.inner(*is_list, entries))
            }
            Entry::Plain(v) => Kept::Plain(self.plain(v)),
            _ => Kept::Plain(Val::Undefined),
        }
    }
    fn entry(&mut self, key: &Key, v: &Entry, after: Option<&Key>) -> code::Entry {
        code::Entry { key: self.key(key), kept: self.kept(v), after: after.map(|after| self.key(after)) }
    }
    fn inner(&mut self, is_list: bool, entries: Vec<code::Entry>) -> u32 {
        self.inners.push(code::Inner { is_list, entries });
        self.inners.len() as u32 - 1
    }
}
/// Reads what each literal has from the start, by the bytecode that makes it, for `Function::literal`. `script_of`: the
/// place of a script by its number
pub fn read(code: &mut Code, texts: &mut Texts, scripts: &[Option<Script>], script_of: impl Fn(u32) -> Option<usize>) {
    for n in 0..code.functions.len() {
        let function = &code.functions[n];
        let script = script_of(function.script).and_then(|n| scripts[n].as_ref());
        let Some(script) = script else { continue };
        let roots = script.run_at(function.start, function.end);
        let found = contents(code, function, texts, &script.tree, &roots);
        let mut keeper = Keeper { inners: &mut code.inners, texts };
        let mut keep = |own: Vec<Own>| {
            let entries = own.iter().map(|Own { key, v, after }| keeper.entry(key, v, after.as_ref())).collect();
            keeper.inner(true, entries)
        };
        let mut sizes = |sizes: Sizes| sizes.into_iter().map(|(size, own)| (size, own.map(&mut keep))).collect();
        let literals = found.into_iter().map(|(offset, all)| (offset, sizes(all))).collect();
        code.functions[n].literals = literals;
    }
}
