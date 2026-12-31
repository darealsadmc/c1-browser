// Following values from a reading to what leaves the computer, without a browser.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import zlib from 'node:zlib';
import { digests, md5 } from '../src/digests.js';
import { Flows, PACKING } from '../src/flows.js';
import { matches, parseRules, stopNames } from '../src/rules.js';
import { leaves } from '../src/unwrap.js';
import { compare, summary, Visits } from '../src/visits.js';

// A session as far as Flows needs one.
class Page {
  items = [];
  pages = new Map([['P', { url: 'https://www.shop.test/start' }]]);
  raws = new Map();
  bodies = new Map();
  #put(item) {
    item.id = this.items.push({ page: 'P', at: this.items.length * 10, stack: item.who ? [item.who] : [], ...item });
    this.items.at(-1).id = item.id;
    return item.id;
  }
  read(name, value, kind = typeof value) {
    const id = this.#put({ kind: 'take', group: 'Browser and device', how: 'read', name });
    this.raws.set(id, { value, kind });
    return id;
  }
  pack(name, value, args, fn = 'pack') {
    const id = this.#put({
      kind: 'take',
      group: PACKING,
      how: 'called',
      name,
      who: { url: 'https://a.test/x.js', fn },
    });
    this.raws.set(id, { value, kind: typeof value, args });
    return id;
  }
  send(url, upload = '', fn = 'send') {
    const id = this.#put({
      kind: 'send',
      url,
      done: true,
      took: 5,
      sent: upload.length,
      who: { url: 'https://a.test/x.js', fn },
    });
    this.bodies.set(id, { upload: Buffer.from(upload), body: Buffer.alloc(0) });
    return id;
  }
}
const names = (found) => found.holds.map((h) => `${h.name} > ${h.field}: ${h.how}`).sort();

test('digests are the ones everybody else computes', async () => {
  for (const text of ['', 'abc', 'x'.repeat(55), 'y'.repeat(56), 'z'.repeat(1000)])
    assert.equal(md5(Buffer.from(text)), crypto.createHash('md5').update(text).digest('hex'));
  const all = await digests(Buffer.from('hello'));
  assert.ok(all.some(([n, d]) => n === 'FNV-1a' && d === '4f9f2cab'));
  assert.ok(all.some(([n, d]) => n === 'SHA-256' && d === crypto.createHash('sha256').update('hello').digest('hex')));
  assert.ok(all.some(([n, d]) => n === 'CRC-32' && d === '3610a686'));
});

test('wrapped values are opened, and hostile ones do not break anything', () => {
  const inner = Buffer.from(JSON.stringify({ screen: { width: 1920 } })).toString('base64url');
  const all = leaves(`a=1&data=${encodeURIComponent(JSON.stringify({ p: inner }))}`);
  assert.ok(
    all.some((l) => l.at === 'data.p (base64).screen.width' && l.text === '1920'),
    JSON.stringify(all),
  );
  assert.ok(leaves('['.repeat(200000) + ']'.repeat(200000)).length >= 1);
  assert.ok(leaves(Array.from({ length: 20000 }, (_, i) => i)).length <= 5001);
});

test('a reading is found in the address, in a body and as a digest', async () => {
  const p = new Page();
  const agent = p.read('Navigator.userAgent', 'Mozilla/5.0 (Windows NT 10.0) Test');
  p.read('Screen.width', 1920);
  p.read('Navigator.hardwareConcurrency', 8);
  p.read('Navigator.webdriver', false);
  p.read('HTMLCanvasElement.toDataURL', `data:image/png;base64,${'A'.repeat(300)}`);
  const picture = crypto
    .createHash('md5')
    .update(`data:image/png;base64,${'A'.repeat(300)}`)
    .digest('hex');
  const to = p.send(
    'https://t.test/c?res=1920x1080&n=8&wd=false',
    JSON.stringify({ ua: 'Mozilla/5.0 (Windows NT 10.0) Test', hardwareConcurrency: 8, img: picture }),
  );
  const flows = new Flows(p);
  assert.deepEqual(names(await flows.of(to)), [
    'HTMLCanvasElement.toDataURL > body img: as MD5',
    'Navigator.hardwareConcurrency > body hardwareConcurrency: as it is',
    'Navigator.userAgent > body ua: as it is',
    'Screen.width > address res: inside a longer text',
  ]);
  assert.deepEqual((await flows.of(agent)).into, [{ to, field: 'body ua', how: 'as it is', sure: true }]);
  assert.deepEqual((await flows.left('P'))[0].names.length, 4);
});

test('a reading is found in a header the page set and in a cookie, not in what the browser writes itself', async () => {
  const p = new Page();
  const agent = 'Mozilla/5.0 (Windows NT 10.0) Test';
  const read = p.read('Navigator.userAgent', agent);
  p.read('Navigator.platform', 'Win32-late');
  const inner = Buffer.from(JSON.stringify({ ua: agent })).toString('base64');
  const sentHeaders = [
    ['User-Agent', agent],
    ['Sec-CH-UA', agent],
    ['X-Agent', agent],
    ['Cookie', `sid=${inner}; other=Win32-late`],
  ];
  const ask = (url) => {
    const id = p.send(url);
    Object.assign(p.items[id - 1], { sentHeaders });
    return id;
  };
  const to = ask('https://t.test/a');
  ask('https://t.test/b');
  const other = ask('https://u.test/c');
  const flows = new Flows(p);
  assert.deepEqual(names(await flows.of(to)), [
    'Navigator.platform > cookie other: as it is',
    'Navigator.userAgent > cookie sid (base64).ua: as it is',
    'Navigator.userAgent > header x-agent: as it is',
  ]);
  // A cookie goes along with every request, so it is one row for each host. A header is told each time.
  const { into } = await flows.of(read);
  assert.deepEqual(
    into.filter((i) => i.field.startsWith('cookie')).map((i) => [i.to, i.calls]),
    [
      [to, 2],
      [other, 1],
    ],
  );
  assert.equal(into.filter((i) => i.field === 'header x-agent').length, 3);
});

test('what is read after a request began is not in its headers', async () => {
  const p = new Page();
  const to = p.send('https://t.test/a');
  Object.assign(p.items[to - 1], { sentHeaders: [['X-Id', 'abcdef-123456']], took: 50 });
  p.read('Storage.getItem', 'abcdef-123456');
  assert.deepEqual(names(await new Flows(p).of(to)), []);
});

test('a value read again went to the same places, but not to those before it was read', async () => {
  const p = new Page();
  p.read('Navigator.userAgent', 'Something Long');
  const [early, again] = [
    p.send('https://t.test/early?a=Something+Long'),
    p.read('Navigator.userAgent', 'Something Long'),
  ];
  const late = p.send('https://t.test/late?a=Something+Long');
  const found = await new Flows(p).of(again);
  assert.deepEqual(
    found.into.map((i) => i.to),
    [late],
    `not ${early}`,
  );
});

test('a short value is only probably the same one', async () => {
  const p = new Page();
  p.read('Screen.width', 1920);
  p.read('Navigator.userAgent', 'Something Long');
  const { holds, total } = await new Flows(p).of(p.send('https://t.test/?w=1920&a=Something+Long'));
  assert.deepEqual(
    holds.map((h) => [h.name, h.sure]),
    [
      ['Screen.width', false],
      ['Navigator.userAgent', true],
    ],
  );
  assert.equal(total.holds, 2);
});

test('the address of the page itself is not a finding', async () => {
  const p = new Page();
  p.read(
    'CookieStore.getAll',
    '[{"name":"d","value":"www.shop.test"},{"name":"e","value":"https%3A%2F%2Fwww.shop.test%2Fstart"},{"name":"id","value":"q8c1-77aa-person"}]',
    'json',
  );
  const to = p.send('https://t.test/c?url=https%3A%2F%2Fwww.shop.test%2Fstart&id=q8c1-77aa-person');
  assert.deepEqual(names(await new Flows(p).of(to)), ['CookieStore.getAll > address id: as it is']);
});

test('a value read after the request was finished is not in it', async () => {
  const p = new Page();
  const to = p.send('https://t.test/', JSON.stringify({ ua: 'Something Long' }));
  p.read('Navigator.userAgent', 'Something Long');
  assert.deepEqual((await new Flows(p).of(to)).holds, []);
});

test('the way of a payload is followed back through text, encryption and base64', async () => {
  const p = new Page();
  const text = JSON.stringify({ secret: 'value of the payload' });
  const plain = Buffer.from(text);
  const closed = crypto.createHash('sha512').update(text).digest(); // Stands for encrypted bytes.
  const first = p.pack('JSON.stringify', text, [], 'collect');
  p.pack('JSON.stringify', JSON.stringify({ other: 'not sent anywhere at all' }), [], 'elsewhere');
  const second = p.pack('TextEncoder.encode', plain, [text]);
  const third = p.pack('SubtleCrypto.encrypt', closed, [{}, {}, plain]);
  [first, second, third].forEach((id, n) => {
    p.raws.get(id).mark = [1, 1, n];
  });
  Object.assign(p.items[third - 1], { how: 'was answered', at: 45 });
  const fourth = p.pack('Window.btoa', closed.toString('base64'), [closed.toString('latin1')]);
  p.raws.get(fourth).mark = [1, 1, 3];
  const to = p.send('https://t.test/', JSON.stringify({ d: closed.toString('base64') }));
  const { packed } = await new Flows(p).of(to);
  assert.equal(packed.sure, true);
  assert.deepEqual(
    packed.steps.map((s) => s.id),
    [first, second, third, fourth],
  );
  assert.equal(packed.steps[0].who.fn, 'collect');
});

test('a call is found although it was read after the request', async () => {
  const p = new Page();
  const text = JSON.stringify({ long: 'enough to be told apart' });
  const to = p.send('https://t.test/', text);
  const late = p.pack('JSON.stringify', text, []);
  p.items[late - 1].at = 0;
  p.items[to - 1].at = 5;
  assert.deepEqual(
    (await new Flows(p).of(to)).packed.steps.map((s) => s.id),
    [late],
  );
});

test('a body packed with gzip is opened, and an unknown way of packing is said to be unknown', async () => {
  const p = new Page();
  p.read('Navigator.userAgent', 'Something Long');
  const zipped = p.send('https://t.test/', zlib.gzipSync('{"ua":"Something Long"}'));
  const strange = p.send('https://t.test/', Buffer.from([1, 2, 3, 200, 201]));
  const flows = new Flows(p);
  assert.deepEqual(names(await flows.of(zipped)), ['Navigator.userAgent > body ua: as it is']);
  const { sure, steps, state, why } = (await flows.of(strange)).packed;
  assert.deepEqual([sure, steps, state, why[0].isBytes, why[0].length], [false, [], 'unknown', true, 5]);
});

test('two visits are compared by names, and the last one is remembered', () => {
  const items = (reads) => [
    ...reads.map((name) => ({ kind: 'take', name })),
    { kind: 'send', url: 'https://t.test/a?secret=1' },
  ];
  const kept = {};
  const store = Object.defineProperties(
    kept,
    Object.fromEntries(
      Object.entries({
        getItem: (k) => kept[k] ?? null,
        setItem: (k, v) => {
          kept[k] = v;
        },
        removeItem: (k) => {
          delete kept[k];
        },
      }).map(([k, value]) => [k, { value }]),
    ),
  );
  const visits = new Visits(store);
  const old = summary(
    items(['Navigator.userAgent']),
    [
      ['https://t.test/x.js?v=1', 'aa'],
      ['https://t.test/old.js', 'cc'],
    ],
    1,
  );
  const now = summary(items(['Navigator.userAgent', 'Screen.width']), [['https://t.test/x.js?v=2', 'bb']], 2);
  assert.equal(visits.note('https://t.test/p?q=1', 1, old), undefined);
  const change = visits.note('https://t.test/p?q=2', 2, now);
  assert.deepEqual(
    [change.readings.added, change.scripts.changed, change.scripts.gone, change.hosts.added],
    [['Screen.width'], ['t.test/x.js'], ['t.test/old.js'], []],
  );
  assert.deepEqual(
    visits.note('https://t.test/p', 2, now),
    change,
    'the same visit does not replace the one before it',
  );
  assert.ok(compare(now, now).same);
  assert.ok(!JSON.stringify(kept).includes('secret'));
  visits.forget();
  assert.deepEqual(Object.keys(kept), []);
});

test('rules match what they name, on the site they name', () => {
  const { watch, stop } = parseRules(
    '{"watch":[{"on":"take","what":"canvas","site":"a.test"},{"on":"nothing","what":""},7],"stop":["Navigator.userAgent",5]}',
  );
  assert.equal(watch.length, 1);
  assert.deepEqual(
    stop.map((s) => s.name),
    ['Navigator.userAgent'],
  );
  const item = { kind: 'take', name: 'HTMLCanvasElement.toDataURL' };
  assert.ok(matches(watch[0], item, 'https://a.test/x'));
  assert.ok(!matches(watch[0], item, 'https://b.test/x'));
  assert.ok(!matches(watch[0], { ...item, world: 'an extension' }, 'https://a.test/x'));
  assert.deepEqual(parseRules('null'), { watch: [], stop: [] });
  assert.deepEqual(stopNames({ kind: 'take', name: 'new AudioContext' }), [
    '.AudioContext',
    'AudioContext.AudioContext',
  ]);
  assert.deepEqual(stopNames({ kind: 'store', by: 'script', api: 'document.cookie' }), ['Document.cookie']);
});
