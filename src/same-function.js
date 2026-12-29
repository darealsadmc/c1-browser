// Finds a function whose text is known in a script where a minifier gave every variable another name. It is the same
// only if all operations, constants and names of properties are, and each variable stands for one variable everywhere.
import { createHash } from 'node:crypto';
import { readCode } from './code-compare.js';

const SMALL = 20; // Words. Smaller functions are the same by accident
const LARGEST = 4_000_000; // Letters of a script that is looked through, which takes about two seconds for a million
// A function, a method, and one of a class, where private names need a declaration.
const WAYS = [(t) => `(${t})`, (t) => `({${t}})`, (t) => `(class {${privateIn(t)} ${t}})`];
const privateIn = (text) => [...new Set(text.match(/(?<=\.)#[\w$]+/g))].map((name) => `${name};`).join(' ');

const GLOBAL = 'global '; // Before a name that no declaration gives

// What is needed of each function: { key, ids, holds, from, to }. `ids` has a number for each use of a variable, and
// the name for what no declaration gives. With `named` also the names of properties. The first function is the script
// itself and has `inside`, all names that no declaration gives.
function indexOf(text, { named = false } = {}) {
  const { functions, scopes } = readCode(text);
  const numbers = new Map(scopes.variables.map((v, n) => [v, n]));
  const general = ({ word, variable }) => {
    if (word.startsWith('$')) return '$';
    if (word === 'itself') return word;
    return variable || word.startsWith(GLOBAL) ? 'free' : word;
  };
  const globalsOf = ({ word }) => (word.startsWith(GLOBAL) ? [word.slice(GLOBAL.length)] : []);
  const inside = functions.flatMap((f) => f.words.flatMap(globalsOf));
  return functions.map(({ node, words, holds, size }, n) => {
    const parent = scopes.parents.get(node);
    const isMethod = parent?.type === 'MethodDefinition' || (parent?.type === 'Property' && parent.value === node && (parent.method || parent.kind !== 'init')); // prettier-ignore
    const { start: from, end: to } = isMethod ? parent : node;
    const uses = words.filter((w) => w.variable || w.word.startsWith(GLOBAL));
    return {
      key: createHash('sha256').update(words.map(general).join('\n')).digest('base64'),
      ids: uses.map((w) => (w.variable ? numbers.get(w.variable) : w.word.slice(GLOBAL.length))),
      holds,
      size,
      ...(!n && { inside }),
      ...(named && { names: words.filter(({ word }) => /^\.[\w$]+$/.test(word)).map(({ word }) => word.slice(1)) }),
      from,
      to,
    };
  });
}

function isSame(a, n, b, m) {
  const there = new Map();
  const back = new Map();
  // A name that the text alone does not declare can be a variable of its script, unless every script has it.
  const agree = (x, y) => {
    if (typeof y === 'string') return x === y;
    if (typeof x === 'string' && x in globalThis) return false;
    if (!there.has(x) && !back.has(y)) {
      there.set(x, y);
      back.set(y, x);
    }
    return there.get(x) === y && back.get(y) === x;
  };
  const compare = (k, l) => {
    const [f, g] = [a[k], b[l]];
    if (f.key !== g.key || f.ids.length !== g.ids.length || f.holds.length !== g.holds.length) return false;
    return f.ids.every((x, i) => agree(x, g.ids[i])) && f.holds.every((h, i) => compare(h, g.holds[i]));
  };
  return compare(n, m);
}

export class SameFunctions {
  #scripts = new WeakMap(); // script -> its functions, or null when it cannot be read
  #known = new Map(); // text -> { functions, names }, or null

  #functionsOf(script) {
    if (!this.#scripts.has(script)) this.#scripts.set(script, read(script.source));
    return this.#scripts.get(script);
  }
  #entryOf(text) {
    if (!this.#known.has(text)) {
      const functions = WAYS.map((way) => read(way(text), { named: true })).find((f) => f?.length > 1) ?? null;
      const names = functions?.flatMap((f) => f.names) ?? [];
      this.#known.set(text, functions && functions[1].size >= SMALL ? { functions, names } : null);
    }
    return this.#known.get(text);
  }
  /** The names that a function takes from outside, without those every script has, or null if it cannot be read. */
  outsideOf(text) {
    const functions = WAYS.map((way) => read(way(text))).find((f) => f?.length > 1);
    if (!functions) return null;
    return [...new Set(functions[0].inside.filter((name) => !(name in globalThis)))];
  }
  /** Where the function `text` is in a script: { from, to }, or undefined if it is not there or more than once. */
  find(text, script) {
    const known = this.#entryOf(text);
    if (!known || script.source.length > LARGEST) return undefined;
    // Names of properties stay, so most scripts are out without reading them.
    if (!known.names.every((name) => script.source.includes(name))) return undefined;
    const all = this.#functionsOf(script) ?? [];
    const found = [...all.keys()].filter((n) => n && isSame(known.functions, 1, all, n));
    return found.length === 1 ? { from: all[found[0]].from, to: all[found[0]].to } : undefined;
  }
}
function read(text, options) {
  try {
    return indexOf(text, options);
  } catch {
    return null;
  }
}
