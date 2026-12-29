// The readable form of WebAssembly functions: what it looks like, that every byte has its line, and above all that it
// does what the module does when it is run. The official tests of WebAssembly are in wasm-spec.test.js.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readBody } from '../src/wasm-body.js';
import { checkReadable } from '../src/wasm-check.js';
import { readModule } from '../src/wasm-module.js';
import { ReadableModule, textOf } from '../src/wasm-readable.js';
import { buildModule, randomModule } from './wasm-build.js';

const FNV = {
  params: 'i32 i32',
  results: 'i32',
  locals: 'i32',
  name: 'fnv1a',
  code: `i32.const 0x811c9dc5; local.set 2
    block
      local.get 1; i32.eqz; br_if 0
      loop
        local.get 2; local.get 0; i32.load8_u; i32.xor; i32.const 0x01000193; i32.mul; local.set 2
        local.get 0; i32.const 1; i32.add; local.set 0
        local.get 1; i32.const 1; i32.sub; local.tee 1; br_if 0
      end
    end
    local.get 2`,
};
const module = (about) => readModule(buildModule(about));
const print = (m, index) => textOf(new ReadableModule(m).read(m.functions[index]).lines);
const agrees = (m, options) => {
  const { functions, wrong } = checkReadable(m, options);
  assert.deepEqual(wrong, []);
  return functions;
};

test('a hash reads like the loop that somebody wrote', () => {
  const m = module({ memory: 1, functions: [FNV] });
  assert.equal(
    print(m, 0),
    `function fnv1a(p0, p1) {
  let v2 = 0x811c9dc5 | 0;
  while (p1) {
    v2 = Math.imul(v2 ^ load8_u(p0), 0x1000193);
    p0 = p0 + 1 | 0;
    p1 = p1 - 1 | 0;
  }
  return v2;
}`,
  );
  assert.equal(agrees(m, { inputs: 12 }).same, 1);
});

// Each of these was wrong once, or is easy to get wrong.
const HARD = {
  'an offset that does not wrap around': { params: 'i32', results: 'i32', code: 'local.get 0; i32.load offset=72' },
  'a value that waits while a block runs': {
    params: 'i32 i32',
    results: 'i32',
    code: `local.get 0
      block; local.get 1; br_if 0; i32.const 5; local.set 0; block; local.get 1; br_if 0; end; end
      local.get 0; i32.sub`,
  },
  'the index of a call that is calculated last': {
    results: 'i32',
    code: 'i32.const 1; call 2; i32.const 2; call 2; i32.const 1; i32.and; call_indirect 2',
  },
  'a sum that is compared without sign': {
    params: 'i32 i32',
    results: 'i32',
    code: 'local.get 0; local.get 1; i32.add; i32.const 5; i32.lt_u',
  },
  'a product larger than 2^53': {
    params: 'i32 i32',
    results: 'i32',
    code: 'local.get 0; local.get 1; i32.mul; i32.const 7; i32.shr_u',
  },
  'zero with a minus': { results: 'i32', code: 'f32.const -0; i32.reinterpret_f32' },
  'a rest with a minus': {
    params: 'i32',
    results: 'f64',
    code: 'local.get 0; i32.const 4; i32.rem_s; f64.convert_i32_s',
  },
  'a large number rounded once': {
    params: 'i64',
    results: 'f32',
    code: 'local.get 0; i64.const 0x7fffff4000000001; i64.xor; f32.convert_i64_s',
  },
  'both values of a select': {
    params: 'i32 i32',
    results: 'i32',
    code: 'local.get 0; i32.load; i32.const 3; local.get 1; select',
  },
  'two variables that change places': {
    params: 'i32 i32',
    results: 'i32',
    code: 'local.get 0; local.get 1; local.set 0; local.set 1; local.get 0; i32.const 10; i32.mul; local.get 1; i32.sub',
  },
};
test('order, signs and rounding are those of the module', async (t) => {
  for (const [name, f] of Object.entries(HARD)) {
    await t.test(name, () => {
      const next = {
        params: 'i32',
        results: 'i32',
        code: 'global.get 0; i32.const 3; i32.mul; local.get 0; i32.add; global.set 0; global.get 0',
      };
      const m = module({ memory: 1, globals: [['i32', 1]], functions: [{ code: 'nop' }, f, next], table: [2, 2] });
      assert.equal(agrees(m, { inputs: 40 }).same, 3);
    });
  }
});

test('random programs do the same as in the engine', () => {
  let ways = 0;
  for (let seed = 0; seed < 60; seed++) {
    const m = readModule(randomModule(seed));
    const { functions, wrong, ways: seen } = checkReadable(m, { inputs: 6, fuel: 3000 });
    assert.deepEqual(wrong, [], `seed ${seed}`);
    assert.equal(functions.notReadable, 0);
    ways += seen.reached.size;
  }
  assert.ok(ways > 300, `only ${ways} ways through the code were reached`);
});

test('the comparison finds a mistake', () => {
  const m = module({ memory: 1, functions: [FNV] });
  const readable = new ReadableModule(m, { counted: true });
  const script = readable.script().replace('0x1000193', '0x1000195');
  readable.script = () => script;
  const { functions, wrong } = checkReadable(m, { readable, inputs: 12 });
  assert.equal(functions.wrong, 1);
  assert.match(wrong[0].why, /^the module: -?\d+, readable: -?\d+$/);
});

test('every instruction is in a line, or said to do nothing', () => {
  for (let seed = 0; seed < 40; seed++) {
    const m = readModule(randomModule(seed));
    const readable = new ReadableModule(m);
    for (const f of m.functions.filter((x) => !x.import)) {
      const { lines, lifted } = readable.read(f);
      const known = new Set([...lines.flatMap((l) => l.at), ...lifted.skipped, ...lifted.framing]);
      const lost = readBody(m, f).filter((i) => !known.has(i.at));
      assert.deepEqual(lost, [], `seed ${seed}, function ${f.index}`);
    }
  }
});

test('names of a module cannot be code', () => {
  const evil = 'x(){}; process.exit(1); //\n*/';
  const m = module({ functions: [{ code: 'nop' }, { code: 'call 0' }], names: { 0: evil, 1: 'return' } });
  assert.equal(print(m, 1), 'function return_2() {\n  x_process_exit_1();\n}');
});

test('what has no readable form is refused by name', () => {
  const m = module({ functions: [{ code: 'ref.null 0; drop' }, { code: 'throw 0' }] });
  assert.deepEqual(new ReadableModule(m).read(m.functions[1]), {
    why: `Exceptions at byte 0x${m.functions[1].at.toString(16)}`,
  });
});
