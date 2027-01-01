// Code is known again in other recordings: whatever its variables are called, however it was minified, and with what is
// new since the last version.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { likeness, signsOf } from '../src/code-signs.js';
import { parse, scopesOf } from '../src/scopes.js';
import { desk } from './desk.js';
import { Site } from './shop.js';

const [WRITTEN, MINIFIED] = [
  `function pack(list, key) {
    "use strict";
    var out = "", i, n;
    if (!list) { return ""; }
    for (i = 0; i < list.length; i++) {
      n = list[i];
      if (n === undefined) { continue; }
      if ("string" === typeof n) out += n; else { out += String(n); report(n, 1000); }
    }
    if (out.length > 100) { log("long"); return out.slice(0, 100); }
    while (true) { if (key.done) break; key.next(); }
    return btoa(out) + navigator["userAgent"];
  }`,
  'const q=(t,e)=>{let r,o,i="";if(!t)return"";for(r=0;r<t.length;r++)if(o=t[r],void 0!==o)"string"==typeof o?i+=o:' +
    '(i+=String(o),report(o,1e3));if(i.length>100)return log("long"),i.slice(0,100);for(;!e.done;)e.next();' +
    'return btoa(i)+navigator.userAgent}',
];
const only = (text) => signsOf(text)[0];

test('a function has the same digest before and after a minifier', () => {
  const [a, b] = [WRITTEN, MINIFIED].map(only);
  assert.equal(a.exact, b.exact);
  assert.equal(a.form, b.form);
  const other = only(WRITTEN.replace('100;', '100;').replace('"long"', '"far too long"').replaceAll('100', '200'));
  assert.notEqual(a.exact, other.exact);
  assert.equal(a.form, other.form, 'only constants differ');
});

test('what does something else has another digest, and the likeness says which part', () => {
  const a = only(WRITTEN);
  const changes = [
    ['i < list', 'i <= list'],
    ['out += n;', 'out = n;'],
    ['if (key.done) break; key.next();', 'key.next(); if (key.done) break;'],
    ['report(n, 1000)', 'report(1000, n)'],
    ['{ continue; }', '{ break; }'],
    ['navigator[', 'screen['],
  ];
  for (const [from, to] of changes) {
    const b = only(WRITTEN.replace(from, to));
    assert.notEqual(a.form, b.form, `${from} -> ${to}`);
    const { share, same, onlyFirst, onlySecond } = likeness(a, b);
    assert.ok(share > 0.4 && share < 1 && same > 0, `${from}: ${share}`);
    assert.ok(onlyFirst.length + onlySecond.length <= 6);
  }
  // The same statements, but one looks at another variable: only the whole function shows that.
  const b = only(WRITTEN.replace('key.done', 'list.done'));
  assert.notEqual(a.form, b.form);
  assert.equal(likeness(a, b).share, 1);
  const strange = likeness(
    a,
    only('function f(a){ const b = new Map(a); b.delete(1); return [...b.keys()].sort().join() }'),
  );
  assert.ok(strange.share < 0.2);
});

// Gives every variable of a script another name.
function renamed(text) {
  const { variables, parents } = scopesOf(parse(text));
  const put = new Map();
  variables.forEach((v, n) => {
    if (v.name === 'arguments') return;
    for (const id of new Set([...v.declared, ...v.refs])) {
      if (id.type !== 'Identifier') continue;
      // `{ a }` and `{ a = 1 }` name a property as well.
      const above = parents.get(id);
      const parent = above?.type === 'AssignmentPattern' && above.left === id ? parents.get(above) : above;
      const isShort = parent?.type === 'Property' && parent.shorthand;
      put.set(id.start, { end: id.start + id.name.length, text: isShort ? `${id.name}: $${n}` : `$${n}` });
    }
  });
  let [out, from] = ['', 0];
  for (const [start, { end, text: name }] of [...put].sort((a, b) => a[0] - b[0])) {
    out += text.slice(from, start) + name;
    from = end;
  }
  return out + text.slice(from);
}
test('names of variables never matter, tried on real code', () => {
  for (const file of ['core', 'overview', 'untrusted', 'scopes']) {
    const text = fs.readFileSync(new URL(`../src/${file}.js`, import.meta.url), 'utf8');
    const other = renamed(text);
    assert.notEqual(other, text);
    const [a, b] = [text, other].map((x) => signsOf(x));
    assert.ok(a.length >= 10);
    assert.deepEqual(b.map((f) => f.exact), a.map((f) => f.exact), file); // prettier-ignore
  }
});

const HELPERS = `function hash(text){ let h = 5381; for (const c of text) h = (h * 33) ^ c.charCodeAt(0); return h >>> 0 }
function tell(all){ if (!all.length) return null; const q = all.map(String).join('|'); return hash(q) + ':' + q }`;
function visit(code, reads = ['userAgent', 'language', 'platform', 'vendor', 'webdriver', 'deviceMemory']) {
  const site = new Site('https://shop.example/start');
  const at = site.script('https://cdn.example/guard.js', code);
  for (const name of reads) site.read(at(1), 'Navigator', `get ${name}`, `the ${name}`);
  site.request(at(1), 'https://collect.example/in', { method: 'POST', body: '{"a":1}' });
  return site.end();
}

test('a script is known in a later recording, with what is new in it', async (t) => {
  const x = desk(t, { typed: true });
  const secret = 'k-71c0-private-key';
  x.save([x.file('first.c1rec', visit(`${WRITTEN}\n${HELPERS}\nconst KEY = '${secret}';`))]);
  const added =
    'const extra=(a,b)=>{for(const c of a)if(c.on)b.push(c.id);else throw new Error("off");return b.length};';
  const next = `${HELPERS.replace('5381', '7919').replaceAll('text', 'x')}\n${MINIFIED};${added}`;
  const file = x.file('next.c1rec', visit(next));

  const all = await x.call('seen_before', { recording: file });
  assert.deepEqual([all.total, all.items[0].known, all.items[0].last_seen.recording], [1, 'parts', '1']);
  const one = await x.call('seen_before', { recording: file, script: 1 });
  assert.equal(one.same_text.total, 0);
  assert.deepEqual(one.like[0].functions, { same: 3, with_constants: 2, of: 4, there: 3 });
  assert.equal(one.new_here.total, 1);
  assert.equal(one.new_here.items[0].line, 3);

  // The same doings with code that has nothing in common.
  const rewritten = x.file(
    'rewritten.c1rec',
    visit('class Guard { run() { return [1, 2, 3].map((n) => n * this.a) } }'.repeat(1).padEnd(260)),
  );
  const again = await x.call('seen_before', { recording: rewritten, script: 1 });
  assert.deepEqual([again.like.length, again.same_readings.length], [0, 0], 'a file is not in the index itself');
  x.save([rewritten]);
  const saved = await x.call('seen_before', { recording: '2', script: 2 });
  assert.equal(saved.same_readings[0].share, 100);
  assert.deepEqual(saved.same_readings[0].does, ['request POST']);

  x.save([file]);
  assert.equal((await x.call('seen_before', { recording: file })).items[0].known, 'same');
  const kept = x.store.all('SELECT * FROM signs').concat(x.store.all('SELECT * FROM doings'));
  assert.doesNotMatch(JSON.stringify(kept), new RegExp(`${secret}|shop\\.example|the userAgent`));
});
