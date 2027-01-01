// Makes src/net-errors.js from the list in the source of Chromium, once for each update of the engine:
//   node tools/net-errors.js <src>/net/base/net_error_list.h 159.0.8154.113
import fs from 'node:fs';
import path from 'node:path';

const WIDE = 118;

export function moduleOf(list, version) {
  const all = [...list.matchAll(/^NET_ERROR\((\w+), -(\d+)\)/gm)].map(([, name, number]) => `${number}:${name}`);
  if (!all.length) throw new Error('This is not the list of network errors');
  const lines = [''];
  for (const one of all) {
    if (`${lines.at(-1)} ${one}`.length > WIDE) lines.push('');
    lines.push(`${lines.pop()} ${one}`.trim());
  }
  return `// The network errors of Chromium ${version}: -27 is ERR_BLOCKED_BY_RESPONSE. Made by tools/net-errors.js from
// net/base/net_error_list.h. Do not change it by hand.
const LIST = \`
${lines.join('\n')}
\`;
/** Number without its minus -> name without ERR_ */
export const NET_ERRORS = new Map(LIST.match(/\\S+/g).map((one) => [Number(one.split(':')[0]), one.split(':')[1]]));
`;
}

const [from, version] = process.argv.slice(2);
if (process.argv[1] === import.meta.filename) {
  if (!from || !version) throw new Error('node tools/net-errors.js <net_error_list.h> <version of Chromium>');
  const to = path.join(import.meta.dirname, '../src/net-errors.js');
  fs.writeFileSync(to, moduleOf(fs.readFileSync(from, 'utf8'), version));
}
