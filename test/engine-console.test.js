// The console in our own browser build: everything a page writes is in the recording, and the page finds no sign of it:
// none of its code runs that would not run anyway, and nothing takes longer that it could measure. Needs an engine with
// the record `Console`.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { launch, testBuild } from '../src/browser.js';
import { valueOf } from '../src/console-lines.js';
import { readRecording } from '../src/recording.js';
import { Session } from '../src/session.js';

const skip = !fs.existsSync(testBuild()) && 'our browser build is not on this computer';
const DONE = "const done = (told) => fetch('/done', { method: 'POST', body: JSON.stringify(told ?? null) });";

/** Opens `/` of these pages and waits until one of them says that it is done. */
async function visit(t, pages, { record = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-console-'));
  const file = path.join(dir, 'run.c1rec');
  const done = Promise.withResolvers();
  const site = http.createServer(async (q, r) => {
    const body = pages[q.url] ?? '';
    r.setHeader('content-type', q.url.endsWith('.js') ? 'text/javascript' : 'text/html');
    if (q.url === '/done') {
      const parts = [];
      for await (const part of q) parts.push(part);
      done.resolve(JSON.parse(Buffer.concat(parts)));
    }
    r.end(body);
  });
  await new Promise((ok) => site.listen(0, '127.0.0.1', ok));
  site.unref();
  t.after(() => {
    site.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  const browser = await launch({ headless: true, record: record && file });
  const home = `http://127.0.0.1:${site.address().port}`;
  let told;
  try {
    await browser.cdp.send('Target.createTarget', { url: `${home}/` });
    const late = AbortSignal.timeout(40_000);
    late.onabort = () => done.reject(new Error('the page did not finish'));
    told = await done.promise;
    await new Promise((ok) => setTimeout(ok, 1500)); // Numbers of what was only counted come about once a second
  } finally {
    await browser.close();
  }
  if (!record) return { told };
  const bytes = fs.readFileSync(file);
  const session = new Session();
  session.feed(bytes);
  session.end();
  const { records, problems } = readRecording(bytes);
  assert.deepEqual(problems, []);
  const lines = session.items.filter((i) => i.kind === 'console' && !i.world);
  return { told, home, lines, records: records.filter((r) => r.kind === 'Console') };
}
const page = (script) => `<!doctype html><title>t</title><link rel=icon href="data:,"><body><script>${script}</script>`;

test('every function of the console is recorded with its line, in the page, a frame and a worker', { skip, timeout: 90_000 }, async (t) => {
  const { lines, home } = await visit(t, {
    '/': page(`${DONE}
console.log('a', 1, true, null, undefined);
console.info('b'); console.debug('c'); console.warn('d'); console.error('e');
console.table([1]); console.dir({ x: 1 }); console.trace('f');
console.assert(1, 'holds'); console.assert(0, 'does not');
console.group('g'); console.log('inside'); console.groupEnd();
console.count(); console.count(); console.time('t'); console.timeEnd('t');
document.body.append(Object.assign(document.createElement('iframe'), { src: '/frame' }));
const w = new Worker('/w.js'); w.onmessage = () => setTimeout(done, 300);`),
    '/frame': page("console.log('from the frame')"),
    '/w.js': "console.log('from the worker'); postMessage(0);",
  });
  const by = Object.groupBy(lines, (i) => (i.who?.url.startsWith(home) ? i.who.url.slice(home.length) : 'nowhere'));
  const said = (list) => list.map((i) => [i.name, i.value]);
  const own = said(by['/']);
  assert.match(own.at(-1)[1], /^t: [\d.]+ ms$/);
  assert.deepEqual(own.slice(0, -1), [
    ['log', 'a 1 true null undefined'],
    ['info', 'b'],
    ['debug', 'c'],
    ['warn', 'd'],
    ['error', 'e'],
    ['table', '[1]'],
    ['dir', '{x: 1}'],
    ['trace', 'f'],
    ['assert', 'Assertion failed: does not'],
    ['group', 'g'],
    ['log', 'inside'],
    ['count', 'default: 1'],
    ['count', 'default: 2'],
    ['time', 't: started'],
  ]);
  assert.equal(by['/'][0].who.line, 2);
  assert.equal(by['/'].find((i) => i.value === 'inside').indent, 1);
  assert.deepEqual(said(by['/frame']), [['log', 'from the frame']]);
  assert.deepEqual(said(by['/w.js']), [['log', 'from the worker']]);
}); // prettier-ignore

test('errors and rejections that nobody caught are recorded, and what was done about them', { skip, timeout: 90_000 }, async (t) => {
  const { lines } = await visit(t, {
    '/': page(`${DONE}
addEventListener('error', (e) => { if (e.message.includes('quiet')) e.preventDefault(); });
setTimeout(function first() { throw new TypeError('loud') });
setTimeout(() => { throw new Error('quiet') });
setTimeout(() => { throw 'a text' });
Promise.reject(new Error('left alone'));
const late = Promise.reject('late'); setTimeout(() => late.catch(() => {}), 200);
Promise.reject('looked after').catch(() => {});
const w = new Worker('/w.js'); w.onerror = () => {};
setTimeout(done, 600);`),
    '/w.js': "throw new Error('in a worker')",
  });
  const find = (text) => lines.filter((i) => i.value.includes(text));
  assert.deepEqual(lines.map((i) => i.level), lines.map(() => 'error')); // prettier-ignore
  const [loud] = find('loud');
  assert.match(loud.value, /^Uncaught TypeError: loud/);
  assert.deepEqual([loud.name, loud.who.line, !!loud.isPrevented], ['uncaught', 3, false]);
  assert.equal(find('quiet')[0].isPrevented, true);
  assert.equal(find('a text')[0].who.line, 5, 'a value without a stack has the place where it was thrown');
  assert.equal(find('left alone')[0].name, 'rejected');
  assert.equal(find('late')[0].isHandled, true);
  assert.equal(find('looked after').length, 0);
  assert.equal(find('in a worker').length, 1, 'once, and not again by the page that made it');
}); // prettier-ignore

test(
  'an error has the calls that led to it',
  { skip, timeout: 90_000, todo: '#673, needs an engine build' },
  async (t) => {
    const script = `${DONE} setTimeout(function first() { throw new TypeError('loud') }); setTimeout(done, 300);`;
    const { lines } = await visit(t, { '/': page(script) });
    assert.match(lines[0].value, /^Uncaught TypeError: loud\n {4}at first /);
  },
);

test(
  'bytes are recorded with what is in them',
  { skip, timeout: 90_000, todo: '#674, needs an engine build' },
  async (t) => {
    const { lines } = await visit(t, { '/': page(`${DONE} console.log(new Uint8Array([1, 2, 255])); done();`) });
    assert.equal(lines[0].value, 'Uint8Array(3) 0102ff');
  },
);

// Every way known to us in which an object can have script of the page run when somebody looks at it.
const TRAPS = `
const ran = [];
const trap = (name) => function () { ran.push(name); return 'x'; };
const all = {};
for (const key of ['toString', 'valueOf', 'toJSON', 'inspect', 'then', 'constructor', 'id', 'name', 'message', 'stack', 'length', 'size'])
  Object.defineProperty(all, key, { get: trap('get ' + key), enumerable: true, configurable: true });
for (const key of ['toPrimitive', 'toStringTag', 'iterator', 'asyncIterator', 'species', 'hasInstance', 'unscopables'])
  Object.defineProperty(all, Symbol[key], { get: trap('get @@' + key), enumerable: true, configurable: true });
const called = { toString: trap('toString'), valueOf: trap('valueOf'), toJSON: trap('toJSON'), [Symbol.toPrimitive]: trap('toPrimitive') };
const handler = {};
for (const name of Object.getOwnPropertyNames(Reflect))
  handler[name] = function (...given) { ran.push('proxy ' + name); return Reflect[name](...given); };
const proxied = (target) => new Proxy(target, handler);
class Own extends Array { static get [Symbol.species]() { ran.push('species'); return Array; } get [Symbol.toStringTag]() { ran.push('tag'); return 'x'; } }
const error = new Error('e');
for (const key of ['stack', 'message', 'name', 'cause']) Object.defineProperty(error, key, { get: trap('error ' + key), configurable: true });
const errorOfClass = new (class extends Error { get name() { ran.push('name of class'); return 'x'; } get message() { ran.push('message of class'); return 'y'; } })();
const made = function () {};
for (const key of ['name', 'toString', 'length']) Object.defineProperty(made, key, { get: trap('function ' + key), configurable: true });
const date = new Date(0); date.toISOString = trap('toISOString'); date.valueOf = trap('date valueOf'); date.getTime = trap('getTime');
const expression = /a/g;
for (const key of ['source', 'flags', 'lastIndex']) if (key !== 'lastIndex') Object.defineProperty(expression, key, { get: trap('regexp ' + key) });
const map = new Map([[called, all]]); map.forEach = map.entries = map[Symbol.iterator] = trap('map'); Object.defineProperty(map, 'size', { get: trap('map size') });
const bytes = new Uint8Array(4); Object.defineProperty(bytes, 'length', { get: trap('bytes length') }); Object.defineProperty(bytes, 'buffer', { get: trap('bytes buffer') });
const promise = Promise.resolve(all); Object.defineProperty(promise, 'then', { get: trap('promise then') });
const element = document.createElement('p');
for (const key of ['id', 'className', 'nodeName', 'localName', 'outerHTML', 'attributes']) Object.defineProperty(element, key, { get: trap('element ' + key) });
const boxed = Object.assign(new String('s'), { toString: trap('boxed toString'), valueOf: trap('boxed valueOf') });
const list = [1, 2]; Object.defineProperty(list, 0, { get: trap('index') });
const inherits = Object.create(proxied({}));
const below = Object.create(all);
const THINGS = { all, called, proxied: proxied({ a: 1 }), proxiedFunction: proxied(made), proxiedArray: proxied([1]), own: new Own(1, 2), error, errorOfClass,
  made, date, expression, map, bytes, promise, element, boxed, list, inherits, below, deep: { a: { b: [all, called, proxied({})] } },
  set: new Set([all, proxied({})]), plot: [proxied(date), proxied(error)] };
for (const name of ['Object', 'Array', 'Error', 'Function', 'Date', 'RegExp', 'Map', 'Set', 'Promise', 'Symbol', 'String', 'Number'])
  for (const key of ['toString', 'valueOf']) {
    const before = globalThis[name].prototype[key];
    if (Object.hasOwn(globalThis[name].prototype, key)) globalThis[name].prototype[key] = function () { ran.push(name + '.prototype.' + key); return before.call(this); };
  }
Error.prepareStackTrace = (e, frames) => { ran.push('prepareStackTrace'); return 'x'; };
`;
// Without a %s in front, for which the standard itself runs toString.
const LOGGED = `
for (const method of ['log', 'info', 'debug', 'warn', 'error', 'dir', 'dirxml', 'table', 'trace', 'group', 'groupCollapsed', 'groupEnd'])
  for (const thing of Object.values(THINGS)) { console[method](thing); console[method]('text', thing, [thing]); }
for (const thing of Object.values(THINGS)) console.assert(false, thing);
`;
test('no code of the page runs because something is recorded', { skip, timeout: 90_000 }, async (t) => {
  const thrown = `
const logged = ran.splice(0);
// The traps do hear of it when somebody looks in a usual way.
for (const thing of Object.values(THINGS)) try { String(thing); JSON.stringify(thing); } catch {}
const armed = ran.splice(0).length;
addEventListener('error', () => {});
for (const thing of Object.values(THINGS)) { setTimeout(() => { throw thing }); Promise.reject(thing); }
setTimeout(() => done({ logged, armed, ran, things: Object.keys(THINGS).length }), 800);`;
  const pages = { '/': page(`${DONE}\n${TRAPS}\n${LOGGED}\n${thrown}`) };
  const plain = await visit(t, pages, { record: false });
  const { told, lines, records } = await visit(t, pages);
  // Every Brave makes a text of what is logged, and some code of the page runs for that. The recording adds nothing.
  assert.deepEqual(told, plain.told);
  assert.ok(told.armed > 20, `${told.armed} traps`);
  assert.ok(told.things > 15);
  // So that the test is no proof of an empty recording.
  assert.ok(lines.length > 100, `${lines.length} lines`);
  const previews = records.flatMap((r) => r.fields.arguments ?? []).filter((a) => a.kind === 'preview');
  const forms = new Set(previews.map((a) => valueOf(a.value, a.kind).k));
  for (const form of ['object', 'proxy', 'error', 'function', 'date', 'map', 'node', 'array'])
    assert.ok(forms.has(form), `${form} in ${[...forms]}`);
  assert.ok(previews.some((a) => a.value.includes('"getter"')), 'getters are named'); // prettier-ignore
});

test('what the page does by itself stays: %s and %d convert once', { skip, timeout: 90_000 }, async (t) => {
  const script = `${DONE}
let n = 0; const o = { toString() { n++; return 'mine' }, valueOf() { n++; return 7 } };
console.log('%s %d', o, 5); console.log(o); done(n);`;
  const plain = await visit(t, { '/': page(script) }, { record: false });
  const { told } = await visit(t, { '/': page(script) });
  assert.equal(told, plain.told);
});

// A page compares two functions, as known scripts do that want to know whether developer tools are open, and a large
// value with a small one.
const ROUNDS = 7;
const TIMED = `${DONE}
const median = (list) => list.toSorted((a, b) => a - b)[list.length >> 1];
const large = Array.from({ length: 2000 }, (_, n) => Object.fromEntries(Array.from({ length: 50 }, (_, k) => ['k' + k, n * k])));
let rope = ''; for (let n = 0; n < 2e4; n++) rope += 'some text ' + n;
const time = (act, times) => { const began = performance.now(); for (let n = 0; n < times; n++) act(n); return performance.now() - began; };
const ROUNDS = ${ROUNDS};
const many = (act, times) => median(Array.from({ length: ROUNDS }, () => time(act, times)));
console.log('first'); console.table([1]);
const told = {
  table: many(() => console.table(large), 50), log: many(() => console.log(large), 50),
  small: many((n) => console.log({ n }), 50), rope: many(() => console.log(rope), 50),
  flood: time((n) => console.log('line', n), 100000), again: time(() => console.log('the same'), 100000),
  errors: many(() => console.error(new Error('e')), 50),
};
setTimeout(() => done(told), 1500);`;
test('a page that looks at the clock sees nothing that it can use', { skip, timeout: 180_000 }, async (t) => {
  // Other work runs on this computer. So both take turns, and the best time of each counts.
  const runs = { true: [], false: [] };
  for (const record of [false, true, true, false]) runs[record].push(await visit(t, { '/': page(TIMED) }, { record }));
  const least = (all, what) => Math.min(...all.map((one) => one.told[what]));
  const best = (all) => Object.fromEntries(Object.keys(all[0].told).map((what) => [what, least(all, what)]));
  const [plain, told] = [best(runs.false), best(runs.true)];
  for (const [what, ms] of Object.entries(told))
    t.diagnostic(`${what}: ${ms.toFixed(1)} ms, ${plain[what].toFixed(1)} without`);
  for (const what of ['table', 'log', 'small', 'rope', 'errors'])
    assert.ok(told[what] < plain[what] * 1.2 + 4, `${what}: ${told[what]} ms, ${plain[what]} without`);
  const apart = (one) => Math.abs(one.table - one.log);
  assert.ok(apart(told) < apart(plain) + 4 + plain.log / 5, 'table and log do not differ more than without');
  for (const what of ['flood', 'again'])
    assert.ok(told[what] < plain[what] * 1.5 + 40, `${what}: ${told[what]} ms, ${plain[what]} without`);
  // Nothing of it got lost without a word.
  const { lines } = runs.true[0];
  const of = (name) => lines.filter((i) => i.name === name);
  const all = of('log').reduce((sum, i) => sum + (i.left ?? i.count ?? 1), 0);
  assert.equal(all, 1 + ROUNDS * 50 * 3 + 100_000 + 100_000);
  assert.ok(of('log').some((i) => i.left), 'some were only counted'); // prettier-ignore
  const same = lines.filter((i) => i.value === 'the same');
  assert.ok(same.length < 100, `${same.length} lines for the same one`);
}); // prettier-ignore

test('the console itself looks as it always did', { skip, timeout: 90_000 }, async (t) => {
  const script = `${DONE}
const own = Object.getOwnPropertyNames(console).map((k) => {
  const d = Object.getOwnPropertyDescriptor(console, k); const f = d.value;
  return [k, typeof f, d.writable, d.enumerable, d.configurable, typeof f === 'function' && [f.name, f.length, Function.prototype.toString.call(f), Reflect.ownKeys(f).join()]];
});

const stack = (() => { try { null.x } catch (e) { return e.stack.split('\\n').length } })();
done({ own, tag: Object.prototype.toString.call(console), stack, answer: console.log('x') === undefined });`;
  const plain = await visit(t, { '/': page(script) }, { record: false });
  const { told } = await visit(t, { '/': page(script) });
  assert.deepEqual(told, plain.told);
});
