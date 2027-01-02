//! Questions about a recording: one that is open now, a file, or a saved session.

pub mod ask;
pub mod blind;
pub mod events;
pub mod filtered;
pub mod live;
mod numbers;
pub mod open;
pub mod overview;
pub mod rows;
pub mod saved;
mod shorter;
pub mod words;

use crate::told::{Fields, Told};
use c1_core::recording::text::Text;
use rows::Row;
use std::borrow::Cow;
use std::collections::HashMap;
use std::hash::Hash;

pub struct Page {
    pub id: Text,
    pub url: Text,
    pub title: Option<Text>,
}
/// What a list of events and an overview are made of
pub struct Book {
    /// Which recording it is, in the words of the answer
    pub about: Fields,
    pub pages: Vec<Page>,
    /// Times are told from here.
    pub started: f64,
    /// A browser still writes it, so an event can arrive after a later one was told.
    pub is_live: bool,
    /// Something of a private window was left out.
    pub lacks_private: bool,
    pub rows: Vec<Row>,
    /// How many of each kind
    pub scripts: Vec<(Cow<'static, str>, usize)>,
    /// What is known to be missing: what it is about, and the sentence
    pub gaps: Vec<(Text, Text)>,
}
impl Book {
    /// By its name, the number of a page from 1. Of two with one name the first counts.
    fn numbers(&self) -> HashMap<&Text, usize> {
        self.pages.iter().enumerate().rev().map(|(n, page)| (&page.id, n + 1)).collect()
    }
}

/// What has the same key together, in the order in which the keys came
pub(crate) fn grouped<K: Hash + Eq + Clone, V>(all: impl IntoIterator<Item = (K, V)>) -> Vec<(K, Vec<V>)> {
    let mut out: Vec<(K, Vec<V>)> = Vec::new();
    let mut numbers: HashMap<K, usize> = HashMap::new();
    for (key, value) in all {
        match numbers.get(&key) {
            Some(n) => out[*n].1.push(value),
            None => {
                numbers.insert(key.clone(), out.len());
                out.push((key, vec![value]));
            }
        }
    }
    out
}
pub(crate) fn holds(text: &[u8], part: &[u8]) -> bool {
    match (std::str::from_utf8(text), std::str::from_utf8(part)) {
        (Ok(text), Ok(part)) => text.contains(part),
        _ => part.is_empty() || text.windows(part.len()).any(|one| one == part),
    }
}
/// The first ones, and how many more there are
fn top(mut all: Vec<Told>, most: usize) -> Told {
    let more = all.len().saturating_sub(most);
    if more > 0 {
        all.truncate(most);
        all.push(Told::Object(vec![("more".into(), format!("{more} more").into())]));
    }
    Told::List(all)
}
fn round(n: f64) -> f64 {
    (n + 0.5).floor()
}
