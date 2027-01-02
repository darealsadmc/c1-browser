// Makes src/net-errors.js and core/src/recording/net_errors.rs from the list in the source of Chromium, once for each
// update of the engine:
//   node tools/net-errors.js <src>/net/base/net_error_list.h 159.0.8154.113
import fs from 'node:fs';
import path from 'node:path';

const WIDE = 118;

function linesOf(list) {
  const all = [...list.matchAll(/^NET_ERROR\((\w+), -(\d+)\)/gm)].map(([, name, number]) => `${number}:${name}`);
  if (!all.length) throw new Error('This is not the list of network errors');
  const lines = [''];
  for (const one of all) {
    if (`${lines.at(-1)} ${one}`.length > WIDE) lines.push('');
    lines.push(`${lines.pop()} ${one}`.trim());
  }
  return lines.join('\n');
}
export function moduleOf(list, version) {
  return `// The network errors of Chromium ${version}: -27 is ERR_BLOCKED_BY_RESPONSE. Made by tools/net-errors.js from
// net/base/net_error_list.h. Do not change it by hand.
const LIST = \`
${linesOf(list)}
\`;
/** Number without its minus -> name without ERR_ */
export const NET_ERRORS = new Map(LIST.match(/\\S+/g).map((one) => [Number(one.split(':')[0]), one.split(':')[1]]));
`;
}

export function rustOf(list, version) {
  return `//! The network errors of Chromium ${version}. Made by tools/net-errors.js from net/base/net_error_list.h. Do not
//! change it by hand.

const LIST: &str = "
${linesOf(list)}
";
/// The name of an error by its number without the minus, without ERR_
pub fn name_of(error: u64) -> Option<&'static str> {
    let all = LIST.split_ascii_whitespace().filter_map(|one| one.split_once(':'));
    all.into_iter().find(|(number, _)| number.parse() == Ok(error)).map(|(_, name)| name)
}
`;
}

const [from, version] = process.argv.slice(2);
if (process.argv[1] === import.meta.filename) {
  if (!from || !version) throw new Error('node tools/net-errors.js <net_error_list.h> <version of Chromium>');
  const list = fs.readFileSync(from, 'utf8');
  const write = (to, text) => fs.writeFileSync(path.join(import.meta.dirname, '..', to), text);
  write('src/net-errors.js', moduleOf(list, version));
  write('core/src/recording/net_errors.rs', rustOf(list, version));
}
