// Writes core/src/source/letters.rs: which letters a name in JavaScript can begin with and go on with, as Unicode says.
// node tools/letters-table.js
import fs from 'node:fs';

const LAST = 0x10ffff;
const rangesOf = (rule) => {
  const ranges = [];
  for (let at = 128, from = -1; at <= LAST + 1; at++) {
    const is = at <= LAST && rule.test(String.fromCodePoint(at));
    if (is && from < 0) from = at;
    if (!is && from >= 0) {
      ranges.push([from, at - 1]);
      from = -1;
    }
  }
  return ranges;
};
const hex = (n) => `0x${n.toString(16)}`;
const table = (name, about, ranges) => {
  const lines = [];
  let line = '   ';
  for (const [from, to] of ranges) {
    const one = ` (${hex(from)}, ${hex(to)}),`;
    if (line.length + one.length > 118) {
      lines.push(line);
      line = '   ';
    }
    line += one;
  }
  return `/// ${about}\n#[rustfmt::skip]\nconst ${name}: [(u32, u32); ${ranges.length}] = [\n${[...lines, line].join('\n')}\n];\n`;
};
const text = `//! Which letters a name in JavaScript can have beside those of ASCII. Made by tools/letters-table.js from Unicode
//! ${process.versions.unicode}. Do not change it by hand.

${table('FIRST', 'ID_Start', rangesOf(/^\p{ID_Start}$/u))}${table('LATER', 'ID_Continue without ID_Start', rangesOf(/^(?!\p{ID_Start})\p{ID_Continue}$/u))}
fn is_in(table: &[(u32, u32)], c: u32) -> bool {
    let n = table.partition_point(|(_, to)| *to < c);
    table.get(n).is_some_and(|(from, _)| *from <= c)
}
pub fn begins_name(c: u32) -> bool {
    match c {
        0x24 | 0x5f | 0x41..=0x5a | 0x61..=0x7a => true,
        0..=127 => false,
        _ => is_in(&FIRST, c),
    }
}
pub fn is_in_name(c: u32) -> bool {
    match c {
        0x30..=0x39 => true,
        0..=127 => begins_name(c),
        0x200c | 0x200d => true,
        _ => is_in(&FIRST, c) || is_in(&LATER, c),
    }
}
`;
fs.writeFileSync(new URL('../core/src/source/letters.rs', import.meta.url), text);
