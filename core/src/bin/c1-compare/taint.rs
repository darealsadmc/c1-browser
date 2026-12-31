//! What c1-compare says of where values came from. test/core-taint.test.js writes in each line what is done one after
//! the other to a graph of nodes, and gets what was asked: the sources of a node, and in the end which places were met
//! that the browser told, and whether it was stopped.
//!
//! A node of the walk in here has what it is made of in a table beside it, as src/taint.js has it for places that were
//! written. So a sweep shows whether such a table still speaks of a node that is gone.

use crate::{read_to, Told, DEEPEST};
use c1_core::formula::text::quoted;
use c1_core::formula::Formulas;
use c1_core::ir::json::Json;
use c1_core::taint::sets::{How, Input, Name, Set, Sets};
use c1_core::taint::sources::{sources, Graph};
use c1_core::taint::store::{Of, Store, What};
use c1_core::value::Val;
use c1_core::walk::book::Book;
use c1_core::walk::node::{Node, Nodes, Op, NONE};
use std::collections::{BTreeSet, HashMap};

struct Read {
    told: Option<Name>,
    inputs: Vec<(Of, Input)>,
}
struct Made {
    nodes: Nodes,
    store: Store,
    reads: Vec<Read>,
    /// Which of `reads` a node of the walk is
    read_of: Book<usize>,
    met: BTreeSet<Name>,
    most: usize,
    is_stopped: bool,
}
impl Made {
    fn read(&self, of: Of) -> Option<&Read> {
        self.read_of.get(of.in_walk()?).map(|n| &self.reads[n])
    }
    fn add_read(&mut self, told: Option<Name>, inputs: Vec<(Of, Input)>) -> Of {
        let arg = |k: usize| inputs.get(k).and_then(|(of, _)| of.in_walk()).unwrap_or(NONE);
        let n = self.nodes.add(Node::two(Op::Cell, arg(0), arg(1), Val::Other));
        self.read_of.set(n, self.reads.len());
        self.reads.push(Read { told, inputs });
        Of::walk(n)
    }
    /// As the walk does it when its list is full
    fn sweep(&mut self, kept: &[Of]) {
        self.store.begin_marks();
        self.nodes.begin_marks();
        let mut all = Vec::new();
        for of in kept {
            self.store.mark(*of, &mut all);
        }
        let Made { nodes, store, reads, read_of, .. } = self;
        for n in all {
            nodes.mark(n, &mut |n, left| {
                for (input, _) in read_of.get(n).iter().flat_map(|n| &reads[*n].inputs) {
                    store.mark(*input, left);
                }
            });
        }
        nodes.sweep();
        read_of.swept(nodes);
        store.swept(nodes, []);
    }
}
impl Graph for Made {
    fn store(&mut self) -> &mut Store {
        &mut self.store
    }
    fn letter(&mut self, _: Of) -> Option<Set> {
        None
    }
    fn inputs(&mut self, of: Of) -> Vec<(Of, Input)> {
        if let Some(read) = self.read(of) {
            return read.inputs.clone();
        }
        let Some(own) = self.store.get(of) else { return Vec::new() };
        let how = if matches!(own.what, What::Maybe(_)) { Input::Maybe } else { Input::Value };
        own.args.iter().map(|arg| (*arg, how)).collect()
    }
    fn told(&mut self, of: Of) -> Option<Name> {
        let told = match self.store.get(of).map(|own| own.what) {
            Some(What::Source(name)) => Some(name),
            _ => self.read(of).and_then(|read| read.told),
        };
        self.met.extend(told);
        told
    }
    fn most(&self) -> usize {
        self.most
    }
    fn stopped(&mut self) -> Name {
        self.is_stopped = true;
        name(&mut self.store.sets, "unknown: stopped, more sources may exist")
    }
}

fn name(sets: &mut Sets, text: &str) -> Name {
    sets.name(&text.encode_utf16().collect::<Vec<_>>())
}
/// `[[name, how], …]`, how as a number from 1 to 3
fn set_of(sets: &mut Sets, all: &Json) -> Told<Set> {
    let mut parts = Vec::new();
    for one in all.list().ok_or("a set is a list")? {
        let Some([text, how]) = one.list() else { return Err("a source has a name and a number".into()) };
        let how = match how.count() {
            Some(1) => How::Choice,
            Some(2) => How::Maybe,
            Some(3) => How::Value,
            _ => return Err("how a source went in is a number from 1 to 3".into()),
        };
        let name = name(sets, text.text().ok_or("a source has a name")?);
        parts.push((sets.one(name, how), Input::Value));
    }
    Ok(sets.joined(None, &parts, Set::EMPTY))
}
fn text_of(sets: &Sets, name: Name) -> String {
    quoted(sets.text(name))
}

pub fn told_all(_: &mut Formulas, line: &str) -> Told<()> {
    let line = read_to(line, DEEPEST)?;
    let most = line.get("most").and_then(Json::count).ok_or("`most` is a number")?;
    let mut made = Made {
        nodes: Nodes::default(),
        store: Store::default(),
        reads: Vec::new(),
        read_of: Book::default(),
        met: BTreeSet::new(),
        most: most as usize,
        is_stopped: false,
    };
    let mut nodes: HashMap<u64, Of> = HashMap::new();
    let mut out = Vec::new();
    for one in line.get("do").and_then(Json::list).ok_or("`do` is a list")? {
        let one = one.list().ok_or("what is done is a list")?;
        let given = |k: usize| one.get(k).ok_or("something is missing");
        let what = given(0)?.text().ok_or("what is done has a name")?;
        let number = |json: &Json| json.count().ok_or("a node is a number");
        let node = |json: &Json| {
            let of = number(json).ok().and_then(|n| nodes.get(&n));
            of.copied().ok_or_else(|| "there is no such node".to_string())
        };
        let list = |k: usize| given(k)?.list().unwrap_or(&[]).iter().map(node).collect::<Told<Vec<Of>>>();
        if what == "sweep" {
            made.sweep(&list(1)?);
            continue;
        }
        let of = match what {
            "ask" => {
                let set = sources(&mut made, node(given(1)?)?);
                let sets = &made.store.sets;
                let all = sets.of(set).map(|(name, how)| format!("[{},{}]", text_of(sets, name), how as u8));
                out.push(format!("[{}]", all.collect::<Vec<_>>().join(",")));
                continue;
            }
            "add" => {
                let arg = node(given(2)?)?;
                let own = made.store.get_mut(node(given(1)?)?).ok_or("only nodes of the store get another part")?;
                own.args.push(arg);
                continue;
            }
            "source" => {
                let name = name(&mut made.store.sets, given(2)?.text().ok_or("a source has a name")?);
                made.store.add(What::Source(name), Vec::new(), Val::Other)
            }
            "fixed" | "maybe" => {
                let set = set_of(&mut made.store.sets, given(3)?)?;
                let what = if what == "fixed" { What::Fixed(set) } else { What::Maybe(set) };
                made.store.add(what, list(2)?, Val::Other)
            }
            "made" => made.store.add(What::Made, list(2)?, Val::Other),
            "together" => made.store.add(What::Together, list(2)?, Val::Other),
            "picked" | "object" => made.store.add(What::Picked, list(2)?, Val::Other),
            // The letter of a text, a place of the browser, and one where the script wrote
            "char" | "told" | "from" => {
                let args = list(2)?;
                let [object, key, ..] = args[..] else { return Err("a place has an object and a key".into()) };
                let told = (what == "told").then(|| given(3)?.text().ok_or("a place has a name")).transpose()?;
                let told = told.map(|text| name(&mut made.store.sets, text));
                let mut inputs: Vec<_> = args[2..].iter().map(|of| (*of, Input::Value)).collect();
                inputs.extend((what == "char").then_some((object, Input::Value)));
                inputs.push((key, Input::Choice));
                inputs.extend((what != "char").then_some((object, Input::Way)));
                made.add_read(told, inputs)
            }
            "code" => made.store.add(What::Fixed(Set::EMPTY), Vec::new(), Val::Other),
            // A function that nobody knows
            "called" => {
                let told = name(&mut made.store.sets, given(3)?.text().ok_or("a function has a name")?);
                let mut inputs: Vec<_> = list(2)?.into_iter().map(|of| (of, Input::Value)).collect();
                if let Some((_, how)) = inputs.first_mut() {
                    *how = Input::Way; // The function itself
                }
                made.add_read(Some(told), inputs)
            }
            _ => return Err(format!("nothing is called {what}")),
        };
        nodes.insert(number(given(1)?)?, of);
    }
    let sets = &made.store.sets;
    let met: Vec<_> = made.met.iter().map(|name| text_of(sets, *name)).collect();
    println!("[[{}],[{}],{}]", out.join(","), met.join(","), made.is_stopped);
    Ok(())
}
