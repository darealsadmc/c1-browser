// The commands that open a browser, started as a person starts them.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const CLI = path.join(import.meta.dirname, '../src/cli.js');
const PAGE = `<!doctype html><script>
  fetch('/collect', { method: 'POST', body: 'cores=' + navigator.hardwareConcurrency });
</script>`;

test('capture, replay, ls, show, diff and watch work from the command line', async (t) => {
  const site = http.createServer((request, response) => {
    response.setHeader('content-type', 'text/html');
    response.end(request.url === '/' ? PAGE : 'ok');
  });
  await new Promise((ready) => site.listen(0, '127.0.0.1', ready));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-test-'));
  t.after(async () => {
    site.closeAllConnections();
    site.close();
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });
  const home = `http://127.0.0.1:${site.address().port}/`;
  const c1 = (...words) =>
    new Promise((done, failed) => {
      execFile(process.execPath, [CLI, ...words, '--data', dir], (error, out, said) => {
        if (error) failed(new Error(`c1 ${words[0]}: ${said}`));
        else done(out);
      });
    });

  assert.match(
    await c1('capture', home, '--headless', '--label', 'mine'),
    /^#1 \[mine\] http.* requests=\d+ scripts=1/,
  );
  assert.match(await c1('replay', '1', '--headless'), /^#2 \[replay-1\]/);
  assert.equal((await c1('ls')).trim().split('\n').length, 2);
  assert.match(await c1('show', '1'), /POST 200 http.*\/collect/);
  await c1('diff', 'mine', 'replay-1', '--all');
  assert.match(await c1('watch', home, '--headless', '--seconds', '3', '--plain'), /hardwareConcurrency/i);
});
