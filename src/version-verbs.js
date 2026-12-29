// The verb that compares two versions of a script, function by function. src/code-compare.js does it.
import { carryNames, compareCode, readCode, sameVariables } from './code-compare.js';
import { Places } from './places.js';
import { sourceOf } from './step-traces.js';
import { fromPage } from './untrusted.js';

const MEANS = {
  same: 'the same code with the same constants, and every variable and function it takes from outside belongs to the one in the other version. What those do, and functions inside of it, are listed for themselves',
  unclear:
    'the same code, but nothing tells whether the variables from outside that are named belong to each other. Look at them before you take it for the same',
  constants: 'the same code with other constants',
  changed: 'most of it is the same, or it takes something else from outside: `outside` names what',
};
const STATE = { same: 'same', unclear: 'unclear', moved: 'constants', changed: 'changed' };
const MOST = 10; // Constants or variables in one row
const GIVEN = 'RECORDING:SCRIPT, such as 12:3 or live:3, or the path of a script (.js)';
const LONG = 100; // Letters of a constant that are shown

const shorten = (s) => (s.length > LONG ? `${s.slice(0, LONG)}... (${s.length} characters)` : s);

// The constants that differ in two functions of the same shape: [{ was, now }].
function otherConstants(p, q) {
  const isOther = (w, n) => w.shape === 'constant' && w.word !== q.words[n].word;
  const pairs = p.words.flatMap((w, n) => (isOther(w, n) ? [[w.word, q.words[n].word]] : []));
  const value = (word) => shorten(word.slice(word.indexOf(' ') + 1));
  return [...new Map(pairs.map(([x, y]) => [`${x}\n${y}`, { was: value(x), now: value(y) }])).values()];
}

export function versionVerbs(store, { str, int, hidden, resolve = (name) => ({ store, name }) }) {
  let last = null;
  const textOf = (name) => {
    const at = resolve(name);
    const { source } = sourceOf(at.store, at.name, { hidden: hidden() });
    if (!source) throw new Error(`Give ${GIVEN}`);
    return source();
  };
  const compared = (first, second) => {
    const texts = [textOf(first), textOf(second)];
    if (last && texts.every((t, n) => t === last.texts[n])) return last;
    const [a, b] = texts.map(readCode);
    const found = compareCode(a, b);
    const variables = sameVariables(a, b, found);
    last = { texts, a, b, found, variables, places: texts.map((t) => new Places(t)) };
    return last;
  };

  const lineOf = ({ a, b, places }, { from, to, state, how, alike, isSameShape, other = [], open = [] }) => {
    const [p, q] = [a.functions[from], b.functions[to]];
    const at = (side, f) => {
      const { line, column } = side.placeOf(f.node.start);
      return `${line}:${column}`;
    };
    const kind = STATE[state] ?? (p ? 'removed' : 'added');
    const constants = isSameShape ? otherConstants(p, q) : [];
    const named = (list) => list.slice(0, MOST).map(({ was, now }) => `${was.name} -> ${now.name}`);
    const cut = [
      [constants, 'constants differ'],
      [other, 'variables are other ones'],
      [open, 'variables are unclear'],
    ].flatMap(([list, what]) => (list.length > MOST ? [`${list.length - MOST} more ${what}`] : []));
    return {
      state: kind,
      ...(p && { first_at: at(places[0], p) }),
      ...(q && { second_at: at(places[1], q) }),
      ...(how && { paired_because: how }),
      ...(state === 'changed' && { alike: Number(alike.toFixed(2)) }),
      data: fromPage('script', {
        name: p?.name ?? q?.name,
        ...(constants.length && { values: constants.slice(0, MOST).map((c) => `${c.was} -> ${c.now}`) }),
        ...(other.length && { outside: named(other) }),
        ...(open.length && { not_compared: named(open) }),
      }),
      ...(cut.length && { cut: cut.join('; ') }),
    };
  };

  return {
    compare_code: {
      about:
        'Compare two versions of a script that a site shipped, also when a minifier gave every variable another name: which functions do the same, have other constants, changed, are gone or new. With show: code the second version is given with the names of the first wherever they are known, which changes nothing about what it does. A script that obfuscation wrote anew each time has to go through deobfuscate first.',
      args: ['first', 'second'],
      need: ['first', 'second'],
      props: {
        first: str(`The older version, or the one with good names: ${GIVEN}`),
        second: str('The newer version, the same way'),
        show: {
          type: 'string',
          enum: ['changes', 'all', 'code'],
          description: 'changes (default): functions that are not the same. all: also those that are. code: the text',
        },
        after: int('Leave out this many functions or lines', 0),
        limit: int('Maximum functions, default 50, or lines, default 400', 1, 100000),
      },
      run({ first, second, show = 'changes', after = 0, limit = show === 'code' ? 400 : 50 }) {
        const all = compared(first, second);
        const { a, b, found, variables } = all;
        if (show === 'code') {
          const { text, renamed, why } = carryNames(a, b, variables);
          const lines = text.split('\n');
          return {
            renamed: renamed.length,
            variables: b.scopes.variables.length,
            ...(why && { why }),
            total: lines.length,
            code: fromPage('script', { text: lines.slice(after, after + limit).join('\n') }),
            ...(lines.length > after + limit && { more: `after: ${after + limit}` }),
          };
        }
        const count = (state) => found.pairs.filter((p) => p.state === state).length;
        const rows = [
          ...found.pairs.filter((p) => show === 'all' || p.state !== 'same'),
          ...found.removed.map((from) => ({ from })),
          ...found.added.map((to) => ({ to })),
        ];
        return {
          functions: [a.functions.length, b.functions.length],
          same: count('same'),
          unclear: count('unclear'),
          constants: count('moved'),
          changed: count('changed'),
          removed: found.removed.length,
          added: found.added.length,
          variables_known: variables.size,
          variables: b.scopes.variables.length,
          means: Object.entries(MEANS).map(([k, v]) => `${k}: ${v}`),
          total: rows.length,
          items: rows.slice(after, after + limit).map((row) => lineOf(all, row)),
          ...(rows.length > after + limit && { more: `after: ${after + limit}` }),
        };
      },
    },
  };
}
