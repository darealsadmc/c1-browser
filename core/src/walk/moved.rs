//! Which calls can change a list without a write that shows in the trace, and which lists are still what the literal
//! made that they come from: `changerOf` of src/moved-handlers.js, and src/copied-lists.js.

use super::node::{Call, Kind, N, NONE};
use super::place::{Holder, Table};
use super::state::State;
use crate::value::{text_of_number, Val};

const LEAVES: &str = " at concat entries every filter find findIndex findLast findLastIndex flat flatMap forEach \
    getOwnPropertyNames hasOwn hasOwnProperty includes indexOf isArray join keys lastIndexOf map reduce reduceRight \
    slice some toReversed toSorted toSpliced toString values with ";

fn v_of(s: &State, n: N) -> Val {
    if n == NONE {
        Val::Undefined
    } else {
        s.v(n)
    }
}
/// The name of a function of the language, or `delete`, that can change one of these lists without a write that shows
/// in the trace. What the script's own functions write is seen.
pub fn changer_of(s: &State, call: &Call, is_one: impl Fn(Holder) -> bool) -> Option<String> {
    if !call.args.iter().any(|n| s.id_of(v_of(s, *n)).is_some_and(&is_one)) {
        return None;
    }
    let name = s.words.text(call.name);
    if name == "delete []" {
        return Some("delete".into());
    }
    let is_passing = matches!(name, "apply" | "call");
    let target = if is_passing { call.args.first().copied().unwrap_or(NONE) } else { call.callee };
    let target = v_of(s, target);
    let about = s.about(target);
    let changes = s.is_native(target) && (about.contains(' ') || !LEAVES.contains(&format!(" {about} ")));
    changes.then(|| about.into())
}

/// Lists that one literal of the script made. As long as nobody writes into them they hold the same.
#[derive(Default)]
pub struct CopiedLists {
    sites: Table<Holder, Vec<u16>>, // The literal that it is a copy of
}
impl CopiedLists {
    /// A call or a literal of the function that runs. What a function of the language changed is no copy any more.
    pub fn call(&mut self, s: &State, n: N) {
        let Some(call) = s.nodes.call(n) else { return };
        let of = s.id_of(s.v(n)).filter(|_| {
            s.words.text(call.name) == "fresh" && call.kind == Kind::Array && call.length > 0.0 && s.v(n).is_ref()
        });
        if let Some(id) = of {
            let Some((f, i)) = s.top().and_then(|f| Some((f, f.last?))) else { return };
            let site = format!("{}:{}", s.function(f).number, i.offset);
            self.sites.insert(id, site.encode_utf16().collect());
        } else if changer_of(s, call, |id| self.sites.contains_key(&id)).is_some() {
            for id in call.args.iter().filter_map(|n| s.id_of(v_of(s, *n))) {
                self.sites.remove(&id);
            }
        }
    }
    /// The bytecode that runs put something into an object. A literal puts its own entries in, those that are worked
    /// out last.
    pub fn write(&mut self, s: &mut State, [node, object, key]: [N; 3]) {
        let Some(id) = s.id_of(s.v(object)).filter(|id| self.sites.contains_key(id)) else { return };
        let last = s.top().and_then(|f| f.last);
        let bytecode = last.map_or("", |i| s.code.names[i.name as usize].text.as_str());
        if bytecode.starts_with("Create") && bytecode.ends_with("Literal") {
            return;
        }
        let v = s.v(node);
        let is_own = bytecode == "StaInArrayLiteral" && !v.is_ref() && !v.is_other();
        let (true, Some(site)) = (is_own, self.sites.get_mut(&id)) else {
            self.sites.remove(&id);
            return;
        };
        let mut text = |v: Val| match v {
            Val::Text(n) => s.texts.units(n).to_vec(),
            Val::Number(x) if x == 0.0 && x.is_sign_negative() => "-0".encode_utf16().collect(),
            Val::Number(x) => text_of_number(x).encode_utf16().collect(),
            Val::Bool(is) => is.to_string().encode_utf16().collect(),
            Val::BigInt(n) => s.texts.big_of(n).text().encode_utf16().collect(),
            Val::Null => "null".encode_utf16().collect(),
            _ => "undefined".encode_utf16().collect::<Vec<u16>>(),
        };
        let kind = match v {
            Val::Text(_) => "string",
            Val::Number(_) => "number",
            Val::Bool(_) => "boolean",
            Val::BigInt(_) => "bigint",
            Val::Null => "object",
            _ => "undefined",
        };
        site.push(b' ' as u16);
        site.extend(text(s.nodes.v(key)));
        site.extend(format!("={kind} ").encode_utf16());
        site.extend(text(v));
    }
    /// Which literal this is an untouched copy of
    pub fn site_of(&self, id: Holder) -> Option<&[u16]> {
        self.sites.get(&id).map(Vec::as_slice)
    }
}
