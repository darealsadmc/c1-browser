// A value that hangs on the input is no constant of the program, however the script puts it into an object: calculated,
// chosen by a condition, left out, replaced, deleted or changed by a function. The recording shows one way only. What
// the other way writes stands in the code of a function that ran, or in the text of one that did not.
//
// Each form is recorded with one input, and the program that comes out has to be right for the other one; then the
// other way round. It may stop there and say so, because it never saw that way. Not here: the length of a list that the
// input filled (finding 303), and `box.length = input`, for which no program is found.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { Ref } from '../src/shadow.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

// total = 0; i = 3; do { total += x + 2; i-- } while (i); return total * 2. It has a loop, because a program that reads
// its list once from one end to the other is dropped when it takes nothing from outside, which would hide a mistake.
const vm = (x) => `var stack = [], r = [0, 0], at = 0;
  var code = [1, 3, 5, 1, 6, 0, 0, 1, 2, 2, 2, 5, 0, 6, 1, 1, -1, 2, 5, 1, 6, 1, 7, 4, 6, 0, 1, 2, 3, 4];
  while (true) switch (code[at++]) {
    case 0: stack.push(${x}); break;
    case 1: stack.push(code[at++]); break;
    case 2: stack.push(stack.pop() + stack.pop()); break;
    case 3: stack.push(stack.pop() * stack.pop()); break;
    case 4: return stack.pop();
    case 5: r[code[at++]] = stack.pop(); break;
    case 6: stack.push(r[code[at++]]); break;
    case 7: { const to = code[at++]; if (stack.pop()) at = to; break; }
  }`;
// Name: [what stands before, what the VM reads, two inputs]
const HANGS_ON_IT = {
  'a number given': ['const box={first:input*2};', 'box.first', 5, 3],
  'chosen by ?:': ['const box={first:input>4?10:6};', 'box.first', 5, 3],
  'chosen by if': ['const box={first:6};if(input>4)box.first=10;', 'box.first', 5, 3],
  'chosen by if, two writes': ['const box={};if(input>4)box.first=10;else box.first=6;', 'box.first', 5, 3],
  'chosen by &&': ['const box={first:1};input>4&&(box.first=10);', 'box.first', 5, 3],
  'chosen by ||': ['const box={first:input||10};', 'box.first', 0, 3],
  'chosen by switch': ['const box={};switch(input){case 5:box.first=10;break;default:box.first=6}', 'box.first', 5, 3],
  'chosen in a function': ['const pick=(n)=>n>4?10:6,box={first:pick(input)};', 'box.first', 5, 3],
  'chosen by a loop end': ['const box={first:0};let n=0;while(n<input)n++;box.first=n;', 'box.first', 5, 3],
  'null or number': ['const box={first:input>4?null:6};', 'box.first', 5, 3],
  'undefined or number': ['const box={first:input>4?undefined:6};', 'box.first', 5, 3],
  'null by an answer': ['const m=/x/.exec(input),box={first:m&&m.index};', 'box.first', 'ab', 'abx'],
  'a truth': ['const box={first:input>4};', 'box.first', 5, 3],
  'a truth, !': ['const box={first:!input};', 'box.first', 0, 3],
  'a truth, ===': ['const box={first:input===5};', 'box.first', 5, 3],
  typeof: ['const box={first:typeof input==="number"?10:6};', 'box.first', 5, 'a'],
  'length of a text': ['const box={first:input.length};', 'box.first', 'abcde', 'abc'],
  'length of a list': ['const box={first:input.length};', 'box.first', [1, 2, 3], [1]],
  parseInt: ['const box={first:parseInt(input,10)};', 'box.first', '10', '6'],
  Number: ['const box={first:Number(input)};', 'box.first', '10', '6'],
  plus: ['const box={first:+input};', 'box.first', '10', '6'],
  charCodeAt: ['const box={first:input.charCodeAt(0)};', 'box.first', 'a', 'b'],
  indexOf: ['const box={first:"abcdef".indexOf(input)};', 'box.first', 'c', 'b'],
  'indexOf a list': ['const box={first:[4,5,6].indexOf(input)};', 'box.first', 5, 6],
  'Math.max': ['const box={first:Math.max(input,2)};', 'box.first', 5, 3],
  'JSON.parse': ['const box={first:JSON.parse(input)};', 'box.first', '10', '6'],
  'JSON.parse, field': ['const box={first:JSON.parse(input).a};', 'box.first', '{"a":10}', '{"a":6}'],
  split: ['const box={first:+input.split(",")[1]};', 'box.first', '1,10', '1,6'],
  reduce: ['const box={first:input.reduce((a,b)=>a+b,0)};', 'box.first', [1, 2, 7], [1, 2]],
  forEach: ['const box={first:0};input.forEach((x)=>{box.first+=x});', 'box.first', [1, 2, 7], [1, 2]],
  'for of': ['const box={first:0};for(const x of input)box.first+=x;', 'box.first', [1, 2, 7], [1, 2]],
  'for of, count': ['const box={first:0};for(const x of input)box.first++;', 'box.first', [1, 2, 7], [1, 2]],
  'counted in a loop': ['const box={first:0};for(let i=0;i<input;i++)box.first++;', 'box.first', 5, 3],
  'counted in a loop, 2': ['const box={first:0};for(let i=0;i<input;i++)box.first+=2;', 'box.first', 5, 3],
  keys: ['const box={first:Object.keys(input).length};', 'box.first', { a: 1, b: 2 }, { a: 1 }],
  in: ['const box={first:"a"in input?10:6};', 'box.first', { a: 1 }, { b: 1 }],
  caught: ['const box={first:6};try{input.a.b;box.first=10}catch{}', 'box.first', { a: 1 }, {}],
  'caught, other way': ['const box={first:6};try{input.a.b}catch{box.first=10}', 'box.first', {}, { a: 1 }],
  optional: ['const box={first:input?.a??10};', 'box.first', {}, { a: 6 }],
  default: ['const {a=10}=input,box={first:a};', 'box.first', {}, { a: 6 }],
  'default argument': ['const of=(n=10)=>({first:n}),box=of(input);', 'box.first', undefined, 6],
  'a number of the browser': ['const box={first:Date.now()%1+10+input};', 'box.first', 0, 3],
  'typed list': ['const box={first:new Uint8Array(input).length};', 'box.first', 5, 3],
  'typed list, value': ['const u=new Uint8Array(1);u[0]=input;const box={first:u[0]};', 'box.first', 5, 3],
  'a replaced object': ['let box={first:6};if(input>4)box={first:10};', 'box.first', 5, 3],
  'chosen object': ['const box=input>4?{first:10}:{first:6};', 'box.first', 5, 3],
  'object from a list': ['const box=[{first:6},{first:10}][input>4?1:0];', 'box.first', 5, 3],
  'object from a table': ['const box={a:{first:6},b:{first:10}}[input];', 'box.first', 'b', 'a'],
  deleted: ['const box={first:10};if(input<4)delete box.first;', '(box.first??6)', 5, 3],
  'text field': ['const box={first:input+"0"};', '+box.first', '1', '2'],
  'text field, chosen': ['const box={first:input>4?"10":"6"};', '+box.first', 5, 3],
  'list, chosen': ['const box=[0,6];if(input>4)box[1]=10;', 'box[1]', 5, 3],
  'list, truth': ['const box=[0,input>4];', 'box[1]', 5, 3],
  'list, null': ['const box=[0,input>4?null:6];', 'box[1]', 5, 3],
  'plain text not number': ['const box={first:input>4?"":6};', 'box.first', 5, 3],
  'replaced by if else': ['let box;if(input>4)box={first:10};else box={first:6};', 'box.first', 5, 3],
  'replaced in a function': ['let box={first:6};const f=()=>{if(input>4)box={first:10}};f();', 'box.first', 5, 3],
  'object of a function': ['const f=(n)=>{if(n>4)return{first:10};return{first:6}},box=f(input);', 'box.first', 5, 3],
  'changed by a call': ['const box={first:6},f=(o)=>{o.first=10};if(input>4)f(box);', 'box.first', 5, 3],
  'changed by a call, closure': ['const box={first:6},f=()=>{box.first=10};if(input>4)f();', 'box.first', 5, 3],
  'changed in an inner object': ['const box={in:{first:6}};if(input>4)box.in.first=10;', 'box.in.first', 5, 3],
  'inner object replaced': ['const box={in:{first:6}};if(input>4)box.in={first:10};', 'box.in.first', 5, 3],
  'assigned over': ['const box={first:6};if(input>4)Object.assign(box,{first:10});', 'box.first', 5, 3],
  'counted down': ['const box={first:10};while(box.first>input)box.first--;', 'box.first', 5, 3],
  'a list replaced': ['let box=[0,6];if(input>4)box=[0,10];', 'box[1]', 5, 3],
  'a variable alone': ['let box=6;if(input>4)box=10;', 'box', 5, 3],
  'a variable alone, null': ['let box=6;if(input>4)box=null;', 'box', 5, 3],
  'a variable alone, caught': ['let box=6;try{input.a.b;box=10}catch{}', 'box', { a: 1 }, {}],
  'a variable alone, object': ['let box=null;if(input>4)box={first:10};', '(box?box.first:6)', 5, 3],
  'nested, field': ['const box={first:6};if(input>1){if(input>4)box.first=10;box.other=1}', 'box.first', 5, 3],
  'nested in a try': ['const box={first:6};try{if(input>4)box.first=10}catch{}', 'box.first', 5, 3],
  'given by a function, caught': [
    'const f=()=>{try{input.a.b;return{first:10}}catch{return{first:6}}},box=f();',
    'box.first',
    { a: 1 },
    {},
  ],
  'replaced by a call, closure': ['let box={first:6};const f=()=>{box={first:10}};if(input>4)f();', 'box.first', 5, 3],
  'deleted by a call': ['const box={first:10},f=(o)=>{delete o.first};if(input<4)f(box);', '(box.first??6)', 5, 3],
  'enum chosen': [
    'var box;if(input>4)box={first:6};(function(E){E.other=1;if(!E.first)E.first=10})(box||(box={}));',
    'box.first',
    5,
    3,
  ],
  'first or other': ['var k,box={first:6};if(input>4)k=1;if(k)box.first=10;', 'box.first', 5, 3],
  'first or other, closure': ['var k,box={first:6},f=()=>k;if(input>4)k=1;if(k)box.first=10;', 'box.first', 5, 3],
};
// Nothing that the input decides. These have to stay constants, or no program would show its numbers.
const CONSTANT = {
  'a constant in a try': ['let box;try{box={first:10}}finally{}', 'input+box.first', 5, 3],
  'a table, a call beside': ['const box={first:10},f=(o)=>o;if(input>4)f(1);', 'input+box.first', 5, 3],
  'a constant, other names': ['const box={first:10},o={};if(input>4)o.second=1;', 'input+box.first', 5, 3],
  'a table filled': ['const box={};box.first=10;box.other=1;', 'input+box.first', 5, 3],
  'a table as an enum': ['var E;(function(E){E[E.first=10]="first"})(E||(E={}));', 'input+E.first', 5, 3],
  'a constant, a function beside': [
    'let k=0;const box={first:10},f=()=>{k={}},g=(o)=>{o.second=1};if(input>9)f(g({}));',
    'input+box.first',
    5,
    3,
  ],
  'a var, a function beside': [
    'var k=0,box={first:10},f=function(){return box},g=function(o){o.second=1};if(input>9)f(g({}));',
    'input+box.first',
    5,
    3,
  ],
  'constants, input beside': ['const box={first:10};', 'input+box.first', 5, 3],
  'constants in a branch': ['let k=0;if(input>4)k=1;const box={first:10};', 'input+box.first', 5, 3],
};
const FRAMES = {
  'in one function': (before, read) => `${before} ${vm(read)}`,
  'in a function of its own': (before, read) => `${before} return (function () { ${vm(read)} })();`,
  'behind another condition': (before, read) => `if (input !== 77) { ${before} ${vm(read)} }`,
};
// What is not right yet. The state of the program says `assumed`, and its text says that a check was left out.
const TODO = {
  'a variable alone, object': 'the check whether there is an object is left out, so it reads from null',
};
const called = (body, input) => `(function (input) { ${body} })(${JSON.stringify(input)})`;
const run = (script) => (0, eval)(script);
class Stop extends Error {}
const stopped = (why) => {
  throw new Stop(why);
};
function resultOrStop(program, given) {
  try {
    return program(...given);
  } catch (error) {
    if (error instanceof Stop) return error;
    throw error;
  }
}

async function programOf(script) {
  const [records] = await traceOf(script);
  const choice = await chooseVm(records, resultOf);
  assert.ok(choice.chosen, `no program: ${JSON.stringify(readingOf(choice).why)}\n${script}`);
  const { code, params } = decompile(choice.chosen.lifted, choice.chosen.explained);
  // What is no part of the question: the registers of the VM, which begin with 0
  const asked = params.filter((p) => !(p.value === 0 && /^[rq][01]$/.test(p.name)));
  const program = new Function('stopped', 'unexplained', `return (${code})`)(stopped, stopped);
  return { code, params, asked, program };
}

let turn = 0;
const frames = Object.entries(FRAMES);
for (const [name, [before, read, one, two]] of Object.entries(HANGS_ON_IT)) {
  const [frame, put] = frames[turn++ % frames.length];
  test(`no constant: ${name}, ${frame}`, { skip, todo: TODO[name] }, async () => {
    // prettier-ignore
    for (const [recorded, other] of [[one, two], [two, one]]) {
      const { code, params, asked, program } = await programOf(called(put(before, read), recorded));
      assert.ok(asked.length, `the recorded value is built in: ${code}`);
      const object = run(called(`${before} return typeof box === 'undefined' ? null : box;`, other));
      const value = run(called(`${before} return ${read};`, other));
      const given = params.map((p) => (!asked.includes(p) ? p.value : p.value instanceof Ref ? object : value));
      const got = resultOrStop(program, given);
      if (!(got instanceof Stop)) assert.equal(got, run(called(put(before, read), other)), code);
    }
  });
}
for (const [name, [before, read, one, two]] of Object.entries(CONSTANT)) {
  const [frame, put] = frames[turn++ % frames.length];
  test(`a constant: ${name}, ${frame}`, { skip }, async () => {
    const { code, params, asked, program } = await programOf(called(put(before, read), one));
    assert.equal(asked.length, 1, code);
    const given = params.map((p) => (asked.includes(p) ? two : p.value));
    assert.equal(program(...given), run(called(put(before, read), two)), code);
  });
}
