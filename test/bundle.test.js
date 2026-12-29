// A recording as one file for another computer: everything comes back, and nobody can change it unseen.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { gunzipSync, gzipSync } from 'node:zlib';
import { compile } from '../bench/compile.js';
import { readBundle, writeBundle } from '../src/bundle.js';
import { comparePrograms, isProgram, lengthOf, programOf } from '../src/kept-program.js';
import { vmOpener } from '../src/vm-recording.js';
import { desk } from './desk.js';
import { skip } from './hook.js';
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
  refuse(pack({ parts: [{}] }), /was changed/);
  refuse(pack({ parts: [] }), /no recording/);
  refuse(pack({ version: 3 }), /version 3/);
  refuse(pack({ version: 2 }), /was changed/);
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

const VM = `function f(salt) {
  let h = 7;
  for (let i = 0; i < 5; i++) h = Math.imul(h ^ i, 16777619) + salt;
  return h; }`;
const own = { script: 'a'.repeat(64), start: 0 };

test('the decoded program of a VM goes with it, and the VM proves it again', { skip }, async (t) => {
  const x = desk(t);
  const open = vmOpener(x.store);
  const source = (name, seed) => x.file(name, compile(VM, { seed }).source([23]));
  const [one, other] = [source('one.js', 3), source('other.js', 8)];
  const program = programOf(await open(one), own);
  assert.ok(isProgram(program));
  const file = path.join(x.dir, 'a.c1bundle');
  writeBundle([x.file('visit.c1rec', shop())], file, { programs: [program] });
  const [kept] = readBundle(file).programs;
  assert.deepEqual(kept, program);
  // It ran a second time, and gives the same words.
  const again = comparePrograms(kept, programOf(await open(one), own));
  assert.deepEqual([again.same, again.total, again.instructions], [true, 0, lengthOf(program)]);
  // Another build of the same VM is another program, and so is one with a single word changed.
  assert.equal(comparePrograms(kept, programOf(await open(other), own)).same, false);
  const forged = structuredClone(kept);
  forged.runs[0][2][2] += '1';
  const { same, total, differs } = comparePrograms(forged, program);
  assert.deepEqual([same, total, differs[0].address], [false, 1, kept.runs[0][2][0]]);
  assert.equal(comparePrograms({ runs: [[]] }, { runs: [[]] }).same, false, 'nothing is no proof');
});

test('what is no program is not taken from a bundle', () => {
  const good = { ...own, runs: [[['1', '2', 'a=3', 'r = 3']]] };
  assert.ok(isProgram(good));
  const bad = [null, {}, { ...good, script: 'x' }, { ...good, start: '0' }, { ...good, runs: [] }, { ...good, runs: [[['1', 2, '', '']]] }, { ...good, runs: [{ length: 1 }] }]; // prettier-ignore
  for (const x of bad) assert.equal(isProgram(x), false, JSON.stringify(x));
});
