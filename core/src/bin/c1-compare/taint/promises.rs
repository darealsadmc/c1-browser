//! Promises that are made, settled and waited for, and what comes out of them. A node is a number. An object is written
//! as [its number, what it is], and a function of the script with the number of its code.

use crate::Told;
use c1_core::ir::json::Json;
use c1_core::taint::promises::{Call, Found, Promises, Reaction, State, Values, With};
use c1_core::taint::store::Of;
use c1_core::value::Val;
use c1_core::walk::place::{Holder, Key};
use std::collections::HashMap;

#[derive(Clone, Copy, PartialEq)]
enum What {
    Promise,
    Class,
    Function(u32),
    Object,
}
#[derive(Default)]
struct Known {
    nodes: Vec<Val>,
    objects: HashMap<Holder, What>,
}
impl Known {
    fn what(&self, v: Val) -> Option<What> {
        self.objects.get(&self.object(v)?).copied()
    }
}
impl Values for Known {
    fn v(&self, of: Of) -> Val {
        of.in_walk().map_or(Val::Other, |n| self.nodes[n as usize])
    }
    fn is_same(&mut self, a: Val, b: Val) -> bool {
        match (a, b) {
            (Val::Number(a), Val::Number(b)) => a == b,
            (Val::Object(a), Val::Object(b)) => a == b,
            (Val::Undefined, Val::Undefined) | (Val::Null, Val::Null) => true,
            _ => false,
        }
    }
    fn object(&self, v: Val) -> Option<Holder> {
        match v {
            Val::Object(id) => Some(id),
            _ => None,
        }
    }
    fn is_promise(&self, v: Val) -> bool {
        self.what(v) == Some(What::Promise)
    }
    fn is_class(&self, v: Val) -> bool {
        self.what(v) == Some(What::Class)
    }
    fn function(&self, v: Val) -> Option<u32> {
        match self.what(v) {
            Some(What::Function(code)) => Some(code),
            _ => None,
        }
    }
}
fn shown(of: &Of) -> String {
    of.in_walk().map_or("null".into(), |n| n.to_string())
}
fn all<'a>(nodes: impl IntoIterator<Item = &'a Of>) -> String {
    format!("[{}]", nodes.into_iter().map(shown).collect::<Vec<_>>().join(","))
}

pub fn told(done: &[Json]) -> Told<String> {
    let mut known = Known::default();
    let mut promises = Promises::default();
    let mut calls: HashMap<u64, Option<State>> = HashMap::new();
    let mut reactions: Vec<Reaction> = Vec::new();
    let mut out = Vec::new();
    for step in done {
        let step = step.list().ok_or("what is done is a list")?;
        let at = |k: usize| step.get(k).unwrap_or(&Json::Null);
        let number = |k: usize| at(k).count().ok_or("a number is missing");
        let node = |json: &Json| json.count().map(|n| Of::walk(n as u32));
        let nodes = |k: usize| at(k).list().unwrap_or(&[]).iter().filter_map(node).collect::<Vec<_>>();
        let is_there = |k: usize| node(at(k)).ok_or("a node is missing");
        match at(0).text().ok_or("what is done has a name")? {
            "node" => {
                let v = match at(1) {
                    Json::Number(n) => Val::Number(*n),
                    Json::List(object) => {
                        let id = object.first().and_then(Json::count).ok_or("an object has a number")? as u32;
                        let what = match object.get(1) {
                            Some(Json::Number(code)) => What::Function(*code as u32),
                            is => match is.and_then(Json::text) {
                                Some("promise") => What::Promise,
                                Some("class") => What::Class,
                                _ => What::Object,
                            },
                        };
                        known.objects.insert(id, what);
                        Val::Object(id)
                    }
                    Json::Object(_) => Val::Other,
                    _ => Val::Undefined,
                };
                known.nodes.push(v);
            }
            "gave" => promises.gave(known.v(is_there(1)?), is_there(2)?, &known),
            "resolver" => {
                let v = known.v(is_there(2)?);
                promises.resolver(calls.entry(number(1)?).or_default(), v, &known);
            }
            "made" => {
                let state = at(1).count().and_then(|call| calls.get(&call).copied().flatten());
                promises.made(state, known.v(is_there(2)?), &known);
            }
            "resolves" => {
                let function = known.object(known.v(is_there(1)?)).ok_or("a function is an object")?;
                out.push(promises.resolves(function, node(at(2))).to_string());
            }
            "waits" => promises.waits(known.v(is_there(1)?), is_there(2)?, number(3)? as u32, &known),
            "ends" => promises.ends(known.v(is_there(1)?), node(at(2)), &known),
            "runsWith" => {
                let ids: Vec<_> = nodes(1).into_iter().filter_map(|of| known.object(known.v(of))).collect();
                let v = known.v(is_there(2)?);
                out.push(format!("{:?}", promises.runs_with(&ids, v, &mut known)));
            }
            "goesOn" => {
                let generator = node(at(1)).map(|of| known.v(of));
                let v = known.v(is_there(3)?);
                out.push(all(&*promises.goes_on(generator, number(2)? as u32, v, &mut known)));
            }
            "called" => {
                let (name, given) = (at(1).text().ok_or("a function has a name")?, nodes(3));
                let call = Call { name, receiver: node(at(2)), given: &given };
                let v = known.v(is_there(4)?);
                let fields = |_| nodes(5).into_iter().enumerate().map(|(n, of)| (n as Key, of)).collect();
                out.push(promises.called(&call, v, &known, fields).to_string());
            }
            "has" => out.push(promises.has_reactions(number(1)? as u32).to_string()),
            "reaction" => {
                let v = known.v(is_there(2)?);
                let reaction = promises.reaction(number(1)? as u32, v, &mut known);
                out.push(
                    reaction
                        .as_ref()
                        .map_or("null".into(), |one| format!("[{},{}]", all(&*one.nodes), one.states.len())),
                );
                reactions.extend(reaction);
            }
            "gives" => {
                if let Some(reaction) = reactions.get(number(1)? as usize) {
                    promises.gives(reaction, is_there(2)?);
                }
            }
            "settled" => out.push(match promises.settled(is_there(1)?, &known) {
                Found::Node(of) => shown(&of),
                Found::Nothing => "null".into(),
                Found::With(With::Unknown) => "[]".into(),
                Found::With(With::Entries(entries)) => {
                    let entries: Vec<_> = entries.iter().map(|(key, of)| format!("[{key},{}]", shown(of))).collect();
                    format!("[\"entries\",[{}]]", entries.join(","))
                }
                Found::With(With::Some(some)) => format!("[\"some\",{}]", all(some)),
                Found::With(With::Parts(parts)) => format!("[\"parts\",{}]", all(parts)),
                Found::With(With::Maker(of)) => format!("[\"maker\",{}]", shown(of)),
            }),
            what => return Err(format!("nothing is called {what}")),
        }
    }
    Ok(format!("[{}]", out.join(",")))
}
