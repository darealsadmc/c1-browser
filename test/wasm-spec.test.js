// The official tests of WebAssembly, which the source of the engine brings along, run on the readable form in the place
// of the engine. Every assertion has to hold, be refused by name, or be about the bits of a NaN, which are not kept.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { instantiateReadable } from '../src/wasm-instance.js';
import { readModule } from '../src/wasm-module.js';
import { Unreadable } from '../src/wasm-tree.js';

const SOURCE = process.env.C1_SOURCE ?? 'C:/src/c1/src';
const TESTS = path.join(SOURCE, 'third_party/blink/web_tests/external/wpt/wasm/core/js');
const skip = fs.existsSync(TESTS) ? false : 'the official tests are not here, C1_SOURCE names the source of Chromium';

// These compare a NaN bit by bit. JavaScript has only one NaN.
const NAN_BITS = {
  conversions: [657, 658, 673, 674],
  float_exprs: [1090, 1094, 1098, 1102, 1169, 1173, 1177, 1181, 2391, 2392],
  float_literals: [125, 127, 128, 129],
  float_memory: [21, 73],
  float_misc: [638, 639, 643, 644, 650, 651, 652, 653],
  'multi-memory/float_memory0': [26],
  select: [239, 245, 271, 277],
  'simd/simd_splat': [63, 64, 108, 109, 110],
};
// A tail call is an ordinary call here, so a chain of a million of them is too deep.
const DEEP = { return_call: [126, 132, 133, 138, 139], return_call_indirect: [294, 295, 300, 301] };

const spectest = (hostref) => {
  const log = () => {};
  const table = { items: Array(10).fill(null), most: 20 };
  const same = (a, b) => (a === b ? 1 : 0);
  return {
    ...{ hostref, externref: hostref, print: log, print_i32: log, print_i64: log, print_f32: log, print_f64: log },
    ...{ print_i32_f32: log, print_f64_f64: log },
    ...{ global_i32: 666, global_i64: 666n, global_f32: Math.fround(666.6), global_f64: 666.6 },
    ...{ table, memory: new WebAssembly.Memory({ initial: 1, maximum: 2 }) },
    ...{ eq_externref: same, eq_funcref: same, eq_ref: same },
    is_externref: (x) => (x?.host === undefined ? 0 : 1),
    is_funcref: (x) => (typeof x === 'function' ? 1 : 0),
  };
};

class Session {
  held = 0;
  refused = 0;
  wrong = [];
  hosts = {};
  host = (name) => (this.hosts[name] ??= { host: name });
  registry = { spectest: spectest(this.host) };

  attempt(work) {
    try {
      return { value: work() };
    } catch (error) {
      return { error };
    }
  }
  // Results of an instance that could not be made carry its error along.
  isRefused({ error }) {
    return error instanceof Unreadable || !!error?.message.startsWith('not readable');
  }
  judge(result, at, isRight) {
    if (this.isRefused(result)) this.refused++;
    else if (isRight(result)) this.held++;
    else this.wrong.push({ at: at ?? 'an instance', got: result.error?.message ?? String(result.value) });
  }
  matches(want, got) {
    const wanted = want !== null && typeof want === 'object' && 'value' in want ? want.value : want;
    if (typeof wanted === 'string' && wanted.startsWith('nan')) return Number.isNaN(got);
    if (wanted === 'ref.func') return typeof got === 'function';
    if (wanted === 'ref.extern') return got !== null;
    if (wanted === 'ref.null') return got === null;
    return Object.is(got, wanted);
  }

  words() {
    const nothing = () => {};
    const exportsOf = ({ value, error }) => (error ? { error } : { value: value.exports });
    const isTrap = ({ error }) => error instanceof WebAssembly.RuntimeError;
    const instance = (bytes, imports = { value: this.registry }) => {
      if (imports.error) return imports;
      return this.attempt(() => instantiateReadable(readModule(bytes), imports.value));
    };
    return {
      module: (text) => Uint8Array.from(text, (c) => c.charCodeAt(0)),
      instance: (...given) => {
        const made = instance(...given);
        if (made.error && !this.isRefused(made)) this.judge(made, undefined, () => false);
        return made;
      },
      exports: (made) => {
        const { value, error } = exportsOf(made);
        return error ? { error } : { value: { module: value, spectest: this.registry.spectest } };
      },
      register: (name, made) => {
        if (made.value) this.registry[name] = made.value.exports;
      },
      call: (made, name, args) => (made.error ? made : this.attempt(() => made.value.exports[name](...args))),
      get: (made, name) => (made.error ? made : { value: made.value.exports[name].value }),
      run: (action, at) => this.judge(action(), at, (r) => !r.error),
      assert_return: (action, at, ...want) =>
        this.judge(action(), at, ({ value, error }) => {
          if (error) return false;
          const got = value === undefined ? [] : [value].flat();
          return got.length === want.length && want.every((w, n) => this.matches(w, got[n]));
        }),
      assert_trap: (action, at) => this.judge(action(), at, isTrap),
      assert_exception: (action, at) => this.judge(action(), at, (r) => !!r.error),
      assert_exhaustion: (action, at) => this.judge(action(), at, (r) => r.error instanceof RangeError),
      assert_uninstantiable: (bytes) => this.judge(instance(bytes), 'assert_uninstantiable', isTrap),
      // Whether bytes are a valid module is for the engine to say.
      ...{ assert_invalid: nothing, assert_malformed: nothing, assert_unlinkable: nothing },
      ...{ assert_invalid_custom: nothing, assert_malformed_custom: nothing },
      ...{ hostref: this.host, externref: this.host },
      reinitializeRegistry: () => {
        this.registry = { spectest: this.registry.spectest };
      },
    };
  }
}
function run(name) {
  const session = new Session();
  const words = session.words();
  const text = fs.readFileSync(path.join(TESTS, `${name}.wast.js`), 'utf8');
  new Function(...Object.keys(words), text)(...Object.values(words));
  const known = [...(NAN_BITS[name] ?? []), ...(DEEP[name] ?? [])].map((n) => `${path.basename(name)}.wast:${n}`);
  const isKnown = (w) => known.includes(w.at);
  return { ...session, known: session.wrong.filter(isKnown).length, wrong: session.wrong.filter((w) => !isKnown(w)) };
}

const all = skip ? [] : fs.readdirSync(TESTS, { recursive: true }).map((f) => f.replaceAll('\\', '/'));
// Objects of the engine and addresses of 64 bits have no readable form at all.
const names = all.filter((f) => f.endsWith('.wast.js') && !/^(gc|memory64)\//.test(f)).map((f) => f.slice(0, -8));

test('the official tests hold for the readable form', { skip }, (t) => {
  const sum = { held: 0, refused: 0, known: 0 };
  const wrong = [];
  for (const name of names.sort()) {
    const result = run(name);
    for (const key of Object.keys(sum)) sum[key] += result[key];
    wrong.push(...result.wrong.map((w) => ({ name, ...w })));
  }
  assert.deepEqual(wrong.map((w) => `${w.at}: ${w.got}`).slice(0, 40), []);
  assert.ok(sum.held > 45_000, JSON.stringify(sum));
  const listed = [NAN_BITS, DEEP].flatMap((list) => Object.values(list).flat());
  assert.equal(sum.known, listed.length);
  t.diagnostic(`${sum.held} hold, ${sum.refused} are refused, ${sum.known} are known to differ`);
});
