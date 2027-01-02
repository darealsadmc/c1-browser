//! Makes an answer for a model shorter without taking anything away that it needs: long addresses are cut in the
//! middle, and shorter still when they come again.

use crate::told::Told;
use c1_core::recording::text::Text;
use c1_core::value::is_space;
use std::collections::{HashMap, HashSet};

const SCHEMES: [&str; 7] = ["http:", "https:", "ws:", "wss:", "blob:", "file:", "chrome-extension:"];
const FIRST: [usize; 2] = [110, 30]; // Letters kept at the beginning and at the end
const AGAIN: [usize; 2] = [36, 12];
const CUT: usize = 12; // Fewer are not worth it
const NOTE: &str = "…N… in an address: N characters left out; request, value and source show it whole";

#[derive(Default)]
struct Shorter {
    seen: HashSet<Text>,
    /// What stands for which address
    taken: HashMap<Text, Text>,
}
fn is_address(text: &Text) -> bool {
    let text = String::from_utf8_lossy(text.bytes());
    let rest = SCHEMES.iter().find_map(|scheme| text.strip_prefix(scheme));
    rest.is_some_and(|rest| !rest.is_empty() && !rest.contains(is_space))
}
fn cut_to(url: &Text, [head, tail]: [usize; 2]) -> Text {
    let length = url.length();
    if length <= head + tail + CUT {
        return url.clone();
    }
    c1_core::text![url.first(head), format!("…{}…", length - head - tail), url.last(tail)]
}
fn is_time(key: &str) -> bool {
    ["ms", "at", "seconds"]
        .into_iter()
        .any(|end| key.strip_suffix(end).is_some_and(|b| b.is_empty() || b.ends_with('_')))
}
impl Shorter {
    fn address(&mut self, url: Text) -> Text {
        let short = cut_to(&url, if self.seen.contains(&url) { AGAIN } else { FIRST });
        self.seen.insert(url.clone());
        // Two addresses must not look the same.
        if short == url || self.taken.get(&short).is_some_and(|other| *other != url) {
            return url;
        }
        self.taken.insert(short.clone(), url);
        short
    }
    fn walk(&mut self, told: Told, key: &str) -> Told {
        match told {
            Told::Text(text) if is_address(&text) => Told::Text(self.address(text)),
            Told::Number(n) if is_time(key) && n.fract() != 0.0 => Told::Number(super::words::rounded(n)),
            Told::List(all) => Told::List(all.into_iter().map(|one| self.walk(one, key)).collect()),
            Told::Object(fields) => {
                let walked = fields.into_iter().map(|(name, value)| {
                    let value = self.walk(value, &name);
                    (name, value)
                });
                Told::Object(walked.collect())
            }
            other => other,
        }
    }
}
/// After the marks are set
pub fn shorter(answer: Told) -> Told {
    let mut shorter = Shorter::default();
    let mut out = shorter.walk(answer, "");
    if let (Told::Object(fields), false) = (&mut out, shorter.taken.is_empty()) {
        fields.push(("addresses".into(), NOTE.into()));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn two_addresses_never_look_the_same() {
        let long = |end: &str| format!("https://a.example/{}{end}", "x".repeat(300));
        let of = |urls: &[String]| {
            let told = Told::List(urls.iter().map(|url| url.as_str().into()).collect());
            shorter(Told::Object(vec![("urls".into(), told)])).json()
        };
        let [a, b] = [long("1"), format!("https://a.example/{}y{}1", "x".repeat(150), "x".repeat(149))];
        let once = of(&[a.clone()]);
        assert!(once.contains("…179…") && once.contains("addresses"), "{once}");
        assert!(of(&[a.clone(), a.clone()]).contains("…271…"));
        assert!(of(&[a, b.clone()]).contains(&b));
        assert!(!of(&["https://a.example/".into()]).contains("addresses"));
    }
}
