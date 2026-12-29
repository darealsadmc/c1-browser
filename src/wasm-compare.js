// Which functions of two builds of a WebAssembly module are the same, which changed, and which are new. Numbers of
// functions, types, globals and places in memory move with every build, so they are not compared as they are.
import { Pairing, piecesOf } from './pairing.js';
import { readBody } from './wasm-body.js';
import { signatureOf } from './wasm-names.js';

const SMALL = 8; // Shorter functions look alike without being the same
const PLACE = 1024; // From here on a number can be a place in memory, which moves

// What a function does, as texts. `exact` keeps every number, `shape` leaves out those that can be places in memory.
function aboutFunction(m, f) {
  if (f.import) return { calls: [], exact: null, shape: null, size: 0, pieces: new Map() };
  const calls = [];
  const exact = [];
  const shape = [];
  for (const i of readBody(m, f)) {
    if (/^(return_)?call$/.test(i.op)) {
      calls.push(i.index);
      exact.push(i.op);
      shape.push(i.op);
      continue;
    }
    if (/call_indirect$/.test(i.op)) {
      const text = `${i.op} ${signatureOf(m.types[i.type])}`;
      exact.push(text);
      shape.push(text);
      continue;
    }
    // Globals and functions are numbered anew, everything else keeps what follows it.
    const isNumbered = /^(global\.|ref\.func|memory\.init|data\.drop|table\.init|elem\.drop)/.test(i.op);
    const { at: _, end: _e, op, code: _c, align: _a, index, data: _d, element: _x, ...more } = i;
    const own = isNumbered || index === undefined ? '' : ` ${index}`;
    const rest = Object.values(more).map(textOf).join(' ');
    exact.push(`${op}${own} ${rest}`);
    const isPlace = (/^i32\.const$/.test(op) && (i.value >= PLACE || i.value < 0)) || i.offset >= PLACE;
    shape.push(isPlace ? op : exact.at(-1));
  }
  const pieces = piecesOf(shape);
  const head = `${signatureOf(f)} ${f.locals.length};`;
  return { calls, exact: head + exact.join(';'), shape: head + shape.join(';'), size: exact.length, pieces };
}
const textOf = (v) => (Array.isArray(v) ? v.map(textOf).join() : typeof v === 'object' && v ? '' : String(v));

// { pairs: [{ from, to, state: 'same' | 'moved' | 'changed', how, alike }], removed, added }. `moved`: only numbers
// that can be places in memory differ. `alike`: which part of the pieces of both is the same.
export function compareModules(a, b) {
  const nameOf = (m, f) => {
    if (f.import) return `${f.import.module}.${f.import.name}`;
    return m.names.functions?.get(f.index) ?? m.exports.find((e) => e.kind === 'function' && e.index === f.index)?.name;
  };
  const about = (m) =>
    m.functions.map((f) => ({ ...aboutFunction(m, f), name: nameOf(m, f), kind: f.import ? 'import' : 'own' }));
  const p = new Pairing(about(a), about(b));
  p.run({ nameOf: (x) => x.name, small: SMALL, moved: 'does the same but for places in memory' });
  return p.result();
}
