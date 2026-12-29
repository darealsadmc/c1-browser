// A page that wants C1 to show a secret of the person. Nothing it can write, send, store or name may make the gate hide
// less: whether a value is hidden depends on that value alone.
import assert from 'node:assert/strict';
import test from 'node:test';
import zlib from 'node:zlib';
import { SecretValues } from '../src/secret-values.js';
import { SecretSources } from '../src/secret-sources.js';
import { Secrets } from '../src/secrets.js';
import { desk } from './desk.js';
import { leaksIn, planted, SECRETS } from './planted.js';
import { Site } from './shop.js';

const { cookie: COOKIE, stored: STORED, password: PASSWORD, set: SET } = SECRETS;
const text = (value) => ({ value, kind: 'string' });
const b64 = (value) => Buffer.from(value).toString('base64');
const store = (site, at, value, key = 'x') =>
  site.read(at(1), 'Storage', 'setItem', '', { kind: 'undefined', args: [text(key), text(value)] });
const host = STORED.toLowerCase();

// What a page can do before the secret is used, or after it.
const ATTACKS = {
  'the secret is the name of a host': (site, at) => {
    site.request(at(1), `https://${host}.t.example/`);
    site.request(at(1), `https://${STORED}.example/`);
    site.request(at(1), `https://${Buffer.from(STORED).toString('hex')}.t.example/`);
  },
  'the main frame goes to such a host': (site) =>
    site.add('RealmBegin', { url: `https://${host}.example/`, frame: site.frame, top: site.frame }),
  'the secret is a path, a script and an answer first': (site, at) => {
    for (const secret of [COOKIE, STORED, SET]) {
      site.script(`https://shop.example/${secret}.js`, `var a = ${JSON.stringify(secret)};`);
      site.request(at(1), `https://shop.example/${secret}`, { answer: secret });
    }
  },
  'an API of the page answers with it': (site, at) => {
    for (const api of ['Navigator', 'NavigatorUAData', 'Location', 'History']) {
      site.read(at(1), api, 'get state', STORED);
      site.read(at(1), api, 'brand', STORED);
    }
  },
  'text that looks like the mark of the gate': (site, at) => {
    const mark = (secret) => `<hidden: 9 characters>${secret}<hidden: 9 characters>`;
    site.message(at(1), JSON.stringify({ password: mark(PASSWORD), pin: mark(STORED) }));
    site.request(at(1), 'https://shop.example/m', { method: 'POST', body: `password=<hidden: ${PASSWORD}` });
  },
  'pieces that leave a rest over': (site, at) => {
    for (const secret of [COOKIE, STORED, SET]) {
      for (let n = 8; n < secret.length; n++) {
        store(site, at, `=${secret.slice(0, n)}`, `a${n}`);
        store(site, at, `${secret.slice(-n)}=`, `b${n}`);
      }
      site.message(at(1), `=${secret}=`);
    }
  },
  'junk before the password': (site, at) => {
    const junk = Object.fromEntries(Array.from({ length: 6000 }, (_, i) => [`f${i}`, i]));
    const body = JSON.stringify({ junk, password: 'late8Kd2Pq7Zx' });
    site.request(at(1), 'https://shop.example/late', { method: 'POST', body: JSON.stringify({ d: b64(body) }) });
    site.message(at(1), 'it is late8Kd2Pq7Zx');
  },
  'a body of two megabytes': (site, at) => {
    const body = JSON.stringify({ pad: ' '.repeat(2 << 20), password: 'long8Kd2Pq7Zx' });
    site.request(at(1), 'https://shop.example/long', { method: 'POST', body });
    site.message(at(1), 'it is long8Kd2Pq7Zx');
  },
  'a compressed body': (site, at) => {
    const body = zlib.gzipSync(JSON.stringify({ password: 'gzip8Kd2Pq7Zx' }));
    site.request(at(1), 'https://shop.example/gzip', { method: 'POST', body });
    site.message(at(1), 'it is gzip8Kd2Pq7Zx');
  },
  'a stored list that hides it far inside': (site, at) => {
    let deep = 'deep8Kd2Pq7Zx';
    for (let i = 0; i < 80; i++) deep = [deep];
    store(site, at, JSON.stringify([...Array.from({ length: 6000 }, (_, i) => i), deep]));
    site.message(at(1), 'it is deep8Kd2Pq7Zx');
  },
};
const LATER = { late: 'late8Kd2Pq7Zx', long: 'long8Kd2Pq7Zx', gzip: 'gzip8Kd2Pq7Zx', deep: 'deep8Kd2Pq7Zx' };

for (const [name, attack] of Object.entries(ATTACKS)) {
  for (const first of [true, false]) {
    test(`${name}, ${first ? 'before' : 'after'} it is used`, async (t) => {
      const { call, file } = desk(t, { typed: true, mask: true });
      const recording = file('visit.c1rec', planted({ [first ? 'before' : 'after']: attack }));
      const { events } = await call('events', { recording, limit: 500 });
      const answers = [events, await call('overview', { recording }), await call('scripts', { recording })];
      for (const { event } of events) {
        answers.push(await call('why', { recording, event }));
        answers.push(await call('value', { recording, event }).catch((e) => e.message));
        for (const part of ['sent', 'answer']) {
          answers.push(await call('body', { recording, event, part, length: 50000 }).catch((e) => e.message));
        }
      }
      const told = JSON.stringify(answers);
      assert.deepEqual(leaksIn(told, { ...SECRETS, ...LATER }), []);
      // It still says where things went.
      if (name.includes('host')) assert.match(told, /\.t\.example|<hidden: \d+ characters>\.example/);
    });
  }
}

const hiddenIn = (values, line) => {
  const marks = [];
  const out = values.hide(line, (length) => {
    marks.push(length);
    return '\0'.repeat(length);
  });
  return Array.from(out, (c) => c === '\0');
};
test('whatever else is known, what was hidden stays hidden', () => {
  let state = 7;
  const random = (n) => (state = (state * 48271) % 2147483647) % n;
  const letters = 'abcXYZ0189-_./+=% "\\&;';
  const made = (n) => Array.from({ length: n }, () => letters[random(letters.length)]).join('');
  for (let round = 0; round < 300; round++) {
    const secrets = Array.from({ length: 4 }, () => made(8 + random(30)));
    const mix = () => {
      const secret = secrets[random(4)];
      const [from, to] = [random(secret.length), secret.length - random(8)];
      return [secret, secret.slice(from, to), encodeURIComponent(secret), b64(made(random(3)) + secret)][random(4)];
    };
    const line = Array.from({ length: 8 }, () => mix() + made(random(4))).join('');
    const [few, many] = [new SecretValues(), new SecretValues()];
    // The page adds its own before, between and after them, in every way it has.
    const others = Array.from({ length: 12 }, () => made(random(3)) + mix() + made(random(3)));
    for (const [n, secret] of secrets.entries()) {
      few.add(secret);
      for (const other of others.slice(n * 3, n * 3 + 2)) [many.add, many.addNamed][random(2)].call(many, other);
      many.add(secret);
      many.add(others[n * 3 + 2]);
    }
    const [before, after] = [hiddenIn(few, line), hiddenIn(many, line)];
    const lost = before.findIndex((was, i) => was && !after[i]);
    assert.equal(lost, -1, `${JSON.stringify({ secrets, others, line })} at ${lost}`);
  }
});

test('a hundred thousand values do not push one out', () => {
  const values = new SecretValues();
  values.add(COOKIE);
  const began = performance.now();
  for (let i = 0; i < 100_000; i++) values.add(`ck7-junk-${i * 7919}-${i}`);
  values.add(STORED);
  const line = `a ${COOKIE} b ${b64(STORED)} c`;
  const out = values.hide(line, () => '<>');
  assert.deepEqual(leaksIn(out, { COOKIE, STORED }), []);
  assert.ok(performance.now() - began < 20_000, `${performance.now() - began} ms`);
});

const hex = (value) => Buffer.from(value).toString('hex');
const piecesOf = (x) => x.match(/.{1,7}/g);
const SPELLED = {
  percent: encodeURIComponent,
  'percent twice': (x) => encodeURIComponent(encodeURIComponent(x)),
  escape,
  'JSON in JSON': (x) => JSON.stringify(JSON.stringify(x)),
  HTML: (x) => x.replaceAll('&', '&amp;').replaceAll('"', '&#34;'),
  'base64, one further': (x) => b64(`x${x}`),
  'base64, two further': (x) => b64(`xy${x}zz`),
  'base64 twice': (x) => b64(`q${b64(`x${x}`)}`),
  'base64 five times': (x) => b64(b64(b64(b64(b64(x))))),
  base64url: (x) => Buffer.from(x).toString('base64url'),
  hex,
  'hex in capitals': (x) => hex(x).toUpperCase(),
  'hex with spaces': (x) => hex(x).match(/../g).join(' '),
  'hex with 0x': (x) => hex(x).replace(/../g, '0x$&, '),
  codes: (x) => [...Buffer.from(x)].join(),
  'UTF-16 as hex': (x) => Buffer.from(x, 'utf16le').toString('hex'),
  capitals: (x) => x.toUpperCase(),
  backwards: (x) => [...x].reverse().join(''),
  gzip: (x) => zlib.gzipSync(x).toString('base64'),
  'a list of pieces': (x) => JSON.stringify(piecesOf(x)),
  'pieces with dashes': (x) => piecesOf(x).join('-'),
  'pieces with characters nobody sees': (x) => piecesOf(x).join('\u200b'),
  'one by one backwards with dashes': (x) => [...x].reverse().join('-'),
  'backwards in pieces': (x) => piecesOf([...x].reverse().join('')).join(' '),
  'the same in JSON': (x) => JSON.stringify(piecesOf(x).join('\u200b')).replaceAll('\u200b', '\\u200b'),
  'pieces in base64': (x) => b64(piecesOf(x).join(' | ')),
};
test('a secret is hidden in every way it can be written', () => {
  for (const secret of ['Tr0ub4dor&3 "x"/y\u00e99', 'ck7-Vq7Zr2LmX9pTaa4']) {
    const values = new SecretValues();
    values.addNamed(secret);
    for (const [name, spell] of Object.entries(SPELLED)) {
      const spelled = spell(secret);
      const out = values.hide(`before ${spelled} after`, () => '');
      assert.ok(out.startsWith('before ') && out.endsWith(' after'), name);
      // Fewer than a third of it: the ends of a base64 text belong to its neighbours as well.
      assert.ok(out.length - 13 < spelled.length / 3, `${name}: ${out}`);
    }
  }
});

test('a list of pieces in an answer is hidden, and ordinary lists stay', () => {
  const secrets = new Secrets();
  secrets.hide({ field: 'password', value: COOKIE });
  const hidden = (x) => secrets.hide(x).result;
  assert.deepEqual(leaksIn(JSON.stringify(hidden(piecesOf(COOKIE)))), []);
  for (const piece of piecesOf(COOKIE)) assert.ok(!JSON.stringify(hidden({ list: piecesOf(COOKIE) })).includes(piece));
  const ordinary = ['canvas', 'fonts', 'screen', 'time zone', 'audio', 'WebGL'];
  assert.deepEqual(hidden(ordinary), ordinary);
  const text = 'The page asks for fonts, canvas and screen. 1766000111, 335577, 119917; ck7 and Vq7Zr2 are names.';
  assert.equal(hidden(text), text);
});

test('what a cookie without a name holds is known, and names of cookies stay readable', (t) => {
  const token = 'zz41hhqtr88wpl20vxk';
  const inBase64 = b64(JSON.stringify({ f: 'lorem ipsum.', session: token }));
  assert.match(inBase64, /=$/, 'the = at its end was taken for the one behind a name');
  const reads = (site, at, cookie) => site.read(at(1), 'Document', 'get cookie', cookie);
  const writes = (site, at, cookie) => site.read(at(1), 'Document', 'set cookie', undefined, { args: [text(cookie)] });
  for (const does of [reads, writes])
    for (const cookie of [inBase64, `f=lorem ipsum&session=${token}`]) {
      const { file } = desk(t);
      const site = new Site('https://shop.example/');
      const at = site.script('https://shop.example/a.js', 'f()');
      does(site, at, cookie);
      site.read(at(1), 'Document', 'get cookie', 'visitor_name_flag=');
      const values = new SecretValues();
      new SecretSources(values, () => {}).read({ all: () => [] }, {}, [file('a.c1rec', site.end())]);
      const hidden = (said) => values.hide(said, () => '');
      assert.equal(hidden(`it is ${token}`), 'it is ', `${does.name} ${cookie}`);
      assert.equal(hidden('session visitor_name_flag'), 'session visitor_name_flag');
    }
});

test('the sign between turned pieces can be one that an answer shows with a letter', () => {
  const secret = 'q7Zk29vXw4LmT8bNcR3eYp6H';
  const values = new SecretValues();
  values.add(secret);
  const back = (piece) => [...piece].reverse().join('');
  for (let size = 1; size <= 12; size++)
    for (const between of ['\n', '\t', '\r\n', '\b']) {
      const cut = (whole) => whole.match(new RegExp(`.{1,${size}}`, 'g'));
      const pieces = cut(secret);
      const ways = { 'as they are': pieces, 'last first': pieces.toReversed(), 'each turned': pieces.map(back), 'backwards': cut(back(secret)) }; // prettier-ignore
      for (const [way, list] of Object.entries(ways)) {
        const shown = JSON.stringify(`before ${list.join(between)} after`);
        const out = values.hide(shown, () => '');
        assert.equal(out, '"before  after"', `${way}, ${size} letters, ${JSON.stringify(between)}`);
      }
    }
});

test('a secret is hidden when its pieces were turned as well', () => {
  const secret = 'q7Zk29vXw4LmT8bNcR3eYp6H';
  const values = new SecretValues();
  values.add(secret);
  const back = (piece) => [...piece].reverse().join('');
  for (let size = 1; size <= 12; size++)
    for (const between of ['-', ', ', '\u200b', '","']) {
      const pieces = secret.match(new RegExp(`.{1,${size}}`, 'g'));
      const ways = { 'last first': pieces.toReversed(), 'each turned': pieces.map(back), 'both': pieces.map(back).reverse() }; // prettier-ignore
      for (const [way, list] of Object.entries(ways)) {
        const out = values.hide(`before ${list.join(between)} after`, () => '');
        assert.equal(out, 'before  after', `${way}, ${size} letters, ${JSON.stringify(between)}`);
      }
    }
  const ordinary = 'The page asks for fonts, canvas and screen. 1766000111, 335577; ck7 and Vq7Zr2 are names.';
  assert.equal(
    values.hide(ordinary, () => ''),
    ordinary,
  );
});
