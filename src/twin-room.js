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
  const [ENTRIES, FAR] = [100, 8]; // Of an object that is given to the browser, and of a stand-in made by a stand-in
  const CALLS = 300; // Of functions that were given to the browser
  const OWN_CALLS = 1000; // Of all other functions that a script leaves or hands over
  const [DEEP, PARTS, ALL_PARTS] = [200, 100_000, 3_000_000]; // Of a value that is written down, and of all together
  const everything = globalThis;
  const { stringify } = JSON;
  const {
    apply,
    construct,
    defineProperty,
    deleteProperty,
    getOwnPropertyDescriptor,
    getPrototypeOf,
    isExtensible,
    ownKeys,
  } = Reflect;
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
  const { join, push } = Array.prototype;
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
  // Nothing is cut in silence: what is not written down whole, and what nobody can look into, is counted here.
  const gaps = new Kept(); // What it is -> how often
  const gap = (what) => put(gaps, what, (get(gaps, what) ?? 0) + 1);
  const paths = new Kept(); // Stand-in -> what it stands for
  const builtIn = new Kept(); // Object of the language -> its name
  // A long text by its beginning, its length and two sums over all of it.
  const digest = (text) => {
    let a = 0x811c9dc5;
    let b = 0x9e3779b9;
    for (let n = 0; n < text.length; n++) {
      const letter = apply(charCodeAt, text, [n]);
      a = imul(a ^ letter, 0x01000193);
      b = imul(b ^ (letter + n), 0x85ebca6b) ^ (b >>> 13);
    }
    return `${a >>> 0} ${b >>> 0}`;
  };
  const LONG = 2000;
  const short = (text) =>
    text.length <= LONG ? text : `${apply(slice, text, [0, LONG])}… ${text.length} characters, ${digest(text)}`;
  const nameOf = (x) => (typeof x === 'symbol' ? Text(x) : x);
  const isObject = (x) => (typeof x === 'object' && x !== null) || typeof x === 'function';
  const isOwn = (x) => isObject(x) && !has(paths, x) && !has(builtIn, x); // Made by the script

  // --- Functions of the script. Each has a number, and is called some time with a few inputs.
  const numbered = new Kept();
  let functions = 0;
  const wanted = []; // { fn, how, self, at, args }: calls that are still to do
  const byBrowser = new Kept(); // Functions that the browser called
  const withInstance = new Kept();
  const sourceOf = Function.prototype.toString;
  const isClass = (fn) => apply(slice, apply(sourceOf, fn, []), [0, 5]) === 'class';
  const INPUTS = [[], [1, 2, 3], ['q', 0]];
  const want = (fn, how, self, at, inputs = INPUTS) => {
    for (let n = 0; n < inputs.length; n++) apply(push, wanted, [{ fn, how, self, at, args: inputs[n] }]);
  };
  function numberOf(fn, at, self, how = 'call') {
    if (!has(numbered, fn)) {
      put(numbered, fn, ++functions);
      if (isClass(fn)) want(fn, 'new', undefined, at);
      else {
        want(fn, how, self, at, how === 'get' ? [[]] : INPUTS);
        if (hasMethods(fn)) want(fn, 'new', undefined, at);
      }
    }
    return get(numbered, fn);
  }
  // Whether somebody put something on the prototype that every function has.
  function hasMethods(fn) {
    const made = getOwnPropertyDescriptor(fn, 'prototype')?.value;
    if (!isOwn(made)) return false;
    const keys = ownKeys(made);
    if (keys.length > 1 || (keys.length === 1 && keys[0] !== 'constructor')) return true;
    return isOwn(getPrototypeOf(made));
  }
  // Methods of a class work on its objects, so each is also called on the first one that is seen.
  function onInstance(x, at) {
    for (let above = getPrototypeOf(x), n = 0; isOwn(above) && n < DEEP; above = getPrototypeOf(above), n++) {
      const keys = ownKeys(above);
      for (let k = 0; k < keys.length; k++) {
        const own = getOwnPropertyDescriptor(above, keys[k]);
        const where = `${at}.${nameOf(keys[k])}`;
        const add = (fn, how, inputs) => {
          if (typeof fn !== 'function' || !isOwn(fn) || keys[k] === 'constructor' || has(withInstance, fn)) return;
          put(withInstance, fn, true);
          want(fn, how, x, where, inputs);
        };
        add(own?.value, 'call');
        add(own?.get, 'get', [[]]);
        add(own?.set, 'set');
      }
    }
  }

  // --- What is inside of an object beside its properties
  const getterOf = (owner, name) => getOwnPropertyDescriptor(owner, name).get;
  const [mapSize, setSize] = [getterOf(Map.prototype, 'size'), getterOf(Set.prototype, 'size')];
  const [bufferOf, bufferSize] = [
    getterOf(DataView.prototype, 'buffer'),
    getterOf(ArrayBuffer.prototype, 'byteLength'),
  ];
  const kindOfView = getterOf(getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag);
  const sizeOfView = getterOf(getPrototypeOf(Uint8Array.prototype), 'length');
  const patternOf = RegExp.prototype.toString;
  const regExpSource = getterOf(RegExp.prototype, 'source');
  const ByteList = Uint8Array;
  const { then } = Promise.prototype;
  const [weakMapHas, weakSetHas] = [WeakMap.prototype.has, WeakSet.prototype.has];
  const BOXES = [Number, String, Boolean, Symbol, BigInt].map((made) => [made.name, made.prototype.valueOf]);
  // Whether a method that only works on one kind of object works on this one.
  const works = (method, x, args = []) => {
    try {
      apply(method, x, args);
      return true;
    } catch {
      return false;
    }
  };
  const tagged = (x) => apply(slice, apply(tagOf, x, []), [8, -1]);
  const isError = Error.isError ?? ((x) => tagged(x) === 'Error');
  const settled = new Kept(); // Promise -> whether it is
  function follow(promise, at) {
    if (has(settled, promise)) return;
    put(settled, promise, false);
    const done = (how) => (value) => {
      put(settled, promise, true);
      say('back', `the promise at ${at} ${how} ${textOf(value, at)}`);
    };
    apply(then, promise, [done('gave'), done('threw')]);
  }
  // What an object holds beside its properties: { kind, text }, both only when there is something to say.
  function inside(x, write) {
    if (typeof x === 'function') return { kind: 'function' };
    if (isArray(x)) return { kind: 'Array' };
    if (isView(x)) {
      if (works(sizeOfView, x) && apply(kindOfView, x, []) !== undefined) {
        const parts = [];
        const size = apply(sizeOfView, x, []);
        for (let n = 0; n < size; n++) apply(push, parts, [textOfNumber(x[n])]);
        return { kind: apply(kindOfView, x, []), text: `${size} entries: ${short(apply(join, parts, [' ']))}` };
      }
      return { kind: 'DataView', text: write(apply(bufferOf, x, []), 'buffer') };
    }
    if (isError(x)) return { kind: 'Error', text: errorOf(x) };
    if (works(getTime, x)) return { kind: 'Date', text: Text(apply(getTime, x, [])) };
    if (x !== RegExp.prototype && works(regExpSource, x))
      return { kind: 'RegExp', text: short(apply(patternOf, x, [])) };
    if (works(mapSize, x)) {
      const parts = [];
      let n = 0;
      const each = (value, name) =>
        apply(push, parts, [`${write(name, `key ${n}`)} => ${write(value, `entry ${n++}`)}`]);
      apply(mapEach, x, [each]);
      return { kind: 'Map', text: apply(join, parts, [', ']) };
    }
    if (works(setSize, x)) {
      const parts = [];
      apply(setEach, x, [(value) => apply(push, parts, [write(value, `entry ${parts.length}`)])]);
      return { kind: 'Set', text: apply(join, parts, [', ']) };
    }
    if (works(bufferSize, x)) return { kind: 'ArrayBuffer', text: write(new ByteList(x), 'bytes') };
    for (let n = 0; n < BOXES.length; n++)
      if (works(BOXES[n][1], x)) return { kind: BOXES[n][0], text: write(apply(BOXES[n][1], x, []), 'value') };
    if (works(weakMapHas, x, [x]) || works(weakSetHas, x, [x])) return unknown('WeakMap or WeakSet');
    return {};
  }
  const unknown = (kind) => {
    gap(`what is inside of an object of the kind ${kind}`);
    return { kind };
  };
  const textOfNumber = (x) => (x === 0 && 1 / x < 0 ? '-0' : Text(x));
  // The built-in object that it comes from. One that nobody here knows can hold something that is not seen.
  const PLAIN = new Listed(['Object.prototype', 'Array.prototype', 'Function.prototype']);
  const isListed = Listed.prototype.has;
  const above = (x) => {
    let up = getPrototypeOf(x);
    for (let n = 0; isOwn(up) && n < DEEP; n++) up = getPrototypeOf(up);
    return up !== null && has(builtIn, up) ? get(builtIn, up) : null;
  };

  const OF_FUNCTION = new Listed(['length', 'name', 'arguments', 'caller', 'prototype']);
  let partsLeft = ALL_PARTS;
  /**
   * A value as a text that says all of it. `root` is where it stands. `met` has the objects that were written down
   * before with their places; with the same one two values are known to be the same object.
   */
  function textOf(value, root = 'it', met = new Kept()) {
    let left = PARTS;
    function write(x, at, depth, self) {
      if (typeof x === 'string') return short(stringify(x));
      if (typeof x === 'bigint') return `${x}n`;
      if (typeof x === 'number') return textOfNumber(x);
      if (!isObject(x)) return Text(x);
      if (has(paths, x)) return `<${get(paths, x)}>`;
      if (has(builtIn, x)) return `<${get(builtIn, x)}>`;
      if (has(met, x)) return `(the object at ${get(met, x)})`;
      if (depth > DEEP || left <= 0 || partsLeft <= 0) {
        gap('an object that is too large or too deep');
        return '{…}';
      }
      put(met, x, at);
      const inner = (y, name) => write(y, `${at}.${name}`, depth + 1, x);
      const isFunction = typeof x === 'function';
      const number = isFunction ? numberOf(x, at, self) : 0;
      const { kind: known = 'Object', text } = inside(x, inner);
      let kind = known;
      if (kind === 'Object') {
        if (works(then, x)) {
          kind = 'Promise';
          follow(x, at);
        } else {
          const from = above(x);
          if (from !== null && !apply(isListed, PLAIN, [from])) unknown(from);
        }
      }
      const parts = text === undefined ? [] : [text];
      const isBytes = isView(x) && kind !== 'DataView';
      const isList = kind === 'Array';
      const keys = ownKeys(x);
      for (let n = 0; n < keys.length; n++) {
        const name = keys[n];
        if (isFunction && apply(isListed, OF_FUNCTION, [name])) continue;
        // The place and words of an error are of the engine, and its message is written down above.
        if (kind === 'Error' && (name === 'stack' || name === 'message')) continue;
        if (isBytes && typeof name === 'string' && matches(DIGITS, name)) continue;
        left--;
        partsLeft--;
        const own = getOwnPropertyDescriptor(x, name);
        const value = ofProperty(own, name, inner, x, `${at}.${nameOf(name)}`);
        const flags = flagsOf(own);
        // The entries of a list without holes need no names, and its length says nothing more.
        const isNext = isList && name === Text(n) && flags === '';
        if (isList && name === 'length' && flags === '~^' && value === Text(n)) continue;
        apply(push, parts, [isNext ? value : `${nameOf(name)}${flags}: ${value}`]);
      }
      if (isFunction && hasMethods(x)) apply(push, parts, [`prototype: ${inner(x.prototype, 'prototype')}`]);
      const up = getPrototypeOf(x);
      if (isOwn(up)) {
        apply(push, parts, [`above: ${inner(up, '__proto__')}`]);
        if (!isFunction) onInstance(x, at);
      } else if (up === null) apply(push, parts, ['above: null']);
      else if (get(builtIn, up) !== `${kind === 'function' ? 'Function' : kind}.prototype`)
        apply(push, parts, [`above: ${write(up, at, depth + 1)}`]);
      if (!isExtensible(x)) apply(push, parts, ['closed']);
      const all = apply(join, parts, [', ']);
      if (isFunction) return `function #${number} with ${lengthOf(x)}${all && ` {${all}}`}`;
      return isList ? `[${all}]` : `${kind === 'Object' ? '' : `${kind} `}{${all}}`;
    }
    return short(write(value, root, 0));
  }
  const DIGITS = /^\d+$/;
  const lengthOf = (fn) => Text(getOwnPropertyDescriptor(fn, 'length')?.value);
  const flagsOf = (own) => {
    if (!own) return '';
    return `${own.enumerable ? '' : '~'}${own.configurable ? '' : '^'}${own.writable === false ? '!' : ''}`;
  };
  function ofProperty(own, name, inner, self, at) {
    if (!own) return 'nothing';
    if (!own.get && !own.set) return inner(own.value, nameOf(name));
    // A getter is called later as any function, on the object that has it.
    const of = (fn, how) => (isOwn(fn) ? `function #${numberOf(fn, at, self, how)}` : textOf(fn));
    return `get ${of(own.get, 'get')} set ${of(own.set, 'set')}`;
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
  const thrownOf = (e) => (isOwn(e) && isError(e) && ownKeys(e).length <= 2 ? errorOf(e) : textOf(e));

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
    if (typeof x === 'function' && isOwn(x)) add(x);
    else if (isOwn(x) && !isArray(x)) {
      const keys = ownKeys(x);
      for (let n = 0; n < keys.length && n < ENTRIES; n++) {
        const own = getOwnPropertyDescriptor(x, keys[n]);
        if (typeof own?.value === 'function' && isOwn(own.value)) add(own.value);
      }
    }
  };
  function standIn(path, depth = 0, holder = undefined) {
    const known = new Kept();
    const child = (name) => {
      if (!has(known, name)) {
        const at = `${path}.${nameOf(name)}`;
        put(known, name, at in VALUES ? VALUES[at] : depth < FAR ? standIn(at, depth + 1, made) : undefined);
      }
      return get(known, name);
    };
    const asked = (kind, args, on = '') => {
      const list = [];
      for (let n = 0; n < args.length; n++) apply(push, list, [textOf(args[n], `argument ${n + 1} of ${path}`)]);
      say('call', `${kind}${path}(${apply(join, list, [', '])})${on}`);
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
        say('write', `${path}.${nameOf(name)} = ${textOf(value, `${path}.${nameOf(name)}`)}`);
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
      // Called on something else than the object it belongs to, that is told too.
      apply: (_, self, args) =>
        asked('', args, self === holder || self === undefined || self === everything ? '' : ` on ${textOf(self)}`),
      defineProperty(of, name, about) {
        say('write', `${path}.${nameOf(name)} = ${flagsOf(about)} ${textOf(about.value ?? about.get ?? about.set)}`);
        if ('value' in about) put(known, name, about.value);
        return defineProperty(of, name, about);
      },
      ownKeys(of) {
        say('read', `the names in ${path}`);
        return ownKeys(of);
      },
      getOwnPropertyDescriptor(of, name) {
        say('read', `${nameOf(name)} in ${path}`);
        return getOwnPropertyDescriptor(of, name);
      },
      getPrototypeOf(of) {
        say('read', `what ${path} comes from`);
        return getPrototypeOf(of);
      },
      setPrototypeOf(_, from) {
        say('write', `${path} comes from ${textOf(from)}`);
        return true;
      },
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

  // Every object of the language with its properties, to see afterwards what the script put there, changed or deleted.
  const shots = []; // { x, name, keys: name -> descriptor, up }
  const find = (x, name) => {
    if (!isObject(x) || has(paths, x) || has(builtIn, x)) return;
    put(builtIn, x, name);
    apply(push, shots, [{ x, name, keys: new Kept(), up: getPrototypeOf(x) }]);
  };
  let looked = 0;
  const findAll = () => {
    const first = looked;
    while (looked < shots.length) {
      const { x, name, keys } = shots[looked++];
      for (const key of ownKeys(x)) {
        const own = getOwnPropertyDescriptor(x, key);
        put(keys, key, own);
        const at = x === everything ? nameOf(key) : `${name}.${nameOf(key)}`;
        find(own.value, at);
        find(own.get, `get ${at}`);
        find(own.set, `set ${at}`);
      }
    }
    // What has no name of its own goes by what comes from it.
    for (let n = first; n < looked; n++) find(shots[n].up, `what ${shots[n].name} comes from`);
    if (looked < shots.length) findAll();
  };
  find(everything, 'window');
  findAll();
  // These have no name on window.
  const HIDDEN = [
    async () => {},
    function* () {},
    async function* () {},
    (function* () {})(),
    (async function* () {})(),
  ];
  for (const x of [
    ...HIDDEN,
    [].values(),
    new Map().keys(),
    new Set().keys(),
    ''[Symbol.iterator](),
    'a'.matchAll(/a/g),
  ]) {
    const [up, further] = [getPrototypeOf(x), getPrototypeOf(getPrototypeOf(x))];
    const kind = up[Symbol.toStringTag] ?? further?.[Symbol.toStringTag] ?? 'hidden';
    find(up, `${kind}.prototype`);
    find(further, `what ${kind} comes from`);
  }
  findAll();
  const PARTS_OF_PROPERTY = ['value', 'get', 'set', 'enumerable', 'configurable', 'writable'];
  const isAsBefore = (a, b) => {
    for (let n = 0; n < PARTS_OF_PROPERTY.length; n++)
      if (!is(a[PARTS_OF_PROPERTY[n]], b[PARTS_OF_PROPERTY[n]])) return false;
    return true;
  };
  // What the script changed in the objects of the language and on window. `declared`: names that are shown otherwise.
  function changes(declared, met) {
    const skipped = new Listed(declared);
    for (let n = 0; n < shots.length; n++) {
      const { x, name, keys, up } = shots[n];
      const now = ownKeys(x);
      for (let k = 0; k < now.length; k++) {
        if (x === everything && (now[k] === key || apply(isListed, skipped, [now[k]]))) continue;
        const was = get(keys, now[k]);
        const own = getOwnPropertyDescriptor(x, now[k]);
        if (was && isAsBefore(was, own)) continue;
        const at = `${name}.${nameOf(now[k])}`;
        const inner = (y) => textOf(y, at, met);
        say('global', `${at}${flagsOf(own)} is ${ofProperty(own, now[k], inner, x, at)}`);
      }
      const gone = (_, name2) => {
        if (!getOwnPropertyDescriptor(x, name2)) say('global', `${name}.${nameOf(name2)} is deleted`);
      };
      apply(mapEach, keys, [gone]);
      if (getPrototypeOf(x) !== up) say('global', `${name} comes from ${textOf(getPrototypeOf(x), name, met)}`);
    }
  }
  let met = new Kept();
  let called = 0;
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
        put(byBrowser, first.fn, true);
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
      // From here on objects are told apart in all that is shown.
      look: () => {
        met = new Kept();
      },
      show: (name, read) => {
        try {
          say('global', `${name} is ${textOf(read(), name, met)}`);
        } catch (e) {
          say('global', `${name} is not there: ${thrownOf(e)}`);
        }
      },
      changes: (declared) => changes(declared, met),
      ask: (text, read) => {
        try {
          say('result', `${text} gave ${textOf(read(), text)}`);
        } catch (e) {
          say('result', `${text} threw ${thrownOf(e)}`);
        }
      },
      // Calls the next function of the script that nobody called yet. False when there is none.
      call: () => {
        let next;
        do next = wanted[called++];
        while (next && has(byBrowser, next.fn) && next.how === 'call');
        if (!next || called > OWN_CALLS) {
          called--;
          return false;
        }
        const { fn, how, self, at, args } = next;
        const list = [];
        for (let k = 0; k < args.length; k++) apply(push, list, [textOf(args[k])]);
        const what = `${how} #${get(numbered, fn)} at ${at}(${apply(join, list, [', '])})`;
        try {
          const gave =
            how === 'new' ? construct(fn, [...args]) : apply(fn, self, how === 'set' ? [args[0]] : [...args]);
          say('result', `${what} gave ${textOf(gave, `what #${get(numbered, fn)} gave`)}`);
        } catch (e) {
          say('result', `${what} threw ${thrownOf(e)}`);
        }
        return true;
      },
      about: () => {
        let open = 0;
        apply(mapEach, settled, [(isOver) => (open += isOver ? 0 : 1)]);
        if (open) put(gaps, 'a promise that did not settle', open);
        if (called < wanted.length)
          put(gaps, 'a call of a function that is known, behind the first 1,000', wanted.length - called);
        const all = [];
        apply(mapEach, gaps, [(times, what) => apply(push, all, [[what, times]])]);
        return stringify({ gaps: all, functions });
      },
      // The last question: a script can have changed how JSON is written.
      said: () => {
        for (let n = 0; n < shots.length; n++) if (!get(shots[n].keys, 'toJSON')) deleteProperty(shots[n].x, 'toJSON');
        return stringify({ lines, isFull });
      },
    },
  });
}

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
const look = () => {
  run(`${inner}.look()`);
  for (const name of names.own) run(`${inner}.show(${JSON.stringify(name)}, () => ${name})`);
  run(`${inner}.changes(${JSON.stringify(declared)})`);
};
look();
for (const text of calls) run(`${inner}.ask(${JSON.stringify(text)}, () => (${text}\n))`);
// A call can hand over or give functions that are called in turn, and can change what was there.
while (run(`${inner}.call()`)) rounds();
look();
say({
  ...JSON.parse(context[KEY].said()),
  ...JSON.parse(context[KEY].about()),
  isStopped: !!stopped,
  missing,
  waiting: context[KEY].waiting(),
  ...(marks && { reached: Array.from({ length: marks.all }, (_, n) => seen[n]).filter(Boolean).length }),
});
