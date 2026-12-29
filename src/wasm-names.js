// What the parts of a WebAssembly module are called: the names it brings, or a letter and a number.
import { LETTERS } from './wasm-opcodes.js';
import { RUNTIME_NAMES } from './wasm-runtime.js';

const WORDS = `abstract arguments await boolean break byte case catch char class const continue debugger default delete do
  double else enum eval export extends false final finally float for function goto if implements import in instanceof int
  interface let long native new null package private protected public return short static super switch synchronized this
  throw throws transient true try typeof undefined var void volatile while with yield NaN Infinity Math BigInt Number
  Object WebAssembly tick imports`;
const LONGEST = 60;
// Instructions that the engine does are functions with their own name, such as i8x16_splat.
const OF_THE_ENGINE = /^(i8x16|i16x8|i32x4|i64x2|f32x4|f64x2|v128|(i32_|i64_|memory_)?atomic)_/;

// Rust writes `core::fmt::write` as `_ZN4core3fmt5write17h0123456789abcdefE`.
export function plainName(name) {
  if (!/^_ZN(\d+\D.*)17h[\da-f]{16}E$/.test(name)) return name;
  const parts = [];
  for (let rest = name.slice(3); /^\d/.test(rest);) {
    const [digits] = /^\d+/.exec(rest);
    parts.push(rest.slice(digits.length, digits.length + Number(digits)));
    rest = rest.slice(digits.length + Number(digits));
  }
  const text = { LT: '<', GT: '>', RF: '&', BP: '*', LP: '(', RP: ')', C: ',', SP: '@' };
  return parts
    .slice(0, -1)
    .join('::')
    .replace(
      /\$(\w+?)\$/g,
      (all, code) => text[code] ?? (/^u[\da-f]+$/.test(code) ? String.fromCodePoint(parseInt(code.slice(1), 16)) : all),
    ) // prettier-ignore
    .replace(/^_</, '<')
    .replace(/\.\./g, '::');
}
const asWord = (name) => {
  const word = plainName(name)
    .replace(/[^\w$]+/g, '_')
    .replace(/^_+(?=\w)|_+$/g, '')
    .slice(0, LONGEST);
  if (OF_THE_ENGINE.test(word)) return `${word}_`;
  return /^[A-Za-z_$]/.test(word) ? word : word && `_${word}`;
};

// No call that has a readable form fits a function of a special type, see wasm-module.js.
export function signatureOf({ params, results, isSpecial }) {
  const out = results.length === 1 ? results[0] : `(${results.join(', ')})`;
  return `(${params.join(', ')}) -> ${out}${isSpecial ? ', a special type' : ''}`;
}

// Words for a program: each of them once, and none that means something else in it.
export class Names {
  constructor(m) {
    this.m = m;
    this.taken = new Set([...WORDS.split(/\s+/), ...RUNTIME_NAMES]);
    this.functions = this.#all('functions', 'f');
    this.globals = this.#all('globals', 'g');
    this.tables = m.tables.map((_, n) => this.#own(`table${n}`));
    this.memories = m.memories.map((_, n) => this.#own(`memory${n}`));
  }
  #own(wish) {
    let name = wish;
    for (let n = 2; this.taken.has(name); n++) name = `${wish}_${n}`;
    this.taken.add(name);
    return name;
  }
  #all(kind, letter) {
    const one = kind.slice(0, -1);
    const exported = new Map(this.m.exports.filter((e) => e.kind === one).map((e) => [e.index, e.name]));
    return this.m[kind].map((x, n) => {
      const given = this.givenTo(kind, n) ?? exported.get(n);
      const word = given === undefined ? '' : asWord(given);
      // f12 is function 12, whatever the module calls its others.
      return this.#own(word && !/^[fgpvt]\d+$/.test(word) ? word : `${letter}${n}`);
    });
  }
  // The name as the module has it, not changed, or undefined.
  givenTo(kind, n) {
    const x = this.m[kind][n];
    return this.m.names[kind]?.get(n) ?? (x.import && `${x.import.module}.${x.import.name}`);
  }
  // Names of the variables of a function: p0 is parameter 0, v3 variable 3, t9 one that the lifter needed.
  variables(f, { types, given, own }) {
    const known = this.m.names.locals?.get(f.index);
    const here = new Set();
    return types.map((_, n) => {
      const word = n < own ? asWord(known?.get(n) ?? '') : '';
      const isFree = word && !this.taken.has(word) && !here.has(word) && !/^[fgpvt]\d+$/.test(word);
      const name = isFree ? word : `${n < given ? 'p' : n < own ? 'v' : 't'}${n}`;
      here.add(name);
      return name;
    });
  }
}
export const typesOf = (letters) => [...letters].map((c) => LETTERS[c]);
