// The program of a VM as a script that runs by itself, with what it found in the recording. If the program is itself an
// interpreter, this script is recorded and lifted again, which takes the next VM out.
import { Ref } from './shadow.js';
import { isStandard } from './standard.js';

const MOST = 200000; // Entries of one list
/** How a script says that it called a function that the recording does not hold. */
export const NEEDS = 'needs ';

const literal = (v) => (Object.is(v, -0) ? '-0' : typeof v === 'string' ? JSON.stringify(v) : String(v));

// { source, unknown }: the program as a script, and the values that the recording does not hold.
export function scriptOf(made, globals) {
  const { lines, call, unknown } = peeled(made, globals);
  return { source: [...lines, call].join('\n'), unknown };
}

// `made` is what decompile() gives. { lines, call, unknown, names, missing }: the script without the call that starts
// it, and what it calls the objects of the recording, by their numbers. `missing`: functions of the script that lie in
// the memory, such as the handlers of the VM itself. Most programs never touch them, so the script stops only if one is
// called.
export function peeled(made, globals = new Map()) {
  const unknown = [];
  const lines = [];
  const missing = [];
  const names = new Map(); // Number of an object -> its name in the script
  const contents = new Map();
  for (const [place, v] of made.initial.cells) {
    const [, id, key] = /^(\d+)\.(.*)$/s.exec(place) ?? [];
    if (id === undefined) continue;
    if (!contents.has(id)) contents.set(id, []);
    contents.get(id).push([key, v]);
  }
  const textOf = (v, about) => {
    if (!(v instanceof Ref)) {
      if (typeof v !== 'symbol') return literal(v);
      unknown.push(about);
      return 'undefined';
    }
    if (isStandard(globals.get(v.id))) return globals.get(v.id);
    if (names.has(v.id)) return names.get(v.id);
    if (v.what === 'function' && about.includes('.')) {
      missing.push(`${about}: a function ${v.about}`.trim());
      return `missing(${literal(missing.at(-1))})`;
    }
    if (v.what !== 'Array' && v.what !== 'object') {
      unknown.push(`${about}: a ${v.what} ${v.about}`.trim());
      return 'undefined';
    }
    const name = `o${names.size + 1}`;
    names.set(v.id, name);
    lines.push(`const ${name} = ${v.what === 'Array' ? '[]' : '{}'};`);
    const isList = v.what === 'Array';
    // Methods such as push are there without being written down.
    const isBuiltIn = (key, x) =>
      x instanceof Ref && x.what === 'native' && typeof (isList ? [] : {})[key] === 'function';
    const own = (contents.get(String(v.id)) ?? [])
      .slice(0, MOST)
      .filter(([key, x]) => !(isList && key === 'length') && !isBuiltIn(key, x))
      // A read behind the end of a list found nothing. Written down as an entry it would make the list longer.
      .filter(([key, x]) => !(isList && x === undefined && Number(key) >= (Number(v.about) || 0)));
    if (isList) lines.push(`${name}.length = ${Number(v.about) || 0};`);
    const entries = own.map(([key, x]) => [/^\d+$/.test(key) ? key : literal(key), textOf(x, `${about}.${key}`)]);
    for (const [key, x] of entries) lines.push(`${name}[${key}] = ${x};`);
    return name;
  };
  const args = made.params.map(({ name, value }) => textOf(value, name));
  const before = [
    'function stopped(why) { throw Object.assign(new Error(why), { isStop: true }); }',
    'function unexplained(opcode, address) { stopped(`not explained: ${opcode} at ${address}`); }',
    ...(missing.length ? [`function missing(what) { return () => stopped(${literal(NEEDS)} + what); }`] : []),
    made.code,
  ];
  return { lines: [...before, ...lines], call: `vm(${args.join(', ')})`, unknown, names, missing };
}
