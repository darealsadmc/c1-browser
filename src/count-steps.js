// Puts a call at the beginning of every function and every round of a loop, so that a run can be ended after a number
// of steps. Steps are the same on every computer; time is not. Lines stay where they were.
import { isFunction, parse, walk } from './scopes.js';

const LOOP = /^(For|ForIn|ForOf|While|DoWhile)Statement$/;

/** Where the first statement of a block can stand: "use strict" has to stay in front. */
export const beginningOf = (block) =>
  block.body.filter((s) => s.directive !== undefined).at(-1)?.end ?? block.start + 1;

/**
 * `step` is an expression, for example "$k()". Throws a SyntaxError when `code` is no script. `more(nodes)` gives what
 * else is put in, as { at, text }, and stands behind the steps of the same place.
 */
export function withSteps(code, step, more = () => []) {
  const put = []; // { at, text }. At one place, what was put first stands first.
  const inBlock = (block) => put.push({ at: beginningOf(block), text: `;${step};` });
  const nodes = [...walk(parse(code))];
  for (const node of nodes) {
    if (/^(Import|Export)/.test(node.type))
      throw new SyntaxError('Code that is checked cannot import or export anything');
    if (!isFunction(node) && !LOOP.test(node.type)) continue;
    const { body } = node;
    if (body.type === 'BlockStatement') inBlock(body);
    else if (isFunction(node)) put.push(...around(code, node, `(${step},`));
    else put.push({ at: body.start, text: `{${step};` }, { at: body.end, text: '}' });
  }
  put.push(...more(nodes));
  return insert(code, put);
}

/** `text`, which opens a bracket, in front of what `x => y` gives. The end of `x => (x)` is behind its bracket. */
export const around = (code, node, text) => [
  { at: startOf(code, node), text },
  { at: node.end, text: ')' },
];
// Behind the arrow, because `x => (y)` has a bracket that is in no node.
function startOf(code, { params, start, body }) {
  let at = params.length ? params.at(-1).end : start;
  while (at < body.start) {
    if (code.startsWith('/*', at)) at = code.indexOf('*/', at) + 2;
    else if (code.startsWith('//', at)) at = code.indexOf('\n', at) + 1;
    else if (code.startsWith('=>', at)) return at + 2;
    else at++;
  }
  throw new Error('An arrow function without an arrow');
}

/** `put`: { at, text }. At one place, what stands first in the list stands first. */
export function insert(code, put) {
  const closes = (p) => /^[)}]$/.test(p.text);
  // Inner ones end first: they were found later, so what closes at one place goes in the other order.
  const order = put.map((p, n) => ({ ...p, n }));
  order.sort((a, b) => a.at - b.at || closes(b) - closes(a) || (closes(a) ? b.n - a.n : a.n - b.n));
  let from = 0;
  let out = '';
  for (const { at, text } of order) {
    out += code.slice(from, at) + text;
    from = at;
  }
  return out + code.slice(from);
}
