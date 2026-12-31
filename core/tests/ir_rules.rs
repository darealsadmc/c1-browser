//! Every rule of docs/IR.md: the examples keep them, and one change breaks each.

use c1_core::ir::{check::check, program::program, program::Limits};

const HASH: &str = include_str!("../../schema/ir/examples/hash.c1ir");
const WAITS: &str = include_str!("../../schema/ir/examples/waits.c1ir");

/// The rules that a file breaks, and what is said about it
fn broken(text: &str) -> Vec<(u8, String)> {
    let faults = match program(text.as_bytes(), &Limits::default()) {
        Ok(program) => check(&program),
        Err(fault) => vec![fault],
    };
    faults.into_iter().map(|fault| (fault.rule, fault.what)).collect()
}
fn changed(text: &str, from: &str, to: &str) -> String {
    assert_eq!(text.matches(from).count(), 1, "{from}");
    text.replace(from, to)
}

#[test]
fn the_examples_keep_every_rule() {
    assert_eq!(broken(HASH), []);
    assert_eq!(broken(WAITS), []);
}

#[test]
fn one_change_breaks_the_rule_it_is_about() {
    let changes: &[(u8, &str, &str, &str)] = &[
        (1, HASH, r#""c1ir": "1.0""#, r#""c1ir": "2.0""#),
        (1, HASH, r#""c1ir": "1.0", "#, ""),
        (1, HASH, r#""language": "js""#, r#""language": "wasm""#),
        // Names
        (2, HASH, r#""begins": "f0""#, r#""begins": "f1""#),
        (2, HASH, r#"{"v": "v2", "op": "same""#, r#"{"v": "v1", "op": "same""#),
        (2, HASH, r#""args": ["v4", {"number": 1}]"#, r#""args": ["v44", {"number": 1}]"#),
        (2, HASH, r#""args": ["v4", {"number": 1}]"#, r#""args": ["v04", {"number": 1}]"#),
        (2, HASH, r#""no": {"to": "b3""#, r#""no": {"to": "b9""#),
        (2, HASH, r#"{"block": "b3""#, r#"{"block": "b2""#),
        (2, HASH, r#""b2/to": 36"#, r#""b2/to": 36, "b7/to": 1"#),
        (2, HASH, r#""values": {"v0": {"#, r#""values": {"v99": {"holds": "fixed"}, "v0": {"#),
        (2, WAITS, r#""function": "f1"}"#, r#""function": "f7"}"#),
        (2, WAITS, r#"{"block": "b0", "of": "f1""#, r#"{"block": "b9", "of": "f0""#),
        // The table
        (3, HASH, r#""op": "bit_xor""#, r#""op": "bit_xxx""#),
        (3, HASH, r#""args": ["v3", "v7"]"#, r#""args": ["v3"]"#),
        (3, HASH, r#"{"v": "v8", "op""#, r#"{"v": ["v8", "v80"], "op""#),
        (3, HASH, r#""op": "typeof", "#, r#""op": "typeof", "strict": true, "#),
        (3, HASH, r#"{"number": 1}"#, r#"{"number": -0}"#),
        (3, HASH, r#"{"number": 1}"#, r#"{"number": "1"}"#),
        (3, HASH, r#"{"number": 1}"#, r#"{"symbol": "iterater"}"#),
        (3, HASH, r#""kind": "plain""#, r#""kind": "simple""#),
        (3, HASH, r#""return", "args": ["v11"]"#, r#""return", "args": []"#),
        (3, WAITS, r#""why": "never ran""#, r#""why": "no idea""#),
        (3, WAITS, r#", "kind": "await""#, ""),
        (3, WAITS, r#""kind": "await""#, r#""kind": "yield""#),
        (3, WAITS, r#""kind": "async""#, r#""kind": "plain""#),
        (3, WAITS, r#"{"is": "0", "#, r#"{"is": 0, "#),
        (3, WAITS, r#""op": "array_append", "args": ["v3", "v0"]"#, r#""op": "array_append", "args": ["v3", "v1"]"#),
        (3, WAITS, r#""op": "slot_get", "args": ["v1"]"#, r#""op": "slot_get", "args": ["v2"]"#),
        // Written before it is used, on every way
        (4, HASH, r#""args": ["v3", "v7"]"#, r#""args": ["v3", "v10"]"#),
        (4, HASH, r#""args": ["v3", {"number": 0}]"#, r#""args": ["v9", {"number": 0}]"#),
        (4, WAITS, r#"[{"v": "v9", "op""#, r#"[{"v": "v90", "op": "typeof", "args": ["v3"]}, {"v": "v9", "op""#),
        // What an edge gives
        (5, HASH, r#""gives": ["v9", "v10"]"#, r#""gives": ["v9"]"#),
        (5, WAITS, r#""takes": ["v6"]"#, r#""takes": []"#),
        (5, WAITS, r#""takes": ["v8"]"#, r#""takes": ["v8", "v88"]"#),
        (5, WAITS, r#""op": "closure", "args": ["v1"]"#, r#""op": "closure", "args": []"#),
        (5, HASH, r#"{"block": "b0", "of": "f0", "takes": []"#, r#"{"block": "b0", "of": "f0", "takes": ["v77"]"#),
        // The end of a block
        (6, HASH, r#", "end": {"op": "return", "args": ["v11"]}"#, ""),
        (6, HASH, r#", "no": {"to": "b3", "gives": []}"#, ""),
        (6, HASH, r#""no": {"to": "b3""#, r#""no": {"to": "b2""#),
        (6, WAITS, r#"{"op": "stop", "args": [], "why": "never ran"}"#, r#"{"op": "add", "args": []}"#),
        // Reasons
        (7, HASH, r#", {"op": "assume", "args": ["v2"], "assumption": "a0"}"#, ""),
        (7, HASH, r#""assumption": "a0""#, r#""assumption": "a5""#),
        (7, HASH, r#""kind": "seen", "unchecked": true"#, r#""kind": "seen""#),
        (7, HASH, r#"{"global": "Math.imul", "sure": "a1"}"#, r#"{"global": "Math.imul"}"#),
        (7, HASH, r#"{"text": "string"}"#, r#"{"text": "object"}"#), // Then nobody can ask whether it is a Proxy
        (7, HASH, r#""op": "typeof", "args": ["v0"]"#, r#""op": "typeof", "args": [{"number": 1}]"#),
        (7, HASH, r#""op": "typeof", "#, r#""op": "typeof", "sure": "a0", "#),
        (7, WAITS, r#""kind": "proved""#, r#""kind": "seen""#),
        // Counts
        (8, HASH, r#", "b2/to": 36"#, ""),
        (8, HASH, r#""b1/no": 3"#, r#""b1/no": 0"#),
        (8, HASH, r#""b0/to": 3"#, r#""b0/to": 0"#),
        (8, HASH, r#""b0/to": 3"#, r#""b0/to": -3"#),
        (8, WAITS, r#""b1/caught": 1, "#, ""),
        // What a value holds
        (9, HASH, r#""v1": {"holds": "open", "from": {"i0": "value"}}, "#, ""),
        (9, HASH, r#""v1": {"holds": "open", "from": {"i0": "value"}}"#, r#""v1": {"holds": "open"}"#),
        (9, HASH, r#""v1": {"holds": "open", "from": {"i0": "value"}}"#, r#""v1": {"holds": "maybe"}"#),
        (9, HASH, r#""v1": {"holds": "open", "from": {"i0""#, r#""v1": {"holds": "open", "from": {"i5""#),
        (9, HASH, r#""v1": {"holds": "open", "#, r#""v1": {"holds": "fixed", "#),
        (9, WAITS, r#", "why": "nobody watched ask""#, ""),
        (9, WAITS, r#""perhaps": ["i1"]"#, r#""perhaps": ["i9"]"#),
        // What is missing
        (10, HASH, r#""whole": false, "missing": ["a1 of f0 is unchecked"]"#, r#""whole": true"#),
        (10, HASH, r#", "missing": ["a1 of f0 is unchecked"]"#, ""),
        (10, WAITS, r#""whole": true"#, r#""whole": true, "missing": ["a thread"]"#),
        // Spread
        (11, WAITS, r#"{"spread": "v3"}"#, r#"{"spread": "v0"}"#),
        (11, WAITS, r#"{"spread": "v3"}"#, r#"{"spread": "v3"}, "v0""#),
        (11, WAITS, r#"{"spread": "v3"}"#, r#"{"hole": 0}"#),
        // The file
        (12, HASH, r#"{"input""#, r#"["input""#),
        (12, HASH, r#""i0", "kind""#, r#""i0", "input": "i1", "kind""#),
    ];
    for (rule, text, from, to) in changes {
        let faults = broken(&changed(text, from, to));
        assert!(faults.iter().any(|(broken, _)| broken == rule), "rule {rule}, {from} -> {to}: {faults:?}");
    }
    let all: std::collections::HashSet<u8> = changes.iter().map(|change| change.0).collect();
    assert_eq!(all.len(), 12);
}

#[test]
fn a_later_version_is_read_and_what_is_new_is_not_guessed() {
    let later = changed(HASH, r#""c1ir": "1.0""#, r#""c1ir": "1.7", "color": 3"#);
    let later = changed(&later, r#""op": "bit_xor""#, r#""op": "bit_new""#);
    assert_eq!(broken(&later), []);
    assert!(broken(&changed(HASH, r#""c1ir": "1.0""#, r#""c1ir": "1.0", "color": 3"#))[0].0 == 3);
}

#[test]
fn a_file_has_limits() {
    let small = Limits { file: 1000, line: 1 << 20 };
    let short = Limits { file: 1 << 20, line: 100 };
    for limits in [small, short] {
        assert_eq!(program(HASH.as_bytes(), &limits).err().unwrap().rule, 12);
    }
    // Without a line break and without an end
    let endless = std::io::BufReader::new(std::io::repeat(b'['));
    assert_eq!(program(endless, &Limits::default()).err().unwrap().rule, 12);
}

/// Files come from anywhere. Whatever is in them, there is an answer.
#[test]
fn damage_is_answered_and_never_ends_the_program() {
    let mut state = 11_u64;
    let mut random = move |most: usize| {
        state = state.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        (state >> 33) as usize % most
    };
    let mut refused = 0;
    for round in 0..20_000 {
        let mut bytes = [HASH, WAITS][round % 2].as_bytes().to_vec();
        for _ in 0..=random(3) {
            let (at, other, length) = (random(bytes.len()), random(bytes.len()), 1 + random(12));
            match random(4) {
                0 => bytes[at] = b"\"{}[],:0129bvfa-\\\n"[random(18)],
                1 => drop(bytes.drain(at..(at + length).min(bytes.len()))),
                2 => {
                    let part = bytes[other..(other + length).min(bytes.len())].to_vec();
                    bytes.splice(at..at, part);
                }
                _ => bytes[at] = random(256) as u8,
            }
        }
        refused += usize::from(program(&bytes[..], &Limits::default()).map_or(true, |one| !check(&one).is_empty()));
    }
    assert!(refused > 15_000, "{refused}");
}
