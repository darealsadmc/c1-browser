//! Places that look like the dispatcher of a VM by what they do: the same as what `callSites` and `callSitesText` of
//! src/call-sites.js give.

use super::moments::digits;
use super::out::{Out, Record};
use crate::value::text_of_number;
use crate::walk::call_sites::{CallSite, List, Position, HISTORIES};

/// Each place with all that is known of it. `handlers` has pairs: the number of a function and its name.
pub fn told(sites: &[CallSite]) -> Out {
    Out::list(sites.iter().map(row))
}
fn row(one: &CallSite) -> Record {
    let pairs = |all: &Vec<(u32, String)>| {
        Out::list(all.iter().map(|(id, name)| Out::List(vec![Out::Number(*id as f64), name.as_str().into()])))
    };
    let known = HISTORIES.iter().zip(one.known).fold(Record::default(), |all, ((_, n), share)| all.with(n, share));
    Record::default()
        .with("code", one.site.0 as usize)
        .with("script", one.script as usize)
        .with("start", one.start as usize)
        .with("offset", one.site.1 as usize)
        .with("calls", one.calls)
        .with("targets", one.targets)
        .with("handlers", one.handlers.as_ref().map(pairs))
        .with("common", one.common)
        .with("runs", one.runs)
        .with("known", known)
        .with("position", one.position.as_ref().map(position))
        .with("program", one.program.as_ref().map(program))
}
fn position(one: &Position) -> Record {
    Record::default()
        .with("place", one.place.as_str())
        .with("addresses", one.addresses)
        .with("seen", one.seen)
        .with("wrong", one.wrong)
        .with("again", one.again)
        .with("rivals", one.rivals)
}
fn program(one: &List) -> Record {
    Record::default()
        .with("list", format!("#{}", one.id))
        .with("kind", one.kind.as_str())
        .with("tried", one.tried)
        .with("calls", one.calls)
        .with("addresses", one.addresses)
        .with("first", one.first)
        .with("last", one.last)
        .with("unit", one.unit)
        .with("fits", one.fits)
}

// The name of a field is a text of the page.
fn place_text(place: &str) -> &str {
    let is_word = |text: &str| !text.is_empty() && text.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_');
    let is_numbered = |(of, n): (&str, &str)| {
        let is_known = of.strip_prefix("any ").is_some_and(is_word) || digits(of.strip_prefix("scope ").unwrap_or(of));
        is_known && digits(n)
    };
    let is_plain =
        place.strip_prefix("register ").is_some_and(is_word) || place.split_once('.').is_some_and(is_numbered);
    if is_plain {
        place
    } else {
        "a field with a name"
    }
}
fn sentence(one: &CallSite, position: &Position) -> String {
    let percent = |share: Option<f64>| share.map_or("?".into(), |x| format!("{}%", (x * 100.0).round()));
    let CallSite { script, start, calls, targets, runs, .. } = one;
    let Position { addresses, again, wrong, .. } = position;
    let (common, known) = (percent(Some(one.common)), one.known.map(percent).join(", "));
    let program = match &one.program {
        Some(List { id, fits, tried, unit, first, last, .. }) => {
            let [first, last] = [first, last].map(|n| text_of_number(*n));
            let divided = if *unit > 1.0 { format!(" divided by {}", text_of_number(*unit)) } else { String::new() };
            format!(
                "in {fits} of {tried} calls that were followed back the choice was read from the list #{id} at that \
                 number{divided}, between {first} and {last}"
            )
        }
        None => "no list was found that the choice is read from".into(),
    };
    format!(
        "the call at bytecode {} of the function {script}:{start}, {calls} calls of {targets} functions in {runs} runs, \
         the most common one {common}, the next one is known from the last 1, 2, 3 and 6 in {known}, {} tells which one \
         is called with {addresses} values, {again} calls came back to a value and {wrong} of them called something \
         else, {program}",
        one.site.1,
        place_text(&position.place)
    )
}
/// The same for a person: what looks like a dispatcher, with the numbers that say so, or nothing. If the search was ended
/// early, whoever ended it says that instead.
pub fn text(sites: &[CallSite]) -> Option<String> {
    let all: Vec<String> = sites.iter().filter_map(|one| Some(sentence(one, one.position.as_ref()?))).collect();
    (!all.is_empty()).then(|| format!("Looks like a dispatcher by what it does, not proven: {}", all.join(". ")))
}
