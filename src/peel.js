// The program of a VM as a script that runs by itself, with what it found in the recording. If the program is itself an
// interpreter, this script is recorded and lifted again, which takes the next VM out.
import { withoutDefaults } from './program-heading.js';
import { COPY, isScopeKey } from './scope-copies.js';
import { Ref } from './shadow.js';
import { KINDS } from './source-slice.js';
import { isStandard } from './standard.js';

const MOST = 200000; // Entries of one list
const MOST_TYPED = 2 ** 24; // The same for one of a typed list, most of which nobody may have read
/** How a script says that it called a function that the recording does not hold. */
export const NEEDS = 'needs ';

const literal = (v) => (Object.is(v, -0) ? '-0' : typeof v === 'string' ? JSON.stringify(v) : String(v));

// { source, unknown }: the program as a script, and the values that the recording does not hold.
export function scriptOf(made, globals) {
  const { lines, call, unknown } = peeled(made, globals);
  return { source: [...lines, call].join('\n'), unknown };
}

// A list that says which entry was asked for first although the recording does not hold it. `length` is what it had.
export const NAMES_OF = 'the names of ';
const WATCHED = `let unseen = null;
function watched(list, name, length, known = null) {
  const look = (key) => {
    if (typeof key !== 'string' || !/^\\d+$/.test(key) || key >= Math.min(length, list.length)) return;
    if (known ? known.has(Number(key)) : key in list) return;
    unseen ??= name + '[' + key + ']';
  };
  return new Proxy(list, {
    get(target, key) { look(key); return target[key]; },
    has(target, key) { look(key); return key in target; },
  });
}
// Which names an object has is in no recording, only those that somebody read.
function watchedNames(object, name) {
  return new Proxy(object, { ownKeys(target) { unseen ??= NAMES_OF + name; return Reflect.ownKeys(target); } });
}`.replace('NAMES_OF', JSON.stringify(NAMES_OF));

// A list or an object that stops the program where it asks for something that the recording does not hold. With another
// input it may well ask for another entry of a table, and what was never read can not be told. `known`: the keys of a
// typed list that were read. `isInput`: what lies behind its end is known, since the whole list came in.
const HELD = `function held(list, name, isInput = false, known = new Set()) {
  const isList = Array.isArray(list);
  const own = isList ? Array.prototype : Object.getPrototypeOf(list);
  const isIndex = (key) => typeof key === 'string' && /^\\d+$/.test(key);
  const isKnown = (key) => typeof key === 'symbol' || key === 'length' || known.has(key) ||
    (isInput && isList && isIndex(key) && key >= list.length);
  const look = (key) => { if (!isKnown(key)) stopped('not in the recording: ' + name + '[' + key + ']'); };
  const whole = () => {
    if (!isList && !ArrayBuffer.isView(list)) stopped('not in the recording: all that ' + name + ' holds');
    for (let n = 0; n < list.length; n++) look(String(n));
  };
  return new Proxy(list, {
    get(target, key) {
      if (!isIndex(key) && !known.has(key) && key in own) {
        const value = target[key];
        if (isList || typeof value !== 'function') return value;
        if (!ArrayBuffer.isView(target)) return value;
        whole();
        return value.bind(target);
      }
      look(key);
      return target[key];
    },
    has(target, key) { if (key in target) return true; look(key); return false; },
    set(target, key, value) { known.add(key); target[key] = value; return true; },
    defineProperty(target, key, how) { known.add(key); return Reflect.defineProperty(target, key, how); },
    deleteProperty(target, key) { known.add(key); return delete target[key]; },
    ownKeys(target) { whole(); return Reflect.ownKeys(target); },
  });
}`;

// `made` is what decompile() gives. { lines, call, args, unknown, cutTexts, names, missing, collections }: the script
// without the call that starts it, and what it calls the objects of the recording, by their numbers. `missing`:
// functions of the script, such as the handlers of the VM itself. Most programs only hold them or pass them on, so the
// script stops only if one is called. `collections`: a Map and its like, which are empty here. What was put into them
// before nobody can tell. `isWatched`: the variable `unseen` of the script then says which entry of a list was missing.
// `heldFrom`: the program stops there, see HELD. It is the set of those lists that came in as a whole, by their
// numbers.
export function peeled(made, globals = new Map(), { isWatched = false, heldFrom = null } = {}) {
  const unknown = [];
  const cutTexts = []; // { length, known } of texts that the recording holds only the beginning of
  const lines = [];
  const missing = [];
  const collections = [];
  const names = new Map(); // Number of an object -> its name in the script
  const contents = new Map();
  for (const [place, v] of made.initial.cells) {
    const [, id, key] = /^(\d+)\.(.*)$/s.exec(place) ?? [];
    if (id === undefined) continue;
    if (!contents.has(id)) contents.set(id, []);
    contents.get(id).push([key, v]);
  }
  // A list of numbers of one size. An entry that was never read is a zero in it, which `isWatched` tells apart.
  const typedOf = (v, about) => {
    const own = (contents.get(String(v.id)) ?? []).filter(([, x]) => typeof x === 'number' || typeof x === 'bigint');
    const entries = own.filter(([key]) => /^\d+$/.test(key));
    const last = entries.reduce((most, [key]) => Math.max(most, Number(key)), -1);
    const length = own.find(([key]) => key === 'length')?.[1] ?? last + 1;
    if (entries.length > MOST || length > MOST_TYPED) {
      unknown.push(`${about}: a list of ${length} numbers`);
      return 'undefined';
    }
    const name = `o${names.size + 1}`;
    names.set(v.id, name);
    lines.push(`const ${name}s = new ${KINDS[v.about].name}(${length});`);
    for (const [key, x] of entries) lines.push(`${name}s[${key}] = ${literal(x)};`);
    const keys = entries.map(([key]) => key);
    const watched = `watched(${name}s, ${literal(name)}, ${length}, new Set([${keys}]))`;
    const held = `held(${name}s, ${literal(name)}, false, new Set(${JSON.stringify(keys)}))`;
    lines.push(`const ${name} = ${heldFrom ? held : isWatched ? watched : `${name}s`};`);
    return name;
  };
  const textOf = (v, about) => {
    if (!(v instanceof Ref)) {
      if (typeof v !== 'symbol') return literal(v);
      unknown.push(about);
      return 'undefined';
    }
    if (isStandard(globals.get(v.id))) return globals.get(v.id);
    if (names.has(v.id)) return names.get(v.id);
    if (v.what === 'function') {
      missing.push(`${about}: a function ${v.about}`.trim());
      const made = `missing(${literal(missing.at(-1))})`;
      const scopes = (contents.get(String(v.id)) ?? []).filter(([key]) => isScopeKey(key));
      if (!scopes.length) return made;
      // The program looks into its scopes, see src/scope-copies.js. They can hold the function itself.
      const name = `o${names.size + 1}`;
      names.set(v.id, name);
      lines.push(`const ${name} = ${made};`);
      for (const [key, x] of scopes) lines.push(`${name}[${literal(key)}] = ${textOf(x, `${about}.${key}`)};`);
      return name;
    }
    if (v.what === 'typed' && KINDS[v.about]) return typedOf(v, about);
    if (v.what === 'text') cutTexts.push({ length: v.length, known: v.about.length });
    if (v.what !== 'Array' && v.what !== 'object' && v.what !== COPY) {
      unknown.push(`${about}: a ${v.what} ${v.about}`.trim());
      return 'undefined';
    }
    const name = `o${names.size + 1}`;
    names.set(v.id, name);
    if (v.collection) {
      collections.push(about);
      lines.push(`const ${name} = new ${v.collection}();`);
      return name;
    }
    const isList = v.what === 'Array';
    const empty = isList ? '[]' : '{}';
    const watched = `watched([], ${literal(name)}, ${Number(v.about) || 0})`;
    const held = `held(${empty}, ${literal(name)}, ${heldFrom?.has(v.id)})`;
    lines.push(
      `const ${name} = ${heldFrom ? held : isWatched ? (isList ? watched : `watchedNames({}, ${literal(name)})`) : empty};`,
    );
    // Methods such as push are there without being written down.
    const isBuiltIn = (key, x) =>
      x instanceof Ref && x.what === 'native' && typeof (isList ? [] : {})[key] === 'function';
    // A read behind the end of a list found nothing. Written down as an entry it would make the list longer.
    const isBehind = ([key, x]) => isList && x === undefined && Number(key) >= (Number(v.about) || 0);
    const all = (contents.get(String(v.id)) ?? [])
      .slice(0, MOST)
      .filter(([key, x]) => !(isList && key === 'length') && !isBuiltIn(key, x));
    const own = all.filter((one) => !isBehind(one));
    const length = isList ? Number(v.about) || 0 : 0;
    if (isList) lines.push(`${name}.length = ${length};`);
    const entries = own.map(([key, x]) => [/^\d+$/.test(key) ? key : literal(key), textOf(x, `${about}.${key}`)]);
    for (const [key, x] of entries) lines.push(`${name}[${key}] = ${x};`);
    if (heldFrom) for (const [key] of all.filter(isBehind)) lines.push(`delete ${name}[${literal(key)}];`);
    return name;
  };
  const args = made.params.map(({ name, value }) => textOf(value, name));
  const before = [
    'function stopped(why) { throw Object.assign(new Error(why), { isStop: true }); }',
    'function unexplained(opcode, address) { stopped(`not explained: ${opcode} at ${address}`); }',
    ...(missing.length ? [`function missing(what) { return () => stopped(${literal(NEEDS)} + what); }`] : []),
    ...(isWatched ? [WATCHED] : []),
    ...(heldFrom ? [HELD] : []),
    withoutDefaults(made.code, made.params),
  ];
  return {
    lines: [...before, ...lines],
    call: `vm(${args.join(', ')})`,
    args,
    unknown,
    cutTexts,
    names,
    missing,
    collections,
  };
}
