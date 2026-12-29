// The inside of src/locked-run.js: a process of its own that may not open a file, a connection or another process.
// It gets one job on its input and answers with one line for each case. The code runs in a context without anything of
// Node, and gets and gives nothing but texts.
import fs from 'node:fs';
import vm from 'node:vm';

const { code, key, limit, cases, only } = JSON.parse(fs.readFileSync(0, 'utf8'));
const say = (line) => fs.writeSync(1, `${JSON.stringify(line)}\n`);

// What only the outside can do. Bytes are texts here, a character for each.
const native = (what, text) => {
  try {
    if (what === 'utf8') return Buffer.from(text, 'utf8').toString('latin1');
    if (what === 'btoa') return /^[\0-\xff]*$/.test(text) ? Buffer.from(text, 'latin1').toString('base64') : undefined;
    if (what === 'atob') return atob(text);
    return new TextDecoder(what).decode(Buffer.from(text, 'latin1'));
  } catch {
    return undefined;
  }
};

// Runs inside of the context, before the code. Whatever it needs later is taken now, since the code can change it.
function prelude(outside, stepKey, most) {
  'use strict'; // Without it the code could reach these functions through the stack of an error.
  const { parse: parseFast, stringify } = JSON;
  const { apply, defineProperty, ownKeys } = Reflect;
  const { fromCharCode } = String;
  const { charCodeAt, slice } = String.prototype;
  const { exec } = RegExp.prototype;
  const { isArray } = Array;
  const [Text, Bytes, Broken, isView] = [String, Uint8Array, RangeError, ArrayBuffer.isView];
  const MARK = '\0bytes';
  const everything = globalThis;
  let steps = 0;
  let isOver = false;
  const own = (where, name, value) => defineProperty(where, name, { value, configurable: true, writable: true });
  defineProperty(everything, stepKey, {
    value: () => {
      if (++steps > most) {
        isOver = true;
        throw new Broken('Too many steps');
      }
    },
  });
  // JSON.parse without its fault, see src/exact-json.js: `{"a":1}` is read as `{"o":["a",1]}`, where the names are
  // values.
  const ESCAPED_NAME = /\\(?:.[^"\\]*)"\s*:/s;
  const TOKEN = /"[^"\\]*(?:\\.[^"\\]*)*"|[{}:]/g;
  const SPELLED = { __proto__: null, '{': '{"o":[', '}': ']}', ':': ',' };
  const put = (where, name, value) =>
    defineProperty(where, name, { value, enumerable: true, configurable: true, writable: true });
  const rebuilt = (_, x) => {
    if (x === null || typeof x !== 'object' || isArray(x)) return x;
    const out = {};
    for (let n = 0; n < x.o.length; n += 2) put(out, x.o[n], x.o[n + 1]);
    return out;
  };
  const parseSafely = (text) => {
    let out = '';
    let at = 0;
    TOKEN.lastIndex = 0;
    for (let m = apply(exec, TOKEN, [text]); m; m = apply(exec, TOKEN, [text])) {
      out += apply(slice, text, [at, m.index]) + (SPELLED[m[0]] ?? m[0]);
      at = TOKEN.lastIndex;
    }
    return parseFast(out + apply(slice, text, [at]), rebuilt);
  };
  const revived = (holder, name, reviver) => {
    const x = holder[name];
    if (x !== null && typeof x === 'object') {
      const names = ownKeys(x);
      for (let n = 0; n < names.length; n++) {
        if (isArray(x) && names[n] === 'length') continue;
        const value = revived(x, names[n], reviver);
        if (value === undefined) delete x[names[n]];
        else put(x, names[n], value);
      }
    }
    return apply(reviver, holder, [name, x]);
  };
  const parse = (given, reviver) => {
    const text = `${given}`;
    const plain = parseFast(text); // Throws when it is no JSON
    const isRight = !apply(exec, ESCAPED_NAME, [text]);
    if (typeof reviver !== 'function') return isRight ? plain : parseSafely(text);
    return isRight ? parseFast(text, reviver) : revived({ '': parseSafely(text) }, '', reviver);
  };
  own(JSON, 'parse', parse);
  const texted = (bytes) => {
    let out = '';
    for (let n = 0; n < bytes.length; n++) out += fromCharCode(bytes[n]);
    return out;
  };
  const byted = (text) => {
    const out = new Bytes(text.length);
    for (let n = 0; n < text.length; n++) out[n] = apply(charCodeAt, text, [n]);
    return out;
  };
  const ask = (what, text, why) => {
    const out = outside(what, `${text}`);
    if (out === undefined) throw new TypeError(why);
    return out;
  };
  // Nothing that differs from run to run, waits, or makes code out of text.
  const missing = (name) => () => {
    throw new TypeError(`${name} is not there, because it gives something else each time`);
  };
  own(Math, 'random', missing('Math.random'));
  const Then = Date;
  function Fixed(...args) {
    if (!new.target || !args.length) missing('The current time')();
    return Reflect.construct(Then, args, new.target);
  }
  Fixed.prototype = Then.prototype;
  own(Then.prototype, 'constructor', Fixed);
  own(Fixed, 'UTC', Then.UTC);
  own(Fixed, 'parse', Then.parse);
  own(Fixed, 'now', missing('Date.now'));
  own(everything, 'Date', Fixed);
  for (const name of ['Atomics', 'SharedArrayBuffer', 'WeakRef', 'FinalizationRegistry', 'WebAssembly', 'Temporal'])
    delete everything[name];
  own(everything, 'atob', (text) => ask('atob', text, 'This is not base64'));
  own(everything, 'btoa', (text) => ask('btoa', text, 'btoa only takes characters up to 255'));
  own(everything, 'TextEncoder', class TextEncoder {
    encode(text = '') {
      return byted(ask('utf8', text));
    }
  }); // prettier-ignore
  own(everything, 'TextDecoder', class TextDecoder {
    constructor(label = 'utf-8') {
      this.encoding = label;
    }
    decode(bytes = []) {
      const view = isView(bytes) ? new Bytes(bytes.buffer, bytes.byteOffset, bytes.byteLength) : new Bytes(bytes);
      return ask(`${this.encoding}`, texted(view), `No text in ${this.encoding}`);
    }
  }); // prettier-ignore

  // A value as a text and back. Bytes keep being bytes.
  const spelled = (value) => {
    const text = stringify(value, function replace(name, x) {
      const at = name === '' ? '' : ` at "${name}"`;
      const kind = typeof x;
      if (kind === 'number' && !(x - x === 0)) throw new TypeError(`It gave ${x}${at}, which JSON cannot hold`);
      if (kind === 'function' || kind === 'symbol' || kind === 'bigint')
        throw new TypeError(`It gave a ${kind}${at}, which JSON cannot hold`);
      if (x instanceof Bytes) return { [MARK]: texted(x) };
      if (kind === 'object' && x !== null && typeof x.then === 'function')
        throw new TypeError(`It gave a promise${at}. Only functions that answer at once can be checked`);
      return x;
    });
    if (text === undefined) throw new TypeError('It gave nothing');
    return text;
  };
  const back = (text) =>
    parse(text, (_, x) => (x !== null && typeof x === 'object' && ownKeys(x)[0] === MARK ? byted(x[MARK]) : x));
  const wordsOf = (error) => {
    try {
      const line = /code\.js:(\d+)/.exec(Text(error?.stack))?.[1];
      return { why: Text(error?.message ?? error).slice(0, 300), ...(line && { line: +line }) };
    } catch {
      return { why: 'It threw something that is no error' };
    }
  };
  // `run` is one of the functions of the code, `input` a spelled value. Gives a spelled answer.
  return (run, input) => {
    steps = 0;
    isOver = false;
    let out;
    try {
      out = { value: spelled(run(back(input))) };
    } catch (error) {
      out = wordsOf(error);
    }
    return stringify(isOver ? { steps, isOver } : { ...out, steps });
  };
}

const script = new vm.Script(code, { filename: 'code.js' });
const inside = new vm.Script(`(${prelude})`);
const NAMES = ['decode', 'encode', 'check'];
const found = new vm.Script(`[${NAMES.map((n) => `typeof ${n} === 'function' ? ${n} : undefined`)}]`);

// A new world with the code in it: (name, input) -> { value | why, line | isOver, steps }
function world() {
  const context = vm.createContext(vm.constants.DONT_CONTEXTIFY, {
    codeGeneration: { strings: false, wasm: false },
    microtaskMode: 'afterEvaluate',
  });
  const call = inside.runInContext(context)(native, key, limit);
  script.runInContext(context);
  const functions = Object.fromEntries(NAMES.map((n, at) => [n, found.runInContext(context)[at]]));
  // `only` leaves functions out that may not see these cases.
  return {
    has: (name) => !!functions[name] && (only?.includes(name) ?? true),
    run: (name, input) => JSON.parse(call(functions[name], input)),
  };
}

function begin() {
  try {
    const first = world();
    say({ has: NAMES.filter((n) => first.has(n)) });
    return first;
  } catch (error) {
    // An error of another context is no instance of ours.
    say({
      broken: `${error?.message}`.slice(0, 300),
      line: Number(/code\.js:(\d+)/.exec(error?.stack)?.[1]) || undefined,
    });
    return process.exit();
  }
}

const shared = begin();
const decoded = new Map();
if (shared.has('decode')) {
  for (const { id, input } of cases) {
    say({ id, begins: 'decode' });
    decoded.set(id, shared.run('decode', input));
  }
  // Once more in the other order and each in a world of its own: what is kept from one call to the next shows here.
  for (const { id, input } of cases.toReversed()) {
    const first = decoded.get(id);
    const out = { id, first };
    const next = (name, given) => {
      say({ id, begins: name });
      return world().run(name, given);
    };
    if (first.value !== undefined) {
      out.again = next('decode', input);
      if (shared.has('encode')) out.encoded = next('encode', first.value);
      if (shared.has('check')) out.checked = next('check', first.value);
    }
    say(out);
  }
}
say({ done: true });
