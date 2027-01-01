//! Lists, Maps and iterators, what is written and moved in them, and what is where then. A node is a number, and one
//! that was picked is written as [which one it is, node, what chose it].

use crate::Told;
use c1_core::formula::text::quoted;
use c1_core::ir::json::Json;
use c1_core::taint::lists::{Known, Lists, MapKey, Moved, Object, Part, Where};
use c1_core::taint::store::{Of, Store};
use c1_core::value::{Texts, Val};
use c1_core::walk::node::{Node, Nodes, Op};
use c1_core::walk::place::{Key, Keys, LENGTH};
use std::collections::HashMap;

#[derive(Default)]
struct Made {
    lists: Lists,
    nodes: Nodes,
    store: Store,
    keys: Keys,
    texts: Texts,
    by_number: HashMap<u64, Of>,
    numbers: HashMap<Of, u64>,
    objects: HashMap<u64, Object>,
    /// In the order in which they were seen first
    picked: Vec<Of>,
}
impl Made {
    fn shown(&mut self, of: Of) -> String {
        if let Some(n) = self.numbers.get(&of) {
            return n.to_string();
        }
        let n = self.picked.iter().position(|one| *one == of).unwrap_or_else(|| {
            self.picked.push(of);
            self.picked.len() - 1
        });
        let args = self.store.get(of).map(|own| own.args.clone()).unwrap_or_default();
        let args: Vec<_> = args.into_iter().map(|arg| self.shown(arg)).collect();
        format!("[{n},{}]", args.join(","))
    }
    fn all(&mut self, all: Vec<(String, Of)>) -> String {
        let all: Vec<_> = all.into_iter().map(|(key, of)| format!("[{key},{}]", self.shown(of))).collect();
        format!("[{}]", all.join(","))
    }
    fn key(&mut self, json: &Json) -> Told<Key> {
        let v = match json {
            Json::Number(n) => Val::Number(*n),
            Json::Text(text) => Val::Text(self.texts.add(text.units())),
            _ => return Err("a key is a number or a text".into()),
        };
        self.keys.of(v, &mut self.texts).ok_or_else(|| "a key has a name".into())
    }
    fn node(&self, json: &Json) -> Told<Of> {
        let of = json.count().and_then(|n| self.by_number.get(&n));
        of.copied().ok_or_else(|| "there is no such node".into())
    }
    fn nodes(&self, json: &Json) -> Told<Vec<Of>> {
        json.list().unwrap_or(&[]).iter().map(|one| self.node(one)).collect()
    }
    fn object(&self, json: &Json) -> Told<Object> {
        let object = json.count().and_then(|n| self.objects.get(&n));
        object.copied().ok_or_else(|| "there is no such object".into())
    }
    fn v(&self, of: Of) -> Val {
        of.in_walk().map_or(Val::Other, |n| self.nodes.v(n))
    }
    fn map_key(&mut self, of: Of) -> MapKey {
        let v = self.v(of);
        let id = if let Val::Object(n) = v { Some(n) } else { None };
        MapKey::of(v, id, &mut self.keys, &mut self.texts)
    }
}

pub fn told(done: &[Json]) -> Told<String> {
    let mut made = Made::default();
    let mut out = Vec::new();
    for step in done {
        let step = step.list().ok_or("what is done is a list")?;
        let at = |k: usize| step.get(k).unwrap_or(&Json::Null);
        let what = at(0).text().ok_or("what is done has a name")?;
        match what {
            "object" => {
                let id = at(1).count().ok_or("an object is a number")?;
                let is_list = matches!(at(2), Json::Bool(true));
                made.objects.insert(id, Object { id: id as u32, is_list, first: at(3).count() });
                continue;
            }
            "node" => {
                let v = match at(2) {
                    Json::Number(n) => Val::Number(*n),
                    Json::Text(text) => Val::Text(made.texts.add(text.units())),
                    Json::List(one) => Val::Object(one.first().and_then(Json::count).unwrap_or(0) as u32),
                    Json::Bool(is) => Val::Bool(*is),
                    Json::Null => Val::Undefined,
                    Json::Object(_) => Val::Other,
                };
                let of = Of::walk(made.nodes.add(Node::new(Op::Const, v)));
                let id = at(1).count().ok_or("a node is a number")?;
                made.by_number.insert(id, of);
                made.numbers.insert(of, id);
                continue;
            }
            "iterate" => {
                let of = made.node(at(2))?;
                made.lists.iterate(at(1).count().unwrap_or(0) as u32, of);
                continue;
            }
            "next" => {
                let Made { lists, nodes, texts, .. } = &mut made;
                let next = lists.next(at(1).count().unwrap_or(0) as u32, |of, at| {
                    let Some(Val::Text(n)) = of.in_walk().map(|n| nodes.v(n)) else { return false };
                    let units = texts.units(n);
                    let unit = |k: u64| units.get(k as usize).copied().unwrap_or(0);
                    (0xD800..0xDC00).contains(&unit(at)) && (0xDC00..0xE000).contains(&unit(at + 1))
                });
                out.push(next.map_or("null".into(), |(of, at)| format!("[{},{at}]", made.shown(of))));
                continue;
            }
            _ => {}
        }
        let v = made.object(at(1))?;
        let part = |made: &Made, json: &Json| match json {
            Json::List(one) => made.object(one.first().unwrap_or(&Json::Null)).map(Part::List),
            node => made.node(node).map(Part::One),
        };
        let key = if matches!(what, "write" | "at" | "named") { made.key(at(2))? } else { LENGTH };
        let nodes = match what {
            "change" => made.nodes(at(3))?,
            "slice" => made.nodes(at(3))?,
            _ => Vec::new(),
        };
        let parts = at(2).list().filter(|_| what == "copy").unwrap_or(&[]);
        let parts = parts.iter().map(|one| part(&made, one)).collect::<Told<Vec<Part>>>()?;
        let node = match what {
            "write" => Some(made.node(at(3))?),
            "choose" | "anywhere" => Some(made.node(at(2))?),
            "named" => Some(made.node(at(3))?),
            "set" => Some(made.node(at(3))?),
            _ => None,
        };
        let of = match what {
            "slice" => Some(made.object(at(2))?),
            "change" => at(5).count().map(|_| made.object(at(5))).transpose()?,
            _ => None,
        };
        let map_key = match what {
            "set" | "get" => {
                let of = made.node(at(2))?;
                Some(made.map_key(of))
            }
            _ => None,
        };
        let is_node = |node: Option<Of>| node.ok_or("a node is missing");
        let Made { lists, nodes: walk, store, keys, .. } = &mut made;
        let mut known = Known { nodes: walk, store, keys };
        match what {
            "write" => {
                let node = is_node(node)?;
                lists.fields.entry(v.id).or_default().set(key, node);
                let length = match known.v(node) {
                    Val::Number(n) if n >= 0.0 && n.fract() == 0.0 => Some(n as u64),
                    _ => None,
                };
                lists.wrote(v, key, length, known.keys);
            }
            "choose" => lists.choose(v.id, is_node(node)?, Where::Entries),
            "anywhere" => lists.choose(v.id, is_node(node)?, Where::Anywhere),
            "named" => lists.choose(v.id, is_node(node)?, Where::Named(key)),
            "change" => {
                let moved = Moved { given: &nodes, count: at(4).count(), list: of };
                let name = at(2).text().ok_or("a function has a name")?;
                out.push(lists.change(name, v, &moved, &mut known).to_string());
            }
            "slice" => out.push(lists.slice(v.id, of.unwrap_or(v), &nodes, &mut known).to_string()),
            "copy" => out.push(lists.copy(v.id, &parts, &mut known).to_string()),
            "mix" => lists.mix(v.id, &known),
            "length" => lists.set_length(v, at(2).count()),
            "count" => out.push(lists.length_of(v).map_or("null".into(), |n| n.to_string())),
            "at" => {
                let of = lists.at(v.id, key, &mut known);
                out.push(of.map_or("null".into(), |of| made.shown(of)));
            }
            "all" => {
                let all = lists.all(v.id, &mut known);
                let all = all.into_iter().map(|(key, of)| (quoted(&made.keys.text_of(key)), of)).collect();
                out.push(made.all(all));
            }
            "map" => lists.add_map(v.id),
            "set" => {
                let (Some(key), node) = (map_key, is_node(node)?) else { return Err("a Map has keys".into()) };
                lists.map_mut(v.id).ok_or("it is no Map")?.set(key, node);
            }
            "get" => {
                let of = map_key.and_then(|key| lists.map_of(v.id)?.get(key).copied());
                out.push(of.map_or("null".into(), |of| made.shown(of)));
            }
            "entries" => {
                let all = lists.map_of(v.id).ok_or("it is no Map")?;
                let all = all.iter().map(|(_, of)| ("0".to_string(), *of)).collect();
                out.push(made.all(all));
            }
            _ => return Err(format!("nothing is called {what}")),
        }
    }
    Ok(format!("[{}]", out.join(",")))
}
