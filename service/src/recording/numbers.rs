//! Which event of a saved session is which of its recording. Both were made from the same records, but not in the same
//! pieces: the same line doing the same thing again is one event here and can be several there.

use super::grouped;
use super::rows::{Row, Sent, What};
use c1_core::recording::text::Text;
use std::collections::HashMap;

const SAME_MOMENT: f64 = 5000.0; // Milliseconds. The two sides can have taken the time from different clocks.

type Mark = (u32, u32, u64);
fn mark_of(row: &Row) -> Option<Mark> {
    row.mark.map(|(process, thread, at)| (process, thread, at.to_bits()))
}
/// What the network service saw has no such mark, so it is told apart by what it is and when.
type Looks = (&'static str, Option<Text>, Option<Text>);
fn looks_of(row: &Row) -> Looks {
    let (name, domain) = match &row.what {
        What::Send(send) => (Some(send.url.clone()), None),
        What::Store(store) => (Some(store.name.clone()), store.domain.clone()),
        What::Take { name, .. } | What::Pause { name, .. } | What::Agent { name, .. } => (Some(name.clone()), None),
        What::Message { name, .. } => (name.clone(), None),
        What::Wasm(wasm) => (Some(wasm.name.clone()), None),
        What::Run { .. } | What::Crash { .. } => (None, None),
    };
    (row.what.kind(), name, domain)
}
fn request(row: &Row) -> Option<&Sent> {
    match &row.what {
        What::Send(send) if row.mark.is_none() => Some(send),
        _ => None,
    }
}

/// Gives the events of a recording the numbers they have in its saved session, or none to one that it lacks. `here`
/// also has what the browser did for itself.
pub fn renumber(here: &mut [Row], saved: &[Row]) {
    let marked: HashMap<Mark, Option<f64>> = saved.iter().filter_map(|row| Some((mark_of(row)?, row.event))).collect();
    let unmarked = saved.iter().filter(|row| row.mark.is_none()).map(|row| (looks_of(row), row));
    let looks: HashMap<Looks, Vec<&Row>> = grouped(unmarked).into_iter().collect();
    let requests = here.iter().enumerate().filter(|(_, row)| request(row).is_some());
    let mut paired = HashMap::new();
    for (looks_like, rows) in grouped(requests.map(|(n, row)| (looks_of(row), (n, row)))) {
        let events = looks.get(&looks_like).map(Vec::as_slice).unwrap_or_default();
        paired.extend(pairs(rows, events));
    }
    let numbers: Vec<Option<f64>> = here
        .iter()
        .enumerate()
        .map(|(n, row)| match mark_of(row) {
            Some(mark) => marked.get(&mark).copied().flatten(),
            None if request(row).is_some() => paired.get(&n).copied().flatten(),
            None => nearest(looks.get(&looks_of(row)).map(Vec::as_slice).unwrap_or_default(), row.at),
        })
        .collect();
    for (row, number) in here.iter_mut().zip(numbers) {
        row.event = number;
    }
}
fn nearest(rows: &[&Row], at: f64) -> Option<f64> {
    if let [only] = rows {
        return only.event;
    }
    let best = rows.iter().min_by(|a, b| (a.at - at).abs().total_cmp(&(b.at - at).abs()))?;
    best.event.filter(|_| (best.at - at).abs() < SAME_MOMENT)
}

/// Two requests to one address in one millisecond look alike, so all of them are paired at once and stay in their
/// order. Where one side has more, what else is known of a request says which one the other side lacks.
fn pairs(mut here: Vec<(usize, &Row)>, saved: &[&Row]) -> Vec<(usize, Option<f64>)> {
    if let ([(n, _)], [event]) = (&here[..], saved) {
        return vec![(*n, event.event)];
    }
    let mut saved = saved.to_vec();
    here.sort_by(|a, b| a.1.at.total_cmp(&b.1.at));
    saved.sort_by(|a, b| a.at.total_cmp(&b.at));
    let found = in_order(here.len(), saved.len(), |i, j| apart(here[i].1, saved[j]));
    found.into_iter().map(|(i, j)| (here[i].0, saved[j].event)).collect()
}
const OTHER: f64 = 0.01; // As much as 50 ms
fn apart(here: &Row, saved: &Row) -> f64 {
    let time = (here.at - saved.at).abs() / SAME_MOMENT;
    let (Some(a), Some(b)) = (request(here), request(saved)) else { return f64::INFINITY };
    let others = [
        a.method.is_some() && b.method.is_some() && a.method != b.method,
        a.sent != b.sent,
        a.status.is_some() && b.status.is_some() && a.status != b.status,
    ];
    let others = others.into_iter().filter(|is_other| *is_other).count() as f64;
    if time < 1.0 {
        time + others * OTHER
    } else {
        f64::INFINITY
    }
}

const MOST: usize = 4_000_000; // Comparisons
const ALONE: f64 = 1.0; // What it costs to leave one without a partner
const AHEAD: usize = 50;
/// The pairs that cost least in all, of two lists of the same things of which either can lack some. Lists too long to
/// compare all with all are paired from the front.
fn in_order(n: usize, m: usize, apart: impl Fn(usize, usize) -> f64) -> Vec<(usize, usize)> {
    let mut out = Vec::new();
    if n.saturating_mul(m) > MOST {
        let mut from = 0;
        for i in 0..n {
            let mut best: Option<(usize, f64)> = None;
            for j in from..m.min(from + AHEAD) {
                let cost = apart(i, j);
                if cost < ALONE && best.is_none_or(|(_, least)| cost < least) {
                    best = Some((j, cost));
                }
            }
            if let Some((j, _)) = best {
                out.push((i, j));
                from = j + 1;
            }
        }
        return out;
    }
    let wide = m + 1;
    let mut least = vec![0.0; (n + 1) * wide]; // Of what is left from here on
    for i in (0..=n).rev() {
        for j in (0..=m).rev() {
            least[i * wide + j] = if i == n || j == m {
                (n - i + m - j) as f64 * ALONE
            } else {
                let alone = f64::min(least[(i + 1) * wide + j], least[i * wide + j + 1]) + ALONE;
                alone.min(least[(i + 1) * wide + j + 1] + apart(i, j))
            };
        }
    }
    let (mut i, mut j) = (0, 0);
    while i < n && j < m {
        let now = least[i * wide + j];
        if now == least[(i + 1) * wide + j + 1] + apart(i, j) {
            out.push((i, j));
            (i, j) = (i + 1, j + 1);
        } else if now == least[(i + 1) * wide + j] + ALONE {
            i += 1;
        } else {
            j += 1;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_one_side_lacks_moves_no_other() {
        let (here, saved) = ([0.0, 1.0, 1.0, 7.0], [1.0, 1.0, 7.1]);
        let apart = |i: usize, j: usize| (here[i] - saved[j] as f64).abs();
        assert_eq!(in_order(4, 3, apart), [(1, 0), (2, 1), (3, 2)]);
        assert_eq!(in_order(0, 3, |_, _| 0.0), []);
        // Two that can not be one
        assert_eq!(in_order(1, 1, |_, _| f64::INFINITY), []);
        // Too long to compare all: from the front
        let long = in_order(3000, 3001, |i, j| if j == i + 1 { 0.0 } else { 2.0 });
        assert_eq!((long.len(), long[0], long[2999]), (3000, (0, 1), (2999, 3000)));
    }
}
