// A module can be traced in the V8 test program too, and what it exports is a variable like any other.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { IN_MODULES } from '../bench/language/bytecodes.js';
import { bytecodesOf, measure } from '../bench/language/measure.js';
import { Shadow, stepsOf } from '../src/shadow.js';
import { sourceOf, traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';
import { folderOf } from './vm-loop.js';

const waits = { skip, todo: 'comes with the V8 test program of build 53' };

for (const [of, code, ...inputs] of IN_MODULES)
  test(`a program that keeps values in what its module exports is read: ${of}, ${code}`, waits, async () => {
    const ran = await bytecodesOf({ of, code, inputs });
    for (const name of of.split(' ')) assert.ok(ran.has(name), name);
    const { mark, why } = (await measure([{ of, code, inputs }])).get(of);
    assert.equal(mark, 'exact', why);
  });

test('a file that ends in .mjs is run as a module, also when it waits', waits, async (t) => {
  const file = path.join(folderOf(t), 'program.mjs');
  fs.writeFileSync(
    file,
    `export let sum = 0;
    const add = (n) => { sum += n; };
    add(await Promise.resolve(4));
    add(Number('38'));
    export { sum as other };
    const seen = [sum];`,
  );
  const stored = [];
  const threads = await sourceOf(null, file).trace();
  new Shadow(threads[0], { write: (cell, node) => stored.push(node.v) }).run(stepsOf(threads[0]));
  assert.deepEqual(threads.notes, []);
  assert.ok(stored.includes(4) && stored.at(-1) === 42, String(stored));
});

test('an error in a module, and a module that wants another one, are told', waits, async () => {
  const notesOf = async (source) =>
    (await traceOf(source, undefined, undefined, undefined, { isModule: true })).notes.join();
  assert.match(await notesOf('export const a = 1;\nmissing();'), /at line 2, column 1 .*missing is not defined/);
  await assert.rejects(notesOf('import a from "./b.js"; a();'), /The script threw an error/);
});
