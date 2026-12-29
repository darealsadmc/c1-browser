// Code that was cut into blocks behind a state has to come back as loops and branches, with the same results.
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { asFunctions, CHOOSE, flattened, HOLD, PROGRAMS, WRITE } from '../bench/flattened.js';
import { deobfuscate } from '../src/deobfuscate.js';
import { textOfBlocks } from '../src/flat-text.js';

const NOT_RUN =
  'flattened loops were opened from the text alone: the code was not run to see that it does the same (check_readable does that)';

const results = (code, inputs) => {
  const context = vm.createContext({});
  vm.runInContext(code, context);
  return inputs.map((x) => vm.runInContext(`run(${x})`, context));
};
const flat = (text) => text.replace(/\s+/g, ' ').trim();

for (const [name, program] of Object.entries(PROGRAMS)) {
  const known = results(program.source, program.inputs);
  for (const choose of Object.keys(CHOOSE)) {
    test(`${name} comes back, blocks chosen by ${choose}`, async () => {
      for (const hold of Object.keys(HOLD)) {
        for (const write of Object.keys(WRITE)) {
          if (write === 'mixed' && !HOLD[hold].mix) continue;
          for (const isGuarded of [false, true]) {
            const kind = [hold, write, isGuarded].join();
            const before = flattened(program, { choose, hold, write, isGuarded });
            assert.deepEqual(results(before, program.inputs), known, `the sample itself, ${kind}`);
            const { code, counts, notes } = await deobfuscate(before);
            assert.equal(counts.unflattened, 1, kind);
            assert.doesNotMatch(code, /switch|\b(s|t|now|s_at)\b/, `nothing is left of the state, ${kind}`);
            assert.deepEqual(notes, [NOT_RUN], kind);
            assert.deepEqual(results(code, program.inputs), known, kind);
          }
        }
      }
    });
  }
  test(`${name} comes back from a list of functions`, async () => {
    const { code, counts } = await deobfuscate(asFunctions(program));
    assert.equal(counts.unflattened, 1);
    assert.deepEqual(results(code, program.inputs), known);
  });
}

test('the loop reads as it was written', async () => {
  const { code } = await deobfuscate(
    flattened(PROGRAMS.sort, { choose: 'switch', hold: 'variable', write: 'constant' }),
  );
  const body = `while (true) { out += 'a';
    if (x < 0) { out += 'b'; x = -x; if (x > 50) { return out + 'far'; } }
    else { out += 'c'; if (x % 2) { out += 'd'; } }
    out += x; i++; if (!(i < 3)) { return out; } x = x - 4; }`;
  assert.ok(flat(code).includes(flat(body)), code);
});

// The shape of a real one: a chain of ==, one test against the parameter that the state begins with.
const START = `const run = (function () {
  function f(start, n) {
    let s = 0, state = start;
    while (state != 9)
      if (state == start) state = 2;
      else if (state == 7) s += n--, state = 2;
      else { if (state == 4) return s; state == 2 && (state = n > 0 ? 7 : 4); }
  }
  return (n) => f(5, n);
})();`;
test('a state that begins with a parameter, when all calls give the same number', async () => {
  const { code, counts } = await deobfuscate(START);
  assert.equal(counts.unflattened, 1);
  assert.match(flat(code), /while \(n > 0\) \{ s \+= n--; \} return s;/);
  assert.doesNotMatch(code, /state/);
  assert.deepEqual(results(code, [0, 3, 50]), [0, 6, 1275]);
});
test('several functions in one, chosen by the number they begin with', async () => {
  const source = `const run = (function () {
    const f = function (at, n, log, s) {
      s = at;
      for (; s != 40; ) {
        if (s == 11) log.push('add', n), s = 40;
        else if (s == at) s = at == 5 ? 11 : 12;
        else if (s == 12) { log.push('delete', n); s = n > 2 ? 11 : 40; }
        else if (s == 13) log.push('never');
      }
      return log;
    };
    return (n) => { const log = []; f(5, n, log); f.call(null, 31, n + 1, log); return f(5, n, log).join(); };
  })();`;
  const { code, counts, notes } = await deobfuscate(source);
  assert.equal(counts.unflattened, 1);
  assert.match(code, /at === (5|31)/);
  assert.doesNotMatch(code, /never|\bs [=!]/);
  assert.match(notes.join(), /1 statements? .*no state leads to/);
  assert.ok(notes.includes(NOT_RUN));
  assert.deepEqual(results(code, [0, 1, 2, 7]), results(source, [0, 1, 2, 7]));
});

const LOOP = (more) => `while (s !== 9) switch (s) { case 1: out += 'a'; s = 2; break; case 2: out += 'b'; ${more} break; default: out += 'c'; s = 9; }`; // prettier-ignore
const STAY = {
  'the state comes from a call': `function run(x) { let out = '', s = 1; ${LOOP('s = Math.max(x, 3);')} return out; }`,
  'the state begins with something unknown': `function run(x) { let out = '', s = x; ${LOOP('s = 5;')} return out; }`,
  'a function changes the state': `function run(x) { let out = '', s = 1; const set = () => (s = 5); ${LOOP('set();')} return out; }`, // prettier-ignore
  'the state is read behind the loop': `function run(x) { let out = '', s = 1; ${LOOP('s = x ? 5 : 9;')} return out + s; }`,
  'an error handler reads the state': `function run(x) { let out = '', s = 1; try { ${LOOP('if (x) null.a; s = 5;')} } catch { return out + s; } return out; }`, // prettier-ignore
  'a closure keeps a variable of each round': `function run(x) { let out = '', s = 1; const all = [];
    while (s < 5) { switch (s) { case 1: { let k = x; all.push(() => k); s = 2; break; } case 2: s = x > 1 ? 3 : 4; break; case 3: x--; s = 1; break; case 4: out += 'd'; s = 5; } }
    return out + all.map((f) => f()); }`,
  'an ordinary loop counts': `function run(x) { let out = ''; for (let s = 0; s < 40; s++) { if (s % 7 === x) out += s; else out += '.'; } return out; }`, // prettier-ignore
  'an ordinary loop with few rounds': `function run(x) { let out = ''; for (let s = 0; s < 4; s++) { if (s == 0) out += x; else out += '.'; } return out; }`,
  'an ordinary loop that counts in its body': `function run(x) { let out = '', s = 0; while (s < 3) { if (s === 1) out += x; s++; } return out; }`,
  'a loop that only switches between two ways': `function run(x) { let out = '', s = 5; while (s > 0) { if (s & 1) out += x; else out += '.'; s--; } return out; }`,
  'a loop of a parser reads its input': `function run(x) { const t = 'a1b' + x; let out = '', s = 0, i = 0;
    while (i < t.length) { switch (s) { case 0: if (t[i] === '1') s = 1; out += t[i++]; break; default: s = 0; i++; } } return out; }`,
};
for (const [why, source] of Object.entries(STAY)) {
  test(`stays as it is: ${why}`, async () => {
    const { code, counts } = await deobfuscate(source);
    assert.equal(counts.unflattened, undefined, code);
    assert.deepEqual(results(code, [0, 1, 2, 3]), results(source, [0, 1, 2, 3]));
  });
}

test('names that are taken, labels and jumps further out stay right', async () => {
  const source = `function run(x) {
    let out = '';
    L1: for (let k = 0; k < 4; k++) {
      let s = 1;
      my: while (true) {
        switch (s) {
          case 1: out += k; s = k === x ? 2 : 3; continue;
          case 2: out += 'skip'; continue L1;
          case 3: for (const q of [1, 2]) { if (q === 2) break; out += q; } s = 4; break;
          case 4: if (k > 2) break L1; s = 5; continue my;
          case 5: break my;
        }
      }
      out += ';';
    }
    return out;
  }`;
  const { code, counts } = await deobfuscate(source);
  assert.equal(counts.unflattened, 1, code);
  assert.deepEqual(results(code, [0, 1, 3, 9]), results(source, [0, 1, 3, 9]));
});

// Each has to come back with nothing left of the state, whatever stands beside it.
const BESIDE = {
  'other variables in the head of the loop': `for (let i = x, s = 1, t = i * 2; s !== 9; ) switch (s) { case 1: out += i--; s = i > 0 ? 1 : 2; break; case 2: out += t; s = 9; }`,
  'other work in the head of the loop': `var i, s; for (i = x, s = 1, out += 'begin'; s !== 9; ) switch (s) { case 1: out += i--; s = i > 0 ? 1 : 2; break; case 2: s = 9; }`,
  'other work before the loop': `var i, s; i = x, s = 1, out += 'begin'; while (s !== 9) switch (s) { case 1: out += i--; s = i > 0 ? 1 : 2; break; case 2: s = 9; }`,
  'a change of the state inside of a declaration': `var s = 1; while (s !== 9) switch (s) { case 1: var a = 1, b = (s = 2, x + a), c = b; break; case 2: out += a + b + c; s = 9; }`,
  'a change of the state inside of an assignment and a result': `var s = 1, a; while (true) { if (s == 1) a = (s = 2, x * 2); else if (s == 2) { if (a > 2) return s = 3, out + a; s = 4; } else if (s == 4) return out + 'small'; }`,
  'blocks chosen by conditions that are expressions': `var s = 1; while (s != 9) s == 1 ? (out += 'a', s = x > 1 ? 2 : 3) : s == 2 ? (out += 'b', s = 3) : (s == 3 && (out += 'c'), s = 9);`,
  'conditions that do something, and lead to one block': `var s = 1; while (s != 9) { if (s == 1) s = (x += 2) > 3 ? 2 : 2; else if (s == 2) { out += x; s = 9; } }`,
  'a change of the state in the middle of an expression': `var s = 1, o = {}, f = (...a) => a.join('-'); while (s != 9) { if (s == 1) out += f(x, (s = 2, x + 1), s); else if (s == 2) o.p = (s = 3, f(x)); else if (s == 3) { out += [o.p, (s = 9, x)] + (0, f)(s); } }`,
  'the next state behind other work': `var s = 1; while (s != 9) { if (s == 1) s = (out += 'a', x > 1 ? 2 : 9); else if (s == 2) { out += 'b'; s = 9; } }`,
  'a state that is calculated from a condition': `var s = 1; while (s != 9) { if (s == 1) s = 2 + (x > 1) * 3; else if (s == 2) { out += 'low'; s = !x && 9 || 5; } else if (s == 5) { out += 'high'; s = 9; } }`,
};
for (const [name, loop] of Object.entries(BESIDE)) {
  test(`comes back with ${name}`, async () => {
    const source = `function run(x) { let out = ''; ${loop} return out; }`;
    const { code, counts } = await deobfuscate(source);
    assert.equal(counts.unflattened, 1, code);
    assert.doesNotMatch(code, /\bs\b/);
    assert.deepEqual(results(code, [0, 1, 2, 5]), results(source, [0, 1, 2, 5]), code);
  });
}
test('a parameter that only holds the state, whoever calls the function', async () => {
  const source = `function run(x, s) { let out = ''; for (s = 5; s != 9; ) { if (s == 5) { out += 'a'; s = x ? 7 : 9; } else if (s == 7) { x--; s = 5; } } return out; }`; // prettier-ignore
  const { code, counts, notes } = await deobfuscate(source);
  assert.equal(counts.unflattened, 1);
  assert.deepEqual(notes, [NOT_RUN]);
  assert.deepEqual(results(code, [0, 3]), ['a', 'aaaa']);
});
test('a variable of the loop that is read after it keeps the loop as it was', async () => {
  const source = `function run(x) { var s = 1; while (s != 9) { var c = s; if (c == 1) { x += 1; s = 2; } else if (c == 2) { x += 3; s = 9; } } return x + c; }`; // prettier-ignore
  const { code, notes } = await deobfuscate(source);
  assert.deepEqual(notes, []); // Not only taken back by the guard
  assert.deepEqual(results(code, [0, 5]), results(source, [0, 5]), code);
});
test('beginnings that are not known keep the loop as it was', async () => {
  const source = `const run = (function () {
    function f(at, n) { let out = '';
      for (let s = at, i = n; s != 9; ) { if (s == 1) { out += 'a' + i; s = 2; } else if (s == 2) { out += 'b'; s = 9; } else if (s == 3) { out += 'c'; s = 1; } else s = 9; }
      return out; }
    return (x) => f(1, x) + f(x, x);
  })();`;
  const { code, counts } = await deobfuscate(source);
  assert.equal(counts.partly_unflattened, 1, code);
  assert.match(code, /at === 1/);
  assert.match(code, /other_beginnings: for/);
  assert.deepEqual(results(code, [1, 2, 3, 4]), results(source, [1, 2, 3, 4]));
});
test('eval in the function can see the state, eval elsewhere cannot', async () => {
  const loop = LOOP('s = x ? 5 : 9;');
  const own = await deobfuscate(`function run(x) { let out = '', s = 1; eval('1'); ${loop} return out; }`);
  assert.equal(own.counts.unflattened, undefined);
  const source = `eval('1'); function run(x) { let out = '', s = 1; ${loop} return out; }`;
  const other = await deobfuscate(source);
  assert.equal(other.counts.unflattened, 1);
  assert.deepEqual(results(other.code, [0, 1]), results(source, [0, 1]));
});

// Any graph of blocks, also with jumps into the middle of a loop, for which a part of the loop is written twice.
test('random blocks give the same result, and all are opened', async () => {
  let seed = Number(process.env.C1_SEED ?? 7);
  const pick = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const kinds = [Object.keys(CHOOSE), Object.keys(HOLD), Object.keys(WRITE)];
  const inputs = [0, 1, 5, 12];
  const open = { made: 0, stayed: 0 };
  for (let round = 0; round < 250; round++) {
    const names = Array.from({ length: 3 + pick(7) }, (_, n) => `b${n}`);
    const to = () => names[pick(names.length)];
    const blocks = Object.fromEntries(
      names.map((name, n) => {
        const test = `(x = (x * 5 + ${1 + pick(9)}) & 1023) % ${2 + pick(3)} === 0`;
        const end = pick(6) === 0 ? { back: 'out' } : pick(3) ? [test, to(), to()] : to();
        return [name, [`out += "${n}"; if (out.length > 60) return out;`, end]];
      }),
    );
    const [choose, hold, write] = kinds.map((list) => list[pick(list.length)]);
    if (write === 'mixed' && !HOLD[hold].mix) continue;
    // Where no block goes on to another, nothing writes a state.
    if (Object.values(blocks).every(([, end]) => end.back)) continue;
    const source = flattened({ params: 'x', locals: 'out = ""', entry: 'b0', blocks }, { choose, hold, write });
    const { code, counts } = await deobfuscate(source);
    open.made++;
    if (!counts.unflattened) open.stayed++;
    assert.deepEqual(results(code, inputs), results(source, inputs), `${source}\n${code}`);
  }
  assert.ok(open.made > 200);
  assert.equal(open.stayed, 0);
});

// Two blocks that go to each other, and the beginning goes to either.
const ENTERED_TWICE = (large = '') => ({
  a: ['', ['x % 2', 'b', 'c']],
  b: [`out += 'b'; x += 3; ${large}`, ['x > 20', 'end', 'c']],
  c: [`out += 'c'; x += 4; ${large}`, 'b'],
  end: ["out += '!';", { back: 'out' }],
});
test('a loop with two entries has one of its blocks twice', async () => {
  const about = { params: 'x', locals: "out = ''", entry: 'a', blocks: ENTERED_TWICE() };
  const source = flattened(about, { choose: 'switch', hold: 'variable', write: 'constant' });
  const { code, counts } = await deobfuscate(source);
  assert.equal(counts.unflattened, 1);
  assert.deepEqual(results(code, [0, 1, 7, 40]), results(source, [0, 1, 7, 40]));
  assert.equal(code.match(/out \+= '[bc]'/g).length, 3, code);
});

test('too many copies are not made', () => {
  // Every block goes to every other, so each loop inside of a loop has several entries again.
  const ids = Array.from({ length: 24 }, (_, n) => `b${n}`);
  const toAny = (n) => ids.slice(1).reduce((no, id, k) => ({ test: ['js', `x === ${n * 100 + k}`, true], yes: { go: id }, no }), { back: '0' }); // prettier-ignore
  const blocks = new Map(ids.map((id, n) => [id, { id, body: [`f(${n});${' '.repeat(3000)}`], end: toAny(n) }]));
  assert.equal(textOfBlocks(blocks, 'b0', new Set()), null);
});
