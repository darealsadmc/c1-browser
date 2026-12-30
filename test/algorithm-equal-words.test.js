// What a recording cannot show about a hash or cipher has to be told: two equal words can change places without giving
// anything else. And a hash can stand in two functions of a program.
import assert from 'node:assert/strict';
import test from 'node:test';
import { compareRun } from '../src/algorithm-runs.js';
import { decompile } from '../src/decompile.js';
import { explain } from '../src/explain.js';
import { lift } from '../src/lift.js';
import { parse } from '../src/scopes.js';
import { render } from '../src/untrusted.js';
import { abc, other, recorded, SAMPLES } from './algorithm-samples.js';
import { run, skip } from './hook.js';

const compared = (name, args, change = (code) => code) => {
  const [source] = SAMPLES[name];
  const code = change(source);
  const { result, run: numbers } = recorded(parse(code), code, args);
  return { result, code, ...compareRun(name, numbers) };
};
const HASHES = ['MD4', 'MD5', 'SHA-1', 'SHA-256', 'RIPEMD-160', 'RIPEMD-128'];

test('equal words of a block hide their order, and the answer says how many there are', () => {
  for (const name of HASHES) {
    const all = compared(name, [Array(16).fill(0x1234567)]);
    assert.equal(all.compared, undefined, name);
    assert.match(all.notCompared.join(), /all 16 words of the block are equal/, name);
    const short = compared(name, [abc(name !== 'SHA-1' && name !== 'SHA-256')]);
    assert.match(short.compared, /^a block of/, name);
    assert.deepEqual(short.notCompared.slice(1), [
      'which word of the block a step takes: 14 of 16 are equal to another one',
    ]);
    assert.equal(compared(name, [other]).notCompared.length, 1, name);
  }
});

test('a cipher whose key is four times the same word is not certain, as a copy with another order is the same', () => {
  const change = (code) => code.replace('sum >>> 11', 'sum >>> 9');
  const same = [[1, 2], [7, 7, 7, 7]]; // prettier-ignore
  const [right, wrong] = [compared('XTEA', same), compared('XTEA', same, change)];
  assert.notEqual(right.code, wrong.code);
  assert.equal(right.result, wrong.result);
  for (const { compared: whole, notCompared } of [right, wrong]) {
    assert.equal(whole, undefined);
    assert.match(notCompared.join(), /all 4 words of its key are equal/);
  }
  const some = compared('XTEA', [[1, 2], [7, 7, 8, 9]]); // prettier-ignore
  assert.equal(some.compared, '32 rounds');
  assert.match(some.notCompared[1], /2 of 4 are equal/);
  // What C1 says itself is not marked as a text of the page.
  assert.deepEqual(render({ not_compared: some.notCompared }, true), { not_compared: some.notCompared });
});

test('a MurmurHash3 says which of its last steps is missing', () => {
  const name = 'MurmurHash3, 32 bit';
  const without = (part) => compared(name, ['hello world'], (code) => {
    assert.ok(code.includes(part));
    return code.replace(part, '');
  }); // prettier-ignore
  assert.match(
    without('h ^= s.length;').notCompared.join(),
    /11 rounds, but the final mix follows without the length$/,
  );
  assert.match(without('h ^= h >>> 16;').notCompared.join(), /11 rounds, but the final mix does not follow$/);
});

// A machine with registers, whose function `mix` runs in an interpreter that a handler starts.
const OPS = ['', 'NUM', 'ARG', 'RUN', 'LESS', 'IF', 'RET', 'MUL', 'XOR', 'LEFT', 'RIGHT', 'OR', 'ADD', 'CHAR', 'LENGTH', 'JUMP']; // prettier-ignore
const turned = (r, n) => `NUM 8 ${n} NUM 9 ${32 - n} LEFT 6 ${r} 8 RIGHT 7 ${r} 9 OR ${r} 6 7`;
const shifted = (n) => `NUM 1 ${n} RIGHT 2 0 1 XOR 0 0 2`;
const mixed = (factor) => `NUM 1 ${factor} MUL 0 0 1`;
const program = (last = 0xc2b2ae35) => `NUM 0 7 NUM 1 0 ARG 5 0
  :loop LENGTH 3 5 LESS 4 1 3 IF 4 more XOR 0 0 3 RUN 2 mix 0 RET 2
  :more CHAR 2 5 1 NUM 3 ${0xcc9e2d51} MUL 2 2 3 ${turned(2, 15)} NUM 3 ${0x1b873593} MUL 2 2 3
    XOR 0 0 2 ${turned(0, 13)} NUM 3 5 MUL 0 0 3 NUM 3 ${0xe6546b64} ADD 0 0 3 NUM 3 1 ADD 1 1 3 JUMP loop
  :mix ARG 0 0 ${shifted(16)} ${mixed(0x85ebca6b)} ${shifted(13)} ${mixed(last)} ${shifted(16)} RET 0`;
function machine(text, input) {
  const code = [];
  const labels = new Map();
  for (const word of text.trim().split(/\s+/)) {
    if (word.startsWith(':')) labels.set(word.slice(1), code.length);
    else code.push(word);
  }
  const words = code.map((w) => (OPS.includes(w) ? OPS.indexOf(w) : (labels.get(w) ?? Number(w))));
  const three = ['Math.imul(r[y],r[z])', 'r[y]^r[z]', 'r[y]<<r[z]', 'r[y]>>>r[z]', 'r[y]|r[z]', '(r[y]+r[z])|0', 'r[y].charCodeAt(r[z])']; // prettier-ignore
  return `var C=[${words}];function run(p,d){var r=[],x,y,z,o;for(;;){o=C[p++];
    if(o===1){x=C[p++];r[x]=C[p++]}else if(o===2){x=C[p++];r[x]=d[C[p++]]}
    else if(o===3){x=C[p++];y=C[p++];r[x]=run(y,[r[C[p++]]])}
    else if(o===4){x=C[p++];y=C[p++];z=C[p++];r[x]=r[y]<r[z]}
    else if(o===5){x=C[p++];y=C[p++];if(r[x])p=y}else if(o===6)return r[C[p]];
    ${three.map((does, n) => `else if(o===${n + 7}){x=C[p++];y=C[p++];z=C[p++];r[x]=${does}}`).join('\n')}
    else if(o===14){x=C[p++];r[x]=r[C[p++]].length}else if(o===15)p=C[p]}}run(0,[${JSON.stringify(input)}])`;
}

test('the final mix of a MurmurHash3 can be a function of its own', { skip }, async () => {
  const look = async (last) => {
    const { recording } = await run(machine(program(last), 'hello world'), true, null, ['--steps']);
    const lifted = lift(recording.records);
    const { algorithms } = decompile(lifted, explain(lifted));
    return { places: new Set(algorithms.map((a) => a.in)).size, sure: algorithms.map((a) => [a.name, a.sure]) };
  };
  const right = await look();
  assert.equal(right.places, 2);
  assert.deepEqual(right.sure.toSorted(), [
    ['MurmurHash3, 32 bit', 'strong'],
    ['MurmurHash3, final mix', 'strong'],
  ]);
  const changed = await look(0xc2b2ae37);
  assert.ok(!changed.sure.some(([name, sure]) => name.endsWith('mix') && sure === 'strong'), JSON.stringify(changed));
});
