// How the table of opcodes and the listing write down new lists and what calls gave: each can be told from the others,
// and formulas speak of what was there before the instruction.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decompile } from '../src/decompile.js';
import { explain } from '../src/explain.js';
import { lift } from '../src/lift.js';
import { traceOf } from '../src/step-traces.js';
import { opcodeRows } from '../src/vm-listing.js';
import { skip } from './hook.js';

// A loop that runs opcode 2 for registers 2 and 3. Every operand of it is one of these.
const programOf = (count) => [1, 1, 4, ...[2, 3].flatMap((a) => [2, a, 0].slice(0, 1 + count)), 3, 1, 4, 1, 3, 5, 2];
const source = (
  handler,
  count,
) => `var C=${JSON.stringify(programOf(count))};(function(){var r=[0,0,0,0],p=0,on=1,a,b,out;
while(on){switch(C[p++]){case 1:a=C[p++];r[a]=C[p++];break;case 2:a=C[p++];${handler};break;
case 3:a=C[p++];r[a]=r[a]-1;break;case 4:a=C[p++];b=C[p++];if(r[a])p=b;break;case 5:out=r[C[p++]];on=0}}return out})()`;

const PAIR = 'result0 = []; result0[0] = r1; result0.length = 1; ';
// The handler, its line in the table, and the first line of it in the listing
const HANDLERS = {
  'a list in a list': ['r[a]=[7,[8]]', 'r[a] = [7, [8]];', 'r2 = [7, [8]];'],
  'lists of what the program has': ['r[a]=[r[1],[C[p++],r[1]]]', 'r[b] = [r1, [a, r1]];', 'r2 = [r1, [0, r1]];', 2],
  'an empty list': ['r[a]=[]', 'r[a] = [];', 'r2 = [];'],
  'a list that is used twice': ['b=[];b.push(r[1]);r[a]=[b,b]', `${PAIR}r[a] = [result0, result0];`, `${PAIR}r2 = [result0, result0];`], // prettier-ignore
  'a list that lies in itself': ['b=[];b[0]=b;r[a]=b.length', 'result0 = []; result0[0] = result0; r[a] = 1;', 'result0 = []; result0[0] = result0; r2 = 1;'], // prettier-ignore
  'lists for a call': ['r[a]=[].concat([r[1]],[2])', 'r[a] = [].concat([r1], [2]);', 'r2 = [].concat([r1], [2]);'],
  'a list of what is overwritten then': ['b=[r[a]];r[a]=5;r[0]=b', '[r[a], r0] = [5, [r[a]]];', '[r2, r0] = [5, [r2]];'], // prettier-ignore
  'two registers that change places': ['b=r[a];r[a]=r[1];r[1]=b', '[r[a], r1] = [r1, r[a]];', '[r2, r1] = [r1, r2];'], // prettier-ignore
  'objects have names': [
    'r[a]={x:7,y:{z:r[1]}}',
    'result0 = {}; result1 = {}; result0.x = 7; result1.z = r1; result0.y = result1; r[a] = result0;',
    'result0 = {}; result1 = {}; result0.x = 7; result1.z = r1; result0.y = result1; r2 = result0;',
  ],
};
for (const [name, [handler, inTable, inListing, count = 1]] of Object.entries(HANDLERS))
  test(`a row says which new object goes where: ${name}`, { skip }, async () => {
    const [records] = await traceOf(source(handler, count));
    const lifted = lift(records);
    const explained = explain(lifted);
    const code = decompile(lifted, explained, { run: 0 });
    const [row] = opcodeRows({ lifted, explained, code: () => code }, 1, undefined, 2);
    assert.equal(row.does.replace(/ -> .*/, ''), inTable);
    const [{ calls, does }] = code.listing.find((r) => r.opcode === 2).ways;
    assert.equal([...calls.map((c) => `${c};`), does].join(' '), inListing);
  });
