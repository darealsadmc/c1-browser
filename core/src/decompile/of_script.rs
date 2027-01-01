//! Functions of the script that a program hands to others, such as the one in `[v].map((x) => x + 1)`. The same as
//! src/named-functions.js. A formula only has the place where such a function stands, and its text is read there. One
//! that uses nothing from outside can stand in the code of the program as it is.

use crate::formula::builtin::{is_of_language, is_standard};
use crate::formula::Formulas;
use crate::lifted::{Id as Name, Lifted};
use crate::source::parse;
use crate::source::scopes::{is_function, Scopes};
use crate::source::script::Script as Source;
use crate::source::tree::{Field, Id, Kind, Tree, NONE};
use std::rc::Rc;

/// Names that no page is without, beside those of the language
const ALWAYS: [&str; 8] = ["undefined", "NaN", "Infinity", "window", "self", "document", "navigator", "location"];
/// Letters in front of a function among which its name and words such as `async` are looked for
const MOST_HEAD: usize = 200;

/// What is known of a function of the script
pub enum Script {
    /// It does the same wherever it stands.
    Closed(Vec<u16>),
    /// It uses more than what it is given.
    Open,
    Missing,
}
/// What the function is that begins at a place, `function:4:120`, or that a handler gave, `maker:4:120`
pub fn script_at(
    all: &mut Formulas,
    lifted: &Lifted,
    place: Name,
    source: impl Fn(&str) -> Option<Rc<[u16]>>,
) -> Script {
    let text = if let Some(text) = lifted.makers.get(&place) {
        Some(all.texts.units(*text).to_vec())
    } else {
        let place = all.written(place);
        let about = place.strip_prefix("function:").and_then(|at| {
            let (script, start) = at.split_once(':')?;
            Some((source(script)?, start.parse().ok()?, *lifted.ends.get(at)?))
        });
        let Some((source, start, end)) = about else { return Script::Missing };
        let text = text_of(&source, start, end);
        // #602
        let is_open = crate::repairs::are_on() && !text.as_ref().is_some_and(|text| is_closed(text));
        if is_open {
            with_its_name(&source, start, end).or(text)
        } else {
            text
        }
    };
    text.filter(|text| is_closed(text)).map_or(Script::Open, Script::Closed)
}

/// What stands in front of a place, read from its end
#[derive(Clone, Copy)]
struct Before<'a>(&'a [u16]);

fn is_space(unit: u16) -> bool {
    char::from_u32(unit.into()).is_some_and(|c| c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}'))
}
/// A letter that \w has in a regular expression, or `$`
fn is_in_word(unit: u16) -> bool {
    u8::try_from(unit).is_ok_and(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'$')
}
impl<'a> Before<'a> {
    fn without(self, is_gone: impl Fn(u16) -> bool) -> Self {
        let end = self.0.iter().rposition(|unit| !is_gone(*unit)).map_or(0, |n| n + 1);
        Before(&self.0[..end])
    }
    fn without_space(self) -> Self {
        self.without(is_space)
    }
    fn without_word(self) -> (Self, &'a [u16]) {
        let rest = self.without(is_in_word);
        (rest, &self.0[rest.0.len()..])
    }
    /// What is in front of this word, if it ends with that
    fn behind(self, word: &str) -> Option<Self> {
        let (rest, last) = self.without_word();
        last.iter().copied().eq(word.encode_utf16()).then_some(rest)
    }
    /// What is in front of `[name]`. Nothing if that is not sure: a bracket can be in a text.
    fn without_brackets(self) -> Option<Self> {
        let (mut open, mut count, mut has_text) = (0, 0, false);
        for (n, unit) in self.0.iter().enumerate().rev() {
            match u8::try_from(*unit) {
                Ok(b']') => (open, count) = (open + 1, count + 1),
                Ok(b'[') => open -= 1,
                Ok(b'\'' | b'"' | b'`' | b'/') => has_text = true,
                _ => {}
            }
            if open == 0 {
                return (count > 0 && !(has_text && count > 1)).then_some(Before(&self.0[..n]));
            }
        }
        None
    }
    /// What is in front of `'a name'`. Nothing if that is not sure
    fn without_text(self) -> Option<Self> {
        let (quote, rest) = self.0.split_last()?;
        let is_quote = [b'\'', b'"'].iter().any(|one| u16::from(*one) == *quote);
        let begins = rest.iter().rposition(|unit| unit == quote).filter(|_| is_quote)?;
        (!rest[begins..].contains(&u16::from(b'\\'))).then_some(Before(&rest[..begins]))
    }
    /// What is in front of the name of a method, and the name that it gets: that of one in the text, or another one
    fn without_name(self) -> Option<(Self, String)> {
        let (rest, name) = self.without_word();
        if name.is_empty() {
            return rest.without_brackets().or_else(|| rest.without_text()).map(|rest| (rest, "method".into()));
        }
        // A private one has the name that it would have without `#`.
        let rest = rest.0.strip_suffix(&[u16::from(b'#')]).map_or(rest, Before);
        Some((rest, String::from_utf16_lossy(name)))
    }
    fn without_star(self) -> (Self, bool) {
        match self.0.split_last() {
            Some((last, rest)) if *last == u16::from(b'*') => (Before(rest).without_space(), true),
            _ => (self, false),
        }
    }
}
fn is_async(before: Before) -> bool {
    before.without_space().behind("async").is_some()
}

/// `async function*` out of `async function* name`. V8 has a function begin at its parameters, and its name is left
/// out: one that calls itself by it uses a variable, and another function can be in that one later.
fn head_of(before: Before) -> Option<String> {
    let head = |before: Before| {
        let (before, has_star) = before.without_star();
        let before = before.behind("function")?;
        Some(format!("{}function{}", if is_async(before) { "async " } else { "" }, if has_star { "*" } else { "" }))
    };
    let before = before.without_space();
    head(before).or_else(|| head(before.without_word().0.without_space()))
}
fn is_expression(text: &[u16]) -> bool {
    let text: Vec<u16> = [&[u16::from(b'(')], text, &[u16::from(b')')]].concat();
    parse(&text).is_ok_and(|tree| tree.all(tree.root, Field::body).count() == 1)
}
/// A function of its own out of the text of a method, which begins at the parameters: only an object makes one that is
/// no constructor. One whose name is worked out gets another name.
fn method(before: Before, text: &[u16]) -> Option<Vec<u16>> {
    let (rest, name) = before.without_space().without_name()?;
    let mut out = Vec::new();
    let mut put = |parts: [&str; 2]| out.extend(parts.concat().encode_utf16());
    let (rest, has_star) = rest.without_space().without_star();
    let kind = ["get", "set"].into_iter().find(|kind| !has_star && rest.without_space().behind(kind).is_some());
    if let Some(kind) = kind {
        put([&format!("Object.getOwnPropertyDescriptor({{ {kind} "), &name]);
        out.extend_from_slice(text);
        out.extend(format!(" }}, '{name}').{kind}").encode_utf16());
        return Some(out);
    }
    put(["({ ", if is_async(rest) { "async " } else { "" }]);
    put([if has_star { "*" } else { "" }, &name]);
    out.extend_from_slice(text);
    out.extend(format!(" }}).{name}").encode_utf16());
    Some(out)
}
/// The function of a script that begins and ends there, as an expression of its own. Nothing for one that cannot be
/// told for sure
pub fn text_of(source: &[u16], start: usize, end: usize) -> Option<Vec<u16>> {
    let (start, end) = (start.min(source.len()), end.min(source.len()));
    let (before, text) = (Before(&source[start.saturating_sub(MOST_HEAD)..start]), &source[start..end.max(start)]);
    if before.without_space().0.ends_with(&[u16::from(b'*'), u16::from(b'/')]) {
        return None; // Words such as `async` can stand in front of the comment.
    }
    if let Some(head) = head_of(before) {
        return Some(head.encode_utf16().chain([u16::from(b' ')]).chain(text.iter().copied()).collect());
    }
    let word = if is_async(before) { "async " } else { "" };
    let arrow: Vec<u16> = word.encode_utf16().chain(text.iter().copied()).collect();
    if is_expression(&arrow) {
        Some(arrow)
    } else {
        method(before, text)
    }
}

/// The same for one that calls itself by the name of the variable that it is in, if nothing else is ever in there
fn with_its_name(source: &[u16], start: usize, end: usize) -> Option<Vec<u16>> {
    let script = Source::of(source).ok()?;
    let function = script.at(u32::try_from(start).ok()?, u32::try_from(end).ok()?)?;
    let name = script.scopes.variable(script.variable_with(function)?).name;
    let node = script.tree.node(function);
    let text = &source[node.start as usize..node.end as usize];
    if script.tree.get(function, Field::id).is_some() {
        return Some(text.to_vec());
    }
    let name = script.tree.words.text(name);
    let (head, tail) = (format!("(() => {{ const {name} = "), format!("; return {name}; }})()"));
    Some(head.encode_utf16().chain(text.iter().copied()).chain(tail.encode_utf16()).collect())
}

/// Whether a function does the same wherever it stands
pub fn is_closed(text: &[u16]) -> bool {
    let text: Vec<u16> = [&[u16::from(b'(')], text, &[u16::from(b')')]].concat();
    let Ok(tree) = parse(&text) else { return false };
    let mut body = tree.all(tree.root, Field::body);
    let (Some(one), None) = (body.next(), body.next()) else { return false };
    let Some(node) = tree.get(one, Field::expression) else { return false };
    if tree.is(node, Kind::ClassExpression) {
        return false;
    }
    let scopes = Scopes::of(&tree);
    let (variables, names) = scopes.used_by(&tree, node);
    let is_known = |name: &str| is_standard(name) || is_of_language(name) || ALWAYS.contains(&name);
    variables.is_empty()
        && names.iter().all(|name| is_known(&tree.words.text(*name)))
        && tree.walk(node).into_iter().all(|id| !hangs_on_place(&tree, &scopes, id))
}
/// Whether a node means what the function stands in, or how it was called. `this.n` in a function that is no arrow asks
/// the object that it is called on. What `this` is alone, without an object, hangs on the rules of the script.
fn hangs_on_place(tree: &Tree, scopes: &Scopes, id: Id) -> bool {
    match tree.node(id).kind {
        Kind::Super | Kind::MetaProperty => true,
        Kind::ThisExpression => {
            let above = |id: Id| Some(scopes.above[id as usize]).filter(|up| *up != NONE);
            let is_asked = above(id).is_some_and(|up| tree.get(up, Field::object) == Some(id));
            let mut around = std::iter::successors(above(id), |up| above(*up));
            let has_own = |id: Id| is_function(tree.node(id).kind) && !tree.is(id, Kind::ArrowFunctionExpression);
            !(is_asked && around.any(has_own))
        }
        _ => false,
    }
}
