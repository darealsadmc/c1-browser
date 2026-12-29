// "Copy as cURL": the copied command, run by curl itself, sends what was recorded.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import http from 'node:http';
import test from 'node:test';
import { pageModule } from './page-files.js';

const { asCurl } = await pageModule('copy.js');
const missing = spawnSync('bash', ['-c', 'command -v curl']).status !== 0 && 'no bash with curl';

const run = (command) =>
  new Promise((done) => {
    const shell = spawn('bash', ['-s']);
    let said = '';
    shell.stderr.on('data', (d) => (said += d));
    shell.on('close', (code) => done({ code, said }));
    shell.stdin.end(`${command}\n`);
  });

test('one request arrives with its address, headers and body', { skip: missing, timeout: 30000 }, async (t) => {
  const got = [];
  const server = http.createServer(async (q, r) => {
    const body = Buffer.concat(await q.toArray());
    got.push({ method: q.method, url: q.url, headers: q.headers, body: body.toString('latin1') });
    r.end('ok');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const home = `http://127.0.0.1:${server.address().port}`;
  const send = async (item, details) => {
    got.length = 0;
    const { code, said } = await run(
      `set -o history -o histexpand\n${asCurl({ method: 'GET', ...item, url: home + item.url }, details)}`,
    );
    assert.equal(code, 0, said);
    assert.equal(got.length, 1, `${item.url} is one request`);
    return got[0];
  };

  for (const url of ['/x?filter={%22a%22:1,%22b%22:2}', '/x?filter={%22a%22:1}', '/x?ids[0]=1', '/x?a=[1-3]'])
    assert.equal((await send({ url })).url, url);
  assert.equal((await send({ url: '/', method: 'HEAD' })).method, 'HEAD');
  assert.equal((await send({ url: '/' }, { sentHeaders: [['X-Empty', '']] })).headers['x-empty'], '');

  // A page may name a method like this one, and the shell must not run what stands in it.
  const method = new Request(home, { method: 'X`ran`' }).method;
  const { said } = await run(`ran() { echo it ran >&2; }\n${asCurl({ method, url: 'http://127.0.0.1:1/' })}`);
  assert.doesNotMatch(said, /it ran/);
  assert.doesNotMatch(asCurl({ method: 'GET', url: home }, { sentHeaders: [['@file', '']] }), /@file/);

  const post = { url: '/', method: 'POST' };
  const typed = [['Content-Type', 'text/plain']];
  const none = await send(post, { sentHeaders: [], upload: { text: 'a=1' } });
  assert.deepEqual([none.body, none.headers['content-type']], ['a=1', undefined]);
  const zero = await send(post, { sentHeaders: typed, upload: { text: 'a\0b' } });
  assert.deepEqual([zero.body, zero.headers['content-type']], ['a\0b', 'text/plain']);
  assert.equal((await send(post, { sentHeaders: typed, upload: { hex: '00ff27' } })).body, "\0\xff'");
  // Line ends of a form, letters that a terminal acts on, and what the history of bash looks for.
  const form = '--X\r\nContent-Disposition: form-data; name="f"\r\n\r\nhi\r\n--X--\r\n';
  for (const text of [
    form,
    "\t\x1b[201~\x03 it's\\ !ls \\' !1 $(ran) %s\n",
    '\ufeff\u009b\u202e\u00e4',
    'a%s\\n\r\n'.repeat(30_000),
  ])
    assert.equal(
      (await send(post, { sentHeaders: typed, upload: { text } })).body,
      Buffer.from(text).toString('latin1'),
    );
});
