// The commands about recordings as somebody types them.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { desk } from './desk.js';
import { OpenBrowser } from './open-browser.js';
import { shop } from './shop.js';

const CLI = path.join(import.meta.dirname, '../src/cli.js');
const env = { ...process.env, C1_PROFILE: undefined };

test('every command about recordings works from the command line', async (t) => {
  const { dir, file } = desk(t);
  const data = path.join(dir, 'typed');
  const recording = file('shop.c1rec', shop());
  new OpenBrowser(path.join(data, 'profile')).write(shop());
  const c1 = (...words) =>
    new Promise((ok) => {
      const args = [CLI, ...words, '--plain', '--data', data];
      execFile(process.execPath, args, { env }, (error, out, problem) => ok(error ? problem : JSON.parse(out)));
    });
  const all = await Promise.all([
    c1('browser'),
    c1('news', '--since', '8'),
    c1('events', 'live', 'send'),
    c1('overview', recording),
    c1('scripts', 'live'),
    c1('sensors', 'live'),
    c1('why', 'live', '5'),
    c1('value', recording, '5'),
    c1('source', 'live', '5'),
    c1('request', 'live', '3'),
    c1('body', 'live', '3', 'sent'),
    c1('follow', 'live', '3'),
    c1('find', recording, 'toDataURL', '--kind', 'code'),
    c1('ask', 'live', 'readers', 'screen'),
    c1('ask', recording, 'between', '5', '20ms'),
  ]);
  for (const answer of all) assert.equal(typeof answer, 'object', String(answer));
  const [browser, news, events, , , , why, value, , request, body, follow, find, , between] = all;
  assert.equal(browser.running, true);
  assert.equal(news.total, 3);
  assert.equal(events.total, 3);
  assert.equal(why.event, 5);
  assert.equal(value.value, 1920);
  assert.match(request.request.what, /^POST/);
  assert.match(body.data, /^\{"d":/);
  assert.equal(follow.packed.sure, true);
  assert.equal(find.code.total, 1);
  assert.ok(between.events.total);
  assert.match(await c1('why', 'live', '4000'), /has no event 4000/);
});
