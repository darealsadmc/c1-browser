// A script that holds another one as a text and only starts it: `Function("a", "...")(1)` or `eval("...")`.
import { Constants } from './constants.js';
import { parse, scopesOf } from './scopes.js';

const SHORTEST = 200; // Characters. `Function("return this")()` is no packed script
const DEEPEST = 10;

// { text, layers, whereIs }: the text with the inner scripts in their places. `whereIs(position)` gives the position
// that V8 knows for one in the new text.
export function unpack(text) {
  let now = text;
  let whereIs = (at) => at;
  let layers = 0;
  for (; layers < DEEPEST; layers++) {
    const found = packed(now);
    if (!found) break;
    const { start, end, before, code, after, shift } = found;
    const [from, outer] = [start + before.length, whereIs];
    const grown = before.length + code.length + after.length - (end - start);
    whereIs = (at) => {
      if (at < start) return outer(at);
      return at < from + code.length ? at - from + shift : outer(at - grown);
    };
    now = now.slice(0, start) + before + code + after + now.slice(end);
  }
  return { text: now, layers, whereIs };
}

function packed(text) {
  const scope = scopesOf(parse(text));
  const { ast, of, parents, assigned } = scope;
  const constants = new Constants(scope);
  for (const [node, parent] of parents) {
    if (!/^(Call|New)Expression$/.test(node.type) || !node.arguments.length) continue;
    const name = of.get(node.callee) === null ? node.callee.name : indirect(node.callee, of);
    const isAlone = parent.type === 'ExpressionStatement' && ast.body.includes(parent);
    if (name !== 'Function' && !(name === 'eval' && isAlone)) continue;
    // The script made a function of its own with this name, or an object can have one.
    if (assigned.has(name) || isWithin(node, parents)) continue;
    const texts = node.arguments.map((a) => constants.get(a)?.v);
    const code = texts.at(-1);
    if (!texts.every((t) => typeof t === 'string') || code.length < SHORTEST) continue;
    // What such a function calls by a name of the code around it would be something else inside of that code.
    const isOutside = isGlobal(node, parents);
    if (!isOutside) continue;
    const { start, end } = name === 'eval' ? parent : node;
    if (name === 'eval') return { start, end, before: ';', code, after: '\n;', shift: 0 };
    const params = texts.slice(0, -1).join();
    const shift = `(function anonymous(${params}\n) {\n`.length;
    return { start, end, before: `(function (${params}) {\n`, code, after: '\n})', shift };
  }
  return null;
}
const indirect = (callee, of) => {
  const last = callee.type === 'SequenceExpression' && callee.expressions.at(-1);
  return last && of.get(last) === null ? last.name : null;
};
function isWithin(node, parents) {
  for (let x = parents.get(node); x; x = parents.get(x)) if (x.type === 'WithStatement') return true;
  return false;
}
function isGlobal(node, parents) {
  for (let x = parents.get(node); x; x = parents.get(x)) if (/Function|Class/.test(x.type)) return false;
  return true;
}
