// The tools without our own engine: a Brave that knows nothing of C1 is enough to record a page and to compare visits.
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { once } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

const CLI = path.join(import.meta.dirname, '../src/cli.js');
const BASELINE = process.env.C1_BASELINE ?? path.join(process.env.C1_SRC ?? 'C:\\src\\c1', 'baseline/brave.exe');
const skip = !fs.existsSync(BASELINE) && 'no Brave without our changes, C1_BASELINE names one';
const PAGE = '<title>demo</title><script src="/app.js"></script>';
const SCRIPT = `fetch('/collect', { method: 'POST', body: JSON.stringify({ w: screen.width, t: Date.now() }) })`;

/** `c1` with these words, in a folder of its own. `env`: what its environment holds besides or instead */
async function begun(t) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-ordinary-'));
  const site = http.createServer((q, r) => {
    const isScript = q.url === '/app.js';
    r.setHeader('content-type', isScript ? 'text/javascript' : 'text/html');
    r.end(isScript ? SCRIPT : PAGE);
  });
  await once(site.listen(0, '127.0.0.1'), 'listening');
  t.after(() => {
    site.close();
    site.closeAllConnections();
    fs.rmSync(data, { recursive: true, force: true });
  });
  const c1 = async (...words) => {
    const env = { ...process.env, C1_BROWSER: BASELINE };
    const { stdout } = await promisify(execFile)(process.execPath, [CLI, ...words, '--data', data], { env, encoding: 'utf8' }); // prettier-ignore
    return stdout;
  };
  return { c1, url: `http://127.0.0.1:${site.address().port}/` };
}

test('two visits are recorded, and the field that changes is found', { skip }, async (t) => {
  const { c1, url } = await begun(t);
  const captured = await c1('capture', url, '--n', '2', '--label', 'demo', '--headless');
  assert.equal(captured.match(/requests=\d+ scripts=1 gaps=0/g)?.length, 2, captured);
  const differs = await c1('diff', 'demo', '--plain');
  assert.match(differs, /\/collect.*body\(json\)\.t/);
  assert.doesNotMatch(differs, /body\(json\)\.w/);
});

test('a page is watched', { skip }, async (t) => {
  const { c1, url } = await begun(t);
  const { pages } = JSON.parse(await c1('watch', url, '--seconds', '2', '--headless', '--plain'));
  assert.ok(pages.some((page) => page.title === 'demo'));
});

test('a command in a thread finds Brave, however the shell writes the names of the environment', (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-ordinary-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const program = path.join(folder, 'BraveSoftware/Brave-Browser/Application/brave.exe');
  fs.mkdirSync(path.dirname(program), { recursive: true });
  fs.writeFileSync(program, ''); // Is found and cannot be started
  const { SystemRoot, TEMP } = process.env;
  const env = { SystemRoot, TEMP, PROGRAMFILES: folder, C1_SRC: folder };
  const words = [CLI, 'watch', 'http://127.0.0.1:9/', '--seconds', '1', '--headless', '--data', folder];
  const { stderr } = spawnSync(process.execPath, words, { env, encoding: 'utf8' });
  assert.doesNotMatch(stderr, /Brave not found/);
  assert.match(stderr, /error/);
});
