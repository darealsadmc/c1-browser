//! What stands at a place of a script. The engine counts lines and columns from 1 and from the start of the file, and
//! columns as JavaScript counts letters. A script inside HTML begins somewhere in it: at a line and a column counted
//! from 0.

use super::text::Text;
use crate::source::letters::{begins_name, is_in_name};
use crate::value::is_space;

#[derive(Debug)]
pub struct Lines {
    starts: Vec<usize>,
    is_ascii: bool,
}
impl Lines {
    pub fn new(source: &Text) -> Lines {
        let text = source.bytes();
        let mut starts = vec![0];
        for (at, byte) in text.iter().enumerate() {
            let is_end = match byte {
                b'\n' => true,
                b'\r' => text.get(at + 1) != Some(&b'\n'),
                // U+2028 and U+2029
                0xa8 | 0xa9 => at >= 2 && text[at - 2..at] == [0xe2, 0x80],
                _ => false,
            };
            if is_end {
                starts.push(at + 1);
            }
        }
        Lines { starts, is_ascii: text.is_ascii() }
    }
    /// Up to so many letters before and behind a place, or nothing when the script has no such place
    pub fn around(
        &self,
        source: &Text,
        begun: (u32, u32),
        at: (u32, u32),
        most: (usize, usize),
    ) -> Option<[String; 2]> {
        let text = source.bytes();
        let line = at.0.checked_sub(1)?.checked_sub(begun.0)? as usize;
        let start = *self.starts.get(line)?;
        let mut left = at.1.checked_sub(1)?.checked_sub(if line == 0 { begun.1 } else { 0 })? as usize;
        let mut place = start;
        if self.is_ascii {
            place += left;
        } else {
            while left > 0 {
                let size = size_at(text, place)?;
                left = left.saturating_sub(if size == 4 { 2 } else { 1 });
                place += size;
            }
        }
        let behind = text.get(place..)?;
        let (mut from, mut to) = (place, 0);
        for _ in 0..most.0 {
            while from > 0 {
                from -= 1;
                if text[from] & 0xc0 != 0x80 {
                    break;
                }
            }
        }
        for _ in 0..most.1 {
            to += size_at(behind, to).unwrap_or(0);
        }
        Some([&text[from..place], &behind[..to]].map(|part| String::from_utf8_lossy(part).into_owned()))
    }
}
fn size_at(text: &[u8], at: usize) -> Option<usize> {
    let behind = text.get(at + 1..)?;
    Some(1 + behind.iter().take_while(|byte| *byte & 0xc0 == 0x80).count())
}

/// What `name_at` and `loads_itself` look at
pub const NAME_NEAR: (usize, usize) = (50, 1000);
pub const LOAD_NEAR: (usize, usize) = (200, 200);

/// The name that is read at a place, when it is written there: .id and ['id'], not [key].
pub fn name_at([before, text]: &[String; 2]) -> Option<String> {
    if let Some(name) = quoted(text) {
        return Some(name.into());
    }
    let behind = text.strip_prefix('?').unwrap_or(text).strip_prefix('.');
    if behind.is_none() && before.trim_end_matches(is_space).ends_with(['[', '(']) {
        return None;
    }
    let text = behind.map_or(&text[..], |rest| rest.trim_start_matches(is_space));
    let goes_on = |at: usize, c: char| if at == 0 { begins_name(c as u32) } else { is_in_name(c as u32) };
    let end = text.char_indices().find(|(at, c)| !goes_on(*at, *c));
    Some(text[..end.map_or(text.len(), |(at, _)| at)].to_string()).filter(|name| !name.is_empty())
}
fn quoted(text: &str) -> Option<&str> {
    let text = text.strip_prefix('[').unwrap_or(text).trim_start_matches(is_space);
    let quote = text.chars().next().filter(|c| matches!(c, '"' | '\''))?;
    let end = text[1..].find([quote, '\\', '\n'])? + 1;
    let rest = text[end..].strip_prefix(quote)?;
    rest.trim_start_matches(is_space).starts_with(']').then_some(&text[1..end])
}

/// Calls that load something, put something into the page or write a style
const LOADS: [&str; 24] = [
    "after",
    "append",
    "appendChild",
    "appendRule",
    "before",
    "createContextualFragment",
    "decode",
    "importNode",
    "insertBefore",
    "insertRule",
    "load",
    "parseFromString",
    "prepend",
    "replaceChild",
    "replaceChildren",
    "replaceSync",
    "replaceWith",
    "setAttribute",
    "setAttributeNS",
    "setAttributeNode",
    "setHTMLUnsafe",
    "setProperty",
    "write",
    "writeln",
];
/// Writing these makes Blink work out the style first, so what is asked for then belongs to an earlier change. The
/// address is among them because of moves within the page. For the same reason `replace` is no call that loads: it is a
/// move, or it gives a style sheet a new text, whose pictures are asked for later.
const MEASURES: [&str; 9] = [
    "scrollTop",
    "scrollLeft",
    "selectionStart",
    "selectionEnd",
    "selectionDirection",
    "innerText",
    "location",
    "href",
    "hash",
];
fn is_word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_' || c == '$'
}
/// Whether the code at a place can ask for a picture or a font itself. The engine points to the `=` of an assignment
/// and to the name of a call.
pub fn loads_itself([before, text]: &[String; 2]) -> bool {
    let quotes = ['"', '\'', '`'];
    let signs = text.chars().take_while(|c| "?|&+".contains(*c)).count();
    let assigns = match signs {
        0 => text.strip_prefix('=').is_some_and(|rest| !rest.starts_with(['=', '>'])),
        _ => signs <= 2 && text[signs..].starts_with('='),
    };
    if assigns {
        let before = before.trim_end_matches(is_space);
        let before = before.strip_suffix(']').unwrap_or(before);
        let before = before.strip_suffix(quotes).unwrap_or(before);
        let name = &before[before.trim_end_matches(is_word).len()..];
        return !name.is_empty() && !MEASURES.contains(&name);
    }
    let in_brackets = text.strip_prefix('[').and_then(|rest| rest.trim_start_matches(is_space).strip_prefix(quotes));
    let text = in_brackets.unwrap_or(text);
    let (name, rest) = text.split_at(text.find(|c| !is_word(c)).unwrap_or(text.len()));
    let rest = rest.strip_prefix(quotes).unwrap_or(rest);
    let rest = rest.strip_prefix(']').unwrap_or(rest).trim_start_matches(is_space);
    let is_call = !name.is_empty() && rest.strip_prefix("?.").unwrap_or(rest).starts_with('(');
    is_call && (LOADS.contains(&name) || name.starts_with("insertAdjacent"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn near(text: &str, at: (u32, u32)) -> Option<[String; 2]> {
        let source = Text::from(text);
        Lines::new(&source).around(&source, (0, 0), at, LOAD_NEAR)
    }
    #[test]
    fn a_place_is_found_by_line_and_column() {
        let text = "a\r\n🦀b.c\u{2028}d\r";
        assert_eq!(near(text, (2, 4)).unwrap(), ["a\r\n🦀b", ".c\u{2028}d\r"]);
        assert_eq!(near(text, (3, 1)).unwrap()[1], "d\r");
        assert_eq!(near(text, (4, 1)).unwrap()[1], "");
        assert!([(4, 2), (5, 1), (0, 1), (1, 0)].iter().all(|at| near(text, *at).is_none()));
        let source = Text::from("x.y");
        let around = |begun, at| Lines::new(&source).around(&source, begun, at, (1, 1));
        assert_eq!(around((4, 10), (5, 12)).unwrap(), ["x", "."]);
        assert_eq!(around((4, 10), (5, 5)), None);
    }
    #[test]
    fn a_name_is_read_where_it_is_written() {
        let name = |before: &str, text: &str| name_at(&[before.into(), text.into()]);
        assert_eq!(name("localStorage", ".id + 1").as_deref(), Some("id"));
        assert_eq!(name("localStorage", "?. été").as_deref(), Some("été"));
        assert_eq!(name("localStorage", "[ 'a b' ]").as_deref(), Some("a b"));
        assert_eq!(name("x.", "id;").as_deref(), Some("id"));
        assert_eq!((name("x[ ", "key]"), name("x", "['a\\n']"), name("x", "[key]")), (None, None, None));
    }
    #[test]
    fn a_line_that_only_measures_does_not_load() {
        let loads = |before: &str, text: &str| loads_itself(&[before.into(), text.into()]);
        assert!(loads("a.src ", "= 'x'") && loads("a['src'] ", "+= 'x'") && loads("a.", "appendChild(b)"));
        assert!(loads("a", "[ 'append']?.(b)") && loads("", "insertAdjacentHTML (b)"));
        assert!(!loads("a.src ", "== 'x'") && !loads("a.scrollTop ", "= 1") && !loads("a.", "getBoundingClientRect()"));
        assert!(!loads("", "= 1") && !loads("a.", "append"));
    }
}
