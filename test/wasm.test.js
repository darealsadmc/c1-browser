// Calls between JavaScript and WASM in a real browser, with a module put together by hand. Skipped where there is no
// build of ours.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { launchQuiet } from '../src/browser.js';
import { importRecording } from '../src/import.js';
import { Store } from '../src/store.js';

const OURS = process.env.C1_BROWSER ?? 'C:\\src\\c1\\browser\\brave.exe',
  skip = !fs.existsSync(OURS) && 'needs our own browser build';
const AWAY = ['--window-position=-32000,-32000', '--disable-features=CalculateNativeWinOcclusion'];
const MANY = 100000;

// Just enough of the WASM binary format. Every number here fits in one byte unless `leb` writes it.
const [I32, I64, F64] = [0x7f, 0x7e, 0x7c];
const leb = (n) => {
  const out = [];
  do {
    out.push((n & 127) | (n > 127 ? 128 : 0));
    n >>>= 7;
  } while (n);
  return out;
};
const list = (items) => [...leb(items.length), ...items.flat()];
const word = (text) => list([...Buffer.from(text)]);
const section = (id, items) => {
  const body = list(items);
  return [id, ...leb(body.length), ...body];
};
const local = (n) => [0x20, n],
  call = (n) => [0x10, n];
function moduleBytes() {
  const types = [
    [[I32, I32], [I32]],
    [[I64], [I64]],
    [[F64], [F64]],
    [[], []],
    [[I32], [I32]],
    [[I32, I32], []],
  ];
  const [PAIR, LONG, REAL, NOTHING, ONE, SAY] = types.keys();
  const imports = [
    ['env', 'log', SAY],
    ['env', 'fail', NOTHING],
    ['env', 'tick', ONE],
    ['env', 'big', LONG],
    ['env', 'pair', PAIR],
    ['math', 'sin', REAL],
  ];
  const [LOG, FAIL, TICK, BIG, PAIRED, SIN] = imports.keys();
  const add = [...local(0), ...local(1), 0x6a];
  // i = 0; do { tick(i); i++ } while (i < n); return i
  const loop = [
    0x03,
    0x40,
    ...local(1),
    ...call(TICK),
    0x1a,
    ...local(1),
    0x41,
    1,
    0x6a,
    0x22,
    1,
    ...local(0),
    0x48,
    0x0d,
    0,
    0x0b,
    ...local(1),
  ];
  const functions = [
    ['add', PAIR, add],
    ['hot', PAIR, add],
    ['twice', REAL, [...local(0), ...local(0), 0xa0]],
    ['long', LONG, [...local(0), ...call(BIG)]],
    ['say', SAY, [...local(0), ...local(1), ...call(LOG)]],
    ['fails', NOTHING, call(FAIL)],
    ['loop', ONE, loop, [[1, I32]]],
    ['indirect', PAIR, [...local(0), ...local(1), 0x41, 1, 0x11, PAIR, 0]],
    ['sine', REAL, [...local(0), ...call(SIN)]],
  ];
  const first = imports.length;
  return Buffer.from([
    0,
    0x61,
    0x73,
    0x6d,
    1,
    0,
    0,
    0,
    ...section(
      1,
      types.map(([from, to]) => [0x60, ...list(from), ...list(to)]),
    ),
    ...section(
      2,
      imports.map(([module, name, type]) => [...word(module), ...word(name), 0, type]),
    ),
    ...section(
      3,
      functions.map(([, type]) => [type]),
    ),
    ...section(4, [[0x70, 0, 2]]),
    ...section(5, [[0, 1]]),
    ...section(7, [
      ...functions.map(([name], n) => [...word(name), 0, first + n]),
      [...word('table'), 1, 0],
      [...word('memory'), 2, 0],
    ]),
    ...section(9, [[0, 0x41, 0, 0x0b, ...list([[first], [PAIRED]])]]),
    ...section(
      10,
      functions.map(([, , code, locals = []]) => {
        const body = [...list(locals), ...code, 0x0b];
        return [...leb(body.length), ...body];
      }),
    ),
    ...section(11, [[0, 0x41, 0x80, 0x08, 0x0b, ...word('hello')]]), // At 1024
  ]);
}

// What the page does; returns what a page can see. It also runs in Node, which shows that the module itself is right.
function visit(bytes, many) {
  let ticks = 0;
  const env = {
    log() {},
    tick(i) {
      ticks++;
      return i;
    },
    big: (n) => n + 1n,
    pair: function (a, b) {
      return a + b;
    }.bind(null),
    fail: function thrower() {
      throw new Error('on purpose');
    },
  };
  const { exports: x } = new WebAssembly.Instance(new WebAssembly.Module(bytes), { env, math: { sin: Math.sin } });
  const caught = (f) => {
    try {
      return f();
    } catch (e) {
      return `${e.name}: ${e.stack}`;
    }
  };
  function hotLoop() {
    let n = 0;
    for (let i = 0; i < many; i++) n = x.hot(i, 1);
    return n;
  }
  const facts = {
    sum: x.add(1, 2),
    twice: x.twice(0.1),
    long: String(x.long(2n ** 62n)),
    negative: String(x.long(-5n)),
    sine: x.sine(1) === Math.sin(1),
    fromTable: x.table.get(0)(3, 4),
    indirect: x.indirect(5, 6),
    hot: hotLoop(),
    loop: x.loop(many),
    ticks,
    stack: caught(() => x.fails()),
    wrong: caught(() => x.long(1)),
    text: String(x.add),
    name: x.add.name,
    length: x.add.length,
    own: Object.getOwnPropertyNames(x.add),
    proto: Object.getPrototypeOf(x.add) === Function.prototype,
    same: x.table.get(0) === x.add,
    call: x.add.call(null, 7, 8),
    few: x.add(1),
    kind: Object.prototype.toString.call(x.add),
  };
  x.say(1024, 5);
  x.say(65534, 5); // Reaches past the end of the memory
  x.memory.grow(1);
  x.say(65535, 5);
  return facts;
}

test('the module and the page work', () => {
  const facts = visit(moduleBytes(), MANY);
  assert.deepEqual(
    [
      facts.sum,
      facts.twice,
      facts.long,
      facts.negative,
      facts.sine,
      facts.fromTable,
      facts.indirect,
      facts.hot,
      facts.loop,
      facts.ticks,
    ],
    [3, 0.2, String(2n ** 62n + 1n), '-4', true, 7, 11, MANY, MANY, MANY],
  );
  assert.match(facts.stack, /on purpose[^]*thrower[^]*wasm/);
  assert.match(facts.wrong, /^TypeError/);
});

async function browse(t, record) {
  const pages = {
    '/': ['text/html', '<!doctype html><title>w</title><link rel=icon href="data:,"><script src="/a.js"></script>'],
    '/a.js': [
      'text/javascript',
      `${visit}\nfetch('/m.wasm').then(r => r.arrayBuffer()).then(b => fetch('/facts', { method: 'POST', body: JSON.stringify(visit(b, ${MANY})) }));`,
    ],
    '/m.wasm': ['application/wasm', moduleBytes()],
  };
  const seen = Promise.withResolvers();
  const site = http.createServer((q, r) => {
    const chunks = [];
    q.on('data', (c) => chunks.push(c)).on('end', () => {
      const [type, body] = pages[q.url] ?? ['text/plain', 'ok'];
      r.writeHead(200, { 'content-type': type });
      r.end(body);
      if (q.url === '/facts') seen.resolve(JSON.parse(Buffer.concat(chunks).toString()));
    });
  });
  await new Promise((ok) => site.listen(0, '127.0.0.1', ok));
  t.after(() => {
    site.close();
    site.closeAllConnections();
  });
  const home = `http://127.0.0.1:${site.address().port}`,
    browser = launchQuiet(`${home}/`, { record, args: AWAY });
  try {
    const late = new Promise((_, no) => setTimeout(no, 30000, new Error('the page did not finish')).unref());
    const facts = await Promise.race([seen.promise, late]);
    await new Promise((r) => setTimeout(r, 2500)); // Exact counts are written about a second later.
    return { home, facts };
  } finally {
    await browser.close();
  }
}

test(
  'every call into and out of WASM is recorded, and the page sees no difference',
  { skip, timeout: 120000 },
  async (t) => {
    const before = process.env.C1_BROWSER;
    process.env.C1_BROWSER = OURS;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-test-')),
      store = new Store(dir),
      file = path.join(dir, 'wasm.c1rec');
    t.after(() => {
      if (before === undefined) delete process.env.C1_BROWSER;
      else process.env.C1_BROWSER = before;
      store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    });
    const plain = await browse(t),
      recorded = await browse(t, file);
    const facts = ({ home, facts: f }) => JSON.parse(JSON.stringify(f).replaceAll(home, 'HOME'));
    assert.deepEqual(facts(recorded), facts(plain));

    const id = importRecording(store, [file]),
      calls = store
        .all('SELECT data FROM events WHERE instance=?', id)
        .map((e) => JSON.parse(e.data))
        .filter((e) => e.kind === 'wasm');
    const of = (how, name) => {
      const l = calls.filter((c) => c.how === how && c.name === name);
      assert.ok(l.length, `${how} ${name}`);
      return l;
    };
    const into = (name) => of('called into', name),
      out = (name) => of('called out of', name),
      total = (l) => Math.max(...l.map((c) => c.total));
    const values = (l) => l.filter((c) => c.args).map((c) => [c.args.join(), c.value]);

    assert.equal(total(into('hot')), MANY, 'calls from optimised JavaScript');
    assert.equal(total(out('env.tick')), MANY, 'calls from a loop in WASM');
    assert.equal(total(into('loop')), 1);
    assert.ok(into('hot').length < 1100 && out('env.tick').length < 1100, 'a loop does not fill the recording');
    assert.deepEqual(
      values(into('add')),
      [
        ['1,2', '3'],
        ['3,4', '7'],
        ['7,8', '15'],
        ['1,0', '1'],
      ],
      'also through the table',
    );
    assert.deepEqual(values(out('env.pair')), [['5,6', '11']], 'a bound function, called through the table');
    assert.deepEqual(values(into('twice')), [['0.1', '0.2']]);
    assert.deepEqual(values(out('math.sin')), [['1', String(Math.sin(1))]], 'V8 would do this one itself');
    assert.deepEqual(
      values(into('long')),
      [
        [`${2n ** 62n}n`, `${2n ** 62n + 1n}n`],
        ['-5n', '-4n'],
      ],
      'a call that failed before it reached WASM is none',
    );

    const [failed] = out('env.fail'),
      [fails] = into('fails');
    assert.deepEqual([failed.threw, failed.value, fails.threw, fails.value], [true, undefined, true, undefined]);
    assert.match(failed.who.url, /^wasm:/);
    assert.match(fails.who.url, /\/a\.js$/);
    assert.ok(
      failed.why.some((w) => w.who?.fn === 'visit'),
      'the JavaScript behind the WASM is known',
    );

    const said = out('env.log');
    assert.deepEqual(
      said.map((c) => c.args.join()),
      ['1024,5', '65534,5', '65535,5'],
    );
    assert.deepEqual(said[0].memory, { guess: true, argument: 1, size: 5, text: 'hello' });
    assert.equal(said[1].memory, undefined);
    assert.equal(said[2].memory.size, 5);

    assert.equal(new Set(calls.map((c) => c.module)).size, 1);
    assert.ok(calls.every((c) => c.page));
    assert.ok(
      calls.every((c) => c.who || !c.args),
      'only a bare count has no caller',
    );
    const gaps = store.all('SELECT detail FROM gaps WHERE instance=?', id).filter((g) => !/no end/.test(g.detail));
    assert.deepEqual(gaps, []);
  },
);
