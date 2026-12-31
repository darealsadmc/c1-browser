//! All instructions with their operands filled in, also those that no step reached, and where each of them goes

use crate::formula::kind::Kind;
use crate::formula::{Formulas, Item, F};
use crate::instructions::block::{About, End, Go, Written};
use crate::instructions::unseen::NeverRan;
use crate::instructions::{Instructions, NodeId, Spot};
use crate::lifted::Lifted;
use crate::loops::Ends;
use crate::value::{text_of_number, Val};

/// The instruction with a name that a program worked out: an address can be a text.
fn named(made: &Instructions, text: &str) -> Option<NodeId> {
    let pc: f64 = text.parse().ok().filter(|pc| text_of_number(*pc) == text)?;
    Some(NodeId { spot: Spot { pc: pc.to_bits(), version: 0 }, at: made.start })
}
/// The address of an instruction that nobody saw, where an end goes to one
fn unknown_goal(all: &mut Formulas, made: &Instructions, end: &End) -> Option<f64> {
    let text = match end {
        End::Go { to: Go::Node(id), .. } if made.nodes.contains_key(id) || id.at != made.start => return None,
        End::Go { to: Go::Node(id), .. } => id.spot.to_string(),
        End::Go { to: Go::Value(f), .. } => all.name(*f, 0)?,
        _ => return None,
    };
    let is_address = !text.is_empty() && text.bytes().all(|c| c.is_ascii_digit());
    let is_known = named(made, &text).is_some_and(|id| made.nodes.contains_key(&id));
    text.parse().ok().filter(|_| is_address && !is_known)
}

/// `made` gets the instructions that no step reached as well.
pub fn written_of(all: &mut Formulas, lifted: &Lifted, made: &mut Instructions, about: &About) -> Vec<Written> {
    let mut written: Vec<Written> = Vec::new();
    for id in made.order.clone() {
        written.extend(made.block_of(all, id, about));
    }
    // Where no step went, as far as the copy of the program tells
    let mut unseen = NeverRan::new(lifted, made);
    let mut at = (0, 0);
    while about.functions.is_none() && at.0 < written.len() {
        let Some(w) = written[at.0].ways.get(at.1) else {
            at = (at.0 + 1, 0);
            continue;
        };
        at.1 += 1;
        let from = (written[at.0].id, w.way);
        let Some(address) = unknown_goal(all, made, &w.end) else { continue };
        if let Some(id) = unseen.add(all, made, address, from) {
            written.extend(made.block_of(all, id, about));
        }
    }
    // What stands in the code as a number, or not at all. What no instruction ever writes to is the same everywhere.
    let constants = &made.explained.operands.constants;
    let is_constant = |f: F| {
        all.is(f, Kind::VAR)
            && matches!(all.item(f, 0), Some(Item::Value(Val::Text(name))) if constants.contains(&name))
    };
    let built: Vec<F> = about.fixed.iter().chain(&made.keys).copied().filter(|f| !is_constant(*f)).collect();
    for b in &mut written {
        for w in &mut b.ways {
            let End::Go { to, call: None } = &w.end else { continue };
            let id = match to {
                Go::Node(id) => *id,
                Go::Value(f) => match all.name(*f, 0).and_then(|text| named(made, &text)) {
                    Some(id) => id,
                    None => continue,
                },
            };
            if !made.nodes.contains_key(&id) || matches!(made.ways[w.way].way.ends, Ends::Loop(_)) {
                continue;
            }
            w.end = match made.joined(all, b.id, w.way, id, &built) {
                Some(entry) => End::Go { to: Go::Node(entry), call: None },
                None => {
                    let (from, to) = (text_of_number(b.pc), text_of_number(f64::from_bits(id.spot.pc)));
                    let why = format!("never went from {from} to {to}, where something can be different");
                    End::Stop { why, call: None }
                }
            };
        }
    }
    written
}
