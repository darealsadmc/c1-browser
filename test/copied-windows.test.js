// "Copy as cURL" for cmd and PowerShell: the line, run by the shell itself, sends what was recorded, and nothing that a
// page chose gets out of its quotes.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import test from 'node:test';
import { pageModule } from './page-files.js';

const { asCmd, asPowerShell } = await pageModule('copy-windows.js');
const skip = process.platform !== 'win32' && 'only on Windows';

// The curl of Windows and no other.
const system = path.join(process.env.SystemRoot ?? '', 'System32');
const env = { ...process.env, PATH: `${system};${path.join(system, 'WindowsPowerShell', 'v1.0')}`, Path: undefined };
const run = (program, args, input) =>
  new Promise((done) => {
    const shell = spawn(path.join(system, program), args, { windowsHide: true, env });
    let said = '';
    for (const out of [shell.stdout, shell.stderr]) out.on('data', (d) => (said += d));
    shell.on('close', () => done(said));
    shell.stdin.end(input);
  });
const SHELLS = {
  cmd: [asCmd, (line) => run('cmd.exe', ['/q', '/d', '/k'], `${line}\n`)],
  PowerShell: [
    asPowerShell,
    (line) => run('WindowsPowerShell/v1.0/powershell.exe', ['-NoProfile', '-Command', '-'], `${line}\n\n`),
  ],
};

// Answers every request and keeps its bytes, also with a method that the server of Node refuses.
async function listen(t) {
  const got = [];
  const server = net.createServer((socket) => {
    let text = '';
    socket.on('error', () => {});
    socket.on('data', (d) => {
      text += d.toString('latin1');
      const [head, body] = [text.split('\r\n\r\n', 1)[0], text.slice(text.indexOf('\r\n\r\n') + 4)];
      if (!text.includes('\r\n\r\n') || body.length < Number(/^content-length: (\d+)/im.exec(head)?.[1] ?? 0)) return;
      const [first, ...headers] = head.split('\r\n');
      const [method, url] = first.split(' ');
      got.push({ method, url, body, headers: Object.fromEntries(headers.map((h) => [h.split(':', 1)[0], h.slice(h.indexOf(':') + 1).trimStart()])) }); // prettier-ignore
      socket.end('HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  return { got, home: `http://127.0.0.1:${server.address().port}` };
}

const EVIL = `"&echo ran&" %PATH% %PATH:a=b% ^ | < > ! $(echo ran) \`echo ran\` 'x' '@ \\ \\\\" \\" end\\`;
const text = [['Content-Type', 'text/plain']];
const CASES = [
  [{ url: '/x?f={%22a%22:1,2}&b=[1-3]&c=%PATH%' }],
  [{ url: '/', method: "X`&|^%PATH%$!'" }],
  [{ url: '/', method: 'HEAD' }],
  [{ url: '/' }, { sentHeaders: [['X-A', EVIL], ['X-Empty', '']] }], // prettier-ignore
  [
    { url: '/', method: 'POST' },
    { sentHeaders: text, upload: { text: EVIL } },
  ],
  [
    { url: '/', method: 'POST' },
    { sentHeaders: [], upload: { text: `{\n "a": 1\n}\n'@\necho ran\n\n%PATH%` } },
  ],
  [
    { url: '/', method: 'POST' },
    { sentHeaders: text, upload: { text: '@C:/x' } },
  ],
  [
    { url: '/', method: 'POST' },
    { sentHeaders: text, upload: { text: 'ä€\0\t\r\n' } },
  ],
  [
    { url: '/', method: 'POST' },
    { sentHeaders: text, upload: { hex: '00ff27' } },
  ],
];

for (const [name, [make, paste]] of Object.entries(SHELLS))
  test(`${name} sends what was recorded`, { skip, timeout: 60000 }, async (t) => {
    const { got, home } = await listen(t);
    let refused = 0;
    for (const [{ url, method = 'GET' }, details = {}] of CASES) {
      const line = make({ method, url: home + url }, details);
      if (line === undefined) {
        refused++;
        continue;
      }
      got.length = 0;
      const said = await paste(line);
      assert.equal(got.length, 1, `${line}\n${said}`);
      const [one] = got;
      const { text: body = '', hex } = details.upload ?? {};
      assert.deepEqual([one.method, one.url], [method, url]);
      assert.equal(one.body, Buffer.from(hex ?? body, hex ? 'hex' : 'utf8').toString('latin1'));
      for (const [key, value] of details.sentHeaders ?? []) assert.equal(one.headers[key], value);
      if (details.sentHeaders?.length === 0) assert.equal(one.headers['Content-Type'], undefined);
      assert.doesNotMatch(said, /^ran/m);
    }
    assert.equal(refused, name === 'cmd' ? 2 : 0, 'cmd cannot hold bytes and letters outside ASCII');
  });

test('a line that the shell would cut or change is not offered', () => {
  const big = { sentHeaders: text, upload: { text: 'a'.repeat(9000) } };
  assert.equal(asCmd({ method: 'POST', url: 'http://a.example/' }, big), undefined);
  assert.match(asPowerShell({ method: 'POST', url: 'http://a.example/' }, big), /a{9000}/);
  for (const make of [asCmd, asPowerShell])
    assert.equal(make({ method: 'GET', url: 'http://a.example/' }, { sentHeaders: [['X-A', 'ä']] }), undefined);
});

test('the button for cmd says when a line holds what cmd /v:on replaces', async () => {
  const { titleOf } = await pageModule('request-view.js');
  const item = { method: 'GET', url: 'https://a.example/' };
  const wild = { sentHeaders: [['x-a', '!PATH!']] };
  assert.match(titleOf('cURL (cmd)', item, wild), /\/v:on replaces/);
  assert.equal(titleOf('cURL (cmd)', item, {}), 'Copy as cURL (cmd)');
  assert.equal(titleOf('cURL (bash)', item, wild), 'Copy as cURL (bash)');
});
