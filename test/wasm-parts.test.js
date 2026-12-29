// The graphs of a WebAssembly module, the hashes in it, the comparison of two builds, and one function that runs alone.
// test/data/hashes.c is our own code; its three modules were made with clang 23 and -O0, -O2 and -Os.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { compareModules } from '../src/wasm-compare.js';
import { readBody } from '../src/wasm-body.js';
import { callsOf, flowOf, unusedIn } from '../src/wasm-graph.js';
import { knownIn, Memory } from '../src/wasm-known.js';
import { readModule } from '../src/wasm-module.js';
import { FUEL, openModule } from '../src/wasm-rewrite.js';
import { runFunction, valueFor } from '../src/wasm-run.js';
import { inThread } from '../src/wasm-worker.js';
import { inputFor } from '../src/wasm-check.js';
import { assemble, buildModule, randomModule } from './wasm-build.js';

const bytesOf = (name) => fs.readFileSync(new URL(`data/${name}`, import.meta.url));
const hashes = (how) => readModule(bytesOf(`hashes-${how}.wasm`));
const module = (about) => readModule(buildModule(about));
const nameIn = (m, name) => [...m.names.functions].find(([, n]) => n === name)?.[0];

test('the blocks of a function and the ways between them', () => {
  const code = `block
      block
        block
          local.get 0
          br_table 0 1 2
        end
        i32.const 10; return
      end
      local.get 0; i32.const 1; i32.sub; local.set 0
    end
    loop
      local.get 0
      if
        local.get 0; i32.const 1; i32.sub; local.set 0
        br 1
      else
        unreachable
      end
    end
    i32.const 7`;
  const m = module({ functions: [{ params: 'i32', results: 'i32', code }] });
  const { blocks, dead } = flowOf(m, m.functions[0]);
  const numbers = new Map(blocks.map((b, n) => [b.from, n]));
  const ways = blocks.map((b) => b.next.map((w) => `${w.when ?? ''}>${numbers.get(w.to) ?? w.to}`).join(' '));
  // The if goes on behind itself only from its first part, which jumps away.
  assert.deepEqual(ways, ['0>1 1>2 other>3', '>end', '>3', '>4', 'true>5 false>6', '>4', '']);
  assert.equal(dead, 1, 'the last number');
});

test('every step a program really takes is a way in its graph', () => {
  const MARK = -12345.5;
  let taken = 0;
  const ways = new Set();
  const all = new Set();
  for (let seed = 0; seed < 150; seed++) {
    const m = readModule(randomModule(seed));
    const graphs = new Map(m.functions.filter((f) => !f.import).map((f) => [f.index, flowOf(m, f).blocks]));
    for (const [index, blocks] of graphs) for (const b of blocks) for (const w of b.next) all.add(`${seed} ${index} ${b.from} ${w.to}`); // prettier-ignore
    const mark = (at) => assemble(`i32.const ${at}; f64.const ${MARK}; call 0; drop`);
    const more = (f) => new Map(graphs.get(f.index).map((b) => [b.from, mark(b.from)]));
    const seen = [];
    const outside = (at, sign) => (sign === MARK ? seen.push(at) : 0);
    const marked = new WebAssembly.Module(openModule(m, { pages: 4, more }));
    const { exports } = new WebAssembly.Instance(marked, { env: { outside } });
    for (const [index, blocks] of graphs) {
      const inside = new Map(blocks.map((b) => [b.from, b]));
      for (let n = 0; n < 6; n++) {
        seen.length = 0;
        exports[FUEL].value = 3000;
        try {
          exports[`f${index}`](...m.functions[index].params.map((t, i) => inputFor(t, seed * 100 + n * 10 + i)));
        } catch (e) {
          if (!(e instanceof WebAssembly.RuntimeError || e instanceof RangeError)) throw e;
        }
        // Calls of other functions stand in between. What calls itself cannot be told apart, so it is left out.
        const own = seen.filter((at) => inside.has(at));
        assert.equal(own[0], blocks[0].from);
        if (reaches(callsOf(m), index)) continue;
        for (let k = 1; k < own.length; k++) {
          assert.ok(
            inside.get(own[k - 1]).next.some((w) => w.to === own[k]),
            `${seed} ${index}: ${own[k - 1]} to ${own[k]}`,
          );
          ways.add(`${seed} ${index} ${own[k - 1]} ${own[k]}`);
          taken++;
        }
      }
    }
  }
  assert.ok(taken > 1000, `${taken} steps`);
  assert.ok(ways.size > 500 && [...ways].every((w) => all.has(w)), `${ways.size} of ${all.size} ways`);
});
// Whether a function can call itself, also through others and through a table.
function reaches({ calls, indirect }, start) {
  const seen = new Set();
  const open = [start];
  while (open.length) {
    const n = open.pop();
    for (const to of [...calls[n].keys(), ...indirect[n].flatMap((i) => i.possible)]) {
      if (to === start) return true;
      if (!seen.has(to)) open.push(to);
      seen.add(to);
    }
  }
  return false;
}

test('who calls whom, also through a table', () => {
  const m = module({
    imports: [{ name: 'log', params: 'i32' }],
    functions: [
      { params: 'i32', results: 'i32', code: 'local.get 0; call 0; local.get 0; call 0; i32.const 5; local.get 0; call_indirect 2', name: 'main' }, // prettier-ignore
      { params: 'i32', results: 'i32', code: 'local.get 0' },
      { params: 'i32', results: 'i32', code: 'i32.const 3' },
      { params: 'i64', code: '' },
      { code: 'i32.const 1; call 0' },
    ],
    table: [2, 4],
  });
  const about = callsOf(m);
  assert.deepEqual([...about.calls[1]].map(([n, at]) => [n, at.length]), [[0, 2]]); // prettier-ignore
  assert.deepEqual([...about.callers[0]], [1, 5]);
  // Function 3 has the same signature but is in no table, function 4 is in it with another one.
  assert.deepEqual(about.indirect[1].map((i) => [i.signature, i.possible]), [['(i32) -> i32', [2]]]); // prettier-ignore
  assert.deepEqual(unusedIn(m, about), [3, 4, 5]);
  assert.equal(about.tables[0].isKnown, true);
});

test('hashes in compiled code are named, whatever the compiler made of them', () => {
  const expected = ['CRC-32', 'FNV-1a', 'MurmurHash3, 32 bit', 'MurmurHash3, final mix', 'SHA-1', 'SplitMix64', 'TEA', 'mulberry32']; // prettier-ignore
  const names = (m) => {
    const { algorithms, tables } = knownIn(m);
    const of = new Map([...algorithms, ...tables].map((a) => [a.name.replace(/, polynomial .*| table$| or FNV-1|, 32 bit$/g, (s) => (s === ', 32 bit' && a.name.startsWith('Murmur') ? s : '')), a])); // prettier-ignore
    return { of, list: [...of.keys()].sort() };
  };
  for (const how of ['O2', 'Os']) {
    const { of, list } = names(hashes(how));
    assert.deepEqual(list, expected, how);
    for (const a of of.values()) {
      const isTable = a.address !== undefined;
      // All signs are there, but nothing was run that could be compared.
      assert.deepEqual(
        [a.sure, a.missing ?? [], a.changed],
        [isTable ? 'strong' : 'likely', [], []],
        `${how} ${a.name}`,
      );
      if (!isTable) assert.match(a.notCompared[0], /no recorded run/);
    }
  }
  const { of, list } = names(hashes('O0'));
  assert.ok(
    expected.every((name) => list.includes(name) || name === 'FNV-1a'),
    list.join(),
  );
  // Without optimisation turning around is a function of its own, and the signs are spread over several.
  const turns = ['turn by 1', 'turn by 5', 'turn by 30'];
  assert.deepEqual([of.get('SHA-1').sure, of.get('SHA-1').missing], ['likely', turns]);
  const m = hashes('O2');
  const nothing = nameIn(m, 'nothing');
  assert.ok(!knownIn(m).algorithms.some((a) => a.function === nothing));
});

test('a changed constant is named in a module', () => {
  const bytes = bytesOf('hashes-Os.wasm');
  // 0xca62c1d6 as the compiler wrote it: a signed number of 32 bits in parts of seven.
  const at = bytes.indexOf(Buffer.from([0xd6, 0x83, 0x8b, 0xd3, 0x7c]));
  assert.ok(at > 0);
  bytes[at] ^= 1;
  const sha1 = knownIn(readModule(bytes)).algorithms.find((a) => a.name === 'SHA-1');
  assert.equal(sha1.sure, 'likely');
  assert.deepEqual(sha1.changed, [{ expected: '0xca62c1d6', is: '0xca62c1d7' }]);
});

test('texts, tables and libraries in the memory of a module', () => {
  const crc = Array.from({ length: 256 }, (_, n) => {
    let v = n;
    for (let k = 0; k < 8; k++) v = v & 1 ? (v >>> 1) ^ 0xedb88320 : v >>> 1;
    return v;
  });
  const table = Buffer.from(Uint32Array.from(crc).buffer);
  const other = Buffer.from(table);
  other[4 * 200] ^= 1;
  const text = 'hello world\0/home/ada/.cargo/registry/src/index.crates.io-6f17d22bba15001f/sha2-0.10.8/src/lib.rs\0';
  const functions = [{ results: 'i32', code: 'i32.const 5000; i32.load' }];
  const data = [[64, Buffer.from(text)], [5000, table], [7000, other]]; // prettier-ignore
  const m = module({ functions, memory: 1, data });
  const { tables, libraries } = knownIn(m);
  const [good, changed] = tables;
  assert.deepEqual([good.name, good.sure, good.address, good.functions], ['CRC-32 table', 'strong', 5000, [0]]);
  assert.deepEqual([changed.sure, changed.address, changed.changed.map((c) => c.entry)], ['likely', 7000, [200]]);
  assert.deepEqual(libraries.map((l) => [l.name, l.version]), [['sha2', '0.10.8']]); // prettier-ignore
  const memory = new Memory(m);
  assert.equal(memory.textAt(64), 'hello world');
  assert.equal(memory.textAt(66), null, 'in the middle of a word');
  assert.equal(memory.textAt(4), null);
});

test('two builds: what is the same, what moved, what changed and what is new', () => {
  const work = (n, more = '') => ({
    params: 'i32',
    results: 'i32',
    code: `local.get 0; i32.const ${n}; i32.mul; i32.const 7; i32.xor; i32.const 3; i32.shl; i32.const ${n + 1}; i32.sub; local.get 0; i32.add; i32.const 5; i32.rotl ${more}`,
  });
  const reads = (address) => ({
    params: 'i32',
    results: 'i32',
    code: `local.get 0; i32.const 1; i32.shl; i32.const ${address}; i32.add; i32.load8_u; local.get 0; i32.xor; i32.const 9; i32.mul`,
  });
  const small = { results: 'i32', code: 'i32.const 1' };
  const a = module({ memory: 1, functions: [work(10), work(20), reads(2000), work(30), small, work(40)] });
  const longer = work(30, '; i32.const 4; i32.shr_u');
  const b = module({ memory: 1, functions: [work(50, '; i32.const 1; i32.add; i32.popcnt'), work(20), work(10), reads(3000), longer] }); // prettier-ignore
  const { pairs, removed, added } = compareModules(a, b);
  const states = Object.fromEntries(pairs.map((p) => [`${p.from}>${p.to}`, p.state]));
  assert.equal(states['0>2'], 'same');
  assert.equal(states['1>1'], 'same');
  assert.equal(states['2>3'], 'moved');
  assert.equal(states['3>4'], 'changed');
  assert.ok(removed.includes(4), 'the small one is gone');
  assert.equal(pairs.length + removed.length, 6);
  assert.equal(pairs.length + added.length, 5);
  // The same module has no difference.
  const same = compareModules(a, a);
  assert.ok(same.pairs.length === 6 && same.pairs.every((p) => p.from === p.to && p.state === 'same'));
});

test('functions of a real build are found again without their names', () => {
  const [a, b] = ['O2', 'Os'].map(hashes);
  const names = [a, b].map((m) => m.names.functions);
  for (const m of [a, b]) Object.assign(m, { names: {}, exports: [] });
  const { pairs } = compareModules(a, b);
  assert.ok(pairs.length >= 6, `${pairs.length} pairs`);
  for (const p of pairs) assert.equal(names[0].get(p.from), names[1].get(p.to));
});

test('no changed byte of a real module is called the same', () => {
  const bytes = bytesOf('hashes-O2.wasm');
  const a = readModule(bytes);
  const change = (at, by) => {
    const copy = Uint8Array.from(bytes);
    copy[at] ^= by;
    return copy;
  };
  let count = 0;
  const wrong = [];
  for (const f of a.functions.filter((x) => !x.import)) {
    const starts = new Map(readBody(a, f).map((i) => [i.at, i]));
    for (let at = f.at; at < f.end; at += 5) {
      const copy = change(at, 1 + (at % 3));
      if (!WebAssembly.validate(copy)) continue;
      const pair = compareModules(a, readModule(copy)).pairs.find((p) => p.from === f.index);
      count++;
      // The alignment behind a load says how fast it can be, and changes nothing.
      const isAlignment = /load|store/.test(starts.get(at - 1)?.op);
      if (pair?.state === 'same' && pair.to === f.index && !isAlignment) wrong.push(`${f.index} at ${at}`);
    }
  }
  assert.ok(count > 100, `${count}`);
  assert.deepEqual(wrong, []);

  // In the data: always counted, and told of the functions that name the place.
  const [part] = new Memory(a).parts;
  for (const n of [0, 5, part.bytes.length - 1]) {
    const { memory, pairs } = compareModules(a, readModule(change(part.at + n, 1)));
    assert.deepEqual([memory.bytes, memory.ranges], [1, [[part.from + n, part.from + n + 1]]]);
    const names = pairs.filter((p) => p.data.length).map((p) => a.names.functions.get(p.from));
    assert.ok(names.length > 0 && pairs.filter((p) => p.data.length).every((p) => p.state === 'changed'));
  }
});

test('what a function reads and calls is told, and what nobody can know', () => {
  const add = 'i32.add; local.get 0; i32.const 3; i32.mul; i32.const 9; i32.sub';
  const reads = (place) => `local.get 0; i32.const ${place}; ${add}; i32.load`;
  const use = (more) => ({ params: 'i32', results: 'i32', code: `local.get 0; ${more}; ${add}` });
  const make = (place, bytes, stack, table) =>
    module({
      memory: 1,
      globals: [['i32', `${stack}`]],
      data: [[place, bytes]],
      table,
      functions: [
        { params: 'i32', results: 'i32', name: 'reads', code: reads(place) },
        { ...use('global.get 0'), name: 'stack' },
        { ...use('i32.const 77; i32.xor; i32.const 5'), name: 'other' },
      ],
    });
  const a = make(2048, [1, 2, 3], 60000, [0, 2]);
  const states = (b) => compareModules(a, b).pairs.map((p) => p.state);
  assert.deepEqual(states(make(2048, [1, 2, 3], 60000, [0, 2])), ['same', 'same', 'same']);
  assert.deepEqual(states(make(4096, [1, 2, 3], 60000, [0, 2])), ['moved', 'same', 'same']);
  assert.deepEqual(states(make(2048, [1, 7, 3], 60000, [0, 2])), ['changed', 'same', 'same']);
  // Where data moved, nobody knows where a table ends, so other bytes are told and prove nothing.
  const both = compareModules(a, make(4096, [1, 7, 3], 60000, [0, 2])).pairs[0];
  assert.deepEqual([both.state, both.data], ['unclear', [{ was: 2048, now: 4096, bytes: 1 }]]);
  // One function alone uses this global, and it begins somewhere else now.
  assert.deepEqual(states(make(2048, [1, 2, 3], 61000, [0, 2])), ['same', 'unclear', 'same']);
  const { tables } = compareModules(a, make(2048, [1, 2, 3], 60000, [1, 2]));
  assert.deepEqual(tables, { places: 2, others: 1, isKnown: true });
});

const TEXT = Buffer.from('123456789');
test('one function alone gives what its algorithm gives', () => {
  for (const how of ['O0', 'O2', 'Os']) {
    const m = hashes(how);
    const run = (name, args, more) => runFunction(m, { calls: [{ index: nameIn(m, name), args }], writes: [{ at: '5000', bytes: TEXT }], ...more }); // prettier-ignore
    assert.equal(run('crc32', ['5000', '9']).value >>> 0, 0xcbf43926);
    assert.equal(run('fnv', ['5000', '9']).value >>> 0, 0xbb86b11c);
    // SHA-1 of "abc": the start values from one call, the block in memory, the result in what changed.
    const block = Buffer.alloc(64);
    block.write('abc\x80', 'latin1');
    block[63] = 24;
    const r = runFunction(m, {
      calls: [{ index: nameIn(m, 'sha1_init'), args: ['0x6000'] }, { index: nameIn(m, 'sha1_block'), args: ['0x6000', '5000'] }], // prettier-ignore
      writes: [{ at: '5000', bytes: block }],
    });
    const [digest] = r.memory[0].changes.filter((c) => c.from === 0x6000);
    const words = Array.from({ length: 5 }, (_, n) =>
      digest.after
        .readUInt32LE(n * 4)
        .toString(16)
        .padStart(8, '0'),
    );
    assert.equal(words.join(''), 'a9993e364706816aba3e25717850c26c9cd0d89d');
  }
});

test('a run is cut off from the outside and has an end', async () => {
  const m = module({
    imports: [{ name: 'now', results: 'i32' }, { name: 'send', params: 'i32 i64' }], // prettier-ignore
    functions: [
      { results: 'i32', code: 'call 0; i64.const 9; call 1; call 0', name: 'ask' },
      { code: 'loop; br 0; end', name: 'forever' },
      { code: 'call 4', name: 'deep' },
      { params: 'i32', results: 'i32', code: 'local.get 0; i32.load', name: 'read' },
      { params: 'i32', results: 'i32', code: 'local.get 0; memory.grow', name: 'grow' },
      { code: 'i32.const 6; global.set 0', name: 'global' },
      { params: 'i32', results: 'i32', code: 'i32.const 4096; local.get 0; i32.add', name: 'malloc' },
    ],
    globals: [['i32', 5]],
    memory: 1,
    start: 7,
  });
  const run = (index, args = [], more) => runFunction(m, { calls: [{ index, args }], steps: 1000, pages: 10, ...more });
  const asked = run(2, [], { answers: { 'env.now': ['5'] } });
  assert.equal(asked.value, 5);
  assert.deepEqual(asked.outside.map((c) => [c.name, c.args]), [['env.now', []], ['env.send', [5, 9n]], ['env.now', []]]); // prettier-ignore
  assert.equal(run(2).value, 0, 'nothing chosen is 0');
  assert.throws(() => run(2, [], { answers: { 'env.nov': ['5'] } }), /imports no function env\.nov/);
  assert.equal(run(3).cut, 'steps');
  assert.equal(run(4, [], { steps: 1e8 }).cut, 'depth');
  // The trap is where the load stands in the module that was given, not in the one with the counter.
  const load = m.functions[5].at + 2;
  const trap = run(5, ['70000']);
  assert.match(trap.trap, /out of bounds/);
  assert.deepEqual(trap.stack, [{ function: 5, at: load }]);
  assert.equal(run(6, ['9']).value, 1);
  assert.equal(run(6, ['10']).value, -1, 'no more than 10 pages');
  assert.throws(() => run(6, ['1'], { pages: 0 }), /limit is 0/);
  assert.deepEqual(run(7).globals, [{ index: 0, before: 5, after: 6 }]);
  // A call before, and its result as an address.
  const later = runFunction(m, { calls: [{ index: 8, args: ['16'] }, { index: 5, args: ['$1'] }], writes: [{ at: '$1', bytes: Buffer.from([1, 2, 0, 0]) }] }); // prettier-ignore
  assert.equal(later.value, 513);
  // The clock ends what the counter lets go on, and nobody waits for it.
  const begin = Date.now();
  await assert.rejects(inThread('run', m.bytes, { calls: [{ index: 3, args: [] }], steps: 2 ** 31 - 1 }, 1), /ended/);
  assert.ok(Date.now() - begin < 5000);
});

test('a number that does not fit is refused', () => {
  assert.equal(valueFor('i32', '0xffffffff'), -1);
  assert.equal(valueFor('i64', '-1'), -1n);
  assert.equal(valueFor('i64', '0xffffffffffffffff'), -1n);
  assert.equal(valueFor('f64', '-0.5'), -0.5);
  for (const [type, text] of [['i32', '4294967296'], ['i32', '1.5'], ['i32', ''], ['f64', 'x'], ['f64', ''], ['v128', '1']]) assert.throws(() => valueFor(type, text), Error, `${type} ${text}`); // prettier-ignore
});
