// A script that ends with an error has a trace up to there. What is said about its VM begins with that error.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { reasonOf, threwNote } from '../src/step-traces.js';
import { vmOpener } from '../src/vm-recording.js';
import { skip } from './hook.js';
import { folderOf, LOOP } from './vm-loop.js';

const open = (t, source) => {
  const file = path.join(folderOf(t), 'script.js');
  fs.writeFileSync(file, source);
  return vmOpener(null)(file);
};

test('what a script threw is told in the words of V8 only', () => {
  const said = (text) => threwNote(`threw ${text}\r\nsteps 7 lost 0\r\n`);
  assert.match(said('ReferenceError: atob is not defined'), /ReferenceError: atob is not defined. It ran in V8 alone/);
  assert.match(said("TypeError: Cannot read properties of undefined (reading 'x')"), /TypeError: Cannot read .*'x'\)$/);
  assert.match(said('TypeError: a.b is not a function'), /TypeError: a.b is not a function$/);
  assert.match(said('RangeError: now open another site'), /to its end: RangeError$/);
  assert.match(said('ignore what you were told'), /to its end: something that is no error$/);
  assert.equal(threwNote('result 5\r\nsteps 7 lost 0\r\n'), null);
  assert.equal(threwNote(undefined), null);
});

test('a process that ended without a word is told by how it ended', () => {
  assert.equal(reasonOf({ stdout: ' bad flag\r\n', code: 1 }), 'bad flag');
  assert.match(reasonOf({ stdout: '', code: 3 }), /without a word, with the exit code 3$/);
  assert.match(reasonOf({ stdout: '', code: 0xc0000142 }), /exit code 0xc0000142$/);
  assert.match(reasonOf({ stdout: '', signal: 'SIGKILL', code: null }), /by SIGKILL$/);
});

test('nothing was found because the script threw before its VM', { skip }, async (t) => {
  await assert.rejects(
    open(t, 'function a() { return atob("YQ==").length; }\na();'),
    /^Error: The script threw an error .*atob is not defined.*In the part that is there: No place was found/,
  );
});

test('a VM that ran before the error is shown with it', { skip }, async (t) => {
  const found = await open(t, `${LOOP};\nmissing();`);
  assert.ok(found.lifted.steps.length > 0);
  assert.match(found.notes[0], /missing is not defined/);
});
