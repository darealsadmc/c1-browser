// Another text in the place of a recorded script, without a browser: which stored answers change, and how.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { checkSyntax, otherSpacing, putInPlace } from '../src/own-script.js';
import { Store } from '../src/store.js';

const digest = (text, name = 'sha384') => `${name}-${createHash(name).update(text).digest('base64')}`;
function saved(t, requests, script) {
  const store = Store.temporary();
  t.after(() => store.remove());
  const instance = store.insert('instances', { url: 'https://a.test/', started: '' });
  for (const { url, type = 'Document', headers = {}, body } of requests) {
    const row = { instance, method: 'GET', url, type, status: 200 };
    store.insert('requests', {
      ...row,
      resp_headers: JSON.stringify(headers),
      resp_body: store.put(Buffer.from(body)),
    });
  }
  const { text, ...about } = script;
  const hash = store.put(Buffer.from(text));
  const id = store.insert('scripts', { instance, target: 'page', kind: 'url', ...about, hash });
  const [row] = store.all('SELECT * FROM scripts WHERE id=?', id);
  const bodies = () => store.all('SELECT * FROM requests ORDER BY id').map((r) => store.get(r.resp_body));
  const headersNow = () => store.all('SELECT * FROM requests ORDER BY id').map((r) => JSON.parse(r.resp_headers));
  return { store, instance, row, bodies, headersNow };
}

test('a script with an address, and the digest the page asks for', (t) => {
  const old = 'send("old")';
  const page = `<script src=/a.js integrity="${digest(old)}"></script>`;
  const { store, instance, row, bodies, headersNow } = saved(
    t,
    [
      { url: 'https://a.test/', body: page },
      { url: 'https://a.test/a.js', type: 'Script', headers: { 'Content-Type': 'application/javascript; charset=iso-8859-1', etag: 'x' }, body: old }, // prettier-ignore
      { url: 'https://a.test/b.js', type: 'Script', body: 'send("other")' },
    ],
    { url: 'https://a.test/a.js', text: old },
  );
  const own = 'send("neu é")';
  assert.deepEqual(putInPlace(store, instance, row, own), { text: own, where: 'address', times: 1, digests: 1 });
  assert.equal(String(bodies()[0]), page.replace(digest(old), digest(own)));
  assert.equal(String(bodies()[1]), own);
  assert.equal(String(bodies()[2]), 'send("other")');
  assert.deepEqual(headersNow()[1], { etag: 'x', 'content-type': 'application/javascript; charset=utf-8' });
});

test('a script inside a page, with Windows line breaks and a digest in the policy', (t) => {
  const old = 'let a = "ü";\nsend(a);';
  const policy = `script-src 'self' '${digest(old, 'sha256')}'`;
  const { store, instance, row, bodies, headersNow } = saved(
    t,
    [
      {
        url: 'https://a.test/?q=1',
        headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': policy },
        body: `<p>ü</p>\r\n<script>${old.replace('\n', '\r\n')}</script><script>send(2)</script>`,
      },
    ],
    { url: 'https://a.test/?q=1#top', text: old },
  );
  const own = 'send("</script>" + `<!--` + /<\\/script>/.source, "é")';
  const { text, ...rest } = putInPlace(store, instance, row, own);
  assert.deepEqual(rest, { where: 'page', times: 1, digests: 1 });
  assert.equal(text, 'send("\\x3c/script>" + `\\x3c!--` + /<\\/script>/.source, "é")');
  assert.equal(String(bodies()[0]), `<p>ü</p>\n<script>${text}</script><script>send(2)</script>`);
  assert.equal(headersNow()[0]['content-security-policy'], `script-src 'self' '${digest(text, 'sha256')}'`);
});

test('what cannot be put in place is said', (t) => {
  const old = 'send(1)';
  const page = { url: 'https://a.test/', headers: { 'content-type': 'text/html; charset=windows-1252' }, body: `<script>${old}</script>` }; // prettier-ignore
  const put = (script, own) => {
    const { store, instance, row } = saved(t, [page], script);
    return () => putInPlace(store, instance, row, own);
  };
  const here = { url: page.url, text: old };
  assert.throws(put({ url: '', kind: 'eval', text: old }, 'x'), /made while the page ran \(eval\)/);
  assert.throws(put({ url: page.url, text: 'send(2)' }, 'x'), /No stored answer holds exactly this script/);
  assert.throws(put(here, 'send("é")'), /only have ASCII/);
  assert.throws(put(here, 'send(String.raw`</script>`)'), /cannot stand inside a page/);
  assert.equal(put(here, 'send(3)')().times, 1);
  assert.throws(() => checkSyntax('a b c'), /not a script that can be parsed/);
});

test('other line breaks do not change what a script does', () => {
  const source = 'function f(a) { "use strict"; return a + 1 } const g = () => ({ a: 1 }), h = (x) => { return\nx }; class C { m() { return f(2) } }\n[f(1), g().a, h(1), new C().m()].join()'; // prettier-ignore
  const spaced = otherSpacing(source);
  assert.equal(spaced.split('\n').length, source.split('\n').length + 3);
  const [before, after] = [source, spaced].map((s) => (0, eval)(`(() => { ${s.replace('[f(1)', 'return [f(1)')} })()`));
  assert.equal(after, before);
});
