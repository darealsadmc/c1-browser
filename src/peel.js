// The program of a VM as a script that runs by itself, with what it found in the recording. If the program is itself an
// interpreter, this script is recorded and lifted again, which takes the next VM out.
import { Ref } from './shadow.js';

const MOST = 200000; // Entries of one list

const literal = (v) => (Object.is(v, -0) ? '-0' : typeof v === 'string' ? JSON.stringify(v) : String(v));

// `made` is what decompile() gives. { source, unknown }: `unknown` are values that the recording does not hold.
export function scriptOf(made, globals = new Map()) {
  const unknown = [];
  const lines = [];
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
    if (globals.has(v.id)) return globals.get(v.id);
    if (names.has(v.id)) return names.get(v.id);
    if (v.what !== 'Array' && v.what !== 'object') {
      unknown.push(`${about}: a ${v.what} ${v.about}`.trim());
      return 'undefined';
    }
    const name = `o${names.size + 1}`;
    names.set(v.id, name);
    lines.push(`const ${name} = ${v.what === 'Array' ? '[]' : '{}'};`);
    const isList = v.what === 'Array';
    const own = (contents.get(String(v.id)) ?? []).slice(0, MOST).filter(([key]) => !isList || key !== 'length');
    if (isList) lines.push(`${name}.length = ${Number(v.about) || 0};`);
    const entries = own.map(([key, x]) => [/^\d+$/.test(key) ? key : literal(key), textOf(x, `${about}.${key}`)]);
    for (const [key, x] of entries) lines.push(`${name}[${key}] = ${x};`);
    return name;
  };
  const args = made.params.map(({ name, value }) => textOf(value, name));
  const source = [
    'function stopped(why) { throw new Error(why); }',
    'function unexplained(opcode, address) { throw new Error(`not explained: ${opcode} at ${address}`); }',
    made.code,
    ...lines,
    `vm(${args.join(', ')})`,
  ].join('\n');
  return { source, unknown };
}
