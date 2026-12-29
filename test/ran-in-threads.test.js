// Code that ran in a page and in its frames is counted together: what ran in none of them has to be told as never run.
import assert from 'node:assert/strict';
import inspector from 'node:inspector/promises';
import test from 'node:test';
import vm from 'node:vm';
import { Code, packCoverage, START } from '../src/coverage.js';

let made = 0; // Every thread has a file name of its own, so that V8 does not give older counts with it.
// Runs the text once in a page of its own for every value of K, and gives what V8 counted, as one session.
async function counted(text, values) {
  const session = new inspector.Session();
  session.connect();
  for (const [method, given] of START) await session.post(method, given);
  const names = values.map((K) => {
    const filename = `thread-${++made}.js`;
    new vm.Script(text, { filename }).runInContext(vm.createContext({ K }));
    return filename;
  });
  const { result } = await session.post('Profiler.takePreciseCoverage');
  session.disconnect();
  const packed = names.flatMap((name) => packCoverage(result.filter((r) => r.url === name), () => 'text')); // prettier-ignore
  const store = {
    all: () => [{ id: 1, hash: 'text' }],
    get: (hash) => Buffer.from(hash === 'text' ? text : JSON.stringify(packed)),
  };
  return new Code(store, { id: 1, config: JSON.stringify({ functions: 'counts' }) });
}
async function neverRan(text, values, limit) {
  const code = await counted(text, values);
  const f = code
    .functions(1, { show: 'all' })
    .functions.find((one) => one.offset === text.indexOf('function f(') && one.size < text.length);
  const { never_ran: never } = await code.read(1, f.function, { raw: true, limit });
  return never.map(({ offset, size }) => text.slice(offset, offset + size));
}

const nested = 'function f(k) { if (k > 1) { a = 1; if (k > 5) { b = 2; } } }\nf(K);';

test('a part inside of another one is told when one page ran', async () => {
  assert.deepEqual(await neverRan(nested, [3]), ['{ b = 2; }']);
  assert.deepEqual(await neverRan(nested, [3, 1]), ['{ b = 2; }']);
});

test('also when the page that ran less came first', async () => {
  assert.deepEqual(await neverRan(nested, [1, 3]), ['{ b = 2; }']);
  const sizeOf = async (values) => (await counted(nested, values)).list({}).scripts[0].ran_length;
  const sizes = [await sizeOf([1, 3]), await sizeOf([3, 1])];
  assert.equal(sizes[0], sizes[1], 'the order of the pages changes nothing');
});

test('more than 30 parts are all shown, or the rest is told', async () => {
  const branches = Array.from({ length: 40 }, (_, n) => `if (k === ${n + 9}) { a = ${n}; }`).join(' ');
  const text = `function f(k) { ${branches} }\nf(K);`;
  const code = await counted(text, [1]);
  const f = code.functions(1, { show: 'all' }).functions.find((one) => one.offset === 0 && one.size < text.length);
  assert.equal(f.parts_never_run, 40);
  const { never_ran: never, ...rest } = await code.read(1, f.function, { raw: true });
  assert.ok(never.length === 40 || /\b(10|40)\b/.test(JSON.stringify({ ...rest, data: 0 })), `${never.length} of 40`);
});

// Which statements ran is written down by the program itself, in as many pages as it runs in.
test('random programs in three pages: every statement is told as it was', async () => {
  let seed = 7;
  const below = (n) => (seed = (seed * 48271) % 2147483647) % n;
  let statements = 0;
  const block = (depth) =>
    Array.from({ length: 1 + below(3) }, () => {
      const own = `ran.add(${statements++});`;
      if (depth > 3 || below(2)) return own;
      const other = below(2) ? ` else { ${block(depth + 1)} }` : '';
      return `${own} if ((K * ${1 + below(9)}) % 7 > ${below(7)}) { ${block(depth + 1)} }${other}`;
    }).join(' ');
  for (let round = 0; round < 60; round++) {
    statements = 0;
    const text = `var ran = globalThis.ran ??= new Set(); function f() { ${block(0)} }\nf();`;
    const values = [below(50), below(50), below(50)];
    const ran = new Set();
    for (const K of values) {
      const page = vm.createContext({ K });
      new vm.Script(text, { filename: 'plain.js' }).runInContext(page);
      for (const n of page.ran) ran.add(n);
    }
    const never = (await neverRan(text, values, 500)).join('\n');
    for (let n = 0; n < statements; n++)
      assert.equal(never.includes(`ran.add(${n});`), !ran.has(n), `statement ${n} with ${values}: ${text}`);
  }
});
