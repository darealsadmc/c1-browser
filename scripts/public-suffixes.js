// Makes src/public-suffixes.js from the public suffix list in the source of Chromium:
//   node scripts/public-suffixes.js <src>/net/base/registry_controlled_domains/effective_tld_names.dat
import fs from 'node:fs';
import { domainToASCII } from 'node:url';

const HEAD = `// The endings under which people register names of their own, such as co.uk and github.io.
// Made by scripts/public-suffixes.js from https://publicsuffix.org/list/public_suffix_list.dat
//
// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
//
// One line for each top-level domain: its name, then what stands before it. \`*\` is any name, \`!\` an exception to that.
`;

export function moduleOf(list) {
  const lines = new Map();
  for (const text of list.split(/\r?\n/)) {
    const rule = text.trim();
    if (!rule || rule.startsWith('//')) continue;
    const [, mark, name] = /^(!|\*\.)?(.*)$/.exec(rule);
    const labels = `${mark === '*.' ? '*.' : ''}${domainToASCII(name)}`.split('.');
    const top = labels.pop();
    if (!lines.has(top)) lines.set(top, []);
    if (labels.length) lines.get(top).push(`${mark === '!' ? '!' : ''}${labels.join('.')}`);
  }
  const all = [...lines].map(([top, names]) => [top, ...names].join(' '));
  return `${HEAD}export const SUFFIXES = \`${all.join('\n')}\`;\n`;
}

if (process.argv[1] === import.meta.filename)
  fs.writeFileSync(
    new URL('../src/public-suffixes.js', import.meta.url),
    moduleOf(fs.readFileSync(process.argv[2], 'utf8')),
  );
