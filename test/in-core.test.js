// The core inside of this thread: what is wrong with a question or has no room ends that question and no other one, and
// the C1 page gets the same answers with its own platform.js.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { copyCore, copyInterface } from '../scripts/interface.js';
import { decodersFrom, dispatchFrom, searchedBy } from '../src/core.js';
import { TooMuch, watched } from '../src/limit.js';
import { CORE } from '../src/platform.js';
import { traceOf } from '../src/step-traces.js';
import { skip as noCore } from './built-core.js';
import { skip as noHook } from './hook.js';
import { INSIDE } from './frame-forms.js';

const skip = noCore || noHook;
const SOURCE = `${INSIDE['in a variable']}\nf(7);`;
const recordsOf = async (source = SOURCE) => (await traceOf(source))[0];
// Texts, tables and numbers of an answer, as text
const said = ({ numbers, calls, isWhole, own }) => [[...numbers], [...calls.keys()], isWhole, [...own.places]];
const found = ({ dispatch }) => [
  dispatch.site,
  dispatch.count,
  dispatch.path,
  dispatch.fetch.offset,
  [...dispatch.heads],
];

test('a damaged trace gets no answer, and the next one does', { skip }, async () => {
  const whole = said(decodersFrom(await recordsOf()));
  for (const [name, damage] of Object.entries({
    'a function that does not exist': (bytes) => bytes.fill(1, 40, 60),
    'numbers without an end': (bytes) => bytes.fill(255, bytes.length - 40),
    'any bytes': (bytes) => bytes.forEach((_, n) => (bytes[n] = Math.imul(n ^ 91, 73244475) >>> 7)),
  })) {
    const records = await recordsOf();
    for (const r of records) if (r.kind === 'Steps') damage((r.fields.value = Buffer.from(r.fields.value)));
    assert.equal(decodersFrom(records), null, name);
    assert.match(searchedBy(records), /^JavaScript, because c1-core: ./, name);
    assert.deepEqual(said(decodersFrom(await recordsOf())), whole, `after ${name}`);
  }
});

test('a search that finds no room says so, and the next one is answered', { skip }, async (t) => {
  const { C1_MEGABYTES } = process.env;
  t.after(() =>
    C1_MEGABYTES === undefined ? delete process.env.C1_MEGABYTES : (process.env.C1_MEGABYTES = C1_MEGABYTES),
  );
  // Every round makes an object that stays.
  const source = 'const all = []; for (let i = 0; i < 40000; i++) all.push({ i }); all.length';
  const records = await recordsOf(source);
  process.env.C1_MEGABYTES = '4';
  assert.throws(
    () => decodersFrom(records),
    (e) => e instanceof TooMuch && /stopped at step \d+ of the trace, .* it needs more than 4 MB \(/.test(e.message),
  );
  delete process.env.C1_MEGABYTES;
  assert.equal(decodersFrom(records).isWhole, true);
});

test('a place that was found before somebody stopped the search is given', { skip }, async (t) => {
  t.after(() => watched(null));
  // The same instructions again and again, so that half of them say as much as all.
  const source = `const C = [0, 1, 2, 3, 4], S = { p: 0, x: 1 }; for (let n = 0; n < 30000; n++) switch (C[S.p++ % 5]) {
    case 0: S.x += 3; break; case 1: S.x *= 5; break; case 2: S.x ^= 9; break; case 3: S.x |= 1; break; default: S.x %= 1e6; } S.x`;
  const records = await recordsOf(source);
  const decoders = decodersFrom(records);
  const whole = dispatchFrom(records, decoders, {});
  assert.equal(whole.until, Infinity);
  let part = 0;
  watched({ tell: (one) => (part = one.part), often: 0, stops: () => Number(part > 0.5) });
  const { dispatch, ended, until } = dispatchFrom(records, decoders, {});
  assert.match(ended, /^Stopped at step \d+ of the trace, 5\d %/);
  assert.equal(dispatch.site, whole.dispatch.site);
  assert.ok(dispatch.count > whole.dispatch.count * 0.4 && dispatch.count < whole.dispatch.count * 0.7);
  assert.ok(until > 0 && until < Infinity);
  assert.deepEqual(found(dispatchFrom(records, decoders, {})), found(whole), 'one stop ends one search');
});

test('the C1 page gets the same answers with its own platform.js', { skip }, async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-page-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  copyInterface(folder);
  assert.match(copyCore(folder), /c1-core\.wasm -> /);
  const files = path.join(folder, 'c1-interface');
  fs.writeFileSync(path.join(files, 'package.json'), '{"type":"module"}');
  // The worker waits for its file.
  globalThis.XMLHttpRequest = class {
    open(...given) {
      this.given = given;
    }
    send() {
      assert.deepEqual(this.given, ['GET', CORE, false]);
      this.response = Uint8Array.from(fs.readFileSync(path.join(files, CORE))).buffer;
    }
  };
  t.after(() => delete globalThis.XMLHttpRequest);
  const page = await import(pathToFileURL(path.join(files, 'core.js')));
  const [mine, theirs] = [await recordsOf(), await recordsOf()];
  const [here, there] = [decodersFrom(mine), page.decodersFrom(theirs)];
  assert.equal(page.searchedBy(theirs), 'Rust');
  assert.deepEqual(said(there), said(here));
  assert.deepEqual(found(page.dispatchFrom(theirs, there, {})), found(dispatchFrom(mine, here, {})));
});
