// A recording as one file for another computer: everything comes back, and nobody can change it unseen.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { gunzipSync, gzipSync } from 'node:zlib';
import { readBundle, writeBundle } from '../src/bundle.js';
import { desk } from './desk.js';
import { shop } from './shop.js';

test('a bundle has the whole recording, says what a replay lacks, and is taken in elsewhere', async (t) => {
  const [here, there] = [desk(t, { typed: true }), desk(t, { typed: true })];
  const recording = here.file('visit.c1rec', shop());
  const made = await here.call('bundle', { recording });
  const { file } = made;
  assert.equal(path.dirname(file), path.join(here.store.dir, 'bundles'));
  assert.match(made.missing[0].note, /answers of the browser, which were only counted/);

  const answer = await there.call('import', { recording: file });
  assert.equal(answer.recording, '1');
  assert.deepEqual(answer.missing, made.missing);
  const events = async (x, name) => (await x.call('events', { recording: name, limit: 500 })).events.length;
  assert.equal(await events(there, '1'), await events(here, recording));
  const [{ n }] = there.store.all("SELECT count(*) n FROM requests WHERE req_headers LIKE '%sid=q8c1%'");
  assert.equal(n, 1, 'cookies are in it');
});

test('a damaged, changed or foreign file is refused', (t) => {
  const x = desk(t);
  const part = x.file('visit.c1rec', shop());
  const file = path.join(x.dir, 'a.c1bundle');
  writeBundle([part, part], file, { url: 'https://shop.example/' });
  assert.throws(() => writeBundle([part], file), /EEXIST/, 'never over another file');
  assert.deepEqual(readBundle(file).parts[1], fs.readFileSync(part));
  const whole = gunzipSync(fs.readFileSync(file));
  const end = whole.indexOf('\n');
  const head = JSON.parse(whole.subarray(0, end));
  const refuse = (bytes, why) => assert.throws(() => readBundle(x.file('b.c1bundle', bytes)), why);
  const pack = (change, rest = whole.subarray(end + 1)) =>
    gzipSync(Buffer.concat([Buffer.from(`${JSON.stringify({ ...head, ...change })}\n`), rest]));
  assert.doesNotThrow(() => readBundle(x.file('b.c1bundle', pack({}))));
  const changed = Buffer.from(whole.subarray(end + 1));
  changed[changed.length - 9] ^= 1;
  refuse(pack({}, changed), /was changed/);
  refuse(pack({}, Buffer.concat([changed, changed])), /was changed/);
  refuse(pack({ parts: head.parts.slice(1) }), /something behind/);
  refuse(pack({ parts: [{ size: -1, sha256: '' }] }), /was changed/);
  refuse(pack({ parts: [] }), /no recording/);
  refuse(pack({ version: 2 }), /version 2/);
  refuse(pack({ format: 'other' }), /no bundle/);
  refuse(gzipSync('hello'), /no bundle/);
  refuse(Buffer.from('hello'), /no bundle, or it is damaged/);
});

test('an agent cannot carry hidden sites out with it', async (t) => {
  const x = desk(t, { typed: true });
  const recording = x.file('visit.c1rec', shop());
  const made = await x.call('bundle', { recording });
  const profile = path.join(x.store.dir, 'profile');
  fs.mkdirSync(profile, { recursive: true });
  fs.writeFileSync(path.join(profile, 'C1 agents.json'), JSON.stringify({ level: 'read', hidden: ['shop.example'] }));
  const said = async (name, input) => {
    const answer = await x.call(name, input).catch((e) => ({ error: e.message }));
    return JSON.stringify(answer);
  };
  assert.match(await said('bundle', { recording }), /hidden from agents/);
  assert.match(await said('import', { recording: made.file }), /hidden from agents/);
  assert.equal(x.store.all('SELECT count(*) n FROM instances')[0].n, 0);
});
