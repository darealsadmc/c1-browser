// Knows a function again by what it does. Two digests of its plain form (src/plain-code.js): `exact` has the constants
// and names of properties, `form` has neither. Names of variables, minifiers and the place in the script change none
// of them. Its parts are digests of single statements, to find and to explain what is only alike.
import { createHash } from 'node:crypto';
import { PlainCode } from './plain-code.js';
import { isFunction, parse, scopesOf, walk } from './scopes.js';

const SMALLEST = 12; // Entries of the plain form. A smaller function is the same as many others by accident
const SMALLEST_PART = 3; // `a = b`
const SKETCH = 12; // Parts that are kept to find a function by; see sketchOf

const digest = (text) => createHash('sha256').update(text).digest('hex').slice(0, 16);

// A tree as text. Variables get numbers in the order they are met, so their names do not matter.
class Writer {
  size = 0;
  #numbers = new Map();
  constructor({ withValues, inner, signs, isPart }) {
    Object.assign(this, { withValues, inner, signs, isPart });
  }
  #variable(v) {
    const kind = this.inner(v) ? 'v' : 'outer';
    if (!this.#numbers.has(v)) this.#numbers.set(v, `${kind}${this.#numbers.size}`);
    return this.#numbers.get(v);
  }
  of(x) {
    if (!Array.isArray(x)) return x === undefined ? '' : JSON.stringify(x);
    if (typeof x[0] !== 'string') {
      // A list of statements. A part has only its own line, what is inside of it are other parts.
      return this.isPart ? '{}' : `{${x.map((s) => this.of(s)).join(';')}}`;
    }
    this.size++;
    const [what, value] = x;
    if (what === 'var') return this.#variable(value);
    if (what === 'function')
      return `function ${this.isPart ? '' : this.signs(value)[this.withValues ? 'exact' : 'form']}`;
    if (!this.withValues && /^(text|number|key|pattern|bigint|name)$/.test(what)) return what;
    return `(${what}${x.slice(1).map((y) => ` ${this.of(y)}`).join('')})`; // prettier-ignore
  }
}

function* statementsIn(list) {
  for (const s of list) {
    yield s;
    for (const x of s) if (Array.isArray(x) && x.every((y) => Array.isArray(y)) && x.length) yield* statementsIn(x);
  }
}

/**
 * The functions of a script by their digests: [{ start, end, size, exact, form, parts }], in the order of the text.
 * With `isShown` each part also has what it `says`: its structure, without a text or number of the script.
 */
export function signsOf(text, { isShown = false } = {}) {
  const ast = parse(text);
  const { of } = scopesOf(ast);
  const plain = new PlainCode(of);
  const known = new Map();
  const signs = (node) => {
    if (!known.has(node)) known.set(node, sign(node));
    return known.get(node);
  };
  const sign = (node) => {
    const body = plain.body(node);
    const inner = (v) => v.declared.some((d) => d.start >= node.start && d.end <= node.end);
    const write = (what, options) => {
      const writer = new Writer({ inner, signs, ...options });
      const out = writer.of(what);
      return { out, size: writer.size };
    };
    const whole = write(body, { withValues: true });
    const parts = [...statementsIn(body)]
      .map((s) => write(s, { withValues: false, isPart: true }))
      .filter((p) => p.size >= SMALLEST_PART)
      .map((p) => ({ digest: digest(p.out), size: p.size, ...(isShown && { says: p.out }) }));
    const form = digest(`${node.params.length} ${write(body, { withValues: false }).out}`);
    return { ...whole, exact: digest(`${node.params.length} ${whole.out}`), form, parts };
  };
  return [...walk(ast)]
    .filter(isFunction)
    .map((node) => {
      const { size, exact, form, parts } = signs(node);
      return { start: node.start, end: node.end, size, exact, form, parts };
    })
    .filter((f) => f.size >= SMALLEST);
}

/**
 * A few parts that stand for all: the smallest digests. Two functions that have much in common have some of these in
 * common too (A. Broder, "On the resemblance and containment of documents", 1997).
 */
export const sketchOf = ({ parts }) => [...new Set(parts.map((p) => p.digest))].sort().slice(0, SKETCH);

/**
 * How alike two functions are by their parts: { share, same, onlyFirst, onlySecond }. `share` is by size, `same` a
 * number of parts, the other two are lists of parts.
 */
export function likeness(a, b) {
  const [first, second] = [a, b].map(({ parts }) => Map.groupBy(parts, (p) => p.digest));
  const [onlyFirst, onlySecond] = [[], []];
  let [same, sameSize, all] = [0, 0, 0];
  for (const d of new Set([...first.keys(), ...second.keys()])) {
    const [here, there] = [first.get(d) ?? [], second.get(d) ?? []];
    const { size } = here[0] ?? there[0];
    const both = Math.min(here.length, there.length);
    same += both;
    sameSize += both * size;
    all += Math.max(here.length, there.length) * size;
    onlyFirst.push(...here.slice(both));
    onlySecond.push(...there.slice(both));
  }
  return { share: all ? sameSize / all : 0, same, onlyFirst, onlySecond };
}
