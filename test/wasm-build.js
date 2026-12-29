// Makes small WebAssembly modules for tests, from instructions written as text.
import { nameBytes, signedBytes, u32Bytes } from '../src/wasm-bytes.js';
import { opNamed } from '../src/wasm-opcodes.js';
import { HEAD, listBytes, opBytes, section, sized, TYPE } from '../src/wasm-write.js';

const types = (text = '') => text.split(' ').filter(Boolean);
const bytesOf = (Kind, value) => [...new Uint8Array(Kind.of(value).buffer)];
const vector = (value) => Array.from({ length: 16 }, (_, n) => Number((BigInt(value) >> BigInt(n * 8)) & 255n));

const WRITE = {
  nothing: () => [],
  zero: () => [0],
  block: (words) => [TYPE[words[0]] ?? 0x40],
  labels: (words) => [
    ...listBytes(words.slice(0, -1).map((w) => u32Bytes(Number(w)))),
    ...u32Bytes(Number(words.at(-1))),
  ],
  place: (words) => {
    const offset = words.find((w) => w.startsWith('offset='))?.slice(7) ?? 0;
    return [0, ...u32Bytes(Number(offset))];
  },
  i32: ([word]) => signedBytes(BigInt.asIntN(32, BigInt(word))),
  i64: ([word]) => signedBytes(BigInt.asIntN(64, BigInt(word))),
  f32: ([word]) => bytesOf(Float32Array, Number(word)),
  f64: ([word]) => bytesOf(Float64Array, Number(word)),
  v128: ([word]) => vector(word),
};
function instruction(text) {
  const [name, ...words] = text.split(' ');
  if (name === 'select') return [0x1b]; // There is a second one with a type, under the same name
  const op = opNamed(name);
  if (!op) throw new Error(`There is no instruction ${name}`);
  const kinds = op.with.split(' ').filter(Boolean);
  const whole = kinds.length === 1 && WRITE[kinds[0]];
  // Everything else is one number for each kind, 0 if it was left out.
  const more = whole
    ? whole(words)
    : kinds.flatMap((k, n) => (WRITE[k] && k !== 'zero' ? WRITE[k](words) : u32Bytes(Number(words[n] ?? 0))));
  return [...opBytes(op.code), ...more];
}
// `code`: instructions with a line or a semicolon between them. The last `end` is added.
export const assemble = (code) =>
  code
    .split(/[;\n]/)
    .map((line) => line.trim())
    .filter(Boolean)
    .flatMap(instruction);

// `functions`: [{ params: 'i32 i64', results, locals, code, name }], and `imports`: [{ params, results, name }],
// which come
// first. The type of a function has the number of the function. `globals`: [[type, first value]], `memory`: pages,
// `data`: [[place, bytes]], `table`: numbers of functions, `names`: function -> name for people, `start`: a function.
export function buildModule(about) {
  const { functions = [], imports = [], globals = [], memory = 0, data = [], table, names, start } = about;
  const all = [...imports, ...functions];
  const typeList = (text) => listBytes(types(text).map((t) => [TYPE[t]]));
  const constant = (type, value) => [...assemble(`${type}.const ${value}`), ...opBytes(opNamed('end').code)];
  const exported = all.flatMap((f, n) =>
    f.name && n >= imports.length ? [[...nameBytes(f.name), 0, ...u32Bytes(n)]] : [],
  );
  const body = (f) => {
    const locals = types(f.locals).map((t) => [1, TYPE[t]]);
    return sized([...listBytes(locals), ...assemble(f.code), ...opBytes(opNamed('end').code)]);
  };
  const named = Object.entries(names ?? {}).map(([n, name]) => [...u32Bytes(Number(n)), ...nameBytes(name)]);
  const part = (id, items) => (items.length ? section(id, listBytes(items)) : []);
  return Uint8Array.from([
    ...HEAD,
    ...part(1, all.map((f) => [0x60, ...typeList(f.params), ...typeList(f.results)])), // prettier-ignore
    ...part(
      2,
      imports.map((f, n) => [...nameBytes('env'), ...nameBytes(f.name), 0, ...u32Bytes(n)]),
    ),
    ...part(3, functions.map((_, n) => u32Bytes(n + imports.length))), // prettier-ignore
    ...part(4, table ? [[0x70, 0, ...u32Bytes(table.length)]] : []),
    ...part(5, memory ? [[0, ...u32Bytes(memory)]] : []),
    ...part(6, globals.map(([type, value]) => [TYPE[type], 1, ...constant(type, value)])), // prettier-ignore
    ...part(7, exported),
    ...(start === undefined ? [] : section(8, u32Bytes(start))),
    ...part(9, table ? [[0, ...constant('i32', 0), ...listBytes(table.map((n) => u32Bytes(n)))]] : []),
    ...part(10, functions.map(body)),
    ...part(
      11,
      data.map(([at, bytes]) => [0, ...constant('i32', at), ...listBytes([...bytes].map((b) => [b]))]),
    ),
    ...(names ? section(0, [...nameBytes('name'), 1, ...sized(listBytes(named))]) : []),
  ]);
}

// ---- Random programs

const TYPES = ['i32', 'i64', 'f32', 'f64'];
const PURE = {
  i32: 'i32.add i32.sub i32.mul i32.and i32.or i32.xor i32.shl i32.shr_s i32.shr_u i32.rotl i32.rotr i32.div_s i32.div_u i32.rem_s i32.rem_u',
  i64: 'i64.add i64.sub i64.mul i64.and i64.or i64.xor i64.shl i64.shr_s i64.shr_u i64.rotl i64.rotr i64.div_s i64.div_u i64.rem_s i64.rem_u',
  f32: 'f32.add f32.sub f32.mul f32.div f32.min f32.max f32.copysign',
  f64: 'f64.add f64.sub f64.mul f64.div f64.min f64.max f64.copysign',
};
const SINGLE = {
  i32: 'i32.clz i32.ctz i32.popcnt i32.eqz i32.extend8_s i32.extend16_s',
  i64: 'i64.clz i64.ctz i64.popcnt i64.extend8_s i64.extend16_s i64.extend32_s',
  f32: 'f32.abs f32.neg f32.ceil f32.floor f32.trunc f32.nearest f32.sqrt',
  f64: 'f64.abs f64.neg f64.ceil f64.floor f64.trunc f64.nearest f64.sqrt',
};
const FROM = {
  i32: {
    i64: 'i32.wrap_i64 i64.eqz',
    f32: 'i32.trunc_sat_f32_s i32.reinterpret_f32',
    f64: 'i32.trunc_sat_f64_u i32.trunc_f64_s',
  },
  i64: {
    i32: 'i64.extend_i32_s i64.extend_i32_u',
    f32: 'i64.trunc_sat_f32_u',
    f64: 'i64.trunc_sat_f64_s i64.trunc_f64_u',
  },
  f32: {
    i32: 'f32.convert_i32_s f32.convert_i32_u',
    i64: 'f32.convert_i64_s f32.convert_i64_u',
    f64: 'f32.demote_f64',
  },
  f64: {
    i32: 'f64.convert_i32_u f64.convert_i32_s',
    i64: 'f64.convert_i64_u f64.convert_i64_s',
    f32: 'f64.promote_f32',
  },
};
const COMPARE = {
  i32: 'eq ne lt_s lt_u gt_s gt_u le_s le_u ge_s ge_u',
  f32: 'eq ne lt gt le ge',
};
const LOADS = {
  i32: 'i32.load i32.load8_s i32.load8_u i32.load16_u',
  i64: 'i64.load i64.load8_s i64.load32_s i64.load32_u',
  f32: 'f32.load',
  f64: 'f64.load',
};
const STORES = {
  i32: 'i32.store i32.store8 i32.store16',
  i64: 'i64.store i64.store32',
  f32: 'f32.store',
  f64: 'f64.store',
};

// A program without meaning in which every order, jump and type can occur. The same seed gives the same one.
export function randomModule(seed) {
  let state = seed + 1;
  const pick = (n) => {
    state = (Math.imul(state, 0x5bd1e995) + 0x3c6ef35f) | 0;
    return ((state ^ (state >>> 15)) >>> 0) % n;
  };
  const one = (list) => (typeof list === 'string' ? one(list.split(' ')) : list[pick(list.length)]);
  const COUNT = 6;
  const signatures = Array.from({ length: COUNT }, () => ({
    params: Array.from({ length: pick(4) }, () => one(TYPES)),
    results: pick(4) ? [one(TYPES)] : [],
  }));
  const globals = TYPES.map((t) => [t, pick(50)]);

  function body({ params, results }) {
    const locals = [...params, ...Array.from({ length: 5 }, () => one(TYPES))];
    const out = [];
    const labels = []; // What each block around wants when it is left: a type or null; a loop wants nothing
    const variable = (type) => {
      const fitting = locals.flatMap((t, n) => (t === type ? [n] : []));
      return fitting.length ? one(fitting) : null;
    };
    const call = (depth, type) => {
      const fitting = signatures.flatMap((s, n) => ((s.results[0] ?? null) === type ? [n] : []));
      if (!fitting.length) return false;
      const n = one(fitting);
      for (const t of signatures[n].params) value(t, depth - 1);
      if (pick(3)) out.push(`call ${n + 1}`);
      else {
        value('i32', depth - 1);
        out.push('i32.const 7', 'i32.and', `call_indirect ${n + 1}`);
      }
      return true;
    };
    const address = (depth) => {
      value('i32', depth - 1);
      out.push('i32.const 4095', 'i32.and');
      return `offset=${one([0, 0, 4, 72, 100, 8000])}`;
    };
    const block = (type, inner) => {
      out.push(`block${type ? ` ${type}` : ''}`);
      labels.unshift(type);
      inner();
      labels.shift();
      out.push('end');
    };
    function value(type, depth) {
      const kind = depth <= 0 ? pick(3) : pick(14);
      const v = variable(type);
      if (kind === 0 || (kind < 3 && v === null))
        return out.push(`${type}.const ${one([0, 1, -1, 2, 7, 255, 65536, -2147483648, 1000003])}`);
      if (kind < 3) return out.push(`local.get ${v}`);
      const next = depth - 1;
      if (kind < 6) {
        value(type, next);
        value(type, next);
        return out.push(one(PURE[type]));
      }
      if (kind === 6) {
        value(type, next);
        return out.push(one(SINGLE[type]));
      }
      if (kind === 7) {
        const from = one(TYPES.filter((t) => t !== type));
        value(from, next);
        const name = one(FROM[type][from]);
        return out.push(name);
      }
      if (kind === 8 && type === 'i32') {
        const of = one(TYPES);
        value(of, next);
        value(of, next);
        return out.push(`${of}.${one(COMPARE[of[0] === 'i' ? 'i32' : 'f32'])}`);
      }
      if (kind === 9) return out.push(`${one(LOADS[type])} ${address(depth)}`);
      if (kind === 10 && call(depth, type)) return null;
      if (kind === 11) {
        value(type, next);
        value(type, next);
        value('i32', next);
        return out.push('select');
      }
      if (kind === 12) {
        value('i32', next);
        out.push(`if ${type}`);
        labels.unshift(type);
        value(type, next);
        out.push('else');
        statements(1, next);
        value(type, next);
        labels.shift();
        return out.push('end');
      }
      if (kind === 13)
        return block(type, () => {
          statements(2, next);
          value(type, next);
        });
      if (v !== null) {
        value(type, next);
        return out.push(`local.tee ${v}`);
      }
      return out.push(`global.get ${TYPES.indexOf(type)}`);
    }
    function statement(depth) {
      const type = one(TYPES);
      const v = variable(type);
      const kind = depth <= 0 ? pick(4) : pick(12);
      if (kind < 3 && v !== null) {
        value(type, Math.min(depth, 3));
        return out.push(`local.set ${v}`);
      }
      if (kind === 3) {
        value(type, 1);
        return out.push(`global.set ${TYPES.indexOf(type)}`);
      }
      if (kind < 6) {
        const offset = address(depth);
        value(type, 2);
        return out.push(`${one(STORES[type])} ${offset}`);
      }
      if (kind === 6) {
        value('i32', 2);
        out.push('if');
        labels.unshift(null);
        statements(3, depth - 1);
        if (pick(2)) {
          out.push('else');
          statements(2, depth - 1);
        }
        labels.shift();
        return out.push('end');
      }
      if (kind === 7) return block(null, () => statements(4, depth - 1));
      if (kind === 8) {
        out.push('loop');
        labels.unshift(null);
        statements(3, depth - 1);
        value('i32', 1);
        out.push(`br_if 0`);
        labels.shift();
        return out.push('end');
      }
      if (kind === 9) {
        const fitting = labels.flatMap((t, n) => (t === null ? [n] : []));
        if (fitting.length > 1 && pick(2)) {
          value('i32', 1);
          return out.push(`br_table ${one(fitting)} ${one(fitting)} ${one(fitting)} ${one(fitting)}`, 'end', 'block');
        }
        if (!labels.length) return null;
        const depthOf = pick(labels.length);
        const wanted = labels[depthOf];
        if (wanted) value(wanted, 1);
        value('i32', 2);
        return out.push(`br_if ${depthOf}`, ...(wanted ? ['drop'] : []));
      }
      if (kind === 10) return call(depth, null);
      value(type, 2);
      return out.push('drop');
    }
    // A br_table ends a block, so statements stand in one that is closed and opened again behind it.
    function statements(count, depth) {
      out.push('block');
      labels.unshift(null);
      for (let n = pick(count) + 1; n > 0; n--) statement(depth);
      labels.shift();
      out.push('end');
    }
    statements(6, 4);
    if (results.length) value(results[0], 3);
    return {
      params: params.join(' '),
      results: results.join(' '),
      locals: locals.slice(params.length).join(' '),
      code: out.join('\n'),
    };
  }
  return buildModule({
    imports: [{ params: 'i32 f64', results: 'i32', name: 'outside' }],
    functions: signatures.map(body),
    globals,
    memory: 1,
    table: Array.from({ length: 6 }, (_, n) => n + 1),
  });
}
