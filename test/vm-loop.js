// A small VM whose registers are known at every step, and the recording of a script with every step.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { keepTrace } from '../src/vm-recording.js';

// Register 1 counts down from 4, register 2 adds it up: 4, 7, 9, 10.
const PROGRAM = [1, 1, 4, 1, 2, 0, 2, 2, 1, 3, 1, 1, 4, 1, 6, 5, 2];
export const LOOP = `var C=[${PROGRAM}];(function(){var r=[0,0,0],p=0,on=1,a,b,out;while(on){switch(C[p++]){
case 1:a=C[p++];r[a]=C[p++];break;case 2:a=C[p++];b=C[p++];r[a]=r[a]+r[b];break;case 3:a=C[p++];r[a]=r[a]-C[p++];break;
case 4:a=C[p++];b=C[p++];if(r[a])p=b;break;case 5:out=r[C[p++]];on=0}}return out})()`;

export function folderOf(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-desk-'));
  const remove = () => fs.rmSync(folder, { recursive: true, force: true });
  t.after(() => {
    try {
      remove();
    } catch {
      process.once('exit', remove); // A browser that a later step of the test ends still has it open.
    }
  });
  return folder;
}

// The recording of a script as the page would open it.
export async function traceFile(t, source) {
  const folder = folderOf(t);
  const [script, file] = ['vm.js', 'trace.c1rec'].map((name) => path.join(folder, name));
  fs.writeFileSync(script, source);
  assert.equal(await keepTrace(null, script, file), fs.statSync(file).size);
  return file;
}
