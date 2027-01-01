//! Which calls can change a list without a write that shows in the trace, and which lists are still what the literal
//! made that they come from. A list that one literal made, such as `const program = [1, 7, 2]` in a function that is
//! called more than once, holds the same each time as long as nobody writes into it, also where a recording read only
//! one of them.

use super::node::{Call, Kind, N, NONE};
use super::place::{Holder, Table};
use super::state::State;
use crate::repairs;
use crate::value::{text_of_number, Val};

const LEAVES: &str = " at concat entries every filter find findIndex findLast findLastIndex flat flatMap forEach \
    getOwnPropertyNames hasOwn hasOwnProperty includes indexOf isArray join keys lastIndexOf map reduce reduceRight \
    slice some toReversed toSorted toSpliced toString values with ";
/// Of a Map, a Set or `Reflect`. A getter that one of them calls is a function of the script, whose writes are seen.
const LOOKUPS: &str = " get has ";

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
    let leaves = |all: &str| all.contains(&format!(" {about} "));
    let is_lookup = repairs::are_on() && leaves(LOOKUPS);
    let changes = s.is_native(target) && (about.contains(' ') || !(is_lookup || leaves(LEAVES)));
    changes.then(|| about.into())
}

/// What a list holds after a method that moves its entries, or nothing for another method
pub fn after(name: &str, before: &[Val], values: &[Val]) -> Option<Vec<Val>> {
    let mut all = before.to_vec();
    let length = all.len() as f64;
    let at = |n: usize, other: f64| match values.get(n) {
        None | Some(Val::Undefined) => other,
        Some(Val::Number(x)) if *x < 0.0 => (length + x).max(0.0),
        Some(Val::Number(x)) => x.min(length),
        _ => 0.0,
    } as usize;
    match name {
        "reverse" => all.reverse(),
        "shift" => _ = (!all.is_empty()).then(|| all.remove(0)),
        "unshift" => _ = all.splice(0..0, values.iter().copied()),
        "fill" => {
            let of = values.first().copied().unwrap_or(Val::Undefined);
            let (from, to) = (at(1, 0.0), at(2, length));
            (from..to).for_each(|n| all[n] = of);
        }
        "splice" => {
            let from = at(0, 0.0);
            let count = match values.get(1) {
                None if values.is_empty() => 0,
                None => all.len() - from,
                Some(Val::Number(x)) => (x.max(0.0) as usize).min(all.len() - from),
                _ => 0,
            };
            all.splice(from..from + count, values.iter().skip(2).copied());
        }
        "copyWithin" => {
            let (to, from, end) = (at(0, 0.0), at(1, 0.0), at(2, length));
            let part = all[from..end.max(from)].to_vec();
            all.iter_mut().skip(to).zip(part).for_each(|(place, v)| *place = v);
        }
        _ => return None,
    }
    Some(all)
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

#[cfg(test)]
mod tests {
    use super::*;

    fn numbers(all: &[i32]) -> Vec<Val> {
        all.iter().map(|n| Val::Number((*n).into())).collect()
    }
    // [1, 2, 3, 4] after a method with these arguments
    fn list(name: &str, given: &[i32]) -> Vec<String> {
        let all = after(name, &numbers(&[1, 2, 3, 4]), &numbers(given)).unwrap();
        all.into_iter().map(|v| if let Val::Number(x) = v { x.to_string() } else { "other".into() }).collect()
    }

    #[test]
    fn what_a_method_does_to_a_list_follows_from_the_list_and_the_arguments() {
        for (name, given, says) in [
            ("reverse", &[][..], "4 3 2 1"),
            ("shift", &[], "2 3 4"),
            ("unshift", &[8, 9], "8 9 1 2 3 4"),
            ("fill", &[7], "7 7 7 7"),
            ("fill", &[7, 1, 3], "1 7 7 4"),
            ("fill", &[7, -1], "1 2 3 7"),
            ("fill", &[7, 3, 1], "1 2 3 4"),
            ("splice", &[], "1 2 3 4"),
            ("splice", &[1], "1"),
            ("splice", &[1, 2], "1 4"),
            ("splice", &[-1, 1, 8, 9], "1 2 3 8 9"),
            ("splice", &[1, -2, 8], "1 8 2 3 4"),
            ("splice", &[9, 1, 8], "1 2 3 4 8"),
            ("copyWithin", &[0, 2], "3 4 3 4"),
            ("copyWithin", &[1, 0, 2], "1 1 2 4"),
            ("copyWithin", &[3, 0], "1 2 3 1"),
            ("copyWithin", &[0, 3, 1], "1 2 3 4"),
        ] {
            assert_eq!(list(name, given).join(" "), says, "{name} {given:?}");
        }
        assert!(after("sort", &numbers(&[1, 2]), &[]).is_none());
        assert!(after("shift", &[], &[]).is_some_and(|all| all.is_empty()));
    }
}
