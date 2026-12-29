// The program of a VM as a script that runs by itself, with what it found in the recording. If the program is itself an
// interpreter, this script is recorded and lifted again, which takes the next VM out.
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
}`;

// `made` is what decompile() gives. { lines, call, unknown, names, missing, collections }: the script without the call
// that starts it, and what it calls the objects of the recording, by their numbers. `missing`: functions of the script,
// such as the handlers of the VM itself. Most programs only hold them or pass them on, so the script stops only if one
// is called. `collections`: a Map and its like, which are empty here. What was put into them before nobody can tell.
// `isWatched`: the variable `unseen` of the script then says which entry of a list was missing.
export function peeled(made, globals = new Map(), { isWatched = false } = {}) {
  const unknown = [];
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
    const read = `new Set([${entries.map(([key]) => key)}])`;
    lines.push(
      `const ${name} = ${isWatched ? `watched(${name}s, ${literal(name)}, ${length}, ${read})` : `${name}s`};`,
    );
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
      return `missing(${literal(missing.at(-1))})`;
    }
    if (v.what === 'typed' && KINDS[v.about]) return typedOf(v, about);
    if (v.what !== 'Array' && v.what !== 'object') {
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
    lines.push(
      `const ${name} = ${isWatched && isList ? `watched([], ${literal(name)}, ${Number(v.about) || 0})` : empty};`,
    );
    // Methods such as push are there without being written down.
    const isBuiltIn = (key, x) =>
      x instanceof Ref && x.what === 'native' && typeof (isList ? [] : {})[key] === 'function';
    const own = (contents.get(String(v.id)) ?? [])
      .slice(0, MOST)
      .filter(([key, x]) => !(isList && key === 'length') && !isBuiltIn(key, x))
      // A read behind the end of a list found nothing. Written down as an entry it would make the list longer.
      .filter(([key, x]) => !(isList && x === undefined && Number(key) >= (Number(v.about) || 0)));
    const length = isList ? Number(v.about) || 0 : 0;
    if (isList) lines.push(`${name}.length = ${length};`);
    const entries = own.map(([key, x]) => [/^\d+$/.test(key) ? key : literal(key), textOf(x, `${about}.${key}`)]);
    for (const [key, x] of entries) lines.push(`${name}[${key}] = ${x};`);
    return name;
  };
  const args = made.params.map(({ name, value }) => textOf(value, name));
  const before = [
    'function stopped(why) { throw Object.assign(new Error(why), { isStop: true }); }',
    'function unexplained(opcode, address) { stopped(`not explained: ${opcode} at ${address}`); }',
    ...(missing.length ? [`function missing(what) { return () => stopped(${literal(NEEDS)} + what); }`] : []),
    ...(isWatched ? [WATCHED] : []),
    made.code,
  ];
  return { lines: [...before, ...lines], call: `vm(${args.join(', ')})`, unknown, names, missing, collections };
}
