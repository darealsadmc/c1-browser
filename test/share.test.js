// A recording that was made to be given away holds nothing of the person. Secrets of every kind are planted in every
// field of every kind of record, in every spelling, and looked for with code of its own.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import { EngineItems as Session } from '../src/engine.js';
import { IDS, KINDS, readRecording } from '../src/recording.js';
import { shareRecording } from '../src/share.js';
import { desk } from './desk.js';
import { planted, SECRETS } from './planted.js';
import { HOME, shop, Site } from './shop.js';
import { inParts } from './write-recording.js';

const CLI = path.join(import.meta.dirname, '../src/cli.js');
const own = { ...SECRETS, name: 'Ada Q. Lovelace', mail: 'ada.lovelace@mail.test' };
const secrets = Object.values(own);
const HIDE = [own.name, own.mail];

function shared(t, bytes, options) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-share-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const [from, to] = ['own.c1rec', 'shared.c1rec'].map((name) => path.join(dir, name));
  fs.writeFileSync(from, bytes);
  const told = shareRecording([from], to, { hide: HIDE, ...options });
  return { told, bytes: fs.readFileSync(to) };
}

// Made here again, so that a mistake in src/share.js cannot hide itself.
const chars = (text, write) => Array.from(text, (_, n) => write(text.charCodeAt(n)));
const b64 = (held) => Buffer.from(held).toString('base64');
// Without the letter at the end that depends on what follows.
const b64After = (before, s) => b64(before + s).replace(/.=+$/, '');
const spellings = {
  plain: (s) => s,
  address: encodeURIComponent,
  'address twice': (s) => encodeURIComponent(encodeURIComponent(s)),
  JSON: (s) => JSON.stringify(s).slice(1, -1),
  'JSON twice': (s) => JSON.stringify(JSON.stringify(s)).slice(3, -3),
  base64: b64,
  'base64 for addresses': (s) => Buffer.from(s).toString('base64url'),
  'base64 after one letter': (s) => b64After('x', s).slice(2),
  'base64 after two letters': (s) => b64After('xy', s).slice(3),
  'base64 twice': (s) => b64(b64(s).replace(/=+$/, '')).replace(/=+$/, '').slice(0, -1),
  'base64 of UTF-16': (s) => b64(Buffer.from(s, 'utf16le')).replace(/=+$/, ''),
  hex: (s) => Buffer.from(s).toString('hex'),
  'upper hex': (s) => Buffer.from(s).toString('hex').toUpperCase(),
  'hex of UTF-16': (s) => Buffer.from(s, 'utf16le').toString('hex'),
  codes: (s) => chars(s, String).join(),
  'codes with spaces': (s) => chars(s, String).join(', '),
  'codes in hex': (s) => chars(s, (c) => `0x${c.toString(16).padStart(2, '0')}`).join(','),
  '\\x': (s) => chars(s, (c) => `\\x${c.toString(16).padStart(2, '0')}`).join(''),
  '\\u': (s) => chars(s, (c) => `\\u${c.toString(16).padStart(4, '0')}`).join(''),
  HTML: (s) => chars(s, (c) => `&#${c};`).join(''),
  backwards: (s) => [...s].reverse().join(''),
  rot13: (s) => s.replace(/[a-z]/gi, (c) => String.fromCharCode(c.charCodeAt(0) + (/[a-m]/i.test(c) ? 13 : -13))),
  'small letters': (s) => s.toLowerCase(),
  'large letters': (s) => s.toUpperCase(),
  'letter by letter': (s) => [...s].join("','"),
  'added up': (s) => [...s].join('"+"'),
  'the first ten': (s) => s.slice(0, 10),
  'the last ten': (s) => s.slice(-10),
};
const views = (bytes) => [
  bytes.toString('latin1'),
  bytes.toString('utf8'),
  bytes.subarray(0, bytes.length & ~1).toString('utf16le'),
  bytes.subarray(1, 1 + ((bytes.length - 1) & ~1)).toString('utf16le'),
];
function leaksIn(bytes) {
  const texts = views(bytes);
  return Object.entries(own).flatMap(([name, secret]) =>
    Object.entries(spellings)
      .filter(([, write]) => texts.some((text) => text.includes(write(secret))))
      .map(([how]) => `${name}: ${how}`),
  );
}

test('the search of this test finds every spelling, also in UTF-16', () => {
  for (const [how, write] of Object.entries(spellings)) {
    for (const [name, secret] of Object.entries(own)) {
      for (const kind of ['latin1', 'utf16le']) {
        const found = leaksIn(Buffer.from(`before ${write(secret)} after`, kind));
        assert.ok(found.includes(`${name}: ${how}`), `${name}: ${how} in ${kind}`);
      }
    }
  }
});

test('a visit with secrets everywhere has none of them left, and still tells what the code did', (t) => {
  const before = planted();
  assert.ok(leaksIn(before).length > 40);
  const { told, bytes } = shared(t, before);
  assert.deepEqual(leaksIn(bytes), []);

  const { records, problems } = readRecording(bytes);
  assert.deepEqual(problems, readRecording(before).problems);
  const calls = records.filter(({ kind }) => kind === 'ApiCall').map(({ fields: f }) => `${f.api}.${f.name}`);
  assert.deepEqual(new Set(calls), new Set(readRecording(before).records.filter(({ kind }) => kind === 'ApiCall').map(({ fields: f }) => `${f.api}.${f.name}`))); // prettier-ignore
  const app = records.find(({ kind, fields }) => kind === 'ScriptCompiled' && fields.url.endsWith('/app.js'));
  assert.match(app.fields.source, /function begin\(\)\{ return document\.cookie \+ localStorage\.getItem\('sid'\) \}/);
  const was = readRecording(before).records.find(({ kind, fields }) => kind === 'ScriptCompiled' && fields.url.endsWith('/app.js')); // prettier-ignore
  assert.equal(app.fields.source.length, was.fields.source.length, 'every place in the code stays where it was');
  assert.ok(told.hosts.includes('collect.example'));
});

// Kinds with fields of every type, each with a secret in one spelling, plain ones in a place that names them.
function everywhere(write) {
  return shop({
    extra(site) {
      site.request(null, 'https://shop.example/login', {
        method: 'POST',
        headers: `cookie: ${Object.entries(own)
          .map(([name, value]) => `${name}=${value.replace(/[; ]/g, '_')}`)
          .join('; ')}\n`,
        body: JSON.stringify(
          Object.fromEntries(Object.entries(own).map(([name, value]) => [`password_${name}`, value])),
        ),
      });
      const app = secrets.map((secret) => `use(${'`'}${write(secret)}${'`'});`).join('\n');
      site.script('https://cdn.example/lib.js', app);
      site.script(HOME, app, { line: 12, column: 4 });
      site.script('', app, { type: 1 });
      // Every field of every kind gets another secret in another form each time.
      let turn = Object.keys(spellings).findIndex((how) => spellings[how] === write);
      const next = () => {
        const [secret, form] = [turn % secrets.length, Math.floor(turn / secrets.length) % 3];
        turn++;
        const text = write(secrets[secret]);
        return [text, Buffer.from(text), `\u{1f600}${text}`][form];
      };
      for (const kind of Object.values(KINDS)) {
        if (/^(BlobPart|PartBegin)$/.test(kind)) continue;
        for (const id of Object.values(IDS)) {
          const name = id[0].toLowerCase() + id.slice(1);
          if (!['stack', 'argument', 'valueKind', 'url', 'blob'].includes(name)) site.add(kind, { [name]: next() });
        }
        site.add(kind, {
          arguments: [
            { value: next(), kind: 'string' },
            { value: next(), kind: 'bytes' },
          ],
        });
      }
      for (const text of secrets.map(write)) {
        const path = `https://shop.example/${text.replace(/[?#\s\\]/g, '')}/x?q=${encodeURIComponent(text)}#${encodeURIComponent(text)}`;
        site.add('ScriptSeen', { script: 99, url: path });
        site.add('ScriptSeen', { script: 98, url: `blob:${path}` });
      }
    },
  });
}
for (const [how, write] of Object.entries(spellings)) {
  test(`no field of any kind keeps a secret: ${how}`, (t) => {
    const { bytes } = shared(t, everywhere(write));
    assert.deepEqual(leaksIn(bytes), []);
  });
}

test('packed bodies and what an API got are not in it', (t) => {
  const page = JSON.stringify({ mail: own.mail, text: `Dear ${own.name}, `.repeat(400) });
  const { bytes } = shared(
    t,
    shop({
      extra(site) {
        const at = site.script('https://shop.example/a.js', 'function f(){}')(1);
        site.request(at, 'https://shop.example/mail', { answer: zlib.gzipSync(page), packed: 'gzip' });
        site.read(at, 'Element', 'get innerText', 'A sentence nobody has declared a secret');
        site.read(at, 'HTMLInputElement', 'get valueAsNumber', 4929118477305521);
        site.read(at, 'Navigator', 'get userAgent', 'Mozilla/5.0 Rare/77.1');
      },
    }),
  );
  const texts = views(bytes);
  for (const text of ['nobody has declared', 'Rare/77.1', '\x1f\x8b']) {
    assert.ok(!texts.some((view) => view.includes(text)), text);
  }
  const { records } = readRecording(bytes);
  const read = records.filter(({ fields }) => fields.name === 'get valueAsNumber');
  assert.deepEqual(read.map(({ fields }) => fields.value), ['<removed>']); // prettier-ignore
});

test('code of a page itself is left out, and stays only when somebody names it', (t) => {
  const bytes = shop({ extra: (site) => site.script(HOME, 'var greeting = "Hello Bob"', { line: 3, column: 8 }) });
  const { told, bytes: without } = shared(t, bytes);
  assert.ok(!without.includes('Hello Bob'));
  const { script } = told.scripts.findLast(({ isKept }) => !isKept);
  assert.ok(shared(t, bytes, { keep: [script] }).bytes.includes('Hello Bob'));
});

test('a lost record stays visible as lost', (t) => {
  const whole = new Site()
    .add('MessageSend', { edge: 1 })
    .add('MessageSend', { edge: 2 })
    .add('MessageSend', { edge: 3 });
  const bytes = whole.end();
  let at = 8;
  const starts = [];
  for (; at < bytes.length; at += 8 + bytes.readUInt32LE(at)) starts.push(at);
  const holed = Buffer.concat([bytes.subarray(0, starts.at(-2)), bytes.subarray(starts.at(-1))]);
  const { problems } = readRecording(shared(t, holed).bytes);
  assert.ok(
    problems.some((problem) => /lost 1 records/.test(problem)),
    problems.join(),
  );
});

test('a recording in several files gives the same copy as in one', (t) => {
  const own = planted();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-share-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const files = inParts(own, 4).map((bytes, n) => {
    const file = path.join(dir, `part${n}.c1rec`);
    fs.writeFileSync(file, bytes);
    return file;
  });
  assert.ok(files.length > 2);
  const to = path.join(dir, 'shared.c1rec');
  shareRecording(files, to, { hide: HIDE });
  assert.ok(fs.readFileSync(to).equals(shared(t, own).bytes));
});

test('the shared recording opens like any other', (t) => {
  const { bytes } = shared(t, planted());
  const [own, copy] = [planted(), bytes].map((file) => {
    const session = new Session();
    const items = [...session.feed(file)].map(({ kind, api, how, module, request, total }) => {
      return JSON.stringify({ kind, api, how, module, request, total });
    });
    return { items, problems: session.problems };
  });
  assert.ok(own.items.length > 50);
  assert.deepEqual(copy.problems, own.problems);
  assert.deepEqual([...new Set(copy.items)].sort(), [...new Set(own.items)].sort());
});

test('the same text can be seen again in another place, and sizes stay', (t) => {
  const own = shop({
    extra(site) {
      const at = site.script('https://shop.example/a.js', 'function f(){}')(1);
      for (const name of ['atob', 'btoa']) site.read(at, 'Window', name, 'the same long text');
      site.read(at, 'Window', 'escape', 'another long text');
      site.request(at, 'https://shop.example/mail', { method: 'POST', body: 'twelve bytes' });
    },
  });
  const { records } = readRecording(shared(t, own).bytes);
  const [a, b, c] = ['atob', 'btoa', 'escape'].map((name) => records.find(({ fields }) => fields.name === name).fields);
  assert.match(a.value, /^<removed \d+>$/);
  assert.equal(a.value, b.value);
  assert.notEqual(a.value, c.value);
  assert.ok(records.some(({ kind, fields }) => kind === 'NetworkData' && fields.value.equals(Buffer.alloc(12, '-'))));
});

test('it is never written over another file, and too short words are refused', (t) => {
  assert.throws(() => shared(t, planted(), { hide: ['ab'] }), /too short/);
  assert.throws(() => shareRecording([import.meta.filename], import.meta.filename), /exists already/);
});

test('the command writes the copy and says what it kept and left out', (t) => {
  const { dir, file } = desk(t);
  const to = path.join(dir, 'shared.c1rec');
  const words = ['share', file('own.c1rec', planted()), to, '--hide', own.name, '--hide', own.mail, '--data', dir];
  const told = execFileSync(process.execPath, [CLI, ...words], { encoding: 'utf8' });
  assert.match(told, /hosts: .*collect\.example/);
  assert.match(told, /code that is kept \(1 with secrets written over\):\n.*https:\/\/cdn\.example\/collect\.js/);
  assert.deepEqual(leaksIn(Buffer.from(told)), []);
  assert.deepEqual(leaksIn(fs.readFileSync(to)), []);
});

for (const size of [1000, 3000, 90_000])
  test(`a token in ${size} letters of stored JSON is taken out of code in rot13 and base32 too`, (t) => {
    const token = 'zz41hhqtr88wpl20vxk';
    const site = new Site(HOME);
    const others = [spellings.rot13(token), 'PJ5DIMLINBYXI4RYHB3XA3BSGB3HQ2Y'];
    const at = site.script('https://cdn.example/a.js', `function f(){}\nvar keys = ${JSON.stringify(others)};`);
    const stored = JSON.stringify({ filler: 'lorem '.repeat(size / 6), session: token });
    site.read(at(1), 'Storage', 'getItem', stored, { args: ['user'] });
    const { bytes } = shared(t, site.end());
    for (const other of others) assert.ok(!bytes.includes(other), other);
  });

for (const token of ['zz41hhqtr88wpl20vxk', 'QKLAPOSFODNN7VXBMTLE'])
  test(`the token ${token} in a stored sentence is taken out of code, and names of code stay`, (t) => {
    const names = [
      'Float32Array',
      'WebGL2RenderingContext',
      'XMLHttpRequest',
      'getElementsByClassName',
      'base64Encoded',
    ];
    const words = `cached by ${names.join(' ')} in Chrome/140.0.0.0`;
    const others = Object.entries(spellings).map(([, spell]) => spell(token));
    for (const stored of [
      `${words}, token=${token}; ${words}`,
      JSON.stringify({ log: [`user has ${token} now`, words] }),
      b64(`${words} "${token}"`),
    ]) {
      const site = new Site(HOME);
      const code = `function f(){}\nvar keys = ${JSON.stringify([...[1, 4, 2, 0, 3].map((n) => names[n]), ...others])};`;
      const at = site.script('https://cdn.example/a.js', code);
      site.read(at(1), 'Storage', 'getItem', stored, { args: ['log'] });
      const { bytes } = shared(t, site.end());
      for (const [n, other] of others.entries()) assert.ok(!bytes.includes(other), Object.keys(spellings)[n]);
      for (const name of names) assert.ok(bytes.includes(name), name);
    }
  });
