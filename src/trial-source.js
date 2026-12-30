// The script of a recording with another input in it: a few words are put into the function that takes the input, into
// the loop of the interpreter and in front of what that function gives. Nothing else of the script changes.
import { beginningOf, withSteps } from './count-steps.js';
import { isFunction, walk } from './scopes.js';

export const KEY = '$c1trial';
const LOOP = /^(For|ForIn|ForOf|While|DoWhile)Statement$/;

// The nodes of a function without those of the functions in it.
function* own(node) {
  for (const x of walk(node)) if (!isInner(node, x)) yield x;
}
const isInner = (outer, x) => x !== outer && outer.inner.some((f) => f !== x && f.start <= x.start && x.end <= f.end);

function functionOf(nodes, { start, end }) {
  const all = nodes.filter((n) => isFunction(n) && n.end === end && n.start <= start && start <= n.body.start);
  const found = all.sort((a, b) => a.end - a.start - (b.end - b.start))[0];
  if (!found) return null;
  const inner = nodes.filter((n) => isFunction(n) && n !== found && found.start <= n.start && n.end <= found.end);
  return { ...found, inner };
}
const nameOf = (p) => (p.type === 'AssignmentPattern' ? p.left : p).name;

/**
 * { source, bare } or { why }. In `bare` only the input is changed. `frame.code` and `loop.code` are functions of the
 * recording, `heads` the offsets of the loops that V8 has in the second one, and `head` the one of the interpreter, if
 * it is a loop.
 */
export function withEntry(text, { frame, loop, heads = [], head }) {
  let why = null;
  let entry; // { at, text } of what takes the other input
  const more = (nodes) => {
    const [f, g] = [functionOf(nodes, frame.code), functionOf(nodes, loop.code)];
    if (!f || !g) return no('the function that the input goes into does not stand in the script');
    if (f.body.type !== 'BlockStatement' || g.body.type !== 'BlockStatement')
      return no('a function without a body of its own takes the input');
    if (g.async || g.generator || f.async || f.generator) return no('the interpreter waits in the middle');
    const names = f.params.map(nameOf);
    if (names.slice(0, frame.given.length - 1).some((name) => !name))
      return no('the function takes its arguments apart when it begins');
    const taken = new Set([...own(f)].filter((n) => n.type === 'FunctionDeclaration').map((n) => n.id?.name));
    if (names.some((name) => taken.has(name))) return no('a function of the same name takes the place of an argument');
    const usesList = [...own(f)].some((n) => n.type === 'Identifier' && n.name === 'arguments');
    const count = frame.given.length - 1;
    const gets = names.slice(0, count).map((name, n) => `${name} = ${KEY}.in(${n}, ${name});`);
    if (usesList)
      for (let n = 0; n < count; n++)
        gets.push(
          n < names.length ? `arguments[${n}] = ${names[n]};` : `arguments[${n}] = ${KEY}.in(${n}, arguments[${n}]);`,
        );
    const loops = [...own(g)].filter((n) => LOOP.test(n.type)).sort((a, b) => a.start - b.start);
    // V8 has its loops in the order of the text.
    const at = heads.length === loops.length ? [loops[heads.indexOf(head)]] : loops;
    const turns = at.filter(Boolean).flatMap(({ body }) => {
      if (body.type === 'BlockStatement') return [{ at: beginningOf(body), text: `;${KEY}.turn($c1run);` }];
      return [
        { at: body.start, text: `{${KEY}.turn($c1run);` },
        { at: body.end, text: '}' },
      ];
    });
    const returns = [...own(g)].filter((n) => n.type === 'ReturnStatement');
    const nothing = `${KEY}.gave($c1run, void 0)`;
    entry = { at: beginningOf(f.body), text: `if (${KEY}.enter()) { ${gets.join(' ')} }` };
    return [
      entry,
      { at: beginningOf(g.body), text: `const $c1run = ${KEY}.begin();${loops.length ? '' : `${KEY}.turn($c1run);`}` },
      ...turns,
      ...returns.flatMap(({ start, argument: a }) =>
        a
          ? [
              { at: a.start, text: `${KEY}.gave($c1run, (` },
              { at: a.end, text: '))' },
            ]
          : [{ at: start + 'return'.length, text: ` ${nothing}` }],
      ),
      { at: g.body.end - 1, text: `;${nothing};` },
    ];
  };
  const no = (words) => {
    why = words;
    return [];
  };
  const source = withSteps(text, `${KEY}.step()`, more);
  return why ? { why } : { source, bare: text.slice(0, entry.at) + entry.text + text.slice(entry.at) };
}
