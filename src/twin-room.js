// The inside of src/twin-run.js: a process of its own that may not open a file, a connection or another process. It
// gets one script on its input, runs it in a context without anything of Node, and says line by line what the script
// did. Where the browser would be stands something that writes down what it is asked and always answers alike, so two
// scripts that do the same say the same lines.
import fs from 'node:fs';
import vm from 'node:vm';

const { code, names, declared, calls, browser, limit, marks } = JSON.parse(fs.readFileSync(0, 'utf8'));
const KEY = '\0c1';

// Runs inside of the context, before the script. Whatever it needs later is taken now, since the script can change it.
function prelude(key, standIns) {
  'use strict'; // Without it the script could reach these functions through the stack of an error.
  const MOST = 50_000; // Lines
  const LETTERS = 8_000_000;
  const [DEEP, ENTRIES, FAR] = [4, 100, 8]; // Of a value that is written down, and of a stand-in made by a stand-in
  const CALLS = 300; // Of functions that were given to the browser
  const everything = globalThis;
  const { stringify } = JSON;
  const { apply, construct, defineProperty, getOwnPropertyDescriptor, ownKeys } = Reflect;
  const { isArray } = Array;
  const { is } = Object;
  const { isView } = ArrayBuffer;
  const { fromCharCode } = String;
  const { imul } = Math;
  const [Text, Numbers, Kept, Listed, Then, Mirror, evaluate] = [
    String,
    Number,
    Map,
    Set,
    Date,
    Proxy,
    everything.eval,
  ];
  const tagOf = Object.prototype.toString;
  const [mapGet, mapSet, mapHas] = [Map.prototype.get, Map.prototype.set, Map.prototype.has];
  const [mapEach, setEach] = [Map.prototype.forEach, Set.prototype.forEach];
  const { getTime } = Date.prototype;
  const { charCodeAt, slice } = String.prototype;
  const { join, push, sort } = Array.prototype;
  const get = (map, x) => apply(mapGet, map, [x]);
  const put = (map, x, value) => apply(mapSet, map, [x, value]);
  const has = (map, x) => apply(mapHas, map, [x]);

  const lines = [];
  let letters = 0;
  let isFull = false;
  const say = (kind, text) => {
    if (isFull) return;
    letters += text.length;
    if (lines.length >= MOST || letters > LETTERS) isFull = true;
    else apply(push, lines, [[kind, text]]);
  };

  // --- Values as texts
  const paths = new Kept(); // Stand-in -> what it stands for
  const digest = (text) => {
    let h = 0x811c9dc5;
    for (let n = 0; n < text.length; n++) h = imul(h ^ apply(charCodeAt, text, [n]), 0x01000193);
    return h >>> 0;
  };
  const LONG = 2000;
  const short = (text) =>
    text.length <= LONG ? text : `${apply(slice, text, [0, LONG])}… ${text.length} characters, ${digest(text)}`;
  const nameOf = (x) => (typeof x === 'symbol' ? Text(x) : x);
  function textOf(x, depth = 0, above = []) {
    if (typeof x === 'string') return short(stringify(x));
    if (typeof x === 'bigint') return `${x}n`;
    if (x === 0 && 1 / x < 0) return '-0';
    if (typeof x === 'symbol' || (typeof x !== 'object' && typeof x !== 'function') || x === null) return Text(x);
    if (has(paths, x)) return `<${get(paths, x)}>`;
    if (typeof x === 'function') return 'a function';
    for (let n = 0; n < above.length; n++) if (above[n] === x) return `(the object ${above.length - n} above)`;
    if (depth >= DEEP) return '{…}';
    const chain = [...above, x];
    const inner = (value) => textOf(value, depth + 1, chain);
    const tag = apply(slice, apply(tagOf, x, []), [8, -1]);
    const parts = [];
    try {
      if (tag === 'Date') return `Date ${apply(getTime, x, [])}`;
      if (tag === 'RegExp') return `${x}`;
      if (tag === 'Map')
        apply(mapEach, x, [(value, name) => apply(push, parts, [`${inner(name)} => ${inner(value)}`])]);
      if (tag === 'Set') apply(setEach, x, [(value) => apply(push, parts, [inner(value)])]);
    } catch {
      // It only calls itself so.
    }
    if (tag === 'Error') return errorOf(x);
    const keys = ownKeys(x);
    const isList = isArray(x) || (isView(x) && tag !== 'DataView');
    const count = isList ? x.length : keys.length;
    for (let n = 0; n < count && n < ENTRIES; n++) {
      const name = isList ? n : keys[n];
      const own = getOwnPropertyDescriptor(x, name);
      const value = !own ? 'nothing' : own.get || own.set ? 'a getter' : inner(own.value);
      apply(push, parts, [isList ? value : `${nameOf(name)}: ${value}`]);
    }
    if (count > ENTRIES) apply(push, parts, [`… ${count} entries`]);
    const text = short(apply(join, parts, [', ']));
    return isList ? `[${text}]` : `${tag === 'Object' ? '' : `${tag} `}{${text}}`;
  }
  // What V8 says about an error holds names of variables, which may be others in the second script.
  const OF_ENGINE = new Listed(['TypeError', 'ReferenceError', 'SyntaxError', 'RangeError']);
  const isOfEngine = Listed.prototype.has;
  function errorOf(e) {
    try {
      const name = Text(e.name);
      return apply(isOfEngine, OF_ENGINE, [name]) ? name : `${name}: ${short(Text(e.message))}`;
    } catch {
      return 'an error';
    }
  }
  const thrownOf = (e) =>
    e !== null && typeof e === 'object' && !has(paths, e) && 'stack' in e ? errorOf(e) : textOf(e);

  // --- The browser
  let clock = 1_700_000_000_000;
  let seed = 1;
  let numbers = 0;
  const now = () => {
    say('time', 'the time');
    return ++clock;
  };
  // What a script most often looks at in numbers and texts.
  const VALUES = {
    __proto__: null,
    'navigator.userAgent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36',
    'navigator.appVersion': '5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36',
    'navigator.language': 'en-US',
    'navigator.platform': 'Win32',
    'navigator.vendor': 'Google Inc.',
    'navigator.webdriver': false,
    'navigator.onLine': true,
    'navigator.cookieEnabled': true,
    'navigator.hardwareConcurrency': 8,
    'navigator.deviceMemory': 8,
    'navigator.maxTouchPoints': 0,
    'location.href': 'https://page.example/',
    'location.origin': 'https://page.example',
    'location.protocol': 'https:',
    'location.host': 'page.example',
    'location.hostname': 'page.example',
    'location.pathname': '/',
    'location.search': '',
    'location.hash': '',
    'document.cookie': '',
    'document.referrer': '',
    'document.title': 'Page',
    'document.readyState': 'complete',
    'document.hidden': false,
    'document.visibilityState': 'visible',
    'document.URL': 'https://page.example/',
    'screen.width': 1920,
    'screen.height': 1080,
    'screen.availWidth': 1920,
    'screen.availHeight': 1040,
    'screen.colorDepth': 24,
    'screen.pixelDepth': 24,
  };
  const RESULTS = {
    __proto__: null,
    'performance.now': () => ++clock - 1_700_000_000_000,
    setTimeout: () => ++numbers,
    setInterval: () => ++numbers,
    requestAnimationFrame: () => ++numbers,
    'localStorage.getItem': () => null,
    'sessionStorage.getItem': () => null,
  };
  const OBJECT = /^(document|navigator|location|screen|history|\w+Storage|indexedDB|caches|performance|crypto|visualViewport|speechSynthesis|chrome|console)$/; // prettier-ignore
  const ENDS = /(^|\.)(clear|remove|cancel)\w*$/; // Such a call takes a function back
  const THEN = /\.then$/;
  const GAVE = / gave$/; // What a function got from the browser. It is no promise, or waiting for it had no end.
  const test = RegExp.prototype.exec;
  const matches = (pattern, text) => apply(test, pattern, [text]) !== null;

  const given = []; // Functions that the browser would call some time: { fn, path, at, isCalled }
  const take = (x, path, at = 0) => {
    if (matches(ENDS, path)) return;
    const add = (fn) => apply(push, given, [{ fn, path, at, isCalled: false }]);
    if (typeof x === 'function' && !has(paths, x)) add(x);
    else if (x !== null && typeof x === 'object' && !has(paths, x) && !isArray(x)) {
      const keys = ownKeys(x);
      for (let n = 0; n < keys.length && n < ENTRIES; n++) {
        const own = getOwnPropertyDescriptor(x, keys[n]);
        if (typeof own?.value === 'function' && !has(paths, own.value)) add(own.value);
      }
    }
  };
  function standIn(path, depth = 0) {
    const known = new Kept();
    const child = (name) => {
      if (!has(known, name)) {
        const at = `${path}.${nameOf(name)}`;
        put(known, name, at in VALUES ? VALUES[at] : depth < FAR ? standIn(at, depth + 1) : undefined);
      }
      return get(known, name);
    };
    const asked = (kind, args) => {
      const list = [];
      for (let n = 0; n < args.length; n++) apply(push, list, [textOf(args[n])]);
      say('call', `${kind}${path}(${apply(join, list, [', '])})`);
      const isTimer = path === 'setTimeout' || path === 'setInterval';
      const code = isTimer && typeof args[0] === 'string' ? args[0] : null;
      if (code !== null) take(() => evaluate(code), path, Numbers(args[1]) || 0);
      // A promise that is kept never calls the second function.
      else
        for (let n = 0; n < args.length && (n < 1 || !matches(THEN, path)); n++)
          take(args[n], path, isTimer ? Numbers(args[1]) || 0 : 0);
      if (path in RESULTS) return RESULTS[path]();
      return depth < FAR ? standIn(`${path}()`, depth + 1) : undefined;
    };
    const target = matches(OBJECT, path) ? {} : function browser() {};
    const made = new Mirror(target, {
      __proto__: null,
      get(_, name) {
        if (name === Symbol.toPrimitive) return (hint) => (hint === 'number' ? 7 : hint === 'string' ? `[${path}]` : 7);
        if (name === Symbol.iterator)
          return function* two() {
            yield child(0);
            yield child(1);
          };
        if (typeof name === 'symbol') return undefined;
        if (name === 'toString' || name === 'toJSON') return () => `[${path}]`;
        if (name === 'valueOf') return () => 7;
        if (name === 'then' && matches(GAVE, path)) return undefined;
        say('read', `${path}.${name}`);
        return child(name);
      },
      set(_, name, value) {
        say('write', `${path}.${nameOf(name)} = ${textOf(value)}`);
        take(value, `${path}.${nameOf(name)}`);
        put(known, name, value);
        return true;
      },
      has(_, name) {
        say('read', `${nameOf(name)} in ${path}`);
        return true;
      },
      deleteProperty(_, name) {
        say('write', `delete ${path}.${nameOf(name)}`);
        put(known, name, undefined);
        return true;
      },
      apply: (_, self, args) => asked('', args),
      construct: (_, args) => asked('new ', args) ?? {},
    });
    put(paths, made, path);
    return made;
  }

  const own = (where, name, value) => defineProperty(where, name, { value, configurable: true, writable: true });
  own(Math, 'random', () => {
    say('time', 'a random number');
    seed = (imul(seed, 1103515245) + 12345) & 0x7fffffff;
    return seed / 0x80000000;
  });
  function Clock(...args) {
    if (!new.target) return Text(new Then(now()));
    return construct(Then, args.length ? args : [now()], new.target);
  }
  Clock.prototype = Then.prototype;
  own(Then.prototype, 'constructor', Clock);
  for (const name of ['UTC', 'parse']) own(Clock, name, Then[name]);
  own(Clock, 'now', now);
  own(everything, 'Date', Clock);
  const SIGNS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  own(everything, 'btoa', (given) => {
    const text = `${given}`;
    let out = '';
    for (let n = 0; n < text.length; n += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => (n + k < text.length ? apply(charCodeAt, text, [n + k]) : 0));
      if (a > 255 || b > 255 || c > 255) throw new Error('InvalidCharacterError');
      const bits = (a << 16) | (b << 8) | c;
      const left = text.length - n;
      out += SIGNS[bits >> 18] + SIGNS[(bits >> 12) & 63];
      out += (left > 1 ? SIGNS[(bits >> 6) & 63] : '=') + (left > 2 ? SIGNS[bits & 63] : '=');
    }
    return out;
  });
  own(everything, 'atob', (given) => {
    const text = `${given}`.replace(/[\t\n\f\r ]/g, '').replace(/={1,2}$/, '');
    let [out, bits, count] = ['', 0, 0];
    for (let n = 0; n < text.length; n++) {
      const at = SIGNS.indexOf(text[n]);
      if (at < 0) throw new Error('InvalidCharacterError');
      bits = ((bits << 6) | at) & 0xffffff;
      count += 6;
      if (count >= 8) out += fromCharCode((bits >> (count -= 8)) & 255);
    }
    return out;
  });
  const [escaped, unescaped, toUri, ofUri] = [escape, unescape, encodeURIComponent, decodeURIComponent];
  const Bytes = Uint8Array;
  own(everything, 'TextEncoder', class TextEncoder {
    encode(text = '') {
      const whole = unescaped(toUri(`${text}`.toWellFormed()));
      return Bytes.from(whole, (c) => c.charCodeAt(0));
    }
  }); // prettier-ignore
  own(everything, 'TextDecoder', class TextDecoder {
    decode(bytes = []) {
      const view = isView(bytes) ? new Bytes(bytes.buffer, bytes.byteOffset, bytes.byteLength) : new Bytes(bytes);
      let text = '';
      for (let n = 0; n < view.length; n++) text += fromCharCode(view[n]);
      try {
        return ofUri(escaped(text));
      } catch {
        return text; // No UTF-8. It is the same for both scripts.
      }
    }
  }); // prettier-ignore
  for (const name of ['Atomics', 'SharedArrayBuffer', 'WeakRef', 'FinalizationRegistry', 'WebAssembly', 'Temporal'])
    delete everything[name];
  for (const name of ['window', 'self', 'top', 'parent', 'frames']) own(everything, name, everything);
  delete everything.console;
  for (const name of standIns)
    if (!(name in everything)) own(everything, name, name in VALUES ? VALUES[name] : standIn(name));

  const INPUTS = [[], [1, 2, 3], ['q', 0]];
  // What stands in the page before the script, to see afterwards what it put there or changed.
  const valueOf = (owner, name) => getOwnPropertyDescriptor(owner, name)?.value;
  const before = new Kept();
  for (const name of ownKeys(everything)) put(before, name, valueOf(everything, name));
  defineProperty(everything, key, {
    value: {
      isMissing: (name) => !(name in everything),
      threw: (e) => say('end', `it stopped with ${thrownOf(e)}`),
      // Calls the next function that the browser was given. False when there is none.
      next: () => {
        let first = null;
        let count = 0;
        for (let n = 0; n < given.length; n++) {
          if (given[n].isCalled) count++;
          else if (!first || given[n].at < first.at) first = given[n];
        }
        if (!first || count >= CALLS) return false;
        first.isCalled = true;
        say('back', `the browser calls what ${first.path} was given`);
        try {
          const out = apply(first.fn, undefined, [standIn(`${first.path} gave`, 1)]);
          if (out !== undefined) say('back', `it gave ${textOf(out)}`);
        } catch (e) {
          say('back', `it threw ${thrownOf(e)}`);
        }
        return true;
      },
      waiting: () => {
        let count = 0;
        for (let n = 0; n < given.length; n++) if (!given[n].isCalled) count++;
        return count;
      },
      show: (name, read) => {
        try {
          const value = read();
          say('global', `${name} is ${textOf(value)}`);
          return typeof value === 'function' && !has(paths, value);
        } catch (e) {
          say('global', `${name} is not there: ${thrownOf(e)}`);
          return false;
        }
      },
      // The names that the script put on `window` or gave another value, without those that it declares.
      made: (declared) => {
        const [found, own] = [[], new Listed(declared)];
        for (const name of ownKeys(everything)) {
          if (typeof name !== 'string' || name === key || apply(isOfEngine, own, [name])) continue;
          if (!has(before, name) || !is(get(before, name), valueOf(everything, name))) apply(push, found, [name]);
        }
        return stringify(apply(sort, found, []));
      },
      // The functions in an object of the script.
      methods: (read) => {
        const found = [];
        try {
          const owner = read();
          if (owner === null || !/^(object|function)$/.test(typeof owner) || has(paths, owner) || isArray(owner))
            return '[]';
          for (const name of ownKeys(owner)) {
            const about = getOwnPropertyDescriptor(owner, name);
            const isOne = typeof name === 'string' && about.enumerable && typeof about.value === 'function';
            if (isOne && !has(paths, about.value)) apply(push, found, [name]);
          }
        } catch {
          return '[]'; // It is said where the value is shown.
        }
        return stringify(found);
      },
      call: (name, read, n, owner) => {
        const args = INPUTS[n];
        const list = args ? [] : null;
        if (args) for (let k = 0; k < args.length; k++) apply(push, list, [textOf(args[k])]);
        const what = args ? `${name}(${apply(join, list, [', '])})` : name;
        try {
          say('result', `${what} gave ${textOf(args ? apply(read(), owner?.(), [...args]) : read())}`);
        } catch (e) {
          say('result', `${what} threw ${thrownOf(e)}`);
        }
      },
      inputs: INPUTS.length,
      said: () => stringify({ lines, isFull }),
    },
  });
}

const FUNCTIONS = 40; // Of the script that are called afterwards
const say = (result) => fs.writeSync(1, `${JSON.stringify(result)}\n`);
const began = performance.now();
const context = vm.createContext(vm.constants.DONT_CONTEXTIFY, {
  codeGeneration: { strings: true, wasm: false },
  microtaskMode: 'afterEvaluate',
});
new vm.Script(`(${prelude})`).runInContext(context)(KEY, browser);
const inner = `globalThis[${JSON.stringify(KEY)}]`;
let stopped;
// What `code` gives, or undefined when the time is over.
function run(text, filename = 'c1.js') {
  const left = Math.floor(limit - (performance.now() - began));
  if (left <= 0) stopped = true;
  if (stopped) return undefined;
  try {
    return new vm.Script(text, { filename }).runInContext(context, { timeout: left });
  } catch (e) {
    if (e?.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') stopped = true;
    else context[KEY].threw(e);
    return undefined;
  }
}
// The functions of a script with marks (src/reached.js) write into this list. Its name is in no other script.
const seen =
  marks && new vm.Script(`const ${marks.name} = new Uint8Array(${marks.all}); ${marks.name}`).runInContext(context);
const missing = names.free.filter((name) => context[KEY].isMissing(name));
run(code, 'script.js');
const rounds = () => {
  while (run(`${inner}.next()`));
};
rounds();
const shown = names.own.map((name) => [name, run(`${inner}.show(${JSON.stringify(name)}, () => ${name})`)]);
for (const text of calls) run(`${inner}.call(${JSON.stringify(text)}, () => (${text}\n))`);
// Each as [name, how it is read, how the object is read that it belongs to].
const functions = shown.filter(([, isFunction]) => isFunction).map(([name]) => [name, name]);
const values = names.own.map((name) => [name, name]);
for (const name of JSON.parse(context[KEY].made(declared))) {
  const [title, read] = [`window.${name}`, `globalThis[${JSON.stringify(name)}]`];
  if (run(`${inner}.show(${JSON.stringify(title)}, () => ${read})`)) functions.push([title, read]);
  values.push([title, read]);
}
for (const [title, read] of values)
  for (const name of JSON.parse(run(`${inner}.methods(() => ${read})`) ?? '[]'))
    functions.push([`${title}.${name}`, `${read}[${JSON.stringify(name)}]`, read]);
for (const [title, read, owner] of functions.slice(0, FUNCTIONS))
  for (let n = 0; n < context[KEY].inputs; n++)
    run(`${inner}.call(${JSON.stringify(title)}, () => ${read}, ${n}, ${owner ? `() => ${owner}` : 'undefined'})`);
rounds();
say({
  ...JSON.parse(context[KEY].said()),
  isStopped: !!stopped,
  missing,
  functions: Math.min(functions.length, FUNCTIONS),
  functionsLeft: Math.max(0, functions.length - FUNCTIONS),
  waiting: context[KEY].waiting(),
  ...(marks && { reached: Array.from({ length: marks.all }, (_, n) => seen[n]).filter(Boolean).length }),
});
