// Counts which functions of a script begin while it runs: a copy of it in which every function first leaves a mark.
import { parse, walk } from './scopes.js';

const isFunction = (x) => /^(Function|ArrowFunction)/.test(x.type);

/** { code, name, all }: the script with marks, the name of the list that they are written into, and how many. */
export function withMarks(code) {
  const program = parse(code);
  let name = 'c1$reached';
  while (code.includes(name)) name += '$';
  const put = [];
  let all = 0;
  for (const { body } of [...walk(program)].filter(isFunction)) {
    const mark = `${name}[${all++}] = 1`;
    if (body.type === 'BlockStatement') {
      // Directives such as 'use strict' only count at the beginning.
      const last = body.body.findLast((x) => x.directive !== undefined);
      put.push([last ? last.end : body.start + 1, `;${mark};`]);
    } else put.push([body.start, `(${mark}, `], [body.end, ')']);
  }
  put.sort((a, b) => a[0] - b[0]);
  let out = '';
  let at = 0;
  for (const [place, text] of put) {
    out += code.slice(at, place) + text;
    at = place;
  }
  return { code: out + code.slice(at), name, all };
}
