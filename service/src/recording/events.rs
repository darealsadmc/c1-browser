//! A list of single events.

use super::filtered::Line;
use super::words::{line, searched};
use super::{holds, Book, Row};
use crate::filter::Filter;
use crate::told::{Making, Told};
use c1_core::recording::text::Text;
use std::cmp::Ordering;

pub struct Asked {
    pub kind: Option<String>,
    /// Looked for as it stands in the whole event
    pub text: Option<Text>,
    /// Words with fields, quotes, patterns or a minus
    pub filter: Option<Filter>,
    pub page: Option<usize>,
    pub after: f64,
    pub limit: usize,
}
pub struct Answer {
    /// How many fit, also before and behind what is shown
    pub total: usize,
    pub told: Making,
}

/// A recording holds the events as they were written, and each process writes in pieces. Numbers stay as they are.
fn by_time(a: &&Row, b: &&Row) -> Ordering {
    a.at.total_cmp(&b.at).then_with(|| match (a.event, b.event) {
        (Some(a), Some(b)) => a.total_cmp(&b),
        _ => Ordering::Equal,
    })
}

/// While a browser still writes, an event can arrive after a later one was told. Going on by number misses none, so
/// only each answer is put in order.
pub fn events(book: &Book, asked: &Asked) -> Result<Answer, String> {
    let pages = book.numbers();
    let page_of = |row: &Row| row.page.as_ref().and_then(|page| pages.get(page)).copied();
    let low = asked.text.as_ref().map(Text::lower);
    let mut words = Vec::new();
    let mut fits = |row: &Row| -> Result<bool, String> {
        let is_asked = asked.kind.as_ref().is_none_or(|kind| row.what.kind() == kind)
            && asked.page.is_none_or(|page| page_of(row) == Some(page))
            && low.as_ref().is_none_or(|low| holds(&searched(row, &mut words), low.bytes()));
        match &asked.filter {
            Some(filter) if is_asked => filter.fits(&Line { row, started: book.started }, &mut words),
            _ => Ok(is_asked),
        }
    };
    let mut rows: Vec<&Row> = book.rows.iter().collect();
    if !book.is_live && !rows.is_sorted_by(|a, b| by_time(a, b) != Ordering::Greater) {
        rows.sort_by(by_time);
    }
    // Where the one is after which to go on. The recording of a saved session can have events that the session lacks,
    // such as the end of a process. They have no number, so the place in the list counts.
    let from = match book.is_live || asked.after == 0.0 {
        true => None,
        false => rows.iter().position(|row| row.event == Some(asked.after)),
    };
    let (mut total, mut shown, mut is_more) = (0, Vec::new(), false);
    for (n, row) in rows.into_iter().enumerate() {
        if !fits(row)? {
            continue;
        }
        total += 1;
        let is_behind = match from {
            Some(from) => n > from,
            None => asked.after == 0.0 || row.event.is_some_and(|event| event > asked.after),
        };
        let is_full = shown.len() >= asked.limit && shown.last().is_some_and(|last: &&Row| last.event.is_some());
        if is_behind && !is_full {
            shown.push(row);
        } else {
            is_more |= is_behind;
        }
    }
    let last = shown.last().and_then(|row| row.event).filter(|_| is_more);
    shown.sort_by(by_time);
    let of_page = |row: &Row| page_of(row).map_or(Told::Null, Told::from);
    let lines = shown.into_iter().map(|row| {
        let rest =
            Making::default().some("event", row.event).add("ms", row.at - book.started).add("page", of_page(row));
        line(row, rest.some("worker", row.worker.clone()).some("extension", row.world.clone()))
    });
    let told = Making::default().add("total", total).add("events", lines.collect::<Vec<_>>());
    Ok(Answer { total, told: told.some("more", last.map(|event| format!("after: {event}"))) })
}
