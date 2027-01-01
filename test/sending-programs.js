// Scripts whose code around a VM sends what the VM gave it, and others that send something else. Symbol.for() stands
// for a way out, as in test/taint.test.js, because the V8 test program has none of a browser's.
import { compile } from '../bench/compile.js';

export const NUMBER =
  'function f(n) { let h = 7; for (let i = 0; i < n; i++) { h = Math.imul(h ^ i, 16777619); } return h; }';
const TEXT =
  "function f(n) { let s = ''; for (let i = 0; i < n; i++) { s = s + String.fromCharCode(97 + i); } return s; }";
const LEFT = 'function f(n, o) { for (let i = 0; i < n; i++) { o[i] = i * 7 + 1; } return 0; }';
const CALLS = 'function f(n, o) { let h = 7; for (let i = 0; i < n; i++) { h = h * 3 + i; } o.done(h); return 0; }';
const GIVES_BACK = 'function f(n, o) { let h = 7; for (let i = 0; i < n; i++) { h = h * 3 + i; } return o; }';

const SEED = 4;
// The VM as a part of a larger expression. `o` is JavaScript for its second argument.
export function vm(code, o, seed = SEED) {
  const source = compile(code, { seed }).source(o ? [9, 'OTHER'] : [9]);
  const inside = source.replace(/^([\s\S]*)\n(vm\()/, '(() => { $1\nreturn $2').replace(/;?\s*$/, '');
  return `${inside} })()`.replace('"OTHER"', o);
}
/** What they send is made of what the VM gave. Each seed builds other VMs. */
export const sendingOf = (seed = SEED) => ({
  'a number': `const got = ${vm(NUMBER, null, seed)}; Symbol.for('t=' + got);`,
  'a field of JSON': `const got = ${vm(NUMBER, null, seed)}; Symbol.for(JSON.stringify({ a: 1, t: got }));`,
  'a text, letter by letter': `const got = ${vm(TEXT, null, seed)}; let q = ''; for (const c of got) q += c.toUpperCase(); Symbol.for(q);`,
  'a number that a closure reads from an object': `const o = { k: ${vm(NUMBER, null, seed)} }; const g = () => o.k >>> 3; Symbol.for('' + g());`,
  'a promise': `Promise.resolve(${vm(NUMBER, null, seed)}).then((v) => Symbol.for('p' + v));`,
  'one entry of a list that the VM filled': `const out = []; ${vm(LEFT, 'out', seed)}; Symbol.for('l' + out[3]);`,
  'the whole list': `const out = []; ${vm(LEFT, 'out', seed)}; Symbol.for(out.join());`,
  'a variable of the page': `${vm(LEFT, 'globalThis', seed)}; Symbol.for('g' + globalThis[3]);`,
  'what a function of the page was given': vm(CALLS, "{ done: (v) => Symbol.for('c' + v) }", seed),
});

export const otherOf = (seed = SEED) => ({
  'a reading of the page': `const got = ${vm(NUMBER, null, seed)}; Symbol.for('t=' + Math.random());`,
  'a constant': `const got = ${vm(NUMBER, null, seed)}; Symbol.for('t=9');`,
  'what it only picked': `const got = ${vm(NUMBER, null, seed)}; Symbol.for(['a' + Date.now(), 'b'][got & 0]);`,
  'a reading of a function that the VM called': vm(CALLS, "{ done: (v) => Symbol.for('c' + Math.random()) }", seed),
  'what the page gave to the VM': `const x = Date.now(); const got = ${vm(GIVES_BACK, 'x', seed)}; Symbol.for('c' + x);`,
});
